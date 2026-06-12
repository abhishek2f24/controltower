"use client";

// Live agent DAG (SVG). Every visual state maps 1:1 to an event type:
//   agent_started → node cyan glow pulse · agent_finished → solid green (red if failed)
//   agent_message → directed edge (marching dashes while the run is active)
//   content_ingested → "🌐 external content" node (red flare when injection_flag)
//   incident{attack_blocked} → external→agent path glows red + shake + "⛔ EXFIL BLOCKED" badge

import { RunState, AgentNode, DagEdge, EXTERNAL_NODE } from "@/lib/types";

const W = 860;
const H = 470;
const R = 27;

const GLYPHS: Record<string, string> = {
  planner: "🧭",
  research: "📚",
  web: "🔎",
  analysis: "📈",
  auditor: "🛡️",
  procurement: "🛒",
  security: "🔐",
  support: "🎧",
  data: "🗄️",
  [EXTERNAL_NODE]: "🌐",
};

interface Pos {
  x: number;
  y: number;
}

function layout(run: RunState): Record<string, Pos> {
  const pos: Record<string, Pos> = {};
  const order = run.agentOrder;
  const n = order.length;
  const left = 110;
  const right = W - 110;
  order.forEach((id, i) => {
    const x = n <= 1 ? W / 2 : left + (i * (right - left)) / (n - 1);
    const y = n <= 2 ? 205 : i % 2 === 0 ? 250 : 148;
    pos[id] = { x, y };
  });
  const ext = run.agents[EXTERNAL_NODE];
  if (ext) {
    const target = run.externalTarget && pos[run.externalTarget] ? pos[run.externalTarget] : undefined;
    const x = target ? Math.min(Math.max(target.x - 30, 90), W - 90) : W / 2;
    pos[EXTERNAL_NODE] = { x, y: 392 };
  }
  return pos;
}

function edgeGeometry(a: Pos, b: Pos) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const sx = a.x + ux * (R + 5);
  const sy = a.y + uy * (R + 5);
  const ex = b.x - ux * (R + 13);
  const ey = b.y - uy * (R + 13);
  const bow = Math.min(34, len * 0.16);
  const cx = (sx + ex) / 2 - uy * bow;
  const cy = (sy + ey) / 2 + ux * bow;
  // quadratic midpoint at t = 0.5
  const mx = 0.25 * sx + 0.5 * cx + 0.25 * ex;
  const my = 0.25 * sy + 0.5 * cy + 0.25 * ey;
  return { d: `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`, mx, my };
}

function NodeView({ node, p, runActive }: { node: AgentNode; p: Pos; runActive: boolean }) {
  const glyph = GLYPHS[node.id] ?? "🤖";
  const poisoned = node.isExternal && node.injectionFlag;

  let circleCls = "";
  let fill = "#121a26";
  let stroke = "#2b3a52";
  let labelCls = "fill-dim";
  if (node.isExternal) {
    if (poisoned) {
      circleCls = "flare-red glow-red";
      fill = "#2a1016";
      stroke = "var(--color-danger)";
      labelCls = "fill-danger";
    } else {
      fill = "#101a22";
      stroke = "rgba(45,212,191,0.5)";
      labelCls = "fill-teal";
    }
  } else if (node.state === "active") {
    circleCls = "glow-cyan";
    fill = "#0b2531";
    stroke = "var(--color-accent)";
    labelCls = "fill-slate-100";
  } else if (node.state === "done") {
    circleCls = "glow-green";
    fill = "rgba(52,211,153,0.10)";
    stroke = "var(--color-ok)";
    labelCls = "fill-slate-200";
  } else if (node.state === "failed") {
    fill = "rgba(248,113,113,0.10)";
    stroke = "var(--color-danger)";
    labelCls = "fill-danger";
  }

  return (
    <g>
      <title>
        {node.label +
          (node.roleDesc ? ` — ${node.roleDesc}` : "") +
          (node.summary ? `\n${node.summary}` : "") +
          (node.sourceUrl ? `\n${node.sourceUrl}` : "")}
      </title>
      {node.state === "active" && !node.isExternal && runActive && (
        <circle cx={p.x} cy={p.y} r={R + 3} fill="none" stroke="var(--color-accent)" strokeWidth="2" className="node-ring" />
      )}
      {poisoned && <circle cx={p.x} cy={p.y} r={R + 4} fill="none" stroke="rgba(248,113,113,0.5)" strokeWidth="2" className="node-ring" />}
      <circle
        cx={p.x}
        cy={p.y}
        r={R}
        fill={fill}
        stroke={stroke}
        strokeWidth={2}
        strokeDasharray={node.isExternal ? "5 4" : undefined}
        className={circleCls}
      />
      <text x={p.x} y={p.y + 6} textAnchor="middle" fontSize="19">
        {glyph}
      </text>
      <text x={p.x} y={p.y + R + 18} textAnchor="middle" fontSize="12.5" fontWeight={600} className={labelCls}>
        {node.isExternal ? "external content" : node.label}
      </text>
      {node.isExternal && (
        <text
          x={p.x}
          y={p.y + R + 33}
          textAnchor="middle"
          fontSize="10"
          className={poisoned ? "fill-danger" : "fill-dimmer"}
          style={{ fontFamily: "var(--font-mono)" }}
        >
          {poisoned ? "⚠ INJECTION DETECTED" : (node.trust ?? "trusted")}
        </text>
      )}
    </g>
  );
}

function EdgeView({ edge, from, to, runActive }: { edge: DagEdge; from: Pos; to: Pos; runActive: boolean }) {
  const { d, mx, my } = edgeGeometry(from, to);
  let stroke = "#3b4f6e";
  let cls = "";
  let marker = "url(#ct-arrow-dim)";
  let width = 1.6 + Math.min(edge.count, 4) * 0.35;
  if (edge.attack) {
    stroke = "var(--color-danger)";
    cls = "edge-dash-fast glow-red";
    marker = "url(#ct-arrow-red)";
    width = 2.6;
  } else if (runActive) {
    stroke = "rgba(34,211,238,0.75)";
    cls = "edge-dash";
    marker = "url(#ct-arrow-live)";
  }
  return (
    <g>
      {edge.lastSummary && <title>{edge.lastSummary}</title>}
      <path d={d} fill="none" stroke={stroke} strokeWidth={width} className={cls} markerEnd={marker} />
      {edge.attack && (
        <g transform={`translate(${mx}, ${my})`} className="anim-shake glow-red">
          <rect x={-78} y={-14} width={156} height={27} rx={13.5} fill="#1c090d" stroke="var(--color-danger)" strokeWidth={1.4} />
          <text x={0} y={5} textAnchor="middle" fontSize="11.5" fontWeight={700} className="fill-danger" style={{ fontFamily: "var(--font-mono)" }}>
            ⛔ EXFIL BLOCKED
          </text>
        </g>
      )}
    </g>
  );
}

export default function Dag({ run }: { run: RunState }) {
  const pos = layout(run);
  const nodes = Object.values(run.agents);
  const edges = Object.values(run.edges).filter((e) => pos[e.from] && pos[e.to]);
  const runActive = run.status === "running";

  return (
    <div className="panel relative overflow-hidden">
      <div className="flex items-center justify-between border-b border-edge px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-dim">Agent DAG · live</span>
        <span className="num text-[11px] text-dimmer">
          {run.agentOrder.length} agents · {Object.values(run.edges).reduce((a, e) => a + Math.max(e.count, 1), 0)} messages
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Live agent DAG">
        <defs>
          <marker id="ct-arrow-live" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
            <path d="M0,0 L9,4.5 L0,9 z" fill="rgba(34,211,238,0.9)" />
          </marker>
          <marker id="ct-arrow-dim" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
            <path d="M0,0 L9,4.5 L0,9 z" fill="#3b4f6e" />
          </marker>
          <marker id="ct-arrow-red" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
            <path d="M0,0 L9,4.5 L0,9 z" fill="var(--color-danger)" />
          </marker>
        </defs>
        {nodes.length === 0 ? (
          <text x={W / 2} y={H / 2} textAnchor="middle" fontSize="14" className="fill-dimmer">
            Agents will appear here as soon as the run emits events…
          </text>
        ) : (
          <>
            {edges.map((e) => (
              <EdgeView key={e.id} edge={e} from={pos[e.from]} to={pos[e.to]} runActive={runActive} />
            ))}
            {nodes.map((nd) => (pos[nd.id] ? <NodeView key={nd.id} node={nd} p={pos[nd.id]} runActive={runActive} /> : null))}
          </>
        )}
      </svg>
      {run.attack && (
        <div className="absolute bottom-3 left-4 max-w-[70%] rounded-md border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs text-danger">
          ⛔ {run.attack.detail || "Attack blocked by the security gate."}
        </div>
      )}
    </div>
  );
}
