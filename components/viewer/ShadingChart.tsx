"use client";
// Monthly shading summary — single series (one hue, no legend), recessive grid, per-bar hover/tap
// tooltip, the selected month outlined, and a table view for exact values.
import { useState } from "react";
import type { ShadingSummary } from "@/lib/scene/shading";
import { MONTHS, formatHour } from "@/lib/time";

const BAR = "#3b5bdb";

/** Twelve bars, one per month (a single series in %), with a tooltip; tapping a month picks it. */
export function MonthBars({ values, month, onMonth, label, tip }: { values: number[]; month?: number; onMonth?: (m: number) => void; label: string; tip: (month0: number) => React.ReactNode }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(10, Math.ceil(Math.max(...values) / 5) * 5);
  const W = 360, H = 170, L = 30, B = 20, T = 14;
  const plotW = W - L - 4, plotH = H - B - T;
  const slot = plotW / 12, bw = Math.min(18, slot * 0.6);
  const ticks = [0, max / 2, max];
  const shown = hover ?? (month ? month - 1 : null);

  return (
      <div className="relative mt-2">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none" role="img" aria-label={label}>
          {ticks.map((t) => {
            const y = T + plotH - (plotH * t) / max;
            return (
              <g key={t}>
                <line x1={L} x2={W - 4} y1={y} y2={y} stroke={t === 0 ? "#9ca3af" : "#e5e7eb"} strokeWidth={1} />
                <text x={L - 5} y={y + 3.5} textAnchor="end" fontSize={9} fill="var(--chart-tick, #6b7280)">{t % 1 ? t.toFixed(1) : t}%</text>
              </g>
            );
          })}
          {values.map((v, i) => {
            const h = Math.max(0, (plotH * v) / max);
            const x = L + i * slot + (slot - bw) / 2;
            const y = T + plotH - h;
            const r = Math.min(4, h / 2, bw / 2);
            const selected = month === i + 1;
            return (
              <g key={i}>
                {h > 0.5 && (
                  <path
                    d={`M${x},${T + plotH} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${T + plotH} Z`}
                    fill={BAR}
                    opacity={shown === null || shown === i ? 1 : 0.55}
                  />
                )}
                {selected && <rect x={x - 3} y={T - 2} width={bw + 6} height={plotH + 4} rx={4} fill="none" stroke="var(--chart-ink, #111827)" strokeWidth={1} strokeDasharray="2 2" />}
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" fontSize={9} fill={selected ? "var(--chart-ink, #111827)" : "var(--chart-tick, #6b7280)"} fontWeight={selected ? 700 : 400}>
                  {MONTHS[i][0]}
                </text>
                {/* generous hit target */}
                <rect
                  x={L + i * slot} y={0} width={slot} height={H} fill="transparent" style={{ cursor: onMonth ? "pointer" : "default" }}
                  onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
                  onClick={() => onMonth?.(i + 1)}
                />
              </g>
            );
          })}
        </svg>
        {shown !== null && (
          <div
            className="pointer-events-none absolute -top-1 rounded-lg bg-slate-900 px-2 py-1 text-xs text-white shadow"
            style={{ left: `${Math.min(80, Math.max(20, ((L + shown * slot + slot / 2) / W) * 100))}%`, transform: "translateX(-50%)", whiteSpace: "nowrap" }}
          >
            {tip(shown)}
          </div>
        )}
      </div>
  );
}

export function ShadingChart({ summary, month, onMonth }: { summary: ShadingSummary; month?: number; onMonth?: (m: number) => void }) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-slate-900">Panel area in shade, by month</h3>
        <span className="text-xs text-slate-500">9 AM – 4 PM</span>
      </div>
      <p className="mt-0.5 text-xs text-slate-500">
        Year average <b className="text-slate-900">{summary.annualPct}%</b> of the panel surface. This is not the loss of units: a thin shadow covers little area but can hold back a whole string.
      </p>
      <MonthBars values={summary.months.map((m) => m.shadedPct)} month={month} onMonth={onMonth} label="Bar chart of percentage of panel area shaded for each month" tip={(i) => <>{MONTHS[i]}: <b>{summary.months[i].shadedPct}%</b> of the area</>} />
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-slate-600">Show table by time of day</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-right tabular-nums">
            <thead className="text-slate-500">
              <tr>
                <th className="text-left font-medium pr-2">Month</th>
                {summary.hours.filter(Number.isInteger).map((h) => <th key={h} className="font-medium px-1">{formatHour(h).replace(":00", "")}</th>)}
                <th className="font-semibold pl-1">Avg</th>
              </tr>
            </thead>
            <tbody>
              {summary.matrix.map((row, mi) => (
                <tr key={mi} className={mi % 2 ? "" : "bg-slate-50"}>
                  <td className="text-left pr-2">{MONTHS[mi]}</td>
                  {summary.hours.map((h, k) => (Number.isInteger(h) ? <td key={k} className="px-1">{row[k]}</td> : null))}
                  <td className="pl-1 font-semibold">{summary.months[mi].shadedPct}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-slate-500">{summary.method}</p>
      </details>
    </div>
  );
}
