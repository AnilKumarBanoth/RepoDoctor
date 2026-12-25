const GITHUB_OWNER_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const GITHUB_REPO_REGEX = /^[a-zA-Z0-9._-]{1,100}$/;

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
  canonicalUrl: string;
}

/**
 * Validates and normalizes a GitHub repository URL.
 * Rejects non-HTTPS schemes, non-github.com hosts, embedded credentials,
 * query params, fragments, traversal segments, and shell metacharacters.
 */
export function validateGitHubRepoUrl(rawInput: string): ParsedGitHubRepo {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Repository URL is required.");
  }

  // Allow shorthand owner/repo? Only accept explicit https://github.com/owner/repo for strict URL safety,
  // or safely reject ssh/git/file schemes explicitly.
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL. Enter a full HTTPS GitHub repository URL (e.g. https://github.com/owner/repo).");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS GitHub URLs are permitted.");
  }

  if (parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error("Only github.com repositories are supported.");
  }

  if (parsed.port || parsed.username || parsed.password) {
    throw new Error("Repository URL must not contain ports or embedded credentials.");
  }

  if (parsed.search || parsed.hash) {
    throw new Error("Repository URL must not contain query parameters or fragments.");
  }

  const segments = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (segments.length !== 2) {
    throw new Error("URL must point directly to a repository: https://github.com/<owner>/<repo>");
  }

  const owner = segments[0];
  let repo = segments[1];
  if (repo.endsWith(".git")) {
    repo = repo.slice(0, -4);
  }

  if (!GITHUB_OWNER_REGEX.test(owner)) {
    throw new Error("Invalid GitHub owner name.");
  }

  if (!GITHUB_REPO_REGEX.test(repo) || repo === "." || repo === ".." || repo.includes("..")) {
    throw new Error("Invalid GitHub repository name.");
  }

  const fullName = `${owner}/${repo}`;
  return {
    owner,
    repo,
    fullName,
    canonicalUrl: `https://github.com/${fullName}`,
  };
}

export function validateRepoSizeKb(sizeKb: number, maxRepoSizeMb: number): void {
  const maxKb = maxRepoSizeMb * 1024;
  if (sizeKb > maxKb) {
    const sizeMb = (sizeKb / 1024).toFixed(1);
    throw new Error(
      `Repository size (${sizeMb} MB) exceeds the ${maxRepoSizeMb} MB safety limit.`
    );
  }
}

export function sanitizeBranchName(branch: string): string {
  const trimmed = branch.trim();
  if (!/^[a-zA-Z0-9._/-]{1,120}$/.test(trimmed) || trimmed.includes("..") || trimmed.startsWith("-")) {
    throw new Error("Invalid branch name.");
  }
  return trimmed;
}
