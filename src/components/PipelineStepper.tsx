"use client";

import { CheckCircle2, CircleDashed, Loader2, XCircle } from "lucide-react";
import type { ScanStatus } from "@/types/repodoctor";

const STAGES: Array<{ key: ScanStatus; label: string; subtitle: string }> = [
  { key: "cloning", label: "Clone", subtitle: "Isolated shallow clone" },
  { key: "detecting", label: "Detect", subtitle: "Language & framework" },
  { key: "static_analysis", label: "Static", subtitle: "ESLint / Bandit / Semgrep" },
  { key: "ai_analysis", label: "Claude AI", subtitle: "Deep audit & diffs" },
  { key: "completed", label: "Ready", subtitle: "Review fixes" },
];

const ORDER: Record<ScanStatus, number> = {
  queued: -1,
  cloning: 0,
  detecting: 1,
  static_analysis: 2,
  ai_analysis: 3,
  completed: 4,
  failed: 99,
};

export function PipelineStepper({ status }: { status: ScanStatus }) {
  const currentIdx = ORDER[status];
  const isFailed = status === "failed";

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {STAGES.map((stage, idx) => {
        let state: "done" | "active" | "pending" | "failed" = "pending";
        if (isFailed) {
          state = idx === 0 ? "failed" : "pending";
        } else if (status === "completed" || currentIdx > idx) {
          state = "done";
        } else if (currentIdx === idx) {
          state = "active";
        }

        return (
          <div
            key={stage.key}
            className={`rounded-xl border px-3 py-2.5 transition-colors ${
              state === "done"
                ? "border-emerald-500/40 bg-emerald-950/20"
                : state === "active"
                ? "border-cyan-400/60 bg-cyan-950/30 shadow-[0_0_20px_-6px_rgba(34,211,238,0.45)]"
                : state === "failed"
                ? "border-rose-500/40 bg-rose-950/25"
                : "border-slate-800/80 bg-slate-900/40"
            }`}
          >
            <div className="flex items-center gap-2">
              {state === "done" && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              {state === "active" && <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />}
              {state === "failed" && <XCircle className="h-4 w-4 text-rose-400" />}
              {state === "pending" && <CircleDashed className="h-4 w-4 text-slate-500" />}
              <span className="text-xs font-semibold tracking-wide text-slate-100">
                {stage.label}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{stage.subtitle}</p>
          </div>
        );
      })}
    </div>
  );
}
