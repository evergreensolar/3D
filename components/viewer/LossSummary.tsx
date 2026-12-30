"use client";
// Where the sunlight goes: the same lines, percentages and units as the report's generation page (lib/energy/loss-summary.ts).
import { LOSS_END_LABEL, LOSS_SHARE_NOTE, LOSS_START_LABEL, LOSS_TOTAL_LABEL, lossPctText, lossSummary } from "@/lib/energy/loss-summary";
import type { LossStep } from "@/lib/energy/losschain";

const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

export function LossSummaryTable({ chain, p50, kwp }: { chain: LossStep[] | null | undefined; p50: number; kwp: number | null }) {
  const s = lossSummary(chain, p50);
  if (!s) return null;
  const k = kwp ?? 1, unit = kwp ? "units" : "units/kWp";
  const row = (key: string, label: string, pct: string | null, val: string, o: { bold?: boolean; gain?: boolean } = {}) => (
    <tr key={key} className={o.bold ? "font-semibold text-ink" : "text-slate-600"}>
      <th scope="row" className={`py-1.5 pr-2 text-left ${o.bold ? "font-semibold" : "font-normal"}`}>{label}</th>
      <td className={`whitespace-nowrap py-1.5 pr-2 text-right tabular-nums ${!pct ? "" : o.gain ? "text-money-600" : "text-alert-600"}`}>{pct}</td>
      <td className="whitespace-nowrap py-1.5 text-right tabular-nums text-ink">{val}</td>
    </tr>
  );
  return (
    <div data-loss-summary>
      <h3 className="text-sm font-semibold text-ink">Where the sunlight goes (average year)</h3>
      <table className="mt-1 w-full text-xs">
        <thead className="sr-only"><tr><th>Step</th><th>Loss</th><th>Left after it</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {row("start", LOSS_START_LABEL, null, `${n0(s.start * k)} ${unit}`, { bold: true })}
          {s.rows.map((r) => row(r.id, r.label, lossPctText(r.pct), n0(r.after * k), { gain: r.pct < 0.05 }))}
          {row("total", LOSS_TOTAL_LABEL, lossPctText(s.totalPct), "", { bold: true })}
          {row("end", LOSS_END_LABEL, null, `${n0(s.end * k)} ${unit}`, { bold: true })}
        </tbody>
      </table>
      <p className="mt-1 text-[11px] text-slate-500">{LOSS_SHARE_NOTE}</p>
    </div>
  );
}
