"use client";
// What shade costs in units: the headline of the Shading tab. Year and worst month, month by month, hours with shade,
// panels touched. The hints for the team are on the project page ("Sun on the panels").
import type { EnergyEstimate } from "@/lib/energy/model";
import { lightOnlyNote, ROUGH_NOTE, SHADE_LEVEL_LABEL, shadeSentence, shadeView, type ShadeLevel } from "@/lib/energy/shade-view";
import { MONTHS } from "@/lib/time";
import { MonthBars } from "./ShadingChart";

export const LEVEL_CHIP: Record<ShadeLevel, string> = {
  good: "bg-money-50 text-money-600 ring-money-500/20", watch: "bg-sun-50 text-sun-600 ring-sun-100", high: "bg-alert-50 text-alert-600 ring-alert-500/20",
};
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

export function ShadeLoss({ energy, kwp, month, onMonth, team }: { energy: EnergyEstimate | null | undefined; kwp?: number | null; month?: number; onMonth?: (m: number) => void; team?: boolean }) {
  const v = shadeView(energy);
  if (!v || (!v.electrical && !team)) return null; // an approved older version keeps what the customer saw
  return (
    <div className="mb-6">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{v.electrical ? "Units lost to shade" : "Light lost to shade"}</h3>
        {v.level && <span className={`chip px-2.5 py-0.5 text-[11px] ${LEVEL_CHIP[v.level]}`}>{SHADE_LEVEL_LABEL[v.level]}</span>}
      </div>
      {v.none && <p className="mt-2 text-xs text-slate-600">{shadeSentence(v)}</p>}
      {!v.none && <>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Fact label="In a year" value={`${v.yearPct}%`} note={kwp && v.electrical ? `about ${n0(v.lostPerKwp * kwp)} units` : undefined} strong />
        <Fact label={`Worst month: ${MONTHS[v.worst.month - 1]}`} value={`${v.worst.pct}%`} note={`of that month's ${v.electrical ? "units" : "light"}`} />
        {v.hours && <Fact label="Shade on any panel" value={`${v.hours.shadeWorst} h a day`} note={`in ${MONTHS[v.hours.worstMonth - 1]} (${v.hours.sunWorst} h of sun); ${v.hours.shadeYear} h over the year`} />}
        {v.touched && <Fact label="Panels shade touches" value={`${v.touched.n} of ${v.touched.of}`} note="at some time of the year" />}
      </div>
      <p className="mt-2 text-xs text-slate-600">{shadeSentence(v)}</p>
      <MonthBars values={v.months} month={month} onMonth={onMonth} label="Share of the units lost to shade in each month" tip={(i) => <>{MONTHS[i]}: <b>{v.months[i]}%</b> lost</>} />
      {v.electrical ? (
        <p className="text-[11px] text-slate-500">
          Panels in a string share one current, so a thin shadow on one panel can hold back the whole string{v.lightPct !== null && v.stringPct !== null ? ` (light blocked ${v.lightPct}%, strings held back ${v.stringPct}%)` : ""}.
          {energy?.series?.stringing === "typical" ? " Worked out for a usual stringing until the electrical design is saved." : ""}{v.rough ? ` ${ROUGH_NOTE}` : ""}
        </p>
      ) : <p className="text-[11px] text-slate-500">{lightOnlyNote(v)}</p>}
      </>}
    </div>
  );
}

function Fact({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }) {
  return (
    <div className={`min-w-0 rounded-2xl p-3 ring-1 ${strong ? "bg-sun-50 ring-sun-100" : "bg-canvas ring-black/5"}`}>
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="num mt-0.5 text-lg font-bold text-ink">{value}</div>
      {note && <div className="text-[11px] text-slate-500">{note}</div>}
    </div>
  );
}
