"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Loader2,
  Play,
  RotateCcw,
  Terminal,
  XCircle,
} from "lucide-react";
import type {
  Issue,
  IssueStatus,
  PullRequestRecord,
  ScanRecord,
  TestRunRecord,
} from "@/types/repodoctor";

export function TestSandboxPanel({
  scan,
  acceptedIssues,
  isTesting,
  setIsTesting,
  onTestRunComplete,
  onPullRequestCreated,
  onIssueDecision,
}: {
  scan: ScanRecord;
  acceptedIssues: Issue[];
  isTesting: boolean;
  setIsTesting: (v: boolean) => void;
  onTestRunComplete: (testRun: TestRunRecord) => void;
  onPullRequestCreated: (pr: PullRequestRecord) => void;
  onIssueDecision: (issueId: string, status: IssueStatus) => Promise<void>;
}) {
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [testError, setTestError] = useState<string | null>(null);
  const [creatingPr, setCreatingPr] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);

  const latestTest = scan.latestTestRun ?? null;
  const pullRequest = scan.pullRequest ?? null;

  const runTests = async (simulateFailure = false) => {
    setIsTesting(true);
    setTestError(null);
    setLiveLogs(["[ui] Connecting to sandbox test stream..."]);

    try {
      const res = await fetch(`/api/scans/${scan.id}/tests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ simulateFailure }),
      });

      if (!res.ok || !res.body) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `Test stream failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const eventMatch = frame.match(/^event:\s*(.+)$/m);
          const dataMatch = frame.match(/^data:\s*(.+)$/m);
          if (!dataMatch) continue;
          const eventType = eventMatch ? eventMatch[1].trim() : "message";
          const payload = JSON.parse(dataMatch[1]) as {
            line?: string;
            testRun?: TestRunRecord;
            error?: string;
          };

          if (eventType === "log" && payload.line) {
            setLiveLogs((prev) => [...prev, payload.line!]);
          } else if (eventType === "done" && payload.testRun) {
            onTestRunComplete(payload.testRun);
          } else if (eventType === "error") {
            setTestError(payload.error || "Sandbox test execution error.");
          }
        }
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Failed to execute sandbox tests.");
    } finally {
      setIsTesting(false);
    }
  };

  const handleRejectFailingFixAndRerun = async (relatedFile?: string) => {
    const match = acceptedIssues.find((i) =>
      relatedFile ? i.filePath === relatedFile : true
    );
    if (match) {
      await onIssueDecision(match.id, "rejected");
    }
    await runTests(false);
  };

  const handleCreatePr = async () => {
    setCreatingPr(true);
    setPrError(null);
    try {
      const res = await fetch(`/api/scans/${scan.id}/pr`, {
        method: "POST",
      });
      const json = (await res.json()) as {
        pullRequest?: PullRequestRecord;
        error?: string;
      };
      if (!res.ok || !json.pullRequest) {
        throw new Error(json.error || "Failed to create Pull Request.");
      }
      onPullRequestCreated(json.pullRequest);
    } catch (err) {
      setPrError(err instanceof Error ? err.message : "Pull Request creation failed.");
    } finally {
      setCreatingPr(false);
    }
  };

  const displayedLogs =
    liveLogs.length > 0
      ? liveLogs.join("\n")
      : latestTest?.logs || "Accept one or more fixes and run sandbox tests to verify.";

  const canCreatePr =
    latestTest?.status === "passed" && acceptedIssues.length > 0 && !isTesting;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Phase 3: Testing Sandbox */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-5 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-cyan-400" />
              <h3 className="text-base font-bold text-white">
                Testing Sandbox ({acceptedIssues.length} accepted fix
                {acceptedIssues.length === 1 ? "" : "es"})
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Applies accepted diffs inside an isolated container, runs tests (or generates tests via Claude), and streams live logs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {scan.isDemo && (
              <button
                type="button"
                disabled={isTesting || acceptedIssues.length === 0}
                onClick={() => void runTests(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/35 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-950/60 disabled:opacity-50"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Simulate Fail
              </button>
            )}

            <button
              type="button"
              disabled={isTesting || acceptedIssues.length === 0}
              onClick={() => void runTests(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isTesting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Running Tests...
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  {latestTest ? "Re-run Sandbox Tests" : "Apply Fixes & Run Tests"}
                </>
              )}
            </button>
          </div>
        </div>

        {testError && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
            {testError}
          </div>
        )}

        {/* Per-test pass/fail results */}
        {latestTest && (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold ${
                    latestTest.status === "passed"
                      ? "bg-emerald-950 text-emerald-300 border border-emerald-500/40"
                      : "bg-rose-950 text-rose-300 border border-rose-500/40"
                  }`}
                >
                  {latestTest.status === "passed" ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5" />
                  )}
                  Tests {latestTest.status}
                </span>
                {latestTest.generatedTests && (
                  <span className="rounded bg-indigo-950/70 px-2 py-0.5 text-[11px] text-indigo-200">
                    Claude-generated suite
                  </span>
                )}
              </div>
              <code className="font-mono text-[11px] text-slate-400">
                {latestTest.command}
              </code>
            </div>

            <div className="space-y-1.5">
              {latestTest.results.map((tc, idx) => (
                <div
                  key={`${tc.name}-${idx}`}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    tc.status === "passed"
                      ? "border-emerald-500/25 bg-emerald-950/15 text-emerald-200"
                      : "border-rose-500/35 bg-rose-950/25 text-rose-200"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {tc.status === "passed" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-rose-400" />
                    )}
                    <span className="font-medium">{tc.name}</span>
                  </div>
                  {tc.status === "failed" && (
                    <button
                      type="button"
                      onClick={() => void handleRejectFailingFixAndRerun(tc.relatedFile)}
                      className="inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-950/60 px-2 py-0.5 text-[11px] text-rose-100 hover:bg-rose-900/70"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reject Fix &amp; Re-run
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Live SSE Log Output */}
        <pre className="mt-4 max-h-52 overflow-y-auto rounded-xl border border-slate-800 bg-[#040711] p-3 font-mono text-[11px] leading-5 text-slate-300 whitespace-pre-wrap">
          {displayedLogs}
        </pre>
      </div>

      {/* Phase 4: Pull Request Creation */}
      <div className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-slate-900/45 p-5 lg:col-span-5">
        <div>
          <div className="flex items-center gap-2">
            <GitPullRequest className="h-4 w-4 text-cyan-400" />
            <h3 className="text-base font-bold text-white">Create Pull Request</h3>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Creates a dedicated branch (<code className="font-mono text-slate-300">ai-fixes-&lt;date&gt;</code>),
            commits verified fixes, and opens a PR against{" "}
            <code className="font-mono text-slate-300">{scan.defaultBranch}</code>. Never pushes directly to{" "}
            <code className="font-mono text-slate-300">main</code>.
          </p>

          {!canCreatePr && !pullRequest && (
            <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
              PR creation unlocks once at least one accepted fix passes sandbox tests.
            </div>
          )}

          {prError && (
            <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-950/35 p-3 text-xs text-rose-200">
              {prError}
            </div>
          )}

          {pullRequest && (
            <div className="mt-4 space-y-2 rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-4 text-xs">
              <div className="flex items-center justify-between text-emerald-300 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" />
                  Pull Request Opened
                </span>
                {pullRequest.prNumber && <span>#{pullRequest.prNumber}</span>}
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
                <GitBranch className="h-3.5 w-3.5 text-cyan-400" />
                <span>{pullRequest.branchName}</span>
              </div>
              <p className="text-slate-300">{pullRequest.summary}</p>
              <a
                href={pullRequest.prUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25"
              >
                Open PR on GitHub
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={!canCreatePr || creatingPr}
          onClick={() => void handleCreatePr()}
          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_0_20px_-5px_rgba(34,211,238,0.6)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {creatingPr ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Opening Pull Request...
            </>
          ) : (
            <>
              <GitPullRequest className="h-4 w-4" />
              Open Fix Pull Request
            </>
          )}
        </button>
      </div>
    </div>
  );
}
