"use client";

import { useMemo } from "react";
import type {
  DependencyGraph,
  DependencyNode,
  NodeHealth,
} from "@/types/repodoctor";

export type PipelineStageState = "pending" | "active" | "done" | "failed";

export interface PipelineStageInfo {
  id: "clone" | "analyse" | "fix" | "test" | "push";
  label: string;
  state: PipelineStageState;
}

const HEALTH_FILL: Record<NodeHealth, string> = {
  healthy: "#10b981",
  warning: "#f59e0b",
  bug: "#f43f5e",
};

const STAGE_CLASS: Record<PipelineStageState, string> = {
  pending: "border-slate-700 bg-slate-900/70 text-slate-400",
  active: "border-cyan-400 bg-cyan-950/60 text-cyan-200 shadow-[0_0_16px_rgba(34,211,238,0.45)]",
  done: "border-emerald-400/70 bg-emerald-950/50 text-emerald-200",
  failed: "border-rose-500 bg-rose-950/60 text-rose-200",
};

export function DependencyGraph2D({
  graph,
  stages,
  selectedNodeId,
  onSelectNode,
}: {
  graph: DependencyGraph;
  stages: PipelineStageInfo[];
  selectedNodeId: string | null;
  onSelectNode: (node: DependencyNode) => void;
}) {
  const layout = useMemo(() => {
    const count = graph.nodes.length || 1;
    const width = 760;
    const height = 360;
    const cx = width / 2;
    const cy = height / 2;
    const rx = Math.min(290, 120 + count * 11);
    const ry = Math.min(140, 80 + count * 5);

    const pos = new Map<string, { x: number; y: number }>();
    graph.nodes.forEach((node, idx) => {
      const angle = (idx / count) * Math.PI * 2 - Math.PI / 2;
      const ring = idx % 2 === 0 ? 1 : 0.62;
      pos.set(node.id, {
        x: cx + Math.cos(angle) * rx * ring,
        y: cy + Math.sin(angle) * ry * ring,
      });
    });
    return { width, height, pos };
  }, [graph.nodes]);

  return (
    <div className="space-y-3">
      {/* 2D Pipeline Strip */}
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-800/80 bg-[#040711] px-3 py-2.5">
        {stages.map((st, idx) => (
          <div key={st.id} className="flex items-center gap-2">
            <div
              className={`rounded-lg border px-3 py-1 text-[11px] font-semibold tracking-wide ${STAGE_CLASS[st.state]}`}
            >
              {st.label}
            </div>
            {idx < stages.length - 1 && (
              <span className="text-xs text-cyan-500/60">→</span>
            )}
          </div>
        ))}
      </div>

      {/* 2D SVG Dependency Graph */}
      <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#040711]">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="h-80 w-full select-none"
          role="img"
          aria-label="2D dependency graph"
        >
          <defs>
            <marker
              id="rd-arrow"
              markerWidth="6"
              markerHeight="6"
              refX="14"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L6,3 z" fill="rgba(56,189,248,0.55)" />
            </marker>
          </defs>

          {graph.links.map((link, idx) => {
            const a = layout.pos.get(link.source);
            const b = layout.pos.get(link.target);
            if (!a || !b) return null;
            return (
              <line
                key={`${link.source}-${link.target}-${idx}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(56, 189, 248, 0.35)"
                strokeWidth={Math.min(3, 1 + link.weight * 0.4)}
                markerEnd="url(#rd-arrow)"
              />
            );
          })}

          {graph.nodes.map((node) => {
            const p = layout.pos.get(node.id);
            if (!p) return null;
            const isSelected = selectedNodeId === node.id;
            const fill = HEALTH_FILL[node.health];
            return (
              <g
                key={node.id}
                transform={`translate(${p.x}, ${p.y})`}
                onClick={() => onSelectNode(node)}
                className="cursor-pointer"
              >
                {isSelected && (
                  <circle r={17} fill="none" stroke="#22d3ee" strokeWidth={2} />
                )}
                <circle
                  r={node.grouped ? 12 : 9}
                  fill={fill}
                  fillOpacity={0.9}
                  stroke="#0f172a"
                  strokeWidth={2}
                />
                <text
                  y={21}
                  textAnchor="middle"
                  fill="#cbd5e1"
                  fontSize="10"
                  fontFamily="monospace"
                >
                  {node.label.slice(0, 22)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
