import fs from "node:fs/promises";
import path from "node:path";
import { applyPatch, parsePatch } from "diff";

export interface DiffApplicationResult {
  issueId: string;
  filePath: string;
  applied: boolean;
  reason?: string;
}

export function resolveSafeRepoPath(repoDir: string, relFilePath: string): string {
  const cleanRel = relFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("\0") || cleanRel.split("/").includes("..")) {
    throw new Error(`Unsafe file path in diff: ${relFilePath}`);
  }
  const base = path.resolve(repoDir);
  const resolved = path.resolve(base, cleanRel);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error(`Path escapes repository root: ${relFilePath}`);
  }
  return resolved;
}

export async function applyUnifiedDiffToRepo(
  repoDir: string,
  issueId: string,
  fallbackFilePath: string,
  unifiedDiff: string
): Promise<DiffApplicationResult> {
  const normalizedDiff = unifiedDiff.replace(/\\n/g, "\n").trim();
  if (!normalizedDiff) {
    return {
      issueId,
      filePath: fallbackFilePath,
      applied: false,
      reason: "No unified diff provided for this issue.",
    };
  }

  let patches;
  try {
    patches = parsePatch(normalizedDiff);
  } catch (err) {
    return {
      issueId,
      filePath: fallbackFilePath,
      applied: false,
      reason: err instanceof Error ? err.message : "Failed to parse unified diff.",
    };
  }

  if (!patches || patches.length === 0) {
    return {
      issueId,
      filePath: fallbackFilePath,
      applied: false,
      reason: "Diff did not contain any patch hunks.",
    };
  }

  for (const patch of patches) {
    const rawTarget =
      (patch.newFileName || patch.oldFileName || fallbackFilePath)
        .replace(/^[ab]\//, "")
        .trim() || fallbackFilePath;

    let absPath: string;
    try {
      absPath = resolveSafeRepoPath(repoDir, rawTarget);
    } catch (err) {
      return {
        issueId,
        filePath: rawTarget,
        applied: false,
        reason: err instanceof Error ? err.message : "Unsafe target path.",
      };
    }

    let original = "";
    try {
      const stat = await fs.lstat(absPath);
      if (stat.isSymbolicLink()) {
        return {
          issueId,
          filePath: rawTarget,
          applied: false,
          reason: "Refusing to patch symbolic link.",
        };
      }
      original = await fs.readFile(absPath, "utf8");
    } catch {
      // Allow creating a new file only if oldFileName was /dev/null
      if (patch.oldFileName !== "/dev/null") {
        return {
          issueId,
          filePath: rawTarget,
          applied: false,
          reason: `Target file not found: ${rawTarget}`,
        };
      }
    }

    const patched = applyPatch(original, patch, { fuzzFactor: 2 });
    if (patched === false) {
      return {
        issueId,
        filePath: rawTarget,
        applied: false,
        reason: `Patch hunk did not match ${rawTarget}.`,
      };
    }

    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, patched, "utf8");
  }

  return {
    issueId,
    filePath: fallbackFilePath,
    applied: true,
  };
}
