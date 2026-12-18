// Facts about an inverter that follow from its ratings: is it really single or three phase (from its AC
// current), its AC voltage, and its efficiency over the day (from the PVsyst efficiency curve).
import { GENERIC_INV_CURVE, scaleCurve } from "@/lib/energy/losschain";
import type { InverterSpec } from "./types";

const SQRT3 = Math.sqrt(3);

/**
 * Single or three phase, judged from the AC current. A single-phase inverter carries P ÷ 230 V; a
 * three-phase one P ÷ (√3 × 400 V), a third of that. `amps` at `kw` (rated current at rated power, or the
 * max current at the max power). Undefined when the current fits neither.
 */
export function phaseFromCurrent(kw: number, amps: number): 1 | 3 | undefined {
  if (!(kw > 0 && amps > 0)) return undefined;
  const r1 = amps / ((kw * 1000) / 230); // ≈ 1 for single phase, ≈ 0.33 for three phase
  if (r1 >= 0.75 && r1 <= 1.6) return 1;
  if (r1 >= 0.25 && r1 <= 0.5) return 3;
  return undefined;
}

/** AC current at rated power for a phase and voltage (A). */
export const acAmps = (kw: number, phase: 1 | 3, volts: number) => (kw * 1000) / (phase === 1 ? volts : SQRT3 * volts);

/** Nominal AC voltage: phase–neutral for single phase, line–line for three phase. */
export const acVolts = (inv: Pick<InverterSpec, "phase" | "acV">) =>
  inv.acV && (inv.phase === 1 ? inv.acV >= 200 && inv.acV <= 260 : inv.acV >= 360 && inv.acV <= 440) ? inv.acV : inv.phase === 1 ? 230 : 415;

/**
 * A saved inverter whose phase does not fit its own AC current (an OND file that says "Tri" for a
 * single-phase model, or a typing slip). Null when they agree or the current can't tell.
 */
export function phaseIssue(inv: Pick<InverterSpec, "phase" | "acKw" | "maxAcA" | "nomAcA" | "maxAcKw">): { looks: 1 | 3; text: string } | null {
  const byNom = inv.nomAcA ? phaseFromCurrent(inv.acKw, inv.nomAcA) : undefined;
  const looks = byNom ?? phaseFromCurrent(inv.maxAcKw ?? inv.acKw, inv.maxAcA);
  if (!looks || looks === inv.phase) return null;
  const amps = inv.nomAcA ?? inv.maxAcA;
  const kw = inv.nomAcA ? inv.acKw : inv.maxAcKw ?? inv.acKw;
  return {
    looks,
    text: `Saved as ${inv.phase === 1 ? "single" : "three"} phase, but its AC current ${amps} A at ${kw} kW is that of a ${looks === 1 ? "single-phase 230 V" : "three-phase 400 V"} inverter (single phase would be ${acAmps(kw, 1, 230).toFixed(1)} A, three phase ${acAmps(kw, 3, 400).toFixed(1)} A). Check the datasheet and correct the phase.`,
  };
}

/** Efficiency (%) at a load (% of rated AC output) from the curve, straight lines between the points. */
export function effAt(curve: [number, number][], loadPct: number): number {
  const c = [...curve].sort((a, b) => a[0] - b[0]);
  if (!c.length) return NaN;
  if (loadPct <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (loadPct <= c[i][0]) { const [x0, y0] = c[i - 1], [x1, y1] = c[i]; return y0 + ((y1 - y0) * (loadPct - x0)) / (x1 - x0); }
  }
  return c[c.length - 1][1];
}

/** European weighted efficiency from a curve: 3 % at 5 % load, 6 % at 10 %, 13 % at 20 %, 10 % at 30 %, 48 % at 50 %, 20 % at 100 %. */
export const EURO_WEIGHTS: [number, number][] = [[5, 0.03], [10, 0.06], [20, 0.13], [30, 0.1], [50, 0.48], [100, 0.2]];
export const euroFromCurve = (curve: [number, number][]) => +EURO_WEIGHTS.reduce((a, [l, w]) => a + w * effAt(curve, l), 0).toFixed(2);

/** The efficiency to use for a year's energy: the weighted (Euro) figure when known, else the curve's, else the max. */
export function yearEff(inv: Pick<InverterSpec, "effPct" | "euroEffPct" | "effCurve">): { pct: number; from: "euro" | "curve" | "max" } {
  if (inv.euroEffPct && inv.euroEffPct > 80) return { pct: inv.euroEffPct, from: "euro" };
  if (inv.effCurve && inv.effCurve.length >= 3) return { pct: euroFromCurve(inv.effCurve), from: "curve" };
  return { pct: inv.effPct, from: "max" };
}

/**
 * The efficiency curve the energy calculation runs the inverter on, [% of rated AC output, %]: the OND file's own
 * curve; else the generic string-inverter curve scaled to the datasheet's European efficiency; else scaled to its
 * maximum efficiency (generic peak 97.6 %).
 */
export function inverterCurve(inv: Pick<InverterSpec, "effPct" | "euroEffPct" | "effCurve">): { curve: [number, number][]; from: "ond" | "euro" | "max"; euroPct: number } {
  if (inv.effCurve && inv.effCurve.length >= 3) {
    const curve = [...inv.effCurve].filter(([x, y]) => x > 0 && y > 0).sort((a, b) => a[0] - b[0]);
    if (curve.length >= 3) return { curve, from: "ond", euroPct: euroFromCurve(curve) };
  }
  if (inv.euroEffPct && inv.euroEffPct > 80) return { curve: scaleCurve(GENERIC_INV_CURVE, inv.euroEffPct), from: "euro", euroPct: inv.euroEffPct };
  const curve = scaleCurve(GENERIC_INV_CURVE, inv.effPct > 80 ? inv.effPct : 97.6, true);
  return { curve, from: "max", euroPct: euroFromCurve(curve) };
}

/** Plain-words derating from the file: full / rated / limited power by temperature. */
export function derateText(inv: Pick<InverterSpec, "acKw" | "maxAcKw" | "derate">): string | null {
  const d = inv.derate;
  if (!d) return null;
  const parts: string[] = [];
  if (inv.maxAcKw && inv.maxAcKw > inv.acKw && d.fullC !== undefined) parts.push(`${inv.maxAcKw} kW up to ${d.fullC} °C`);
  if (d.nomC !== undefined) parts.push(`${inv.acKw} kW up to ${d.nomC} °C`);
  if (d.limC !== undefined && d.limKw !== undefined) parts.push(`${d.limKw} kW at ${d.limC} °C`);
  if (d.offC !== undefined) parts.push(`stops above ${d.offC} °C`);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Below this a per-MPPT current can't take even one string of today's panels (a 182/210 mm cell panel
 * has Isc 13.5–18 A), so a file figure that only gets this low by dividing it over the MPPTs is a
 * per-MPPT figure — Deye, for one, writes its per-MPPT short-circuit limit (19.5 A) in IMaxDC.
 */
export const MIN_MPPT_A = 12.5;
/** Usable input current from a per-MPPT short-circuit limit (Deye: 13 A input, 19.5 A Isc). Low on purpose: going over it only clips a little. */
export const ISC_TO_INPUT = 1.5;

/** Is a file's DC current (IMaxDC) per MPPT rather than for all inputs? */
export const dcFileIsPerMppt = (fileA: number | undefined, mppt: number) =>
  fileA !== undefined && mppt > 1 && fileA >= MIN_MPPT_A && fileA / mppt < MIN_MPPT_A;

/** Per-MPPT limits when the file's figure is the per-MPPT short-circuit limit. */
export const perMpptFromIsc = (iscA: number) => ({ maxIscA: iscA, maxInputA: +(iscA / ISC_TO_INPUT).toFixed(1) });

export const dcNoteText = (fileA: number, mppt: number, input: number) =>
  `The file's ${fileA} A DC current can't be for all ${mppt} MPPTs together (${(fileA / mppt).toFixed(1)} A each is less than one string of any panel above 400 W), so it is read as the short-circuit limit per MPPT, as Deye datasheets give it. Usable input ${input} A per MPPT (${fileA} ÷ ${ISC_TO_INPUT}) — check the datasheet.`;

/**
 * A saved inverter whose per-MPPT current was worked out by dividing the file's figure over the MPPTs
 * and came out too low for one string (imported before the per-MPPT reading). Null when fine.
 */
export function dcIssue(inv: Pick<InverterSpec, "dcTotalA" | "dcPerMppt" | "mpptCount" | "maxInputA" | "maxIscA">): { maxIscA: number; maxInputA: number; text: string } | null {
  const f = inv.dcTotalA;
  if (!f || inv.dcPerMppt || !dcFileIsPerMppt(f, inv.mpptCount)) return null;
  if (Math.abs(inv.maxInputA - f / inv.mpptCount) > 0.15 || inv.maxIscA >= MIN_MPPT_A * 1.25) return null; // edited by hand since
  const fix = perMpptFromIsc(f);
  return { ...fix, text: `Saved with ${inv.maxInputA} A per MPPT (Isc ${inv.maxIscA} A) — the file's ${f} A split over ${inv.mpptCount} MPPTs. That is less than one string of a modern panel; the datasheet most likely gives ${f} A per MPPT (Isc), with about ${fix.maxInputA} A usable input.` };
}

/** Most PV to put on an inverter when the datasheet's "max PV input power" is not known. */
export const PV_PER_AC = 1.4;
/**
 * PVsyst's PMaxDC is the inverter's DC input power; some makers write the datasheet's "max PV input power"
 * there (Deye: 6.5 kWp on 5 kW), others just the DC rating (PVBLINK 3.3K: 3.3 on 3.3 kW). The latter is
 * not a limit on the PV array, so it isn't used as one.
 */
export const pmaxDcIsOnlyRating = (pMaxDcKw: number | undefined, acKw: number | undefined) => !!(pMaxDcKw && acKw && pMaxDcKw <= acKw * 1.05);

export const pvNoteText = (pMaxDcKw: number, acKw: number) =>
  `The file's max DC power ${pMaxDcKw} kW is only the inverter's DC input rating (its AC is ${acKw} kW), not the most PV it takes, so the design allows ${+(acKw * PV_PER_AC).toFixed(2)} kWp (${PV_PER_AC} × AC). Enter the datasheet's "Max PV input power" if it says otherwise.`;

/** A saved OND inverter whose max PV power is just its DC rating (imported before this was read right). */
export function pvIssue(inv: Pick<InverterSpec, "source" | "acKw" | "maxDcKw" | "pvNote">): { maxDcKw: number; text: string } | null {
  if (inv.source !== "ond" || inv.pvNote || !pmaxDcIsOnlyRating(inv.maxDcKw, inv.acKw)) return null;
  const to = +(inv.acKw * PV_PER_AC).toFixed(2);
  return { maxDcKw: to, text: `Max PV power saved as ${inv.maxDcKw} kWp — the file's DC input rating, the same as its ${inv.acKw} kW AC — so any design above DC/AC 1.0 fails. Datasheets usually allow 1.3–1.5 × AC; ${to} kWp is used if you don't enter the datasheet figure.` };
}
