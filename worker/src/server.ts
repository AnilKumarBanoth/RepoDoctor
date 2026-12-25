import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { applyPatch, parsePatch } from "diff";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || "4000");
const SHARED_SECRET = process.env.WORKER_SHARED_SECRET || "";
const SANDBOX_MODE = process.env.SANDBOX_MODE || "docker";
const SANDBOX_IMAGE = process.env.SANDBOX_IMAGE || "repodoctor-sandbox:latest";

function verifySecret(headerVal: string | undefined): boolean {
  if (!SHARED_SECRET || !headerVal) return false;
  const a = Buffer.from(headerVal, "utf8");
  const b = Buffer.from(SHARED_SECRET, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function runExec(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeoutMs ?? 60_000,
      maxBuffer: 10 * 1024 * 1024,
      env: opts.env ?? process.env,
      windowsHide: true,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "Command failed",
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

function validateRepoUrl(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "github.com") {
    throw new Error("Only https://github.com repositories are allowed.");
  }
  const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length !== 2) throw new Error("Invalid GitHub repository URL.");
  return `https://github.com/${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
}

async function cloneRepo(params: {
  repoUrl: string;
  branch?: string;
  githubToken?: string | null;
  workspaceDir: string;
  maxRepoSizeMb: number;
  timeoutMs: number;
}) {
  const safeUrl = validateRepoUrl(params.repoUrl);
  const repoDir = path.join(params.workspaceDir, "repo");
  const args = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.file.allow=never",
    "-c",
    "core.symlinks=false",
  ];
  if (params.githubToken) {
    const basic = Buffer.from(`x-access-token:${params.githubToken}`, "utf8").toString("base64");
    args.push("-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  args.push("clone", "--depth=1", "--no-recurse-submodules", "--single-branch");
  if (params.branch) args.push("--branch", params.branch);
  args.push(safeUrl, repoDir);

  const res = await runExec("git", args, {
    timeoutMs: params.timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo" },
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `Clone failed: ${res.stderr.replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, "[REDACTED]")}`
    );
  }
  await fs.rm(path.join(repoDir, ".git", "hooks"), { recursive: true, force: true }).catch(() => {});

  const sha = await runExec("git", ["rev-parse", "HEAD"], { cwd: repoDir, timeoutMs: 10_000 });
  return { repoDir, commitSha: sha.exitCode === 0 ? sha.stdout.trim() : null };
}

function safeRepoPath(repoDir: string, rel: string): string {
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("\0") || clean.split("/").includes("..")) {
    throw new Error(`Unsafe path: ${rel}`);
  }
  const base = path.resolve(repoDir);
  const full = path.resolve(base, clean);
  if (full !== base && !full.startsWith(base + path.sep)) {
    throw new Error(`Path escape: ${rel}`);
  }
  return full;
}

async function applyPatches(
  repoDir: string,
  patches: Array<{ issueId: string; filePath: string; suggestedDiff: string }>
) {
  const logs: string[] = [];
  const changedFiles: string[] = [];

  for (const p of patches) {
    const parsed = parsePatch(p.suggestedDiff.replace(/\\n/g, "\n"));
    for (const hunk of parsed) {
      const target = (hunk.newFileName || hunk.oldFileName || p.filePath)
        .replace(/^[ab]\//, "")
        .trim();
      const abs = safeRepoPath(repoDir, target);
      const original = await fs.readFile(abs, "utf8").catch(() => "");
      const out = applyPatch(original, hunk, { fuzzFactor: 2 });
      if (out === false) {
        logs.push(`[patch] SKIP/FAIL on ${target}: hunk mismatch`);
        continue;
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, out, "utf8");
      changedFiles.push(target);
      logs.push(`[patch] Applied fix to ${target}`);
    }
  }
  return { logs, changedFiles: Array.from(new Set(changedFiles)) };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 5 * 1024 * 1024) throw new Error("Request body too large.");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    const dockerCheck = await runExec("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeoutMs: 4000,
    });
    return sendJson(res, 200, {
      ok: true,
      sandboxMode: SANDBOX_MODE,
      dockerAvailable: dockerCheck.exitCode === 0,
    });
  }

  if (!verifySecret(req.headers["x-worker-secret"] as string | undefined)) {
    return sendJson(res, 401, { error: "Unauthorized worker call." });
  }

  let workspaceDir: string | null = null;
  try {
    const body = await readJsonBody(req);
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "rd-worker-"));

    if (req.method === "POST" && req.url === "/test-run") {
      const { repoDir } = await cloneRepo({
        repoUrl: String(body.repoUrl),
        branch: body.branch ? String(body.branch) : undefined,
        githubToken: body.githubToken ? String(body.githubToken) : null,
        workspaceDir,
        maxRepoSizeMb: Number(body.maxRepoSizeMb || 50),
        timeoutMs: Number(body.timeoutMs || 90_000),
      });

      const patches = Array.isArray(body.patches)
        ? (body.patches as Array<{ issueId: string; filePath: string; suggestedDiff: string }>)
        : [];
      const patchRes = await applyPatches(repoDir, patches);

      const generated = Array.isArray(body.generatedTests)
        ? (body.generatedTests as Array<{ path: string; content: string }>)
        : [];
      for (const tf of generated) {
        const abs = safeRepoPath(repoDir, tf.path);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, tf.content, "utf8");
      }

      const cmd = body.commandOverride ? String(body.commandOverride) : "npm test";
      const dockerRun = await runExec(
        "docker",
        [
          "run",
          "--rm",
          "--network=none",
          "--cpus=1",
          "--memory=1g",
          "--pids-limit=128",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "-v",
          `${repoDir}:/workspace:rw`,
          "-w",
          "/workspace",
          SANDBOX_IMAGE,
          "sh",
          "-c",
          cmd,
        ],
        { timeoutMs: Number(body.timeoutMs || 90_000) }
      );

      const passed = dockerRun.exitCode === 0;
      return sendJson(res, 200, {
        status: passed ? "passed" : "failed",
        command: cmd,
        logs: [...patchRes.logs, dockerRun.stdout, dockerRun.stderr].filter(Boolean).join("\n"),
        results: [
          {
            name: cmd,
            status: passed ? "passed" : "failed",
            error: passed ? undefined : dockerRun.stderr.slice(0, 400),
          },
        ],
      });
    }

    if (req.method === "POST" && req.url === "/push-branch") {
      const newBranch = String(body.newBranch || "");
      if (!newBranch.startsWith("ai-fixes-") || newBranch === "main" || newBranch === "master") {
        return sendJson(res, 400, { error: "Refusing to push directly to protected branch." });
      }
      const token = String(body.githubToken || "");
      if (!token) return sendJson(res, 400, { error: "GitHub token required." });

      const { repoDir } = await cloneRepo({
        repoUrl: String(body.repoUrl),
        branch: body.baseBranch ? String(body.baseBranch) : undefined,
        githubToken: token,
        workspaceDir,
        maxRepoSizeMb: Number(body.maxRepoSizeMb || 50),
        timeoutMs: 60_000,
      });

      const patches = Array.isArray(body.patches)
        ? (body.patches as Array<{ issueId: string; filePath: string; suggestedDiff: string }>)
        : [];
      const patchRes = await applyPatches(repoDir, patches);
      if (patchRes.changedFiles.length === 0) {
        return sendJson(res, 400, { error: "No patches applied cleanly." });
      }

      await runExec("git", ["checkout", "-b", newBranch], { cwd: repoDir });
      await runExec("git", ["config", "user.name", "RepoDoctor Bot"], { cwd: repoDir });
      await runExec("git", ["config", "user.email", "repodoctor@users.noreply.github.com"], {
        cwd: repoDir,
      });
      await runExec("git", ["add", "-A"], { cwd: repoDir });
      await runExec("git", ["commit", "-m", String(body.commitMessage || "Apply RepoDoctor fixes")], {
        cwd: repoDir,
      });
      const sha = await runExec("git", ["rev-parse", "HEAD"], { cwd: repoDir });

      const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
      const pushRes = await runExec(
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
        throw new Error(
          `Push failed: ${pushRes.stderr.replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, "[REDACTED]")}`
        );
      }

      return sendJson(res, 200, {
        branchName: newBranch,
        commitSha: sha.stdout.trim(),
        changedFiles: patchRes.changedFiles,
      });
    }

    return sendJson(res, 404, { error: "Unknown worker endpoint." });
  } catch (err) {
    return sendJson(res, 500, {
      error: err instanceof Error ? err.message : "Worker error.",
    });
  } finally {
    if (workspaceDir) {
      await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

server.listen(PORT, () => {
  console.log(`[RepoDoctor Worker] Listening on port ${PORT} (mode=${SANDBOX_MODE})`);
});
