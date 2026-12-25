"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import {
  Box,
  Check,
  Compass,
  FileCode2,
  GitFork,
  Layers,
  Loader2,
  X,
} from "lucide-react";
import {
  DependencyGraph2D,
  type PipelineStageInfo,
} from "@/components/DependencyGraph2D";
import type {
  DependencyGraph,
  DependencyNode,
  Issue,
  IssueStatus,
  ScanRecord,
} from "@/types/repodoctor";

const LazyDependencyGraphCanvas = dynamic(
  () => import("@/components/DependencyGraphCanvas"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-96 items-center justify-center rounded-xl border border-slate-800 bg-[#040711] text-xs text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
        Loading 3D WebGL scene...
      </div>
    ),
  }
);

function detectWebGLSupport(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export function derivePipelineStages(
  scan: ScanRecord,
  isTesting: boolean
): PipelineStageInfo[] {
  const acceptedCount = (scan.issues || []).filter((i) => i.status === "accepted").length;
  const testStatus = scan.latestTestRun?.status;
  const hasPr = Boolean(scan.pullRequest);

  const cloneState: PipelineStageInfo["state"] =
    scan.status === "failed"
      ? "failed"
      : scan.status === "cloning" || scan.status === "queued"
      ? "active"
      : "done";

  const analyseState: PipelineStageInfo["state"] =
    scan.status === "detecting" ||
    scan.status === "static_analysis" ||
    scan.status === "ai_analysis"
      ? "active"
      : scan.status === "completed"
      ? "done"
      : scan.status === "failed"
      ? "failed"
      : "pending";

  const fixState: PipelineStageInfo["state"] =
    testStatus === "passed"
      ? "done"
      : acceptedCount > 0
      ? "active"
      : "pending";

  const testState: PipelineStageInfo["state"] = isTesting
    ? "active"
    : testStatus === "passed"
    ? "done"
    : testStatus === "failed" || testStatus === "error"
    ? "failed"
    : "pending";

  const pushState: PipelineStageInfo["state"] = hasPr ? "done" : "pending";

  return [
    { id: "clone", label: "Clone", state: cloneState },
    { id: "analyse", label: "Analyse", state: analyseState },
    { id: "fix", label: "Fix", state: fixState },
    { id: "test", label: "Test", state: testState },
    { id: "push", label: "Push", state: pushState },
  ];
}

export function FlowGraphPanel({
  scan,
  isTesting,
  onIssueDecision,
}: {
  scan: ScanRecord;
  isTesting: boolean;
  onIssueDecision: (issueId: string, status: IssueStatus) => void;
}) {
  const [selectedNode, setSelectedNode] = useState<DependencyNode | null>(null);
  const [renderMode, setRenderMode] = useState<"3d" | "2d">("3d");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [flyThrough, setFlyThrough] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const webgl = detectWebGLSupport();
    // Defer state updates to avoid synchronous effect setState
    const timer = setTimeout(() => {
      setReducedMotion(mq.matches);
      if (mq.matches || !webgl) {
        setRenderMode("2d");
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const isAnalysing =
    scan.status === "cloning" ||
    scan.status === "detecting" ||
    scan.status === "static_analysis" ||
    scan.status === "ai_analysis";

  const effectiveFlyThrough =
    !reducedMotion && renderMode === "3d" && (flyThrough || isAnalysing);

  const stages = useMemo(
    () => derivePipelineStages(scan, isTesting),
    [scan, isTesting]
  );

  const graph: DependencyGraph = useMemo(() => {
    if (scan.dependencyGraph && scan.dependencyGraph.nodes.length > 0) {
      return scan.dependencyGraph;
    }
    // Lightweight fallback graph while scan is still cloning/analyzing
    return {
      nodes: [
        {
          id: scan.repoFullName,
          label: scan.repoFullName,
          folder: "(root)",
          language: scan.detectedLanguages[0] || "Scanning",
          fileCount: 1,
          grouped: false,
          health: scan.status === "failed" ? "bug" : "healthy",
          issueCount: 0,
          maxSeverity: null,
        },
      ],
      links: [],
      groupedByFolder: false,
      totalFilesScanned: 0,
    };
  }, [scan]);

  const nodeIssues: Issue[] = useMemo(() => {
    if (!selectedNode) return [];
    const issues = scan.issues || [];
    if (selectedNode.grouped) {
      return issues.filter(
        (i) =>
          i.filePath.startsWith(`${selectedNode.folder}/`) ||
          (selectedNode.folder === "(root)" && !i.filePath.includes("/"))
      );
    }
    return issues.filter((i) => i.filePath === selectedNode.id);
  }, [selectedNode, scan.issues]);

  return (
    <div className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <GitFork className="h-4 w-4 text-cyan-400" />
            <h3 className="text-base font-bold text-white">
              3D Pipeline &amp; Dependency Flow
            </h3>
            {graph.groupedByFolder && (
              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-950/50 px-2 py-0.5 text-[10px] text-indigo-200">
                <Layers className="h-3 w-3" />
                Grouped by folder ({graph.totalFilesScanned} files)
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Green = healthy, orange = warning, red = critical/high bug. Click any node to inspect its issues.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {renderMode === "3d" && !reducedMotion && (
            <button
              type="button"
              onClick={() => setFlyThrough((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                effectiveFlyThrough
                  ? "border-cyan-500/60 bg-cyan-950/50 text-cyan-200"
                  : "border-slate-700 bg-slate-950/70 text-slate-300 hover:text-white"
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
              Fly-through {effectiveFlyThrough ? "On" : "Off"}
            </button>
          )}

          <div className="flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            <button
              type="button"
              onClick={() => setRenderMode("3d")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                renderMode === "3d"
                  ? "bg-slate-800 text-cyan-200"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Box className="h-3.5 w-3.5" />
              3D
            </button>
            <button
              type="button"
              onClick={() => setRenderMode("2d")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                renderMode === "2d"
                  ? "bg-slate-800 text-cyan-200"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              2D Fallback
            </button>
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className={selectedNode ? "xl:col-span-8" : "xl:col-span-12"}>
          {renderMode === "3d" ? (
            <LazyDependencyGraphCanvas
              graph={graph}
              stages={stages}
              selectedNodeId={selectedNode?.id ?? null}
              flyThrough={effectiveFlyThrough}
              onUserInteract={() => setFlyThrough(false)}
              onSelectNode={(node) => setSelectedNode(node)}
            />
          ) : (
            <DependencyGraph2D
              graph={graph}
              stages={stages}
              selectedNodeId={selectedNode?.id ?? null}
              onSelectNode={(node) => setSelectedNode(node)}
            />
          )}
        </div>

        {/* Node Inspector Side Panel */}
        {selectedNode && (
          <div className="flex flex-col rounded-xl border border-cyan-500/30 bg-slate-950/85 p-4 xl:col-span-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-mono text-cyan-300">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{selectedNode.id}</span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                  <span>{selectedNode.language}</span>
                  <span>•</span>
                  <span>
                    {selectedNode.fileCount} file{selectedNode.fileCount > 1 ? "s" : ""}
                  </span>
                  <span>•</span>
                  <span
                    className={
                      selectedNode.health === "bug"
                        ? "text-rose-400"
                        : selectedNode.health === "warning"
                        ? "text-amber-300"
                        : "text-emerald-400"
                    }
                  >
                    {selectedNode.health}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNode(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto max-h-72 pr-1">
              {nodeIssues.length === 0 ? (
                <p className="rounded-lg border border-emerald-500/25 bg-emerald-950/20 p-3 text-xs text-emerald-300">
                  Healthy node — no issues flagged here.
                </p>
              ) : (
                nodeIssues.map((issue) => (
                  <div
                    key={issue.id}
                    className="rounded-lg border border-slate-800 bg-slate-900/75 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase text-rose-300">
                        {issue.severity} • L{issue.lineNumber}
                      </span>
                      <span className="text-[10px] capitalize text-slate-400">
                        {issue.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs font-medium text-white">
                      {issue.title}
                    </p>
                    <div className="mt-2 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onIssueDecision(
                            issue.id,
                            issue.status === "accepted" ? "pending" : "accepted"
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                          issue.status === "accepted"
                            ? "border-emerald-500 bg-emerald-500/20 text-emerald-200"
                            : "border-slate-700 text-slate-300 hover:border-emerald-500/60"
                        }`}
                      >
                        <Check className="h-3 w-3" />
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onIssueDecision(
                            issue.id,
                            issue.status === "rejected" ? "pending" : "rejected"
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                          issue.status === "rejected"
                            ? "border-rose-500 bg-rose-500/20 text-rose-200"
                            : "border-slate-700 text-slate-300 hover:border-rose-500/60"
                        }`}
                      >
                        <X className="h-3 w-3" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
