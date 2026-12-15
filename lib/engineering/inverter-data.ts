// Facts about an inverter that follow from its ratings: is it really single or three phase (from its AC
// current), its AC voltage, and its efficiency over the day (from the PVsyst efficiency curve).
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

/** Plain-words derating from the file: full / rated / limited power by temperature. */
export function derateText(inv: Pick<InverterSpec, "acKw" | "maxAcKw" | "derate">): string | null {
  const d = inv.derate;
  if (!d) return null;
  const parts: string[] = [];
  if (inv.maxAcKw && d.fullC !== undefined) parts.push(`${inv.maxAcKw} kW up to ${d.fullC} °C`);
  if (d.nomC !== undefined) parts.push(`${inv.acKw} kW up to ${d.nomC} °C`);
  if (d.limC !== undefined && d.limKw !== undefined) parts.push(`${d.limKw} kW at ${d.limC} °C`);
  if (d.offC !== undefined) parts.push(`stops above ${d.offC} °C`);
  return parts.length ? parts.join(" · ") : null;
}
