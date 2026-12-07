// How one module behaves away from STC, using everything a PVsyst .PAN file gives (hand-entered modules
// fall back to typical crystalline-silicon behaviour):
//  • incidence angle modifier (IAM) — reflection off the glass when the sun is low on the panel,
//  • low-light efficiency — how much efficiency drops at 200–800 W/m²,
//  • the one-diode model — module Voc / Vmp at any cell temperature and irradiance,
//  • power tolerance — the "module quality" gain of a positive-only sorted module.
import { irradianceTable } from "@/lib/energy/model";
import type { ModuleSpec, OrientationGroup } from "./types";

const K_B = 8.617333e-5; // Boltzmann constant / q (V/K)
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const D2R = Math.PI / 180;

/** Typical anti-reflective glass when the module has no IAM profile (ASHRAE, b0 = 0.05). */
const ASHRAE_B0 = 0.05;
/** Typical crystalline module efficiency change at low light (%), when the module has no data. */
export const TYPICAL_LOW_LIGHT: [number, number][] = [[800, -0.4], [600, -0.9], [400, -1.6], [200, -3.0]];

const interp = (pts: [number, number][], x: number) => {
  const p = [...pts].sort((a, b) => a[0] - b[0]);
  if (x <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) if (x <= p[i][0]) return p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * (x - p[i - 1][0])) / (p[i][0] - p[i - 1][0]);
  return p[p.length - 1][1];
};

/** Fraction of light that gets through the glass at an angle of incidence (degrees). */
export function iamAt(m: Pick<ModuleSpec, "iam">, deg: number) {
  if (deg >= 90) return 0;
  if (m.iam && m.iam.length >= 3) return Math.max(0, Math.min(1, interp(m.iam, deg)));
  const c = Math.cos(deg * D2R);
  return Math.max(0, Math.min(1, 1 - ASHRAE_B0 * (1 / Math.max(c, 1e-3) - 1)));
}

/** Efficiency change (%) against STC at an irradiance (W/m²). 0 at 1000 W/m² and above. */
export function relEffAt(m: Pick<ModuleSpec, "lowLight">, g: number) {
  if (g >= 1000) return 0;
  const pts: [number, number][] = [...(m.lowLight?.length ? m.lowLight : TYPICAL_LOW_LIGHT), [1000, 0]];
  const lo = Math.min(...pts.map((p) => p[0]));
  if (g < lo) {
    // below the lowest point efficiency falls away faster; extend the last slope, at most double
    const y = interp(pts, lo);
    return Math.max(2 * y, y * (1 + (lo - g) / lo));
  }
  return interp(pts, g);
}

// ---------------------------------------------------------------- one-diode model

type Diode = NonNullable<ModuleSpec["diode"]>;
interface Ref { iphRef: number; i0Ref: number; eg: number; stc: { voc: number; vmp: number; pmp: number } }
const refCache = new WeakMap<object, Ref | null>();

function solveIV(d: Diode, iph: number, i0: number, a: number, rsh: number) {
  // current at a voltage: Newton on g(I) = iph − i0(e^((V+IRs)/a) − 1) − (V+IRs)/rsh − I
  const iAt = (v: number) => {
    let i = iph;
    for (let k = 0; k < 40; k++) {
      const x = (v + i * d.rs) / a, e = Math.exp(Math.min(x, 700));
      const g = iph - i0 * (e - 1) - (v + i * d.rs) / rsh - i;
      const dg = -i0 * e * (d.rs / a) - d.rs / rsh - 1;
      const ni = i - g / dg;
      if (Math.abs(ni - i) < 1e-9) return ni;
      i = ni;
    }
    return i;
  };
  let voc = a * Math.log(iph / i0 + 1); // Newton on the open-circuit equation
  for (let k = 0; k < 50; k++) {
    const e = Math.exp(voc / a);
    const f = iph - i0 * (e - 1) - voc / rsh, df = -(i0 / a) * e - 1 / rsh;
    const nv = voc - f / df;
    if (Math.abs(nv - voc) < 1e-9) { voc = nv; break; }
    voc = nv;
  }
  // maximum power: golden-section search on P(V) in (0, Voc)
  let lo = 0.5 * voc, hi = voc;
  const P = (v: number) => v * iAt(v);
  const r = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - r * (hi - lo), x2 = lo + r * (hi - lo), p1 = P(x1), p2 = P(x2);
  for (let k = 0; k < 60 && hi - lo > 1e-5; k++) {
    if (p1 < p2) { lo = x1; x1 = x2; p1 = p2; x2 = lo + r * (hi - lo); p2 = P(x2); }
    else { hi = x2; x2 = x1; p2 = p1; x1 = hi - r * (hi - lo); p1 = P(x1); }
  }
  const vmp = (lo + hi) / 2;
  return { voc, vmp, pmp: P(vmp) };
}

const gam = (d: Diode, tC: number) => d.gamma + (d.muGamma ?? 0) * (tC - 25);
const rshAt = (d: Diode, g: number) => (d.rsh0 && d.rshExp !== undefined ? d.rsh + (d.rsh0 - d.rsh) * Math.exp((-d.rshExp * g) / 1000) : d.rsh);

function ref(m: ModuleSpec): Ref | null {
  if (!m.diode) return null;
  if (refCache.has(m)) return refCache.get(m)!;
  const d = m.diode;
  let out: Ref | null = null;
  try {
    const rsh = rshAt(d, 1000), a = gam(d, 25) * d.ncs * K_B * 298.15;
    const iphRef = m.isc * (1 + d.rs / rsh);
    const i0Ref = (iphRef - m.voc / rsh) / Math.expm1(m.voc / a);
    const eg = /cdte/i.test(m.tech) ? 1.5 : 1.12;
    if (i0Ref > 0 && Number.isFinite(i0Ref)) {
      const stc = solveIV(d, iphRef, i0Ref, a, rsh);
      if (stc.voc > 0 && stc.vmp > 0 && stc.pmp > 0) out = { iphRef, i0Ref, eg, stc };
    }
  } catch { out = null; }
  refCache.set(m, out);
  return out;
}

/**
 * Module Voc, Vmp and Pmp at a cell temperature and irradiance from the PAN file's one-diode model,
 * scaled so that STC gives exactly the datasheet values. null when the module has no diode model.
 */
export function diodePoint(m: ModuleSpec, cellC: number, g: number) {
  const r = ref(m);
  if (!r || g <= 0) return null;
  const d = m.diode!;
  const T = cellC + 273.15, Tr = 298.15;
  const iph = (g / 1000) * (r.iphRef + ((d.muIscMa ?? m.tkIsc * m.isc * 10) / 1000) * (cellC - 25));
  const i0 = r.i0Ref * (T / Tr) ** 3 * Math.exp((r.eg / (gam(d, cellC) * K_B)) * (1 / Tr - 1 / T));
  const p = solveIV(d, iph, i0, gam(d, cellC) * d.ncs * K_B * T, rshAt(d, g));
  return { voc: (m.voc * p.voc) / r.stc.voc, vmp: (m.vmp * p.vmp) / r.stc.vmp, pmp: (m.wp * p.pmp) / r.stc.pmp };
}

/** Low-light efficiency from the diode model at 25 °C (used to fill the table when the file has none). */
export function diodeLowLight(m: ModuleSpec): [number, number][] | null {
  if (!ref(m)) return null;
  return [800, 600, 400, 200].map((g) => [g, Math.round(((diodePoint(m, 25, g)!.pmp / ((m.wp * g) / 1000)) - 1) * 10000) / 100]);
}

// ---------------------------------------------------------------- optical and low-light losses over a year

/** Effective incidence angles of sky and ground light for a tilt (Brandemuehl & Beckman). */
const skyAngle = (tilt: number) => 59.7 - 0.1388 * tilt + 0.001497 * tilt * tilt;
const groundAngle = (tilt: number) => 90 - 0.5788 * tilt + 0.002693 * tilt * tilt;

export interface ModuleLosses {
  iamPct: number;
  lowLightPct: number;
  /** Module quality (power tolerance): negative = gain. */
  qualityPct: number;
  iamSource: "pan" | "typical";
  lowLightSource: "pan" | "diode" | "typical";
}

/**
 * Year-long losses for the array (weighted by panel count and sunlight): reflection at the glass (IAM),
 * lower efficiency in weak light, and the tolerance gain. The generation estimate itself has none of these.
 */
export function moduleLosses(m: ModuleSpec, groups: Pick<OrientationGroup, "normal" | "tilt" | "count">[], ctx: { lat: number; lng: number; northOffsetDeg: number }, albedo = 0.2): ModuleLosses {
  const ll = m.lowLight?.length ? m.lowLight : diodeLowLight(m) ?? TYPICAL_LOW_LIGHT;
  const mm = { ...m, lowLight: ll };
  let poaAll = 0, iamLost = 0, llLost = 0;
  for (let mo = 0; mo < 12; mo++) {
    const tab = irradianceTable(ctx.lat, ctx.lng, ctx.northOffsetDeg, mo + 1);
    tab.forEach((irr) => {
      if (!irr.up) return;
      for (const g of groups) {
        if (!g.count) continue;
        const n = g.normal;
        const cosI = Math.max(0, n[0] * irr.sun[0] + n[1] * irr.sun[1] + n[2] * irr.sun[2]);
        const t = Math.max(-1, Math.min(1, n[1]));
        const beam = irr.dni * cosI, sky = (irr.dhi * (1 + t)) / 2, gnd = (irr.ghi * albedo * (1 - t)) / 2;
        const poa = beam + sky + gnd;
        if (poa <= 0) continue;
        const thru = beam * iamAt(m, Math.acos(Math.min(1, cosI)) / D2R) + sky * iamAt(m, skyAngle(g.tilt)) + gnd * iamAt(m, groundAngle(g.tilt));
        const w = g.count * DAYS[mo];
        poaAll += poa * w;
        iamLost += (poa - thru) * w;
        llLost += -relEffAt(mm, thru) / 100 * thru * w;
      }
    });
  }
  const lo = m.tolLowPct ?? 0, up = m.tolUpPct;
  return {
    iamPct: poaAll ? (iamLost / poaAll) * 100 : 0,
    lowLightPct: poaAll ? (llLost / (poaAll - iamLost)) * 100 : 0,
    qualityPct: up !== undefined && up > lo ? -(lo + (up - lo) / 4) : 0,
    iamSource: m.iam && m.iam.length >= 3 ? "pan" : "typical",
    lowLightSource: m.lowLight?.length ? "pan" : ll === TYPICAL_LOW_LIGHT ? "typical" : "diode",
  };
}
