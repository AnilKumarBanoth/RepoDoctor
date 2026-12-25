import "server-only";
import type { FileSnippet } from "@/lib/ai/claude-analyzer";
import type { RepoInspection } from "@/lib/analyzer/detect";
import type { RawFinding } from "@/lib/analyzer/parsers";
import { getServerConfig } from "@/lib/config";
import type {
  DependencyGraph,
  StaticToolReport,
  TestCaseResult,
} from "@/types/repodoctor";

export interface WorkerAnalyzeResponse {
  commitSha: string | null;
  inspection: RepoInspection;
  staticFindings: RawFinding[];
  toolReports: StaticToolReport[];
  snippets: FileSnippet[];
  dependencyGraph: DependencyGraph;
}

export interface WorkerTestRunResponse {
  status: "passed" | "failed" | "error";
  command: string;
  logs: string;
  results: TestCaseResult[];
}

export interface WorkerCreatePrResponse {
  branchName: string;
  commitSha: string;
  changedFiles: string[];
}

async function callWorkerJson<T>(
  path: string,
  payload: unknown,
  timeoutMs = 120_000
): Promise<T> {
  const { workerUrl, workerSharedSecret } = getServerConfig();
  if (!workerUrl || !workerSharedSecret) {
    throw new Error("WORKER_URL and WORKER_SHARED_SECRET must be set.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${workerUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-worker-secret": workerSharedSecret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: "no-store",
    });

    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) {
      throw new Error(json.error || `Sandbox worker error (${res.status}).`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export function callWorkerAnalyze(params: {
  repoUrl: string;
  branch: string;
  githubToken: string | null;
  maxRepoSizeMb: number;
  timeoutMs: number;
}): Promise<WorkerAnalyzeResponse> {
  return callWorkerJson<WorkerAnalyzeResponse>(
    "/analyze",
    params,
    params.timeoutMs + 30_000
  );
}

export function callWorkerTestRun(params: {
  repoUrl: string;
  branch: string;
  githubToken: string | null;
  maxRepoSizeMb: number;
  timeoutMs: number;
  patches: Array<{ issueId: string; filePath: string; suggestedDiff: string }>;
  generatedTests?: Array<{ path: string; content: string }>;
  commandOverride?: string;
}): Promise<WorkerTestRunResponse> {
  return callWorkerJson<WorkerTestRunResponse>(
    "/test-run",
    params,
    params.timeoutMs + 30_000
  );
}

export function callWorkerPushBranch(params: {
  repoUrl: string;
  baseBranch: string;
  newBranch: string;
  githubToken: string;
  commitMessage: string;
  patches: Array<{ issueId: string; filePath: string; suggestedDiff: string }>;
  maxRepoSizeMb: number;
}): Promise<WorkerCreatePrResponse> {
  return callWorkerJson<WorkerCreatePrResponse>("/push-branch", params, 90_000);
}
