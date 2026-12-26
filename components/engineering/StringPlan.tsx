// Top view of the array: each panel coloured by its string and numbered in wiring order (string · position).
import type { StringPlan } from "@/lib/engineering/stringplan";
import type { StringShade } from "@/lib/engineering/stringshade";

/** @param shade each panel's own yearly loss to shade, % — shaded panels are darkened and marked. */
export function StringPlanView({ plan, className = "", shade }: { plan: StringPlan; className?: string; shade?: number[] | null }) {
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
    <svg viewBox={`${-pad} ${-pad} ${W} ${H}`} className={`drawing-paper ${className}`} role="img" aria-label="String layout" fontFamily="Inter, Helvetica, Arial, sans-serif">
      {plan.panels.map((p, i) => (
        <g key={i}>
          <polygon points={p.outline.map((q) => q.join(",")).join(" ")} fill={p.string ? `${p.color}33` : "#f1f5f9"} stroke={p.string ? p.color : "#94a3b8"} strokeWidth={0.05} />
          {(shade?.[i] ?? 0) > 1 && <polygon points={p.outline.map((q) => q.join(",")).join(" ")} fill="#0f172a" fillOpacity={Math.min(0.55, 0.12 + shade![i] / 40)} stroke="none" />}
          {p.string && <text x={p.cx} y={p.cy + fs * 0.35} fontSize={fs} textAnchor="middle" fontWeight={700} fill={(shade?.[i] ?? 0) > 1 ? "#fff" : p.color}>{p.string}.{p.pos}</text>}
          {(shade?.[i] ?? 0) > 1 && <text x={p.cx} y={p.cy + fs * 1.25} fontSize={fs * 0.62} textAnchor="middle" fontWeight={600} fill="#fde68a">shade {Math.round(shade![i])}%</text>}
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

/** Shading loss of each string: panel by panel vs as wired in series. */
export function StringShadeTable({ ss, plan }: { ss: StringShade; plan?: StringPlan | null }) {
  const color = (no: number) => plan?.strings.find((s) => s.no === no)?.color ?? "#64748b";
  const multiInv = ss.rows.some((r) => r.inverter > 1);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-xs">
        <thead className="text-[11px] uppercase tracking-wide text-muted">
          <tr><th className="py-1.5 pr-2">String</th><th className="pr-2">Panels</th><th className="pr-2">Losing over 1 %</th><th className="pr-2 text-right">Panel by panel</th><th className="pr-2 text-right">String (in series)</th><th className="text-right">Extra</th></tr>
        </thead>
        <tbody>
          {ss.rows.map((r) => {
            const extra = Math.max(0, Math.round((r.stringLossPct - r.panelLossPct) * 10) / 10);
            return (
              <tr key={r.no} className="border-t border-slate-100">
                <td className="py-2 pr-2"><span className="inline-flex items-center gap-1.5 font-semibold text-ink"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: color(r.no) }} />String {r.no}</span><span className="ml-1 text-muted">{multiInv ? `Inv ${r.inverter} · ` : ""}MPPT {r.mppt}</span></td>
                <td className="pr-2 tabular-nums">{r.panels}</td>
                <td className="pr-2">{r.shadedPanels ? <>{r.shadedPanels}{r.worst ? <span className="text-muted"> · worst no. {r.worst.pos}: {r.worst.lossPct}%</span> : null}</> : <span className="text-muted">none</span>}</td>
                <td className="pr-2 text-right tabular-nums">{r.panelLossPct.toFixed(1)} %</td>
                <td className={`pr-2 text-right font-semibold tabular-nums ${r.stringLossPct >= 3 ? "text-alert-600" : "text-ink"}`}>{r.stringLossPct.toFixed(1)} %</td>
                <td className={`text-right tabular-nums ${extra >= 1 ? "font-semibold text-sun-600" : "text-muted"}`}>+{extra.toFixed(1)} %</td>
              </tr>
            );
          })}
          <tr className="border-t-2 border-slate-200 font-semibold">
            <td className="py-2 pr-2 text-ink" colSpan={3}>All strings</td>
            <td className="pr-2 text-right tabular-nums">{ss.panelLossPct.toFixed(1)} %</td>
            <td className="pr-2 text-right tabular-nums">{ss.stringLossPct.toFixed(1)} %</td>
            <td className="text-right tabular-nums">+{ss.extraPct.toFixed(1)} %</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
