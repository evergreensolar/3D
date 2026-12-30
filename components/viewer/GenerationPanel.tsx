"use client";
// Generation estimate: headline numbers (P50 expected year, P90 poor year, never cleaned, lost to shade, PR), monthly
// bars (cleaned vs not cleaned — 2 series, legend + hover tooltip, selected month outlined), a typical-day output
// curve for the selected month with the current time marked, a table view and the PVsyst-style loss diagram.
import { useState } from "react";
import { cleanSoilingPct, type EnergyEstimate, type LossStep } from "@/lib/energy/model";
import { text1 } from "@/lib/energy/loss-summary";
import { LossSummaryTable } from "./LossSummary";
import { monthPr, p90Factor, pxxRows, sigmaPct, yearPr } from "@/lib/energy/losschain";
import { shadeView } from "@/lib/energy/shade-view";
import { MONTHS, formatHour } from "@/lib/time";
import { PxxTable } from "./PxxTable";

const CLEAN = "#2563eb";
const DIRTY = "#f5a300";
const AVG = "#64748b";
const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");
const f1 = text1;

export function GenerationPanel({ energy, kwp, month, hour, onMonth, source, notice, showPxx = true }: {
  energy: EnergyEstimate;
  kwp: number | null;
  month: number;
  hour: number;
  onMonth: (m: number) => void;
  /** "design": the figures include the saved electrical design (module, strings, inverter); "base": the estimate alone. */
  source?: "design" | "base";
  /** A line shown above the figures (e.g. an approved package's own yearly figure differs from today's model). */
  notice?: string | null;
  /** The P50 to P99 table with the PR of each; off for a version approved before it (its pages stay as approved). */
  showPxx?: boolean;
}) {
  const k = kwp ?? 1;
  const unit = kwp ? "units" : "units per kWp";
  const a = energy.assumptions;
  const terms = a.uncertainty?.length ? a.uncertainty : undefined;
  const yrClean = energy.annual.clean * k, yrDirty = energy.annual.dirty * k, yrFree = energy.annual.noShade * k;
  const yrP90 = (energy.annual.p90 ?? energy.annual.clean * p90Factor(terms)) * k;
  const sigma = energy.pxx?.sigmaPct ?? sigmaPct(terms);
  const pr = showPxx ? yearPr(energy) : energy.normalized?.pr ?? energy.performanceRatio;
  const shade = shadeView(energy);
  const m = energy.months[month - 1];
  const dirtyRange = a.soilingDirtyPct?.length ? `${Math.min(...a.soilingDirtyPct)}–${Math.max(...a.soilingDirtyPct)}` : null;
  const cleanMonthly = a.soilingCleanMonthlyPct?.length ? `${Math.min(...a.soilingCleanMonthlyPct)}–${Math.max(...a.soilingCleanMonthlyPct)}% by month, about ${a.soilingCleanPct}% a year` : `${a.soilingCleanPct}%`;
  const step = (key: LossStep["key"]) => energy.lossChain?.find((x) => x.key === key);
  const pctOf = (key: LossStep["key"]) => { const x = step(key); return x ? f1(x.pct) : null; };

  return (
    <div className="space-y-5">
      {!kwp && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Panel rating not set — figures are per kWp.</p>}
      {notice ? <p className="rounded-lg bg-sky-50 p-2 text-xs text-sky-800">{notice}</p> : null}
      {energy.migratedFrom ? <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Figures converted from the older model; re-process the design for final figures.</p> : null}
      <div className="grid grid-cols-2 gap-2">
        <Stat label="Expected year (P50)" value={fmt(yrClean)} unit={unit} strong note={`Average year, cleaned regularly${source === "design" ? " · with the electrical design" : ""}`} />
        <Stat label="Poor year (P90)" value={fmt(yrP90)} unit={unit} note={`1 year in 10 is below this (−${f1(((yrClean - yrP90) / Math.max(1e-9, yrClean)) * 100)}%)`} />
        <Stat label="Never cleaned" value={fmt(yrDirty)} unit={unit} note={`${fmt(yrClean - yrDirty)} less (−${(((yrClean - yrDirty) / Math.max(1e-9, yrClean)) * 100).toFixed(0)}%)`} />
        <Stat label="Lost to shade" value={fmt(shade ? shade.lostPerKwp * k : yrFree - yrClean)} unit={`${unit}/yr`} note={shade?.none ? "practically nothing in any month" : shade ? `${shade.yearPct}% of ${shade.stringsInUnits ? "the light; the strings lose more (see the list below)" : "possible"} · worst in ${MONTHS[shade.worst.month - 1]} (${shade.worst.pct}%)` : undefined} />
        <Stat label="Average per day" value={(yrClean / 365).toFixed(1)} unit={unit} note="Expected year (P50)" />
        <Stat label="Performance ratio (PR)" value={pr ? pr.toFixed(2) : "–"} unit="" note="Units at the meter ÷ sunlight on the panels" />
      </div>

      {showPxx && <PxxTable rows={pxxRows(energy, terms)} kwp={kwp} sigma={sigma} />}

      <DustCompare cleanUnits={m.clean * k} dirtyUnits={m.dirty * k} lossPct={a.soilingDirtyPct[month - 1]} cleanPct={cleanSoilingPct(a, month)} monthName={MONTHS[month - 1]} unit={unit} />

      <MonthlyBars energy={energy} k={k} month={month} onMonth={onMonth} />

      <div>
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Typical day in {MONTHS[month - 1]}</h3>
          <span className="text-xs text-slate-500">{fmt((m.clean * k) / m.days)} {unit}/day on average</span>
        </div>
        <div className="mt-1 flex gap-3 text-[11px] text-slate-600">
          {energy.profileClear && <span className="flex items-center gap-1"><i className="inline-block h-0.5 w-4" style={{ background: CLEAN }} />Sunny day</span>}
          <span className="flex items-center gap-1"><i className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: AVG }} />Average weather</span>
        </div>
        <DayCurve energy={energy} k={k} month={month} hour={hour} />
      </div>

      {energy.lossChain?.length ? (
        <div className="space-y-2">
          <LossSummaryTable chain={energy.lossChain} p50={energy.annual.clean} kwp={kwp} />
          <details className="text-xs">
            <summary className="cursor-pointer text-slate-600">Loss diagram — every step from sunlight to units at the meter</summary>
            <LossDiagram chain={energy.lossChain} kwp={kwp} p50={energy.annual.clean} />
          </details>
        </div>
      ) : null}

      <details className="text-xs">
        <summary className="cursor-pointer text-slate-600">Show monthly table</summary>
        <table className="mt-2 w-full text-right tabular-nums">
          <thead className="text-slate-500">
            <tr><th className="text-left font-medium">Month</th><th className="font-medium">Cleaned</th><th className="font-medium">Not cleaned</th><th className="font-medium">Per day</th>{energy.months.some((x) => x.pr !== undefined) && <th className="font-medium">PR</th>}</tr>
          </thead>
          <tbody>
            {energy.months.map((x, i) => (
              <tr key={i} className={i % 2 ? "" : "bg-slate-50"}>
                <td className="text-left">{MONTHS[i]}</td><td>{fmt(x.clean * k)}</td><td>{fmt(x.dirty * k)}</td><td>{((x.clean * k) / x.days).toFixed(1)}</td>
                {energy.months.some((y) => y.pr !== undefined) && <td>{((showPxx ? monthPr(x) : x.pr) ?? null)?.toFixed(2) ?? "–"}</td>}
              </tr>
            ))}
            <tr className="font-semibold"><td className="text-left">Year</td><td>{fmt(yrClean)}</td><td>{fmt(yrDirty)}</td><td>{(yrClean / 365).toFixed(1)}</td>{energy.months.some((x) => x.pr !== undefined) && <td>{pr ? pr.toFixed(2) : "–"}</td>}</tr>
          </tbody>
        </table>
      </details>
      <details className="text-xs text-slate-500">
        <summary className="cursor-pointer text-slate-600">How this is estimated</summary>
        <p className="mt-2">{energy.method}</p>
        <ul className="mt-2 list-disc space-y-0.5 pl-4">
          <li>Expected year (P50): the units of an average year — half of all years make more, half less. Poor year (P90): only 1 year in 10 makes less (year-to-year weather and model uncertainty together ±{f1(sigma)}%).</li>
          <li>Cleaned: panels washed every 1–2 weeks (dust loss {cleanMonthly}).</li>
          {dirtyRange && <li>Not cleaned: dust loss {dirtyRange}% by month (rain washes panels in the monsoon).</li>}
          <li>Shade: from the 3D model, sun by sun through the year (direct light) and the share of the sky each panel can see (diffuse light){pctOf("nearShade") ? `: ${pctOf("nearShade")}%` : ""}{energy.series ? `; and what shaded panels cost their whole string, because panels in series share one current: ${pctOf("shadeElec") ?? "0.0"}% (${source === "design" ? "strings as designed" : "a usual stringing until the electrical design is saved"}; three bypass diodes per panel, inverter at its best working point)` : ""}.</li>
          <li>Reflection at the glass (IAM, anti-reflective glass){pctOf("iam") ? `: ${pctOf("iam")}%` : ""}; weak morning and evening light{pctOf("irrLevel") ? `: ${pctOf("irrLevel")}%` : ""}.</li>
          <li>Panel heat ({a.tempCoeffPctPerC}%/°C; cooling by mounting: {a.ucFlush ?? 20} W/m²K flush, {a.ucLow ?? 25} low rack, {a.ucRaised ?? 29} raised){pctOf("temperature") ? `: ${pctOf("temperature")}%` : ""}.</li>
          <li>First-year settling of the panels (LID) {pctOf("lid") ?? a.lidPct ?? 2}%, module mismatch {pctOf("mismatch") ?? a.mismatchPct ?? 2}%, DC cables {pctOf("dcOhmic") ?? "≈ " + f1((a.dcOhmicStcPct ?? 1.5) / 2)}%.</li>
          <li>Inverter {pctOf("invEff") ? `${pctOf("invEff")}% (efficiency curve${source === "design" ? " of the chosen inverter" : `, Euro ${a.inverterEffPct}%`})` : `Euro efficiency ${a.inverterEffPct}%`}{pctOf("invClip") && Number(pctOf("invClip")) > 0 ? `, clipping ${pctOf("invClip")}%` : ""}; AC cables {pctOf("acOhmic") ?? "≈ " + f1((a.acOhmicStcPct ?? 1) / 2)}%; grid outages and downtime {pctOf("unavailability") ?? a.unavailabilityPct ?? 2}%.</li>
          <li>Performance ratio {pr ? pr.toFixed(2) : "–"} (units at the meter ÷ sunlight on the panels before shade).</li>
          <li>Panels lose about {a.degradationPctYr ?? 0.5}% output a year after the first year.</li>
        </ul>
      </details>
    </div>
  );
}

const SOURCE: Record<LossStep["source"], string> = { pvsyst: "PVsyst default", model: "model", "ray-traced": "3D model", pan: "PAN file", ond: "OND file", design: "design" };

/**
 * The PVsyst-style loss diagram as horizontal bars: balance points (sunlight on the ground, on the panels, after
 * reflection and dust, at the array, at the meter) as full bars, each loss as the slice it takes off, gains in green.
 * Values are per year: kWh/m² for sunlight, kWh per kWp for energy (1 kW/m² ↔ 1 kWp, so the bars share one scale).
 */
/** `p50`: the unrounded kWh per kWp at the meter, so its units are the same number as everywhere else. */
export function LossDiagram({ chain, kwp, p50 }: { chain: LossStep[]; kwp: number | null; p50?: number }) {
  const rows = chain.filter((s) => s.kind === "level" || Math.abs(s.pct) >= 0.05);
  const max = Math.max(1, ...chain.map((s) => s.value));
  let prev = rows[0]?.value ?? 0;
  const pctW = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  return (
    <div className="mt-2 space-y-1">
      {rows.map((s) => {
        const before = s.kind === "level" ? s.value : prev;
        prev = s.value;
        const level = s.kind === "level";
        const gain = s.kind === "gain" || (s.kind === "loss" && s.pct < 0);
        const unit = s.unit === "kWh/m2" ? "kWh/m²" : "kWh/kWp";
        return (
          <div key={s.key} title={s.note ?? undefined}>
            <div className="flex items-baseline justify-between gap-2">
              <span className={`min-w-0 ${level ? "font-semibold text-ink" : "text-slate-600"}`}>{s.label}{!level && s.source !== "model" ? <span className="ml-1 text-[10px] text-slate-400">{SOURCE[s.source]}</span> : null}</span>
              <span className={`shrink-0 tabular-nums ${level ? "font-semibold text-ink" : gain ? "text-money-600" : "text-alert-600"}`}>
                {level ? `${fmt(s.value)} ${unit}${s.key === "eGrid" && kwp ? ` · ${fmt((p50 ?? s.value) * kwp)} units` : ""}${s.key === "globInc" && s.pct ? ` (${s.pct > 0 ? "+" : "−"}${f1(Math.abs(s.pct))}%)` : ""}`
                  : `${gain ? "+" : "−"}${f1(Math.abs(s.pct))}%`}
              </span>
            </div>
            <div className="relative mt-0.5 h-2 overflow-hidden rounded-full bg-slate-100">
              {level ? <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: pctW(s.value), background: s.key === "eGrid" ? "#16a34a" : s.unit === "kWh/m2" ? "#f5a300" : CLEAN }} />
                : <>
                  <div className="absolute inset-y-0 left-0 rounded-full bg-slate-300" style={{ width: pctW(Math.min(before, s.value)) }} />
                  <div className="absolute inset-y-0" style={{ left: pctW(Math.min(before, s.value)), width: pctW(Math.abs(before - s.value)), background: gain ? "#16a34a" : "#ef4444" }} />
                </>}
            </div>
          </div>
        );
      })}
      <p className="pt-1 text-[11px] text-slate-500">Per year. Sunlight in kWh/m², energy in kWh per kWp of panels; each loss is a share of what is left after the ones above it. Steps at 0% are not shown.</p>
    </div>
  );
}

function Stat({ label, value, unit, note, strong }: { label: string; value: string; unit: string; note?: string; strong?: boolean }) {
  return (
    <div className={`rounded-2xl p-3 ring-1 ${strong ? "bg-energy-50 ring-energy-500/15" : "bg-canvas ring-black/5"}`}>
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="num mt-0.5 text-xl font-bold text-ink">{value} <span className="text-xs font-semibold text-muted">{unit}</span></div>
      {note && <div className="text-[11px] text-slate-500">{note}</div>}
    </div>
  );
}

function MonthlyBars({ energy, k, month, onMonth }: { energy: EnergyEstimate; k: number; month: number; onMonth: (m: number) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 360, H = 170, L = 34, B = 18, T = 10;
  const pw = W - L - 4, ph = H - B - T;
  const max = Math.max(...energy.months.map((x) => x.clean * k));
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const slot = pw / 12, bw = Math.min(9, slot * 0.36), gap = 2;
  const shown = hover ?? month - 1;
  const y = (v: number) => T + ph - (ph * v) / top;
  const bar = (x: number, v: number, fill: string) => {
    const h = (ph * v) / top, r = Math.min(3, h / 2, bw / 2), yy = T + ph - h;
    return <path d={`M${x},${T + ph} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${T + ph} Z`} fill={fill} />;
  };
  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">Units by month</h3>
        <div className="flex gap-3 text-[11px] text-slate-600">
          <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: CLEAN }} />Cleaned</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: DIRTY }} />Not cleaned</span>
        </div>
      </div>
      <div className="relative mt-1">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="Monthly generation, cleaned versus not cleaned">
          {[0, step, 2 * step, 3 * step].filter((t) => t <= top).map((t) => (
            <g key={t}>
              <line x1={L} x2={W - 4} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#9ca3af" : "#e5e7eb"} />
              <text x={L - 4} y={y(t) + 3} textAnchor="end" fontSize={9} fill="var(--chart-tick, #6b7280)">{fmt(t)}</text>
            </g>
          ))}
          {energy.months.map((x, i) => {
            const x0 = L + i * slot + (slot - (2 * bw + gap)) / 2;
            const sel = month === i + 1;
            return (
              <g key={i} opacity={shown === i || hover === null ? 1 : 0.6}>
                {bar(x0, x.clean * k, CLEAN)}
                {bar(x0 + bw + gap, x.dirty * k, DIRTY)}
                {sel && <rect x={x0 - 3} y={T - 2} width={2 * bw + gap + 6} height={ph + 4} rx={4} fill="none" stroke="var(--chart-ink, #111827)" strokeDasharray="2 2" />}
                <text x={x0 + bw + gap / 2} y={H - 5} textAnchor="middle" fontSize={9} fill={sel ? "var(--chart-ink, #111827)" : "var(--chart-tick, #6b7280)"} fontWeight={sel ? 700 : 400}>{MONTHS[i][0]}</text>
                <rect x={L + i * slot} y={0} width={slot} height={H} fill="transparent" style={{ cursor: "pointer" }}
                  onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => onMonth(i + 1)} />
              </g>
            );
          })}
        </svg>
        <div className="pointer-events-none absolute -top-2 tip-in rounded-xl bg-brand-600 px-2.5 py-1 text-[11px] text-white shadow-lg"
          style={{ left: `${Math.min(80, Math.max(20, ((L + shown * slot + slot / 2) / W) * 100))}%`, transform: "translateX(-50%)", whiteSpace: "nowrap" }}>
          {MONTHS[shown]}: <b>{fmt(energy.months[shown].clean * k)}</b> cleaned · {fmt(energy.months[shown].dirty * k)} not
        </div>
      </div>
    </div>
  );
}

function DayCurve({ energy, k, month, hour }: { energy: EnergyEstimate; k: number; month: number; hour: number }) {
  const W = 360, H = 140, L = 34, B = 18, T = 8;
  const pw = W - L - 4, ph = H - B - T;
  const avg = energy.profile[month - 1].map((v) => v * k);
  const sunny = energy.profileClear?.[month - 1].map((v) => v * k) ?? null;
  const maxAll = Math.max(...energy.profile.flat(), ...(energy.profileClear?.flat() ?? [0])) * k; // same scale every month
  const step = niceStep(maxAll / 2, true);
  const top = Math.max(step, Math.ceil(maxAll / step) * step);
  const h0 = energy.hours[0], h1 = energy.hours[energy.hours.length - 1];
  const x = (h: number) => L + ((h - h0) / (h1 - h0)) * pw;
  const y = (v: number) => T + ph - (ph * v) / top;
  const pts = (arr: number[]) => arr.map((v, i) => `${x(energy.hours[i]).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const t = Math.min(h1, Math.max(h0, hour));
  const at = (arr: number[]) => {
    const i = Math.min(arr.length - 2, Math.floor((t - h0) / 0.5));
    return arr[i] + ((arr[i + 1] - arr[i]) * (t - energy.hours[i])) / 0.5;
  };
  const main = sunny ?? avg;
  const now = at(main);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 h-auto w-full" role="img" aria-label={`Estimated output through a day in ${MONTHS[month - 1]}`}>
      {[0, step, 2 * step, 3 * step].filter((v) => v <= top).map((v) => (
        <g key={v}>
          <line x1={L} x2={W - 4} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#9ca3af" : "#e5e7eb"} />
          <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize={9} fill="var(--chart-tick, #6b7280)">{v.toFixed(v < 1 ? 1 : 0)} kW</text>
        </g>
      ))}
      {[6, 9, 12, 15, 18].map((hh) => (
        <text key={hh} x={x(hh)} y={H - 4} textAnchor="middle" fontSize={9} fill="var(--chart-tick, #6b7280)">{hh === 12 ? "12 PM" : hh < 12 ? `${hh} AM` : `${hh - 12} PM`}</text>
      ))}
      <path d={`M${x(h0)},${y(0)} L${pts(main)} L${x(h1)},${y(0)} Z`} fill={CLEAN} opacity={0.1} />
      {sunny && <polyline points={pts(sunny)} fill="none" stroke={CLEAN} strokeWidth={2} strokeLinejoin="round" />}
      <polyline points={pts(avg)} fill="none" stroke={sunny ? AVG : CLEAN} strokeWidth={2} strokeDasharray={sunny ? "4 3" : undefined} strokeLinejoin="round" />
      <line x1={x(t)} x2={x(t)} y1={T} y2={T + ph} stroke="var(--chart-ink, #111827)" strokeDasharray="3 3" />
      <circle cx={x(t)} cy={y(now)} r={4} fill={CLEAN} stroke="#fff" strokeWidth={2} />
      <text x={Math.min(W - 92, x(t) + 6)} y={Math.max(T + 10, y(now) - 6)} fontSize={10} fill="var(--chart-ink, #111827)" fontWeight={600}>
        {formatHour(t)}: {now.toFixed(1)} kW{sunny ? ` (avg ${at(avg).toFixed(1)})` : ""}
      </text>
    </svg>
  );
}

function niceStep(raw: number, allowFraction = false) {
  if (raw <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  const s = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  return allowFraction ? s : Math.max(1, s);
}

/**
 * Dust, seen: the same panel washed and left unwashed in the chosen month. Dust specks settle on the unwashed one
 * (more of them the dustier the month), its sun glint is dulled, and the two power bars run to their real share.
 */
function DustCompare({ cleanUnits, dirtyUnits, lossPct, cleanPct, monthName, unit }: { cleanUnits: number; dirtyUnits: number; lossPct: number; cleanPct: number; monthName: string; unit: string }) {
  const share = cleanUnits > 0 ? dirtyUnits / cleanUnits : 1;
  const specks = Math.round(10 + lossPct * 2.2);
  // fixed pseudo-random spots, so the picture does not jump between renders
  const spot = (i: number) => ({ x: 6 + ((i * 53) % 88), y: 8 + ((i * 31) % 44), r: 0.8 + ((i * 7) % 5) * 0.35, d: (i % 7) * 0.35 });
  const Panel = ({ dusty }: { dusty: boolean }) => (
    <svg viewBox="0 0 100 62" className="h-auto w-full" role="img" aria-label={dusty ? "Panel left unwashed" : "Panel washed regularly"}>
      <defs>
        <linearGradient id={dusty ? "dc-pd" : "dc-pc"} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2a4f9c" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
        <linearGradient id="dc-glint" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.7" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <clipPath id="dc-clip"><rect x="3" y="3" width="94" height="56" rx="2" /></clipPath>
      </defs>
      <rect x="1.5" y="1.5" width="97" height="59" rx="3" fill="#dfe5ee" />
      <rect x="3" y="3" width="94" height="56" rx="2" fill={`url(#${dusty ? "dc-pd" : "dc-pc"})`} />
      <path d="M26.5 3V59M50 3V59M73.5 3V59M3 21.6H97M3 40.3H97" stroke="#9fb3d9" strokeWidth="0.6" opacity="0.6" />
      <g clipPath="url(#dc-clip)">
        <rect className="dc-glint" x="-30" y="3" width="26" height="56" fill="url(#dc-glint)" opacity={dusty ? 0.18 : 1} />
        {dusty && <rect x="3" y="3" width="94" height="56" fill="#b08a5a" opacity={Math.min(0.55, 0.08 + lossPct / 55)} style={{ transition: "opacity 600ms" }} />}
        {dusty && Array.from({ length: specks }, (_, i) => { const q = spot(i); return <circle key={i} className="dc-speck" cx={q.x} cy={q.y} r={q.r} fill="#d9bf95" style={{ animationDelay: `${q.d}s` }} />; })}
      </g>
    </svg>
  );
  const Bar = ({ value, share: w, color }: { value: number; share: number; color: string }) => (
    <div>
      <div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${Math.max(4, w * 100)}%`, background: color, transition: "width 700ms cubic-bezier(0.22,1,0.36,1)" }} /></div>
      <div className="mt-1 text-sm font-bold text-slate-900">{fmt(value)} <span className="text-[11px] font-medium text-slate-500">{unit}</span></div>
    </div>
  );
  return (
    <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-slate-900">Dust on the panels · {monthName}</h3>
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">−{((1 - share) * 100).toFixed(0)}% if never washed</span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <div><Panel dusty={false} /><div className="mt-1.5 text-[11px] font-semibold text-slate-600">Washed every 1–2 weeks ({cleanPct}% dust loss)</div><Bar value={cleanUnits} share={1} color={CLEAN} /></div>
        <div><Panel dusty /><div className="mt-1.5 text-[11px] font-semibold text-slate-600">Never washed ({lossPct}% dust loss)</div><Bar value={dirtyUnits} share={share} color={DIRTY} /></div>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Dust builds up in the dry months (most in March–May) and the monsoon rain washes much of it off. Pick a month below to compare.</p>
    </div>
  );
}
