// Top view of the array: each panel coloured by its string and numbered in wiring order (string · position).
import type { StringPlan } from "@/lib/engineering/stringplan";

export function StringPlanView({ plan, className = "" }: { plan: StringPlan; className?: string }) {
  if (!plan.panels.length) return null;
  const pad = 1.2, W = plan.w + pad * 2, H = plan.h + pad * 2;
  // label size from the typical panel width
  const sizes = plan.panels.map((p) => {
    const xs = p.outline.map((q) => q[0]), ys = p.outline.map((q) => q[1]);
    return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  }).sort((a, b) => a - b);
  const fs = Math.max(0.16, Math.min(0.42, (sizes[Math.floor(sizes.length / 2)] || 1) * 0.3));
  const bar = Math.max(1, Math.round(Math.max(plan.w, plan.h) / 5));
  return (
    <svg viewBox={`${-pad} ${-pad} ${W} ${H}`} className={className} role="img" aria-label="String layout" fontFamily="Inter, Helvetica, Arial, sans-serif">
      {plan.panels.map((p, i) => (
        <g key={i}>
          <polygon points={p.outline.map((q) => q.join(",")).join(" ")} fill={p.string ? `${p.color}33` : "#f1f5f9"} stroke={p.string ? p.color : "#94a3b8"} strokeWidth={0.05} />
          {p.string && <text x={p.cx} y={p.cy + fs * 0.35} fontSize={fs} textAnchor="middle" fontWeight={700} fill={p.color}>{p.string}.{p.pos}</text>}
        </g>
      ))}
      {/* north arrow and scale bar */}
      <g transform={`translate(${plan.w + pad * 0.45} ${-pad * 0.55})`}>
        <path d="M0 0 L0.28 0.8 L0 0.62 L-0.28 0.8 Z" fill="#0f1e45" />
        <text x={0} y={1.25} fontSize={0.4} textAnchor="middle" fontWeight={700} fill="#0f1e45">N</text>
      </g>
      <g transform={`translate(0 ${plan.h + pad * 0.55})`}>
        <line x1={0} y1={0} x2={bar} y2={0} stroke="#0f1e45" strokeWidth={0.07} />
        <line x1={0} y1={-0.15} x2={0} y2={0.15} stroke="#0f1e45" strokeWidth={0.07} />
        <line x1={bar} y1={-0.15} x2={bar} y2={0.15} stroke="#0f1e45" strokeWidth={0.07} />
        <text x={bar + 0.25} y={0.13} fontSize={0.36} fill="#334155">{bar} m</text>
      </g>
    </svg>
  );
}

export function StringLegend({ plan }: { plan: StringPlan }) {
  const multiInv = plan.strings.some((s) => s.inverter > 1);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      {plan.strings.map((s) => (
        <li key={s.no} className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: s.color }} />
          <span className="font-semibold text-ink">String {s.no}</span>
          <span className="text-muted">{multiInv ? `Inv ${s.inverter} · ` : ""}MPPT {s.mppt} · {s.count} panels</span>
        </li>
      ))}
      {plan.unassigned > 0 && <li className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-400 bg-slate-100" /><span className="text-muted">{plan.unassigned} not connected</span></li>}
    </ul>
  );
}
