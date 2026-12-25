import "server-only";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sanitizeBranchName, validateRepoSizeKb } from "@/lib/security/validation";

const execFileAsync = promisify(execFile);

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runExecFile(
  cmd: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; maxBufferBytes?: number } = {}
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 60_000,
      maxBuffer: options.maxBufferBytes ?? 10 * 1024 * 1024,
      env: options.env ?? process.env,
      windowsHide: true,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean; message?: string };
    if (e.killed) {
      throw new Error(`Command "${cmd}" timed out after ${(options.timeoutMs ?? 60_000) / 1000}s.`);
    }
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "Command execution failed",
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

export async function createTempWorkspace(prefix = "repodoctor-"): Promise<string> {
  const dirName = `${prefix}${crypto.randomUUID()}`;
  const fullPath = path.join(/*turbopackIgnore: true*/ os.tmpdir(), dirName);
  await fs.mkdir(fullPath, { recursive: true, mode: 0o700 });
  return fullPath;
}

export async function cleanupTempWorkspace(workspaceDir: string): Promise<void> {
  const resolvedTmp = path.resolve(os.tmpdir());
  const resolvedTarget = path.resolve(workspaceDir);
  if (!resolvedTarget.startsWith(resolvedTmp) || resolvedTarget === resolvedTmp) {
    throw new Error("Refusing to clean up path outside system temp directory.");
  }
  await fs.rm(resolvedTarget, { recursive: true, force: true });
}

export async function getDirectorySizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await getDirectorySizeBytes(full);
    } else if (entry.isFile()) {
      const stat = await fs.stat(full);
      total += stat.size;
    }
  }
  return total;
}

export async function cloneRepositorySecurely(params: {
  repoUrl: string;
  branch?: string;
  token?: string | null;
  workspaceDir: string;
  maxRepoSizeMb: number;
  timeoutMs?: number;
}): Promise<{ commitSha: string | null }> {
  const cloneTarget = path.join(params.workspaceDir, "repo");
  const args: string[] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.file.allow=never",
    "-c",
    "core.symlinks=false",
  ];

  if (params.token) {
    const basic = Buffer.from(`x-access-token:${params.token}`, "utf8").toString("base64");
    args.push("-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`);
  }

  args.push("clone", "--depth=1", "--no-recurse-submodules", "--single-branch");

  if (params.branch) {
    args.push("--branch", sanitizeBranchName(params.branch));
  }

  args.push(params.repoUrl, cloneTarget);

  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
  };

  const result = await runExecFile("git", args, {
    timeoutMs: params.timeoutMs ?? 60_000,
    env,
  });

  if (result.exitCode !== 0) {
    // Scrub any potential token strings before surfacing error
    const safeStderr = result.stderr.replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, "AUTHORIZATION: [REDACTED]");
    throw new Error(`Git clone failed: ${safeStderr.trim() || "Unable to clone repository."}`);
  }

  // Strip git config/hooks immediately so no credentials or hooks persist on disk
  await fs.rm(path.join(cloneTarget, ".git", "hooks"), { recursive: true, force: true }).catch(() => {});

  const sizeBytes = await getDirectorySizeBytes(cloneTarget);
  const sizeKb = Math.ceil(sizeBytes / 1024);
  validateRepoSizeKb(sizeKb, params.maxRepoSizeMb);

  const shaRes = await runExecFile("git", ["rev-parse", "HEAD"], {
    cwd: cloneTarget,
    timeoutMs: 10_000,
  });

  return {
    commitSha: shaRes.exitCode === 0 ? shaRes.stdout.trim() : null,
  };
}

export async function checkDockerAvailability(imageName: string): Promise<{
  daemonAvailable: boolean;
  imageAvailable: boolean;
  reason?: string;
}> {
  const info = await runExecFile("docker", ["info", "--format", "{{.ServerVersion}}"], {
    timeoutMs: 5_000,
  }).catch(() => ({ stdout: "", stderr: "docker CLI not found", exitCode: 1 }));

  if (info.exitCode !== 0 || !info.stdout.trim()) {
    return {
      daemonAvailable: false,
      imageAvailable: false,
      reason: info.stderr.trim() || "Docker daemon is not running or docker CLI is not installed.",
    };
  }

  const img = await runExecFile("docker", ["image", "inspect", imageName], {
    timeoutMs: 5_000,
  }).catch(() => ({ stdout: "", stderr: "image inspect failed", exitCode: 1 }));

  if (img.exitCode !== 0) {
    return {
      daemonAvailable: true,
      imageAvailable: false,
      reason: `Docker image "${imageName}" is not built yet. Build it with: docker build -f docker/Dockerfile.sandbox -t ${imageName} .`,
    };
  }

  return { daemonAvailable: true, imageAvailable: true };
}

export async function runInDockerSandbox(params: {
  image: string;
  repoDir: string;
  shellCommand: string;
  timeoutMs: number;
  readOnlyWorkspace?: boolean;
}): Promise<ExecResult> {
  const mountMode = params.readOnlyWorkspace === false ? "rw" : "ro";
  const dockerArgs = [
    "run",
    "--rm",
    "--network=none",
    "--cpus=1",
    "--memory=1g",
    "--memory-swap=1g",
    "--pids-limit=128",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=128m",
    "-v",
    `${params.repoDir}:/workspace:${mountMode}`,
    "-w",
    "/workspace",
    params.image,
    "sh",
    "-c",
    params.shellCommand,
  ];

  return runExecFile("docker", dockerArgs, {
    timeoutMs: params.timeoutMs,
  });
}
