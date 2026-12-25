import "server-only";
import path from "node:path";
import { analyzeRepoWithClaude } from "@/lib/ai/claude-analyzer";
import { buildDependencyGraphFromRepo } from "@/lib/analyzer/dependency-graph";
import { inspectRepository } from "@/lib/analyzer/detect";
import { runStaticAnalysisTools, type RawFinding } from "@/lib/analyzer/static-tools";
import { getServerConfig } from "@/lib/config";
import {
  insertScanIssues,
  saveDependencyGraph,
  updateScanRecord,
} from "@/lib/db/store";
import {
  cleanupTempWorkspace,
  cloneRepositorySecurely,
  createTempWorkspace,
} from "@/lib/sandbox/docker-runner";
import type { Severity } from "@/types/repodoctor";

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

function deduplicateFindings(findings: RawFinding[]): RawFinding[] {
  const seen = new Set<string>();
  const result: RawFinding[] = [];
  for (const item of findings) {
    const key = `${item.filePath}:${item.lineNumber}:${item.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export async function runScanPipeline(params: {
  scanId: string;
  repoFullName: string;
  repoUrl: string;
  defaultBranch: string;
  githubToken: string | null;
}): Promise<void> {
  const startTime = Date.now();
  const cfg = getServerConfig();
  let workspaceDir: string | null = null;

  try {
    workspaceDir = await createTempWorkspace("repodoctor-scan-");
    const repoDir = path.join(workspaceDir, "repo");

    // Stage 1: Clone into isolated temp workspace
    await updateScanRecord(params.scanId, { status: "cloning" });
    const { commitSha } = await cloneRepositorySecurely({
      repoUrl: params.repoUrl,
      branch: params.defaultBranch,
      token: params.githubToken,
      workspaceDir,
      maxRepoSizeMb: cfg.maxRepoSizeMb,
      timeoutMs: cfg.sandboxTimeoutMs,
    });

    // Stage 2: Language & framework detection
    await updateScanRecord(params.scanId, { status: "detecting", commitSha });
    const inspection = await inspectRepository(repoDir);
    await updateScanRecord(params.scanId, {
      detectedLanguages: inspection.languages,
      detectedFrameworks: inspection.frameworks,
    });

    // Stage 3: Static analysis inside Docker container (--network=none)
    await updateScanRecord(params.scanId, { status: "static_analysis" });
    const staticResult = await runStaticAnalysisTools({
      repoDir,
      inspection,
      sandboxMode: cfg.sandboxMode,
      sandboxImage: cfg.sandboxImage,
      timeoutMs: cfg.sandboxTimeoutMs,
    });
    await updateScanRecord(params.scanId, { toolReports: staticResult.reports });

    // Stage 4: Claude AI review
    await updateScanRecord(params.scanId, { status: "ai_analysis" });
    const aiResult = await analyzeRepoWithClaude({
      repoFullName: params.repoFullName,
      repoDir,
      inspection,
      staticFindings: staticResult.findings,
    });

    const combined = deduplicateFindings([
      ...aiResult.findings,
      ...staticResult.findings,
    ]);

    const savedIssues = await insertScanIssues(
      params.scanId,
      combined.map((f) => ({ ...f, status: "pending" }))
    );

    // Stage 5: Build & persist dependency graph (nodes + import edges + health colors)
    const graph = await buildDependencyGraphFromRepo(
      repoDir,
      inspection.files,
      savedIssues
    );
    await saveDependencyGraph(params.scanId, graph);

    await updateScanRecord(params.scanId, {
      status: "completed",
      summary: aiResult.summary,
      durationMs: Date.now() - startTime,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed unexpectedly.";
    await updateScanRecord(params.scanId, {
      status: "failed",
      errorMessage: message,
      durationMs: Date.now() - startTime,
    }).catch(() => {});
  } finally {
    if (workspaceDir) {
      await cleanupTempWorkspace(workspaceDir).catch((err) => {
        console.error("[RepoDoctor] Failed to clean up workspace:", err);
      });
    }
  }
}
