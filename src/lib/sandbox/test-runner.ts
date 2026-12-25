import "server-only";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  collectPrioritizedSourceFiles,
  generateBasicTestsWithClaude,
} from "@/lib/ai/claude-analyzer";
import { inspectRepository } from "@/lib/analyzer/detect";
import { getServerConfig, isWorkerConfigured } from "@/lib/config";
import { saveTestRunRecord } from "@/lib/db/store";
import { createDemoTestRun } from "@/lib/demo/sample-repo";
import { applyUnifiedDiffToRepo, resolveSafeRepoPath } from "@/lib/sandbox/apply-diffs";
import {
  checkDockerAvailability,
  cleanupTempWorkspace,
  cloneRepositorySecurely,
  createTempWorkspace,
  runInDockerSandbox,
} from "@/lib/sandbox/docker-runner";
import { callWorkerTestRun } from "@/lib/worker/client";
import type { Issue, ScanRecord, TestCaseResult, TestRunRecord } from "@/types/repodoctor";

async function detectExistingTestCommand(repoDir: string, languages: string[]): Promise<string | null> {
  try {
    const rawPkg = await fs.readFile(path.join(repoDir, "package.json"), "utf8");
    const pkg = JSON.parse(rawPkg) as { scripts?: Record<string, string> };
    const testScript = pkg.scripts?.test;
    if (testScript && !testScript.includes("no test specified")) {
      return "npm test";
    }
  } catch {
    // No package.json
  }

  if (languages.includes("Python")) {
    const entries = await fs.readdir(repoDir).catch(() => []);
    const hasTests = entries.some(
      (e) => e === "tests" || e === "test" || e.startsWith("test_") || e.endsWith("_test.py")
    );
    if (hasTests) return "pytest -v";
  }

  if (languages.includes("Go")) {
    return "go test ./...";
  }

  return null;
}

export function parseTestOutputCases(
  stdout: string,
  stderr: string,
  exitCode: number,
  command: string
): TestCaseResult[] {
  const combined = `${stdout}\n${stderr}`;
  const results: TestCaseResult[] = [];

  for (const line of combined.split(/\r?\n/)) {
    const tapOk = line.match(/^ok\s+\d+\s+-\s+(.+)$/);
    const tapNotOk = line.match(/^not ok\s+\d+\s+-\s+(.+)$/);
    const pytestLine = line.match(/^(.*?::\S+)\s+(PASSED|FAILED|SKIPPED)/);

    if (tapOk) {
      results.push({ name: tapOk[1].trim(), status: "passed" });
    } else if (tapNotOk) {
      results.push({ name: tapNotOk[1].trim(), status: "failed", error: "TAP test failed" });
    } else if (pytestLine) {
      results.push({
        name: pytestLine[1].trim(),
        status:
          pytestLine[2] === "PASSED"
            ? "passed"
            : pytestLine[2] === "FAILED"
            ? "failed"
            : "skipped",
      });
    }
  }

  if (results.length === 0) {
    results.push({
      name: command,
      status: exitCode === 0 ? "passed" : "failed",
      error: exitCode === 0 ? undefined : (stderr || stdout).slice(-500),
    });
  }

  return results;
}

export async function executeSandboxTests(params: {
  scan: ScanRecord;
  acceptedIssues: Issue[];
  githubToken: string | null;
  simulateDemoFailure?: boolean;
  onLog: (line: string) => void;
}): Promise<TestRunRecord> {
  const { scan, acceptedIssues, githubToken, onLog } = params;

  if (acceptedIssues.length === 0) {
    throw new Error("Accept at least one issue with a diff before running sandbox tests.");
  }

  // Demo mode simulation
  if (scan.isDemo) {
    onLog("[demo] Spinning up virtual sandbox container (--network=none)...");
    await new Promise((r) => setTimeout(r, 250));
    for (const issue of acceptedIssues) {
      onLog(`[demo] Applying unified diff to ${issue.filePath}...`);
      await new Promise((r) => setTimeout(r, 180));
    }
    onLog("[demo] Detecting test runner...");
    await new Promise((r) => setTimeout(r, 250));

    const demoRun = createDemoTestRun(
      scan.id,
      acceptedIssues,
      Boolean(params.simulateDemoFailure)
    );
    for (const line of demoRun.logs.split("\n")) {
      onLog(line);
      await new Promise((r) => setTimeout(r, 120));
    }
    return saveTestRunRecord(demoRun);
  }

  const cfg = getServerConfig();
  let workspaceDir: string | null = null;
  const logLines: string[] = [];
  const emit = (msg: string) => {
    logLines.push(msg);
    onLog(msg);
  };

  try {
    workspaceDir = await createTempWorkspace("repodoctor-test-");
    const repoDir = path.join(workspaceDir, "repo");

    emit(`[sandbox] Cloning ${scan.repoFullName} (${scan.defaultBranch})...`);
    await cloneRepositorySecurely({
      repoUrl: scan.repoUrl,
      branch: scan.defaultBranch,
      token: githubToken,
      workspaceDir,
      maxRepoSizeMb: cfg.maxRepoSizeMb,
      timeoutMs: cfg.sandboxTimeoutMs,
    });

    emit(`[sandbox] Applying ${acceptedIssues.length} accepted diff(s)...`);
    const patchPayloads = acceptedIssues.map((i) => ({
      issueId: i.id,
      filePath: i.filePath,
      suggestedDiff: i.suggestedDiff,
    }));

    let appliedCount = 0;
    for (const item of patchPayloads) {
      const res = await applyUnifiedDiffToRepo(
        repoDir,
        item.issueId,
        item.filePath,
        item.suggestedDiff
      );
      if (res.applied) {
        appliedCount++;
        emit(`[patch] Applied fix to ${res.filePath}`);
      } else {
        emit(`[patch] Warning: ${res.filePath} — ${res.reason}`);
      }
    }

    if (appliedCount === 0) {
      throw new Error("None of the accepted issues contained an applicable unified diff.");
    }

    const inspection = await inspectRepository(repoDir);
    let command = await detectExistingTestCommand(repoDir, inspection.languages);
    let generatedTests = false;
    let generatedFiles: Array<{ path: string; content: string }> = [];

    if (!command) {
      emit("[sandbox] No existing test suite detected — generating basic unit tests via Claude...");
      const snippets = await collectPrioritizedSourceFiles(repoDir, inspection);
      const gen = await generateBasicTestsWithClaude({
        repoFullName: scan.repoFullName,
        languages: inspection.languages,
        snippets,
      });
      generatedTests = true;
      command = gen.command;
      generatedFiles = gen.testFiles;
      for (const tf of generatedFiles) {
        const abs = resolveSafeRepoPath(repoDir, tf.path);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, tf.content, "utf8");
        emit(`[tests] Generated ${tf.path}`);
      }
    }

    // If external worker is configured, run in worker's isolated Docker environment
    if (isWorkerConfigured()) {
      emit(`[worker] Dispatching test command "${command}" to sandbox worker...`);
      const workerRes = await callWorkerTestRun({
        repoUrl: scan.repoUrl,
        branch: scan.defaultBranch,
        githubToken,
        maxRepoSizeMb: cfg.maxRepoSizeMb,
        timeoutMs: cfg.sandboxTimeoutMs,
        patches: patchPayloads,
        generatedTests: generatedFiles,
        commandOverride: command,
      });
      for (const l of workerRes.logs.split("\n")) emit(l);

      const record: TestRunRecord = {
        id: crypto.randomUUID(),
        scanId: scan.id,
        status: workerRes.status,
        generatedTests,
        command: workerRes.command,
        logs: logLines.join("\n"),
        results: workerRes.results,
        createdAt: new Date().toISOString(),
      };
      return saveTestRunRecord(record);
    }

    // Local Docker container execution (strictly required — never run untrusted repo code on host)
    const dockerStatus = await checkDockerAvailability(cfg.sandboxImage);
    if (!dockerStatus.daemonAvailable || !dockerStatus.imageAvailable) {
      const reason =
        dockerStatus.reason ||
        "Docker daemon or repodoctor-sandbox image unavailable. Untrusted repository tests will not run directly on host.";
      emit(`[error] ${reason}`);
      const errRecord: TestRunRecord = {
        id: crypto.randomUUID(),
        scanId: scan.id,
        status: "error",
        generatedTests,
        command,
        logs: logLines.join("\n"),
        results: [{ name: command, status: "failed", error: reason }],
        createdAt: new Date().toISOString(),
      };
      return saveTestRunRecord(errRecord);
    }

    emit(`[docker] Running "${command}" with --network=none, 1 CPU, 1GB RAM...`);
    const dockerRes = await runInDockerSandbox({
      image: cfg.sandboxImage,
      repoDir,
      shellCommand: command,
      timeoutMs: cfg.sandboxTimeoutMs,
      readOnlyWorkspace: false,
    });

    for (const l of `${dockerRes.stdout}\n${dockerRes.stderr}`.split("\n")) {
      if (l.trim()) emit(l);
    }

    const cases = parseTestOutputCases(
      dockerRes.stdout,
      dockerRes.stderr,
      dockerRes.exitCode,
      command
    );
    const passed = dockerRes.exitCode === 0;
    emit(`[sandbox] Completed with exit code ${dockerRes.exitCode}`);

    const record: TestRunRecord = {
      id: crypto.randomUUID(),
      scanId: scan.id,
      status: passed ? "passed" : "failed",
      generatedTests,
      command,
      logs: logLines.join("\n"),
      results: cases,
      createdAt: new Date().toISOString(),
    };
    return saveTestRunRecord(record);
  } finally {
    if (workspaceDir) {
      await cleanupTempWorkspace(workspaceDir).catch(() => {});
    }
  }
}
