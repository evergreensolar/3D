// The one way every page, the PDF and PVERP put shade into figures: power lost (units at the meter with the shade ÷
// without it), not the share of the panel area in shade, which says little about power. Isomorphic, no three.js.
import { MONTHS, formatHour } from "@/lib/time";
import type { EnergyEstimate } from "./model";
import type { ShadeCaster } from "./shadeloss";
import { round1, shadeLossPct } from "./loss-summary";

export type ShadeLevel = "good" | "watch" | "high";
/** Under 3 % a year is good, 3–8 % needs a look, above that is high. */
export const SHADE_LIMITS = { good: 3, high: 8 } as const;
export const SHADE_LEVEL_LABEL: Record<ShadeLevel, string> = { good: "Low loss", watch: "Some loss", high: "High loss" };

export interface ShadeView {
  /** Units lost to shade, % of what the system would make without it: the year, each month, the worst month. */
  yearPct: number;
  months: number[];
  worst: { month: number; pct: number };
  /** Units a year lost, per kWp. */
  lostPerKwp: number;
  /** False: an older estimate that holds only the light lost, not what shaded panels cost their string; no mark then. */
  electrical: boolean;
  /** An older estimate without the string effect in this percentage, whose units do hold a string loss (its saved electrical design's). */
  stringsInUnits: boolean;
  /** Shade costs practically nothing: under 0.1 % in every month. */
  none: boolean;
  /** Worked out from the older, coarser shade data (one day a month): good for the year, single months can be several points off. */
  rough: boolean;
  level: ShadeLevel | null;
  /** The loss in its two steps of the chain (%): light blocked, and the strings held back. */
  lightPct: number | null;
  stringPct: number | null;
  /** Hours a day with sun, and with shade on at least one panel: the worst month and the average over the year. */
  hours: { sunWorst: number; shadeWorst: number; worstMonth: number; sunYear: number; shadeYear: number } | null;
  /** Panels shade touches for 6 minutes a day or more in their worst month, of how many. */
  touched: { n: number; of: number } | null;
  /** What would be lost with electronics on every panel (micro-inverters / optimisers), % a year; null when it changes little. */
  panelLevelPct: number | null;
}

const r1 = round1;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function shadeView(e: EnergyEstimate | null | undefined): ShadeView | null {
  if (!e || !(e.annual?.noShade > 0) || !(e.annual.clean > 0) || e.months?.length !== 12) return null;
  const pct = (got: number, free: number) => (free > 0 ? Math.max(0, (1 - got / free) * 100) : 0);
  // The year is the shade line of the loss list: the light blocked and, once the strings are followed, what they lose with
  // it. Comparing the units with those of a year without shade gives a little less when shade is heavy, because shaded
  // panels also stay cooler: the months keep their shape around the list's figure, so every page shows one number.
  const free = pct(e.annual.clean, e.annual.noShade), chain = shadeLossPct(e.lossChain, !!e.series);
  // (a design approved before this keeps the figures of its approved PDF)
  const year = chain !== null && chain >= 0 && !e.shadeAsApproved ? chain : free;
  const scale = free > 0 ? year / free : 1;
  const months = e.months.map((m) => r1(Math.min(100, pct(m.clean, m.noShade) * scale)));
  const w = months.indexOf(Math.max(...months));
  const electrical = !!e.series;
  const step = (k: string) => { const s = e.lossChain?.find((x) => x.key === k); return s ? r1(s.pct) : null; };
  const f = e.shade;
  let hours: ShadeView["hours"] = null;
  if (f) {
    const h = f.shadeHours.indexOf(Math.max(...f.shadeHours));
    const avg = (a: number[]) => r1(a.reduce((s, x, i) => s + x * DAYS[i], 0) / 365);
    hours = { sunWorst: f.sunHours[h], shadeWorst: f.shadeHours[h], worstMonth: h + 1, sunYear: avg(f.sunHours), shadeYear: avg(f.shadeHours) };
  }
  // the share the string model leaves with electronics on every panel, of the loss shown here
  const pl = f?.panelLevel, left = electrical && pl && pl.stringPct > 0 ? r1(year * Math.min(1, pl.yearPct / pl.stringPct)) : null;
  return {
    yearPct: r1(year), months, worst: { month: w + 1, pct: months[w] }, lostPerKwp: year < 100 && year !== free ? (e.annual.clean * year) / (100 - year) : e.annual.noShade - e.annual.clean, electrical,
    stringsInUnits: !electrical && (step("shadeElec") ?? 0) > 0, none: year < 0.1 && months[w] < 0.1, rough: e.series?.from === "codes" && year >= 0.5,
    level: !electrical ? null : year < SHADE_LIMITS.good ? "good" : year <= SHADE_LIMITS.high ? "watch" : "high",
    lightPct: step("nearShade"), stringPct: electrical ? step("shadeElec") : null,
    hours, touched: f ? { n: f.panels.length, of: f.of } : null, panelLevelPct: left,
  };
}

const DIRS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const list = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/** Where a shade caster stands, in words: "something about 7 m to the south, up to 19 m above the panels". */
export function casterText(c: ShadeCaster): string {
  if (c.kind === "panels") return `other panels of the array (${c.pct}% of the shade)`;
  const dir = DIRS[Math.round(c.bearing / 45) % 8];
  const what = c.name ? `"${c.name}"` : "something";
  const where = c.kind === "near" && c.distM < 1.5 ? "right at the panels" : `about ${Math.max(1, Math.round(c.distM))} m to the ${dir} of the panels' middle`;
  return `${what} ${where}${c.aboveM >= 0.5 ? `, up to ${c.aboveM < 10 ? r1(c.aboveM) : Math.round(c.aboveM)} m above them` : ""} (${c.pct}% of the shade)`;
}

/** What the figure of an older version leaves out (team only). */
export const lightOnlyNote = (v: ShadeView) => (v.stringsInUnits
  ? "This percentage is only the light lost to shade. What shaded panels cost their string is counted in the units of this version, but not in this percentage."
  : "Only the light lost is shown for this older version; panels in a string lose more units than that.");
/** With `rough` figures, for everybody. */
export const ROUGH_NOTE = "Single months are approximate here: they come from one day of each month.";

/** For the team only: what the figures say about this design's shade and what would help. Empty when there is little to do. */
export function shadeHints(e: EnergyEstimate | null | undefined, v = shadeView(e)): string[] {
  if (!e || !v || !v.electrical || v.level === "good") return [];
  const out: string[] = [], f = e.shade;
  const bad = v.months.map((p, i) => ({ p, i })).filter((x) => x.p >= Math.max(v.yearPct * 1.3, v.worst.pct * 0.6)).map((x) => x.i);
  if (f && bad.length) {
    const win = f.window[v.worst.month - 1];
    out.push(`When: mostly in ${list(bad.map((i) => MONTHS[i]))} (up to ${v.worst.pct}% in ${MONTHS[v.worst.month - 1]})${win ? `; in ${MONTHS[v.worst.month - 1]} shade falls between ${formatHour(win[0])} and ${formatHour(win[1])}` : ""}.`);
  }
  if (f && f.panels.length) {
    const top = [...f.panels].sort((a, b) => b.lossPct - a.lossPct);
    const most = top.filter((x) => x.lossPct >= Math.max(1, top[0].lossPct * 0.6)).slice(0, 6);
    out.push(`Which panels: ${f.panels.length} of ${f.of} get shade${most.length && most.length < f.of ? `; most on no. ${list(most.map((x) => String(x.i + 1)))} of the 3D model` : ""}.`);
  }
  if (f?.casters?.length) out.push(`What casts it: ${list(f.casters.slice(0, 3).map(casterText))}.`);
  if (v.stringPct !== null && v.lightPct !== null && v.stringPct > v.lightPct) out.push(`The shadow blocks only ${v.lightPct}% of the light; the rest is lost because panels in a string share one current.`);
  if (v.panelLevelPct !== null && v.yearPct - v.panelLevelPct >= 0.5) out.push(`With a micro-inverter or optimiser on every panel about ${v.panelLevelPct}% would be lost instead of ${v.yearPct}%.`);
  const free = f ? f.of - f.panels.length : 0;
  out.push(`Moving the panels out of the shade helps most${free > 0 && f && f.panels.length ? "; else put the shaded panels on a string / MPPT of their own" : ""}: check another place on the roof in the Design Studio.`);
  return out;
}

/** One plain sentence for the customer. */
export function shadeSentence(v: ShadeView): string {
  if (!v.electrical && !v.none) return `Shade takes about ${v.yearPct}% of the light over the year.`;
  if (v.none) return "Shade costs this system practically nothing.";
  const worst = v.worst.pct >= Math.max(1, v.yearPct * 1.2) ? `, most in ${MONTHS[v.worst.month - 1]} (${v.worst.pct}%)` : "";
  return `Shade costs about ${v.yearPct}% of the units a year${worst}. The units shown already count this.`;
}

/** The estimate for pages the customer opens: without the names of objects in the 3D model. */
export function customerEstimate<T extends EnergyEstimate>(e: T | null): T | null {
  if (!e?.shade?.casters?.some((c) => c.name)) return e;
  return { ...e, shade: { ...e.shade, casters: e.shade.casters.map(({ name: _name, ...c }) => c) } };
}
