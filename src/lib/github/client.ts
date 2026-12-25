import "server-only";
import type { RepoItem } from "@/types/repodoctor";

const GITHUB_API_BASE = "https://api.github.com";

interface GitHubApiRepo {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  html_url: string;
  description: string | null;
  language: string | null;
  private: boolean;
  default_branch: string;
  size: number;
  stargazers_count: number;
  updated_at: string;
}

function mapGitHubRepo(r: GitHubApiRepo): RepoItem {
  return {
    id: r.id,
    fullName: r.full_name,
    name: r.name,
    owner: r.owner.login,
    htmlUrl: r.html_url,
    description: r.description,
    language: r.language,
    private: r.private,
    defaultBranch: r.default_branch || "main",
    sizeKb: r.size || 0,
    stars: r.stargazers_count || 0,
    updatedAt: r.updated_at,
  };
}

export async function fetchAuthenticatedUserRepos(token: string): Promise<RepoItem[]> {
  const res = await fetch(
    `${GITHUB_API_BASE}/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "RepoDoctor",
      },
      cache: "no-store",
    }
  );

  if (!res.ok) {
    throw new Error(`GitHub API error (${res.status}) while listing repositories.`);
  }

  const data = (await res.json()) as GitHubApiRepo[];
  return data.map(mapGitHubRepo);
}

export async function fetchGitHubRepoMetadata(
  owner: string,
  repo: string,
  token?: string | null
): Promise<RepoItem> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "RepoDoctor",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers, cache: "no-store" }
  );

  if (res.status === 404) {
    throw new Error(`Repository ${owner}/${repo} was not found or is private.`);
  }
  if (!res.ok) {
    throw new Error(`GitHub API error (${res.status}) while fetching repository metadata.`);
  }

  const data = (await res.json()) as GitHubApiRepo;
  return mapGitHubRepo(data);
}
