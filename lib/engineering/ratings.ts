// Standard breaker, isolator and cable sizes shared by the AC, DC and backup sides, and how a design's strings are
// written on the drawings and tables. Pure / isomorphic.
import type { EngineeringDesign, MpptResult } from "./types";

/** Smallest standard size that is large enough; null when none is. */
export const sizeFor = (sizes: number[], min: number) => sizes.find((s) => s >= min - 1e-9) ?? null;

/** Miniature circuit breakers end at 125 A (IEC 60898 / IS/IEC 60898); above that a moulded-case (MCCB) or air (ACB) breaker. */
export const MCBS = [6, 10, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125];
const MCCBS = [160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600];
const ACBS = [2000, 2500, 3200, 4000];

export interface Breaker { kind: "MCB" | "MCCB" | "ACB"; a: number }
/** The AC breaker for a design current (already × 1.25). */
export function acBreaker(designA: number): Breaker {
  const a = sizeFor(MCBS, designA);
  if (a) return { kind: "MCB", a };
  const b = sizeFor(MCCBS, designA);
  return b ? { kind: "MCCB", a: b } : { kind: "ACB", a: sizeFor(ACBS, designA) ?? Math.ceil(designA / 1000) * 1000 };
}
export const breakerText = (b: Breaker, poles: string) =>
  `${poles} ${b.kind} ${b.a} A, ${b.kind === "MCB" ? "C-curve, 10 kA" : "breaking capacity for the fault level at the site"}`;
/** Reads "MCB 32 A" / "MCCB 200 A" back out of a protection text. */
export function breakerOf(text: string): Breaker {
  const m = text.match(/\b(MCB|MCCB|ACB) (\d+) A/);
  return { kind: (m?.[1] as Breaker["kind"]) ?? "MCB", a: m ? Number(m[2]) : 0 };
}

const RCCBS = [25, 40, 63, 80, 100, 125];
/** Residual current protection behind a breaker: an RCCB up to 125 A, above that a relay on the breaker. */
export function residualText(a: number, poles: string) {
  const r = sizeFor(RCCBS, a);
  return r ? `${poles} RCCB ${r} A, 300 mA (where the DISCOM requires it)`
    : `Earth-leakage relay with CBCT on the ${a} A breaker, 300 mA (where the DISCOM requires it)`;
}

/** Cable sizes above the usual list (same derating), used only when the current asks for them: mm², A. */
export const AC_CABLE_AL_BIG: [number, number][] = [[95, 177], [120, 205], [150, 237], [185, 271], [240, 319], [300, 367]];
export const AC_CABLE_CU_BIG: [number, number][] = [[50, 152], [70, 194], [95, 235], [120, 273], [150, 315], [185, 360], [240, 425], [300, 490]];
export const AC_CABLE_FLEX_BIG: [number, number][] = [[50, 119], [70, 152], [95, 185], [120, 214]];
/** Two or more cables side by side heat each other. */
const GROUPED = 0.85;

/** The AC cable for a breaker by current alone: one cable, or the fewest equal runs in parallel. */
export function cableByCurrent(table: [number, number][], a: number): { runs: number; mm2: number; amp: number } {
  for (let runs = 1; ; runs++) {
    const k = runs > 1 ? runs * GROUPED : 1;
    const hit = table.find(([, amp]) => amp * k >= a);
    if (hit || runs >= 100) { const [mm2, amp] = hit ?? table[table.length - 1]; return { runs, mm2, amp: Math.floor(amp * k) }; }
  }
}

/** Backup (EPS) side: one 30 mA RCCB behind the breaker up to 125 A; above that one on each outgoing circuit of the backup DB. */
export function backupResidualText(a: number, poles: string) {
  const r = sizeFor(RCCBS, a);
  return r ? `${poles} RCCB ${r} A, 30 mA, Type A (backup DB — check the inverter's neutral–earth link on backup)`
    : `RCCB 30 mA, Type A, on each outgoing circuit of the backup DB (too large for one RCCB; check the inverter's neutral–earth link on backup)`;
}

/** An earth wire as drawn: "50 mm²", or "2 × 50 mm²" when one runs with each parallel cable. */
export const earthSize = (c: { mm2: number; spec: string }) => `${c.spec.match(/^\d+ × (?=\d+ mm²)/)?.[0] ?? ""}${c.mm2} mm²`;

/** Modules of each string of an MPPT that has any. */
export const stringLengths = (d: Pick<EngineeringDesign, "mppts">, mp: Pick<MpptResult, "index">) =>
  (d.mppts[mp.index]?.strings ?? []).map((s) => s.segments.reduce((a, x) => a + x.count, 0)).filter((n) => n > 0);

/** "2 × 10" for equal strings, "13 + 12" for unequal ones (`old`: a design kept as it was approved). */
export function stringsText(d: Pick<EngineeringDesign, "mppts">, mp: Pick<MpptResult, "index" | "strings" | "seriesMax">, times = " × ", old = false) {
  const n = old ? [] : stringLengths(d, mp);
  return n.length && n.some((x) => x !== n[0]) ? n.join(" + ") : `${mp.strings}${times}${mp.seriesMax}`;
}

/** The same with how many MPPT inputs they use: "1 × 6 + 1 × 6 on 2 MPPTs". */
export const stringsOnMppts = (d: Pick<EngineeringDesign, "mppts">, used: Pick<MpptResult, "index" | "strings" | "seriesMax">[], times = " × ", old = false) =>
  `${allStringsText(d, used, times, old)} on ${used.length} MPPT${used.length > 1 ? "s" : ""}`;

/** Every MPPT's strings in one line; unequal ones in brackets when there are more MPPTs: "(13 + 12) + 1 × 13". */
export function allStringsText(d: Pick<EngineeringDesign, "mppts">, used: Pick<MpptResult, "index" | "strings" | "seriesMax">[], times = " × ", old = false) {
  return used.map((m) => { const t = stringsText(d, m, times, old); return t.includes("+") && used.length > 1 ? `(${t})` : t; }).join(" + ");
}

/** Larger buildings: a three-phase system above 10 kW feeds a building's main board, not a "home" ("house" DB). */
export function siteWords(inv: { phase: 1 | 3 }, r: { acKw: number; rules?: number }) {
  const big = (r.rules ?? RATING_RULES) >= 3 && inv.phase === 3 && r.acKw > 10;
  return big ? { load: "Building load", db: "Main DB", inDb: "main DB", supply: "building supply" } : { load: "Home load", db: "House DB", inDb: "house DB", supply: "house supply" };
}

/** Voltage drop a cable should stay within, % at full sun. */
export const MAX_DROP_PCT = 1.5;

/**
 * Rules a design was approved with. 2 = breakers, isolators and cables above the home sizes, a common breaker for
 * several inverters, lead-acid backup hours at the real discharge rate. 3 = notes and drawings only: string voltage a
 * little below the best is a note, voltage-drop advice names the size, "Building load" on larger systems, the earth
 * lines of many MPPTs joined, the main AC cable in the material list. 4 = one figure for the heat and one for the shade,
 * those of the loss list (lib/energy/loss-summary.ts). An approved version without this mark (approved
 * before) keeps showing what its approved PDF shows.
 */
export const RATING_RULES = 4;
type RulesRow = { lockedAt?: unknown; engineering?: unknown };
export const rulesOf = (v: RulesRow) => (v.lockedAt ? (v.engineering as { ratingRules?: number } | null)?.ratingRules ?? 1 : RATING_RULES);
/** Approved before rules 2: the smaller breaker, isolator and cable choices. */
export const approvedWithOldRatings = (v: RulesRow) => rulesOf(v) < 2;
/** The rules a version is evaluated with (nothing for the current ones). */
export const rulesContext = (v: RulesRow): { oldRatings?: true; rules?: number } => {
  const rules = rulesOf(v);
  return rules >= RATING_RULES ? {} : { rules, ...(rules < 2 ? { oldRatings: true } : {}) };
};
