import "server-only";
import crypto from "node:crypto";
import path from "node:path";
import { getServerConfig, isWorkerConfigured } from "@/lib/config";
import { savePullRequestRecord } from "@/lib/db/store";
import { createDemoPullRequest } from "@/lib/demo/sample-repo";
import { applyUnifiedDiffToRepo } from "@/lib/sandbox/apply-diffs";
import {
  cleanupTempWorkspace,
  cloneRepositorySecurely,
  createTempWorkspace,
  runExecFile,
} from "@/lib/sandbox/docker-runner";
import { callWorkerPushBranch } from "@/lib/worker/client";
import type { Issue, PullRequestRecord, ScanRecord } from "@/types/repodoctor";

export async function createPullRequestForFixes(params: {
  scan: ScanRecord;
  acceptedIssues: Issue[];
  githubToken: string | null;
}): Promise<PullRequestRecord> {
  const { scan, acceptedIssues, githubToken } = params;

  if (!scan.latestTestRun || scan.latestTestRun.status !== "passed") {
    throw new Error(
      "Pull Requests can only be created after sandbox tests pass."
    );
  }

  if (acceptedIssues.length === 0) {
    throw new Error("No accepted issues to commit.");
  }

  if (scan.isDemo) {
    const demoPr = createDemoPullRequest(scan.id, acceptedIssues);
    return savePullRequestRecord(demoPr);
  }

  if (!githubToken) {
    throw new Error("GitHub authentication token missing. Please sign in with GitHub.");
  }

  const datePart = new Date().toISOString().slice(0, 10);
  const shortSuffix = crypto.randomBytes(2).toString("hex");
  const newBranch = `ai-fixes-${datePart}-${shortSuffix}`;

  // Safety invariant: never push directly to main or master
  if (newBranch === "main" || newBranch === "master" || newBranch === scan.defaultBranch) {
    throw new Error("Refusing to push directly to default/main branch.");
  }

  const cfg = getServerConfig();
  const patches = acceptedIssues.map((i) => ({
    issueId: i.id,
    filePath: i.filePath,
    suggestedDiff: i.suggestedDiff,
  }));

  const commitMessage = `fix(repodoctor): apply ${acceptedIssues.length} verified security/bug fix(es)`;
  let commitSha = "";
  let changedFiles: string[] = [];

  if (isWorkerConfigured()) {
    const workerRes = await callWorkerPushBranch({
      repoUrl: scan.repoUrl,
      baseBranch: scan.defaultBranch,
      newBranch,
      githubToken,
      commitMessage,
      patches,
      maxRepoSizeMb: cfg.maxRepoSizeMb,
    });
    commitSha = workerRes.commitSha;
    changedFiles = workerRes.changedFiles;
  } else {
    let workspaceDir: string | null = null;
    try {
      workspaceDir = await createTempWorkspace("repodoctor-pr-");
      const repoDir = path.join(workspaceDir, "repo");

      await cloneRepositorySecurely({
        repoUrl: scan.repoUrl,
        branch: scan.defaultBranch,
        token: githubToken,
        workspaceDir,
        maxRepoSizeMb: cfg.maxRepoSizeMb,
        timeoutMs: cfg.sandboxTimeoutMs,
      });

      for (const p of patches) {
        const res = await applyUnifiedDiffToRepo(
          repoDir,
          p.issueId,
          p.filePath,
          p.suggestedDiff
        );
        if (res.applied) changedFiles.push(res.filePath);
      }

      changedFiles = Array.from(new Set(changedFiles));
      if (changedFiles.length === 0) {
        throw new Error("None of the accepted diffs applied cleanly for commit.");
      }

      await runExecFile("git", ["checkout", "-b", newBranch], { cwd: repoDir });
      await runExecFile("git", ["config", "user.name", "RepoDoctor Bot"], { cwd: repoDir });
      await runExecFile(
        "git",
        ["config", "user.email", "repodoctor@users.noreply.github.com"],
        { cwd: repoDir }
      );
      await runExecFile("git", ["add", "-A"], { cwd: repoDir });
      const commitRes = await runExecFile("git", ["commit", "-m", commitMessage], {
        cwd: repoDir,
      });
      if (commitRes.exitCode !== 0) {
        throw new Error(`Git commit failed: ${commitRes.stderr}`);
      }

      const shaRes = await runExecFile("git", ["rev-parse", "HEAD"], { cwd: repoDir });
      commitSha = shaRes.stdout.trim();

      const basic = Buffer.from(`x-access-token:${githubToken}`, "utf8").toString("base64");
      const pushRes = await runExecFile(
        "git",
        [
          "-c",
          `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
          "push",
          "origin",
          newBranch,
        ],
        { cwd: repoDir, timeoutMs: 60_000 }
      );

      if (pushRes.exitCode !== 0) {
        const safeErr = pushRes.stderr.replace(
          /AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi,
          "[REDACTED]"
        );
        throw new Error(`Git push failed: ${safeErr}`);
      }
    } finally {
      if (workspaceDir) {
        await cleanupTempWorkspace(workspaceDir).catch(() => {});
      }
    }
  }

  const [owner, repo] = scan.repoFullName.split("/");
  const prBody = [
    "## RepoDoctor Automated Fixes",
    "",
    `Verified in isolated sandbox against \`${scan.latestTestRun.command}\` (**${scan.latestTestRun.results.filter((r) => r.status === "passed").length}/${scan.latestTestRun.results.length} passed**).`,
    "",
    "### Issues Fixed",
    ...acceptedIssues.map(
      (i) => `- **[${i.severity.toUpperCase()}]** \`${i.filePath}:${i.lineNumber}\` — ${i.title}`
    ),
    "",
    "### Files Changed",
    ...changedFiles.map((f) => `- \`${f}\``),
  ].join("\n");

  const ghRes = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "RepoDoctor",
      },
      body: JSON.stringify({
        title: `fix(repodoctor): resolve ${acceptedIssues.length} security & quality issue(s)`,
        head: newBranch,
        base: scan.defaultBranch,
        body: prBody,
      }),
      cache: "no-store",
    }
  );

  const ghJson = (await ghRes.json()) as {
    number?: number;
    html_url?: string;
    message?: string;
  };
  if (!ghRes.ok || !ghJson.html_url) {
    throw new Error(ghJson.message || `GitHub PR creation failed (${ghRes.status}).`);
  }

  return savePullRequestRecord({
    id: crypto.randomUUID(),
    scanId: scan.id,
    branchName: newBranch,
    prNumber: ghJson.number ?? null,
    prUrl: ghJson.html_url,
    commitSha,
    summary: `Opened PR #${ghJson.number ?? ""} on branch ${newBranch} fixing ${acceptedIssues.length} issue(s).`,
    createdAt: new Date().toISOString(),
  });
}
