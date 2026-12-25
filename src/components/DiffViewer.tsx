"use client";

interface DiffViewerProps {
  diff: string;
  filePath: string;
}

export function DiffViewer({ diff, filePath }: DiffViewerProps) {
  if (!diff || !diff.trim()) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
        No automated diff provided for this finding (static tool alert for{" "}
        <code className="font-mono text-slate-300">{filePath}</code>).
      </div>
    );
  }

  const lines = diff.replace(/\\n/g, "\n").split("\n");

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800/90 bg-[#05080f]">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-3 py-1.5 text-[11px] font-mono text-slate-400">
        <span className="truncate">{filePath}</span>
        <span className="text-slate-500">unified diff</span>
      </div>
      <div className="max-h-72 overflow-x-auto overflow-y-auto py-1.5 font-mono text-xs leading-5">
        {lines.map((line, idx) => {
          let rowClass = "text-slate-300";
          let prefixBg = "text-slate-600";

          if (line.startsWith("+++") || line.startsWith("---")) {
            rowClass = "bg-slate-900/60 text-slate-400 font-semibold";
          } else if (line.startsWith("@@")) {
            rowClass = "bg-cyan-950/40 text-cyan-300";
            prefixBg = "text-cyan-500";
          } else if (line.startsWith("+")) {
            rowClass = "bg-emerald-950/45 text-emerald-200";
            prefixBg = "text-emerald-500";
          } else if (line.startsWith("-")) {
            rowClass = "bg-rose-950/45 text-rose-200";
            prefixBg = "text-rose-500";
          }

          return (
            <div key={idx} className={`flex whitespace-pre px-3 ${rowClass}`}>
              <span className={`w-8 shrink-0 select-none text-right pr-3 ${prefixBg}`}>
                {idx + 1}
              </span>
              <span className="flex-1">{line || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
