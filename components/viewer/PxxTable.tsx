"use client";
// P50, P75, P90, P95 and P99 with units, kWh per kWp and the performance ratio of each: the same rows as the PDF's
// "Expected generation" page (lib/energy/losschain.ts pxxRows).
import { PXX_P99_NOTE, PXX_PR_NOTE, type PxxRow } from "@/lib/energy/losschain";

const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");

export function PxxTable({ rows, kwp, sigma }: { rows: PxxRow[]; kwp: number | null; sigma?: number }) {
  const hasPr = rows.some((r) => r.pr !== null);
  return (
    <div data-pxx-table>
      <h3 className="text-sm font-semibold text-slate-900">Good and poor years (P50 to P99)</h3>
      <table className="mt-1.5 w-full text-right text-xs tabular-nums">
        <thead className="text-slate-500">
          <tr><th className="py-1 text-left font-medium">Year</th>{kwp ? <th className="py-1 pl-2 font-medium">Units a year</th> : null}<th className="py-1 pl-2 font-medium">kWh per kWp</th>{hasPr && <th className="py-1 pl-2 font-medium">PR</th>}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} className={`${i % 2 ? "" : "bg-slate-50"} ${r.key === "P50" || r.key === "P90" ? "font-semibold text-ink" : "text-slate-700"}`}>
              <td className="py-1 pl-1 text-left">{r.key} <span className="block text-[11px] font-normal text-slate-500 sm:inline">{r.meaning}</span></td>
              {kwp ? <td className="py-1 pl-2">{fmt(r.perKwp * kwp)}</td> : null}<td className="py-1 pl-2">{fmt(r.perKwp)}</td>{hasPr && <td className="py-1 pl-2 pr-1">{r.pr?.toFixed(3) ?? "–"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px] text-slate-500">{hasPr ? `${PXX_PR_NOTE} ` : ""}{PXX_P99_NOTE}{sigma !== undefined ? ` Year-to-year weather and model uncertainty together: ±${(Math.round(sigma * 10) / 10).toFixed(1)}%.` : ""}</p>
    </div>
  );
}
