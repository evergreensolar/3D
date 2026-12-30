// Electrical design engine for a rooftop PV system: orientation groups, automatic stringing per MPPT,
// voltage/current checks against the inverter, mismatch and clipping losses, cable sizing, protection,
// earthing plan and bill of materials. Pure / isomorphic (no DB, no DOM).
//
// Conventions follow IEC 62548 / IS 16221 practice used for Indian rooftop systems:
//   • string Voc at the coldest cell temperature must stay below the inverter's max DC voltage,
//   • string Vmp at the hottest cell temperature must stay above the MPPT minimum,
//   • DC design current = 1.25 × Isc, string fuses only with ≥ 3 strings in parallel (1.5–2.4 × Isc),
//   • voltage drop ≤ 1.5 % DC and ≤ 1.5 % AC at full power (the energy lost in the cables over a year follows I², so it
//     is about half of that; it is a step of the loss chain).
// The generation of the design is the estimate's PVsyst-style chain with this design's module, mounting, strings,
// cables and inverter (sim.ts designYield): one chain, every step once.
import { irradianceTable, MODEL_REV, panelPoa, readEstimate, REFERENCE, tiltAzimuth, type EnergyEstimate } from "@/lib/energy/model";
import { p90Factor, ucFor, type LossKey, type LossStep } from "@/lib/energy/losschain";
import { heatLossPct, text1 } from "@/lib/energy/loss-summary";
import { bifacialResult, FLUSH_MAX_M, mountOf } from "./bifacial";
import { baseDcParams, designSky, dcRun, diodePoint, isNType, moduleDcParams, moduleLid, moduleLossesFromRun, type DcGroup } from "./module-model";
import { compassPoint } from "@/lib/scene/sun";
import {
  cellTemp, designYield, estimateAssumptions, fmtHour, moduleV, mpptVoltage, nominalDcV, stepRatios, thermal, DEFAULT_NOCT,
  type DesignYield, type DesignYieldModel,
} from "./sim";
import { acAmps, acVolts, derateText, inverterCurve, phaseIssue, yearEff } from "./inverter-data";
import { acBreaker, breakerText, cableByCurrent, residualText, stringsText, AC_CABLE_AL_BIG, AC_CABLE_CU_BIG, AC_CABLE_FLEX_BIG, MAX_DROP_PCT, MCBS, RATING_RULES } from "./ratings";
import { evaluateBattery, inverterBomItem, resolveBackup, resolveLoad, suggestBattery, type BatteryEval } from "./battery";
import type {
  BomLine, CableSize, Check, CheckLevel, EngineeringDesign, EngineeringResult, InverterSpec, ModuleSpec,
  BatterySpec, MpptInput, MpptResult, OrientationGroup, PvString, SiteBackup, SystemType,
} from "./types";
import { takesBattery } from "./types";

declare module "./types" {
  interface EngineeringResult {
    /** The design's PVsyst-style loss chain (GlobHor → E_Grid, per kWp, every step once); absent without an energy estimate. */
    chain?: LossStep[];
    /** What the design changes in the estimate's energy (applied by adjustedYield to any estimate). */
    yieldModel?: DesignYieldModel;
  }
}

export const RHO_CU = 0.0225; // Ω·mm²/m, copper at ~70 °C
export const RHO_AL = 0.036; // Ω·mm²/m, aluminium at ~70 °C
export const WB_SITE = { minC: 5, maxAmbC: 42 }; // West Bengal plains: coldest morning, hottest afternoon
const CELL_RISE = 28; // °C above ambient at full sun (roof-mounted, ventilated)

const NAMES: Record<string, string> = { N: "North", NNE: "North-northeast", NE: "Northeast", ENE: "East-northeast", E: "East", ESE: "East-southeast", SE: "Southeast", SSE: "South-southeast", S: "South", SSW: "South-southwest", SW: "Southwest", WSW: "West-southwest", W: "West", WNW: "West-northwest", NW: "Northwest", NNW: "North-northwest" };
export const directionName = (az: number) => NAMES[compassPoint(az)] ?? compassPoint(az);

// ---------------------------------------------------------------- earthing conductors (company standard)

const CU_SIZES = [4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150];
/** A 19 × 3 mm GI strip earths about as well as this copper size (steel against copper, IS 3043 k factors). */
const STRIP_AS_CU = 22;
/** DC / AC equipment earth and LA down conductor for the chosen material; `runs` AC cables in parallel get one earth wire each. */
export function earthConductors(material: "copper" | "gi", acMm2: number, runs = 1) {
  const stripOk = (runs * acMm2) / 2 <= STRIP_AS_CU;
  if (material === "gi") {
    const strip = "19 × 3 mm GI strip";
    return { dcMm2: 57, acMm2: 57, laMm2: 57, dc: strip, ac: strip, la: strip, acBumped: false, stripOk, short: "19 × 3 mm GI strip for DC, AC and LA earth" };
  }
  // 4 mm² Cu is enough while the AC phase conductor is small; above 10 mm² follow IS 3043 (≥ half the phase size)
  const acNeed = acMm2 > 10 ? CU_SIZES.find((x) => x >= acMm2 / 2) ?? 150 : 4;
  const n = runs > 1 ? `${runs} × ` : "";
  return {
    dcMm2: 4, acMm2: acNeed, laMm2: 10, stripOk,
    dc: "4 mm² Cu, green, PVC insulated", ac: `${n}${acNeed} mm² Cu, green, PVC insulated${n ? " (one with each parallel main cable)" : ""}`, la: "10 mm² Cu",
    acBumped: acNeed > 4, short: `${acNeed > 4 ? `4 / ${n}${acNeed}` : "4"} mm² Cu green earth wire, 10 mm² Cu for LA`,
  };
}

// ---------------------------------------------------------------- orientation groups

/**
 * Groups panels by orientation (tilt within 4°, facing within 12°) and, when each panel's height above the roof is
 * known, by how it is mounted: flush on the roof / tin shed vs on a raised structure (they run at different
 * temperatures and only raised bifacial panels get rear light). Returns groups + each panel's group id.
 */
export function orientationGroups(normals: [number, number, number][], northOffsetDeg: number, heights?: (number | null)[]): { groups: OrientationGroup[]; of: string[] } {
  const groups: (OrientationGroup & { sx: number; sy: number; sz: number; hs: number[] })[] = [];
  const of: string[] = [];
  normals.forEach((n, i) => {
    const { tilt, azimuth } = tiltAzimuth(n, northOffsetDeg);
    const flat = tilt < 3;
    const h = heights?.[i] ?? null;
    const mount = h === null ? undefined : h < FLUSH_MAX_M ? "flush" as const : "elevated" as const;
    let g = groups.find((x) => x.mount === mount && Math.abs(x.tilt - tilt) <= 4 && (flat || x.tilt < 3 || Math.abs(((x.azimuth - azimuth + 540) % 360) - 180) <= 12));
    if (!g) {
      g = { id: String.fromCharCode(65 + groups.length), label: "", tilt, azimuth, count: 0, normal: n, sx: 0, sy: 0, sz: 0, hs: [], ...(mount ? { mount } : {}) };
      groups.push(g);
    }
    g.count++; g.sx += n[0]; g.sy += n[1]; g.sz += n[2];
    if (h !== null) g.hs.push(h);
    of.push(g.id);
  });
  // say how each group is mounted only when the site has both kinds
  const mixed = new Set(groups.map((g) => g.mount ?? "?")).size > 1;
  return {
    groups: groups.map(({ sx, sy, sz, hs, ...g }) => {
      const l = Math.hypot(sx, sy, sz) || 1;
      const normal: [number, number, number] = [sx / l, sy / l, sz / l];
      const ta = tiltAzimuth(normal, northOffsetDeg);
      const tilt = Math.round(ta.tilt), azimuth = Math.round(ta.azimuth) % 360;
      const sorted = [...hs].sort((a, b) => a - b);
      const heightM = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10 : null;
      const how = !mixed || !g.mount ? "" : g.mount === "flush" ? " · flush (on roof / shed)" : ` · raised${heightM !== null ? ` ${heightM} m` : ""}`;
      return { ...g, normal, tilt, azimuth, ...(g.mount ? { heightM } : {}), label: (tilt < 3 ? `Flat ${tilt}°` : `${directionName(azimuth)} ${tilt}°`) + how };
    }),
    of,
  };
}

// ---------------------------------------------------------------- temperatures & string limits

/** Within a quarter of the inverter's best voltage: "a little below" it. Further away the note says only "below". */
const nearBestV = (v: number, inv: InverterSpec) => v >= nominalDcV(inv) * 0.75;

export function stringLimits(m: ModuleSpec, inv: InverterSpec, site = WB_SITE) {
  const cold = site.minC, hot = site.maxAmbC + CELL_RISE;
  // the Voc limit always uses the datasheet coefficient (what inspectors check against)
  const vocCold = m.voc * (1 + (m.tkVoc / 100) * (cold - 25));
  // Vmp moves with temperature roughly like Pmax minus the small current gain; a PAN diode model gives it directly
  const tkVmp = m.tkPmax - m.tkIsc;
  const dHot = m.diode ? diodePoint(m, hot, 1000) : null, dCold = m.diode ? diodePoint(m, cold, 1000) : null;
  const vmpHot = dHot?.vmp ?? m.vmp * (1 + (tkVmp / 100) * (hot - 25));
  const vmpCold = dCold?.vmp ?? m.vmp * (1 + (tkVmp / 100) * (cold - 25));
  const maxV = Math.min(inv.maxDcV, m.maxSystemV);
  const nMax = Math.max(0, Math.floor((maxV * 0.98) / vocCold)); // 2 % margin
  const nMppt = Math.max(0, Math.floor(inv.mpptMaxV / vmpCold));
  const nMin = Math.max(1, Math.ceil(inv.mpptMinV / vmpHot), Math.ceil(inv.startV / (m.voc * (1 + (m.tkVoc / 100) * (hot - 25)))));
  const maxParallel = Math.max(1, Math.min(inv.stringsPerMppt, Math.floor(inv.maxIscA / m.isc + 1e-9)));
  return { vocCold, vmpHot, vmpCold, cellHotC: hot, nMax, nMppt, nHi: Math.max(1, Math.min(nMax, nMppt || nMax)), nMin, maxParallel };
}

// ---------------------------------------------------------------- automatic stringing

const split = (n: number, parts: number) => Array.from({ length: parts }, (_, i) => Math.floor(n / parts) + (i < n % parts ? 1 : 0));

/** MPPTs for each direction, from the number of strings each needs: one at least, spare ones to the fullest. */
function mpptShare(need: number[], slots: number) {
  const share = need.map(() => 1);
  let free = slots - need.length;
  while (free > 0) {
    // give a spare MPPT to the group with the most strings per MPPT (if it has more than one string)
    let best = -1, bestLoad = 1;
    need.forEach((n, i) => { const load = n / share[i]; if (load > bestLoad && share[i] < n) { best = i; bestLoad = load; } });
    if (best < 0) break;
    share[best]++; free--;
  }
  return share;
}

/**
 * Suggests strings for every MPPT of `inverterCount` identical inverters. Several inverters get about the same PV
 * power each; then, inside an inverter, one orientation per MPPT when there are enough MPPTs, otherwise equal-length
 * strings of each orientation in parallel, and as a last resort one series string across orientations (flagged by the checks).
 */
export function autoStrings(groups: OrientationGroup[], m: ModuleSpec, inv: InverterSpec, inverterCount = 1, site = WB_SITE): MpptInput[] {
  const nInv = Math.max(1, inverterCount), one = fillStrings(groups, m, inv, nInv, site);
  return nInv > 1 ? shareInverters(one, groups, stringLimits(m, inv, site), inv.mpptCount, nInv) : one;
}

/**
 * The best of the plain plan and plans that deal the strings out over the inverters, with fewer or more strings:
 * first no overfull or mixed MPPT, no too short string and no empty inverter, then the fullest inverter as low as it
 * goes and the others about the same, equal strings in parallel, and few strings.
 */
function shareInverters(plain: MpptInput[], groups: OrientationGroup[], L: ReturnType<typeof stringLimits>, perInv: number, nInv: number): MpptInput[] {
  const gs = groups.filter((g) => g.count > 0).sort((a, b) => b.count - a.count);
  const total = gs.reduce((a, g) => a + g.count, 0);
  if (!total) return plain;
  const score = (plan: MpptInput[]) => {
    let over = 0, mixed = 0, short = 0, unequal = 0, strings = 0;
    const load = Array<number>(nInv).fill(0);
    plan.forEach((mp, i) => {
      const n = mp.strings.map(seriesOf);
      load[Math.floor(i / perInv)] += n.reduce((a, b) => a + b, 0);
      strings += n.length;
      over += Math.max(0, n.length - L.maxParallel);
      short += n.filter((x) => x < L.nMin).length;
      if (new Set(mp.strings.flatMap((x) => x.segments.map((q) => q.group))).size > 1) mixed++;
      if (new Set(n).size > 1) unequal++;
    });
    const most = Math.max(...load), avg = total / nInv, off = load.reduce((a, x) => a + Math.abs(x - avg), 0) / total;
    const steps = (x: number) => Math.max(0, Math.ceil((x - 0.05) / 0.05 - 1e-9)); // within 5 % is even
    return [over, mixed, short, load.filter((x) => !x).length, steps(most / avg - 1), steps(off), unequal, strings, most];
  };
  const less = (a: number[], b: number[]) => { const i = a.findIndex((x, k) => x !== b[k]); return i >= 0 && a[i] < b[i]; };
  let best = plain, bestScore = score(plain);
  // from as few strings as the voltage allows, one more each time for the direction with the longest strings
  const parts = gs.map((g) => Math.max(1, Math.ceil(g.count / L.nHi)));
  const room = perInv * nInv * L.maxParallel;
  for (;;) {
    const all = gs.flatMap((g, i) => split(g.count, parts[i]).map((n) => ({ g: g.id, n })));
    // longest first, or one direction after the other
    for (const list of [[...all].sort((a, b) => b.n - a.n), all]) {
      const on = Array.from({ length: nInv }, () => new Map<string, number[]>());
      const load = Array<number>(nInv).fill(0);
      for (const { g, n } of list) {
        const fits = (i: number) => {
          let need = on[i].has(g) ? 0 : 1;
          on[i].forEach((x, id) => { need += Math.ceil((x.length + (id === g ? 1 : 0)) / L.maxParallel); });
          return need <= perInv;
        };
        const free = load.map((_, i) => i).filter(fits), from = free.length ? free : load.map((_, i) => i);
        const i = from.reduce((a, b) => (load[b] < load[a] || (load[b] === load[a] && on[b].has(g) && !on[a].has(g)) ? b : a));
        on[i].set(g, [...(on[i].get(g) ?? []), n]);
        load[i] += n;
      }
      const plan = on.flatMap((x) => {
        const mppts: MpptInput[] = Array.from({ length: perInv }, () => ({ strings: [] }));
        const mine = [...x].map(([g, ns]) => ({ g, ns: [...ns].sort((a, b) => b - a) }));
        const share = mpptShare(mine.map((q) => q.ns.length), perInv);
        let slot = 0;
        mine.forEach(({ g, ns }, k) => {
          let t = 0;
          for (const c of split(ns.length, share[k])) { for (const n of ns.slice(t, t + c)) mppts[slot % perInv].strings.push({ segments: [{ group: g, count: n }] }); t += c; slot++; }
        });
        return mppts;
      });
      const sc = score(plan);
      if (less(sc, bestScore)) { best = plan; bestScore = sc; }
    }
    const k = gs.reduce((a, g, i) => (Math.floor(g.count / (parts[i] + 1)) >= L.nMin && (a < 0 || g.count / parts[i] > gs[a].count / parts[a]) ? i : a), -1);
    if (k < 0 || all.length >= room) return best;
    parts[k]++;
  }
}

/** Strings over all MPPTs in turn, without looking at which inverter they belong to. */
function fillStrings(groups: OrientationGroup[], m: ModuleSpec, inv: InverterSpec, inverterCount: number, site: typeof WB_SITE): MpptInput[] {
  const L = stringLimits(m, inv, site);
  const slots = inv.mpptCount * Math.max(1, inverterCount);
  const mppts: MpptInput[] = Array.from({ length: slots }, () => ({ strings: [] }));
  const gs = [...groups].filter((g) => g.count > 0).sort((a, b) => b.count - a.count);
  if (!gs.length) return mppts;

  const stringsFor = (count: number) => {
    let s = Math.max(1, Math.ceil(count / L.nHi));
    while (s < count && Math.floor(count / s) > L.nHi) s++;
    return s;
  };

  if (gs.length <= slots) {
    // MPPTs per group, proportional to the number of strings each group needs
    const need = gs.map((g) => stringsFor(g.count));
    const share = mpptShare(need, slots);
    let slot = 0;
    gs.forEach((g, i) => {
      const strings = split(g.count, Math.max(need[i], share[i]));
      const perMppt = split(strings.length, share[i]);
      let k = 0;
      for (let j = 0; j < share[i]; j++, slot++) {
        for (let t = 0; t < perMppt[j]; t++, k++) mppts[slot].strings.push({ segments: [{ group: g.id, count: strings[k] }] });
      }
    });
    return mppts;
  }

  // More orientations than MPPTs: try equal-length parallel strings per MPPT (e.g. east + west on one MPPT)
  const total = gs.reduce((s, g) => s + g.count, 0);
  if (slots === 1 && L.maxParallel >= gs.length && gs.every((g) => g.count === gs[0].count) && gs[0].count <= L.nHi) {
    mppts[0].strings = gs.map((g) => ({ segments: [{ group: g.id, count: g.count }] }));
    return mppts;
  }
  if (slots === 1 && total <= L.nHi) {
    mppts[0].strings = [{ segments: gs.map((g) => ({ group: g.id, count: g.count })) }];
    return mppts;
  }
  // otherwise spread the groups over the MPPTs by size, each group split into strings
  const load = mppts.map(() => 0);
  for (const g of gs) {
    const i = load.indexOf(Math.min(...load));
    for (const c of split(g.count, stringsFor(g.count))) mppts[i].strings.push({ segments: [{ group: g.id, count: c }] });
    load[i] += g.count;
  }
  return mppts;
}

// ---------------------------------------------------------------- losses

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** POA (W/m²) per group, month (0–11) and half-hour of the representative day. */
export function poaTable(groups: OrientationGroup[], ctx: { lat: number; lng: number; northOffsetDeg: number }) {
  const out: Record<string, number[][]> = {};
  const tables = Array.from({ length: 12 }, (_, m) => irradianceTable(ctx.lat, ctx.lng, ctx.northOffsetDeg, m + 1));
  for (const g of groups) out[g.id] = tables.map((t) => t.map((irr) => panelPoa(g.normal, irr, 0, 0.2)));
  return out;
}

/** Bypass-diode-aware power of one string (relative units: panels × W/m²). */
function stringPower(s: PvString, poa: Record<string, number>) {
  const segs = s.segments.filter((x) => x.count > 0);
  if (!segs.length) return { actual: 0, ideal: 0 };
  const ideal = segs.reduce((a, x) => a + x.count * (poa[x.group] ?? 0), 0);
  // the string current settles at one segment's level; brighter panels run at that current,
  // darker ones are bypassed — the string picks the best option.
  let actual = 0;
  for (const t of segs) {
    const level = poa[t.group] ?? 0;
    const active = segs.filter((x) => (poa[x.group] ?? 0) >= level - 1e-9).reduce((a, x) => a + x.count, 0);
    actual = Math.max(actual, active * level);
  }
  return { actual, ideal };
}

const seriesOf = (s: PvString) => s.segments.reduce((a, x) => a + x.count, 0);

/** Mismatch loss of one MPPT (fraction): orientation mixing in series + unequal parallel string lengths. */
export function mpptMismatch(mp: MpptInput, poa: Record<string, number[][]>, m: ModuleSpec) {
  const strings = mp.strings.filter((s) => seriesOf(s) > 0);
  if (!strings.length) return 0;
  let act = 0, ideal = 0;
  const nMin = Math.min(...strings.map(seriesOf));
  const parFactor = strings.map((s) => { const n = seriesOf(s); return n === nMin ? 1 : Math.min(1, (m.isc / m.imp) * (nMin / n)); });
  for (let mo = 0; mo < 12; mo++) {
    const hours = Object.values(poa)[0]?.[mo]?.length ?? 0;
    for (let h = 0; h < hours; h++) {
      const at: Record<string, number> = {};
      for (const id in poa) at[id] = poa[id][mo][h];
      strings.forEach((s, i) => {
        const p = stringPower(s, at);
        act += p.actual * parFactor[i] * DAYS[mo];
        ideal += p.ideal * DAYS[mo];
      });
    }
  }
  return ideal > 0 ? Math.max(0, 1 - act / ideal) : 0;
}

/** Legacy (not used by evaluate): energy clipped on the stored average-day AC profile. The design chain clips half hour by half hour on the clear / cloudy mixture (sim.ts designYield). */
export function clippingLoss(e: EnergyEstimate | null, kwp: number, acKw: number, sunny = false) {
  if (!e || !kwp || !acKw) return 0;
  const prof = sunny && e.profileClear ? e.profileClear : e.profile;
  let tot = 0, clip = 0;
  prof.forEach((row, mo) => row.forEach((p) => { const kw = p * kwp; tot += kw * DAYS[mo]; clip += Math.max(0, kw - acKw) * DAYS[mo]; }));
  return tot ? clip / tot : 0;
}

// ---------------------------------------------------------------- cables & protection

const STD = (sizes: number[], min: number) => sizes.find((s) => s >= min - 1e-9) ?? sizes[sizes.length - 1];
const FUSES = [10, 12, 15, 16, 20, 25, 30, 32];
const ISOLATORS_OLD = [16, 20, 25, 32, 40, 50, 63];
const ISOLATORS = [...ISOLATORS_OLD, 80, 100, 125, 160, 200, 250, 315];
/** DC voltage class of isolators and fuses. */
const dcClass = (v: number) => (v > 1000 ? "1500" : v > 600 ? "1000" : "600");
const DC_CABLE: [number, number][] = [[4, 44], [6, 57], [10, 79], [16, 104]]; // mm², A (EN 50618, on tray, derated)
const AC_CABLE: [number, number][] = [[2.5, 24], [4, 32], [6, 41], [10, 57], [16, 76], [25, 101], [35, 125]]; // Cu, multicore
const AC_CABLE_AL: [number, number][] = [[4, 25], [6, 32], [10, 44], [16, 59], [25, 78], [35, 96], [50, 116], [70, 145]]; // Al XLPE armoured, multicore, in air (IS 7098, derated)
const AC_CABLE_FLEX: [number, number][] = [[1.5, 15], [2.5, 20], [4, 27], [6, 34], [10, 46], [16, 62], [25, 80], [35, 99]]; // Cu flexible multicore PVC (IS 694, derated)
export const DC_SIZES = DC_CABLE.map(([s]) => s).concat([16]);

export type AcCableType = "al" | "cu" | "cu-flex";
export const AC_CABLE_TYPES: Record<AcCableType, { label: string; metal: "Al" | "Cu"; spec: string; table: [number, number][]; big: [number, number][] }> = {
  al: { label: "Aluminium armoured (XLPE)", metal: "Al", spec: "Al XLPE armoured, 1.1 kV (IS 7098)", table: AC_CABLE_AL, big: AC_CABLE_AL_BIG },
  cu: { label: "Copper armoured (XLPE)", metal: "Cu", spec: "Cu XLPE armoured, 1.1 kV (IS 7098)", table: AC_CABLE, big: AC_CABLE_CU_BIG },
  "cu-flex": { label: "Copper flexible (unarmoured)", metal: "Cu", spec: "Cu flexible PVC, 1.1 kV (IS 694), in conduit", table: AC_CABLE_FLEX, big: AC_CABLE_FLEX_BIG },
};
/** Cores of the AC cable: phase(s) + neutral, optionally with an earth core. */
export const acCoreChoices = (phase: 1 | 3) => (phase === 1 ? ["2C", "3C"] : ["3.5C", "4C", "5C"]);

function pickCable(table: [number, number][], designA: number, dropOf: (mm2: number) => number, maxDrop: number) {
  for (const [mm2, amp] of table) if (amp >= designA && dropOf(mm2) <= maxDrop) return mm2;
  return table[table.length - 1][0];
}

const dropText = (pct: number, m: number, mm2: number, metal: string) => `${pct.toFixed(2)} % over ${m} m with ${mm2} mm² ${metal}, above the ${MAX_DROP_PCT} % limit.`;
/** What to do about a voltage drop above the limit: the smallest larger size that meets it, else a shorter run. */
function dropAdvice(table: [number, number][], now: number, designA: number, dropOf: (mm2: number) => number, beyond: [number, number][] = []) {
  const bigger = table.filter(([mm2, amp]) => mm2 > now && amp >= designA);
  const fit = bigger.find(([mm2]) => dropOf(mm2) <= MAX_DROP_PCT);
  const pct = (mm2: number) => `${dropOf(mm2).toFixed(2)} %`;
  // a size above the ones offered here
  const more = fit ? undefined : beyond.find(([mm2, amp]) => mm2 > now && amp >= designA && dropOf(mm2) <= MAX_DROP_PCT);
  if (more) return `${more[0]} mm² would meet it (${pct(more[0])}), but it is above the sizes offered here: shorten the run, or have the cable sized by an engineer.`;
  if (!fit) return bigger.length ? `Even ${bigger[bigger.length - 1][0]} mm² gives ${pct(bigger[bigger.length - 1][0])}: shorten the run.` : "No larger size in the list: shorten the run.";
  const short = bigger.filter(([mm2]) => mm2 < fit[0]).map(([mm2]) => `${mm2} mm² still gives ${pct(mm2)}`);
  return `Use ${fit[0]} mm² (${pct(fit[0])})${short.length ? `; ${short.join(", ")}` : ""}. Or shorten the run.`;
}

// ---------------------------------------------------------------- panel size vs the 3D model

/** Panel size measured in the 3D model, mm (median over panels); `varies` when the model mixes sizes. */
export interface ModelPanelSize { longMm: number; shortMm: number; varies: boolean; sizes: string[] }

/**
 * Does the module's datasheet size match the panels drawn in the model? (± max(25 mm, 1.5 %))
 * A model panel 30–110 mm smaller on both sides is the datasheet module measured on its glass (the frame was
 * not found in the model, e.g. panels found by their glass material) — accepted, with `glass` set.
 */
export function panelSizeMatch(m: Pick<ModuleSpec, "lengthMm" | "widthMm">, model: ModelPanelSize | null | undefined) {
  if (!model) return { ok: true, dLong: 0, dShort: 0, glass: false };
  const L = Math.max(m.lengthMm, m.widthMm), W = Math.min(m.lengthMm, m.widthMm);
  const dLong = Math.round(model.longMm - L), dShort = Math.round(model.shortMm - W);
  const tol = (x: number) => Math.max(25, x * 0.015);
  if (Math.abs(dLong) <= tol(L) && Math.abs(dShort) <= tol(W)) return { ok: true, dLong, dShort, glass: false };
  const inset = (d: number) => d <= -30 && d >= -110;
  if (inset(dLong) && inset(dShort)) return { ok: true, dLong, dShort, glass: true };
  return { ok: false, dLong, dShort, glass: false };
}

// ---------------------------------------------------------------- evaluation

export interface EvalContext { lat: number; lng: number; northOffsetDeg: number; energy: EnergyEstimate | null; panelsAvailable: number; shadingPct?: number | null;
  /** String-wise shading for this design (live in the editor); otherwise the one saved with the design. */
  stringShade?: import("./stringshade").StringShade | null;
  /** The site's electricity supply from the survey (phase, sanctioned load), when known. */
  supply?: Supply | null;
  /** Monthly units from the project's savings inputs (battery simulation, when the design and survey have none). */
  monthlyUnits?: number | null;
  /** A design approved before the larger breaker, isolator and cable sizes: keep the ratings it was approved with. */
  oldRatings?: boolean;
  /** Rules a design was approved with, when older than ratings.ts RATING_RULES: its notes, names and lists stay as approved. */
  rules?: number }

/**
 * The site's supply as the survey records it. The optional fields come with lib/engineering/supply.ts ProjectSupply:
 * the system type the customer asked for (a hint for the editor — evaluate goes by the design's own systemType), the
 * average monthly units and the backup block (defaults for a hybrid design's load and backup need).
 */
export interface Supply { phase: 1 | 3 | null; sanctionedKw: number | null; discom?: string | null;
  systemType?: SystemType | null; monthlyUnits?: number | null; backup?: SiteBackup | null }

export function evaluate(d: EngineeringDesign, ctx: EvalContext, poaCache?: Record<string, number[][]>): EngineeringResult {
  const m = d.module, inv = d.inverter, nInv = Math.max(1, d.inverterCount);
  const L = stringLimits(m, inv, d.site);
  const poa = poaCache ?? poaTable(d.groups, ctx);
  const checks: Check[] = [];
  const add = (level: CheckLevel, title: string, detail: string) => checks.push({ level, title, detail });
  const old = !!ctx.oldRatings;
  const rules = ctx.rules ?? (old ? 1 : RATING_RULES), asNow = rules >= 3;
  // the lower of the inverter's and the module's voltage limit
  const limV = old ? inv.maxDcV : Math.min(inv.maxDcV, m.maxSystemV);

  // mounting per panel group (tin shed / flush runs hotter than a raised structure)
  const flushOf: Record<string, boolean> = Object.fromEntries(d.groups.map((g) => [g.id, mountOf(d, g.id).flush]));
  const flush = d.groups.length ? d.groups.some((g) => g.count > 0 && flushOf[g.id]) : d.mounting === "flush"; // the hottest panels set the string limits
  const allFlush = d.groups.length ? d.groups.filter((g) => g.count > 0).every((g) => flushOf[g.id]) : flush;
  // PVsyst heat-loss factor Uc of each group: this design's mounting, and what the generation estimate used
  const est = usableEstimate(ctx.energy);
  const ea = estimateAssumptions(est ?? ctx.energy);
  const tiers = { ucFlush: ea.ucFlush, ucLow: ea.ucLow, ucRaised: ea.ucRaised };
  const ucDesign: Record<string, number> = Object.fromEntries(d.groups.map((g) => [g.id, designUc(d, g, tiers)]));
  const ucModel: Record<string, number> = Object.fromEntries(d.groups.map((g) => [g.id, est?.migratedFrom ? REFERENCE.uc : ucFor(g.heightM ?? null, tiers)]));
  const mpUc = (mp: MpptInput) => {
    const us = mp.strings.flatMap((s) => s.segments.filter((x) => x.count > 0).map((x) => ucDesign[x.group] ?? tiers.ucLow));
    return us.length ? Math.min(...us) : tiers.ucLow;
  };
  // panels per string for full output all year: Vmp above the MPPT minimum and Voc above the start voltage on hot afternoons
  const vocHot = moduleV(m, cellTemp(d.site.maxAmbC, 1000, m.noct ?? DEFAULT_NOCT, flush), 1000).voc;
  const nRec = Math.min(L.nMax, Math.max(L.nMin, Math.ceil((inv.mpptMinV * 1.1) / L.vmpHot), Math.ceil((inv.startV * 1.1) / vocHot), Math.ceil((nominalDcV(inv) * 0.6) / m.vmp)));
  const groupCount: Record<string, number> = {};
  for (const g of d.groups) groupCount[g.id] = 0;

  const mppts: MpptResult[] = d.mppts.map((mp, i) => {
    const strings = mp.strings.filter((s) => seriesOf(s) > 0);
    for (const s of strings) for (const x of s.segments) groupCount[x.group] = (groupCount[x.group] ?? 0) + x.count;
    const lens = strings.map(seriesOf);
    const seriesMax = lens.length ? Math.max(...lens) : 0;
    const seriesMin = lens.length ? Math.min(...lens) : 0;
    const groups = [...new Set(strings.flatMap((s) => s.segments.filter((x) => x.count > 0).map((x) => x.group)))];
    const mismatch = strings.length ? mpptMismatch(mp, poa, m) : 0;
    const iscTotal = strings.length * m.isc, impTotal = strings.length * m.imp;
    const fuseA = strings.length >= 3 ? STD(FUSES, 1.5 * m.isc) : null;
    const r: MpptResult = {
      index: i, strings: strings.length, seriesMax, vocCold: seriesMax * L.vocCold, vmpHot: seriesMin * L.vmpHot, vmpCold: seriesMax * L.vmpCold,
      impTotal, iscTotal, kwp: (lens.reduce((a, b) => a + b, 0) * m.wp) / 1000, groups, mismatchPct: mismatch * 100,
      fuseA, isolatorA: STD(old ? ISOLATORS_OLD : ISOLATORS, 1.25 * Math.max(m.isc, iscTotal)),
      volt: strings.length ? mpptVoltage(mp, m, inv, ctx.lat, poa, mpUc(mp)) : { lossPct: 0, startLossPct: 0, windowLossPct: 0, effLossPct: 0, winterStart: { actual: null, ideal: null }, summerStop: { actual: null, ideal: null }, minVmp: 0 },
    };
    if (!strings.length) return r;
    const tag = `${nInv > 1 ? `Inverter ${Math.floor(i / inv.mpptCount) + 1} · ` : ""}MPPT ${(i % inv.mpptCount) + 1}`;
    if (r.vocCold > Math.min(inv.maxDcV, m.maxSystemV)) add("fail", `${tag}: voltage too high`, `${seriesMax} panels in series reach ${r.vocCold.toFixed(0)} V on a cold ${d.site.minC} °C morning — above the ${limV < inv.maxDcV ? "module" : "inverter"}'s ${limV} V limit. Use at most ${L.nMax} panels per string.`);
    else if (r.vocCold > limV * 0.95) add("warn", `${tag}: close to the voltage limit`, `Cold-morning Voc ${r.vocCold.toFixed(0)} V is within 5 % of the ${limV} V limit${limV < inv.maxDcV ? " of the module" : ""}.`);
    else add("ok", `${tag}: cold-morning voltage`, `Voc at ${d.site.minC} °C = ${r.vocCold.toFixed(0)} V (limit ${limV} V).`);
    if (r.vmpHot < inv.mpptMinV) add("fail", `${tag}: voltage too low in summer`, `${seriesMin} panels give only ${r.vmpHot.toFixed(0)} V at ${L.cellHotC.toFixed(0)} °C cell temperature — below the MPPT range (${inv.mpptMinV}–${inv.mpptMaxV} V). Use at least ${L.nMin} panels per string.`);
    else if (r.vmpHot < inv.startV) add("warn", `${tag}: late start-up`, `Hot-day Vmp ${r.vmpHot.toFixed(0)} V is below the start voltage ${inv.startV} V; the inverter starts later in the morning.`);
    else add("ok", `${tag}: hot-day voltage`, `Vmp at ${L.cellHotC.toFixed(0)} °C cell = ${r.vmpHot.toFixed(0)} V (MPPT from ${inv.mpptMinV} V).`);
    if (r.vmpCold > inv.mpptMaxV) add("warn", `${tag}: above the MPPT range on cold days`, `Vmp ${r.vmpCold.toFixed(0)} V on cold mornings is above ${inv.mpptMaxV} V — the inverter limits output then.`);
    const v = r.volt;
    const voltageNote = () => {
      if (v.lossPct < 0.5) return;
      const late0 = v.startLossPct + v.windowLossPct;
      // long enough to start and track all year, only the inverter's efficiency is a little lower: a note, not a fault
      if (asNow && late0 < 0.05 && r.vmpHot >= inv.mpptMinV && (seriesMin >= nRec || v.lossPct < 1)) {
        const best = Math.min(L.nHi, Math.max(seriesMin, Math.ceil(nominalDcV(inv) / L.vmpHot)));
        add("ok", `${tag}: voltage ${nearBestV(r.vmpHot, inv) ? "a little " : ""}below the inverter's best`, `${seriesMin} panels in series give ${r.vmpHot.toFixed(0)} V on hot afternoons. The inverter starts and works normally all year; it is most efficient near ${nominalDcV(inv).toFixed(0)} V, so about ${v.lossPct.toFixed(1)} % less generation. ${best > seriesMin ? `Strings of ${best} panels ${best * L.vmpHot >= nominalDcV(inv) ? "reach that voltage" : "come closest to it"} (at most ${L.nHi} here).` : "This is already the longest string allowed here."}`);
        return;
      }
      const low = v.windowLossPct > 0 && r.vmpCold > inv.mpptMaxV && seriesMin >= nRec ? "high" : "low";
      const late = v.winterStart.actual !== null && v.winterStart.ideal !== null && v.winterStart.actual > v.winterStart.ideal + 0.1
        ? ` In December the inverter starts at ${fmtHour(v.winterStart.actual)} instead of ${fmtHour(v.winterStart.ideal)}${v.summerStop.actual !== null && v.summerStop.ideal !== null && v.summerStop.actual < v.summerStop.ideal - 0.1 ? `; in June it stops at ${fmtHour(v.summerStop.actual)} instead of ${fmtHour(v.summerStop.ideal)}` : ""}.`
        : "";
      const lowAdvice = !asNow || seriesMin < nRec ? `Use at least ${nRec} panels per string.`
        : seriesMin < L.nHi ? `Use longer strings, up to ${L.nHi} panels.` : "This is already the longest string allowed: choose an inverter that starts at a lower voltage.";
      const highAdvice = !asNow || L.nMppt >= L.nMin ? `Use at most ${L.nMppt} panels per string.` : "No string length suits this panel and inverter together: choose another inverter.";
      add(v.lossPct > 3 ? "fail" : "warn", `${tag}: string voltage too ${low} — about ${v.lossPct.toFixed(1)} % less generation`,
        low === "low"
          ? `${seriesMin} panel${seriesMin > 1 ? "s" : ""} in series give only ${r.vmpHot.toFixed(0)} V on hot afternoons (lowest ${v.minVmp.toFixed(0)} V). The inverter starts at ${inv.startV} V, tracks from ${inv.mpptMinV} V and works best near ${nominalDcV(inv).toFixed(0)} V.${late}${v.startLossPct + v.windowLossPct > 0.05 ? ` Lost to late start / below the MPPT range: ${(v.startLossPct + v.windowLossPct).toFixed(1)} %.` : ""}${v.effLossPct > 0.05 ? ` Lower inverter efficiency at this low voltage: ${v.effLossPct.toFixed(1)} %.` : ""} ${lowAdvice}`
          : `Vmp reaches ${r.vmpCold.toFixed(0)} V on cold mornings, above the ${inv.mpptMaxV} V MPPT maximum. ${highAdvice}`);
    };
    voltageNote();
    if (strings.length > inv.stringsPerMppt) add("fail", `${tag}: too many strings`, `${strings.length} strings in parallel; this MPPT takes ${inv.stringsPerMppt}. Use a combiner only if the inverter manual allows it.`);
    if (iscTotal > inv.maxIscA) add("fail", `${tag}: short-circuit current too high`, `${strings.length} × ${m.isc} A = ${iscTotal.toFixed(1)} A; the MPPT allows ${inv.maxIscA} A Isc.`);
    else if (impTotal > inv.maxInputA) add("warn", `${tag}: current limited`, `${impTotal.toFixed(1)} A at full sun vs ${inv.maxInputA} A usable input — a little power is clipped around noon (${((1 - inv.maxInputA / impTotal) * 100).toFixed(0)} % at peak).`);
    else add("ok", `${tag}: current`, `${impTotal.toFixed(1)} A operating (max ${inv.maxInputA} A), Isc ${iscTotal.toFixed(1)} A (max ${inv.maxIscA} A).`);
    if (seriesMax !== seriesMin) add("warn", `${tag}: strings of different length`, `Strings of ${lens.join(" / ")} panels share one MPPT; the longer strings lose ≈ ${(mismatch * 100).toFixed(1)} % overall. Use equal strings or separate MPPTs.`);
    const seriesMixed = strings.some((s) => new Set(s.segments.filter((x) => x.count > 0).map((x) => x.group)).size > 1);
    if (seriesMixed) add(mismatch > 0.06 ? "fail" : "warn", `${tag}: different directions in one string`, `Panels facing ${groups.map((g) => d.groups.find((x) => x.id === g)?.label).join(" + ")} are in series: the string follows the weaker side — estimated loss ${(mismatch * 100).toFixed(1)} %. A dual-MPPT inverter (one MPPT per direction) avoids this.`);
    else if (groups.length > 1) add(mismatch > 0.03 ? "warn" : "ok", `${tag}: two directions in parallel`, `${groups.map((g) => d.groups.find((x) => x.id === g)?.label).join(" + ")} strings in parallel on one MPPT (equal length) — loss ≈ ${(mismatch * 100).toFixed(1)} %.`);
    if (fuseA && fuseA > m.maxSeriesFuseA) add("warn", `${tag}: string fuse`, `Needed fuse ${fuseA} A is above the module's max series fuse ${m.maxSeriesFuseA} A.`);
    return r;
  });

  // panels accounted for
  const usedPanels = Math.round(mppts.reduce((a, r) => a + (r.kwp * 1000) / m.wp, 0));
  for (const g of d.groups) {
    const c = groupCount[g.id] ?? 0;
    if (c < g.count) add("warn", `${g.label}: ${g.count - c} panel${g.count - c > 1 ? "s" : ""} not connected`, `Group ${g.id} has ${g.count} panels; ${c} are in strings.`);
    if (c > g.count) add("fail", `${g.label}: more panels in strings than on the roof`, `Group ${g.id} has ${g.count} panels but ${c} are used in strings.`);
  }
  if (ctx.panelsAvailable && usedPanels !== ctx.panelsAvailable) {
    add("warn", "Panel count differs from the design", `${usedPanels} panels are in strings; the 3D design has ${ctx.panelsAvailable}.`);
  }

  // short strings of one direction spread over several MPPTs → suggest one longer string
  const tagOf = (i: number) => `${nInv > 1 ? `Inverter ${Math.floor(i / inv.mpptCount) + 1} · ` : ""}MPPT ${(i % inv.mpptCount) + 1}`;
  for (const g of d.groups) {
    const on = mppts.filter((r) => r.strings > 0 && r.groups.length === 1 && r.groups[0] === g.id && r.volt.lossPct >= 0.5);
    if (on.length < 2 && !(on.length === 1 && on[0].strings > 1)) continue;
    const total = on.reduce((a, r) => a + Math.round((r.kwp * 1000) / m.wp), 0);
    const perString = Math.min(L.nMax, total);
    const nStr = Math.ceil(total / perString);
    if (perString < nRec || nStr > inv.stringsPerMppt) continue;
    const parts = split(total, nStr);
    const alt = mpptVoltage({ strings: parts.map((c) => ({ segments: [{ group: g.id, count: c }] })) }, m, inv, ctx.lat, poa, ucDesign[g.id] ?? tiers.ucLow);
    const now = on.reduce((a, r) => a + r.volt.lossPct * r.kwp, 0) / (on.reduce((a, r) => a + r.kwp, 0) || 1);
    if (now - alt.lossPct < 0.3) continue;
    add("warn", `${g.label}: join the short strings`, `${on.map((r) => `${tagOf(r.index)} has ${old ? `${r.strings} × ${r.seriesMax}` : stringsText(d, r)}`).join(", ")} panels. Put all ${total} on one MPPT as ${parts.length > 1 ? `${parts.length} strings of ${parts.join(" / ")}` : `one string of ${total}`}: higher voltage, earlier start and about ${(now - alt.lossPct).toFixed(1)} % more energy from these panels. The spare MPPT can stay empty.`);
  }

  const dcKwp = (usedPanels * m.wp) / 1000;
  // per-inverter balance (several identical inverters)
  const inverters = Array.from({ length: nInv }, (_, k) => {
    const kwp = mppts.slice(k * inv.mpptCount, (k + 1) * inv.mpptCount).reduce((a, r) => a + r.kwp, 0);
    return { no: k + 1, kwp, ratio: kwp / inv.acKw };
  });
  if (nInv > 1) {
    const bad = inverters.filter((x) => x.ratio < 0.75 || x.ratio > (inv.maxDcKw ? inv.maxDcKw / inv.acKw : 1.4));
    if (bad.length) add("warn", "Inverters unevenly loaded", inverters.map((x) => `Inverter ${x.no}: ${x.kwp.toFixed(2)} kWp (DC/AC ${x.ratio.toFixed(2)})`).join(" · ") + ". Spread the strings so each inverter gets about the same PV power.");
  }
  // DC cable (needed by the DC side of the yield; the cable checks come further down)
  const strCount = mppts.reduce((a, r) => a + r.strings, 0);
  const nSer = Math.max(1, ...mppts.map((r) => r.seriesMax));
  const vStr = nSer * m.vmp;
  const dcDesignA = 1.25 * m.isc;
  const dcDrop = (mm2: number) => ((2 * d.dcRunM * m.imp * RHO_CU) / (mm2 * vStr)) * 100;
  const dcAuto = pickCable(DC_CABLE.slice(0, 3), dcDesignA, dcDrop, 1.5);
  const dcMm2 = d.dcMm2 && DC_CABLE.some(([s]) => s === d.dcMm2) ? d.dcMm2 : dcAuto;

  // the array's DC side over a year, on the same sky, with the estimate's assumptions and with this design
  const wired = Object.values(groupCount).some((n) => n > 0);
  const counts: Record<string, number> = Object.fromEntries(d.groups.map((g) => [g.id, wired ? groupCount[g.id] ?? 0 : g.count]));
  const sky = designSky(ctx);
  const baseP = baseDcParams(ea);
  const designP = moduleDcParams(m, baseP, dcDrop(dcMm2));
  const grp = (uc: Record<string, number>): DcGroup[] => d.groups.map((g) => ({ id: g.id, normal: g.normal, count: counts[g.id] ?? 0, uc: uc[g.id] ?? tiers.ucLow }));
  const runBase = dcRun(sky, grp(ucModel), baseP);
  const runDesign = dcRun(sky, grp(ucDesign), designP);
  // module temperature (PVsyst thermal model, Uc by mounting)
  const th = thermal(m, { lat: ctx.lat, design: runDesign, base: runBase, maxAmbC: d.site.maxAmbC, uc: ucDesign, ucModel, counts, poa, flush: flushOf, alpha: ea.alpha });
  const heatText = () => `On a ${d.site.maxAmbC} °C day the panels reach about ${th.hotDay.cellC.toFixed(0)} °C${allFlush ? " (flush on the roof)" : flush ? " (panels flush on the roof / shed)" : ""}: each ${m.wp} Wp panel gives about ${th.hotDay.wpAtHot.toFixed(0)} W at full sun (−${th.hotDay.lossPct.toFixed(1)} %). Over the year the temperature loss is ${text1(th.annualLossPct)} % with this module (${m.tkPmax} %/°C, PVsyst thermal model, Uc ${ucText(th.uc, counts)} W/m²K).${m.tkPmax < -0.38 ? " A TOPCon / HJT module (≈ −0.30 %/°C) loses less in summer." : ""}`;
  add(m.tkPmax < -0.38 && th.hotDay.lossPct > 15 ? "warn" : "ok", "Panel temperature", heatText());
  const acKw = inv.acKw * nInv;
  const ratio = acKw ? dcKwp / acKw : 0;
  const perInvMax = inv.maxDcKw ? inv.maxDcKw / inv.acKw : 1.4;
  const tooMuch = ratio > perInvMax ? [] : inverters.filter((x) => x.ratio > perInvMax + 1e-9);
  if (nInv > 1 && tooMuch.length) add("fail", "Too much PV on one inverter", `${tooMuch.map((x) => `Inverter ${x.no} has ${x.kwp.toFixed(2)} kWp`).join(", ")}: above the ${(perInvMax * inv.acKw).toFixed(1)} kWp one inverter allows. Move strings to the other inverters.`);
  if (ratio > (inv.maxDcKw ? (inv.maxDcKw * nInv) / acKw : 1.4)) add("fail", "Too much PV for the inverter", `${dcKwp.toFixed(2)} kWp on ${acKw} kW (DC/AC ${ratio.toFixed(2)}) is above the inverter's allowed PV power.`);
  else if (ratio > 1.3) add("warn", "High DC/AC ratio", `DC/AC ${ratio.toFixed(2)}: more clipping at noon on clear days.`);
  else if (ratio < 0.8) add("warn", "Inverter larger than needed", `DC/AC ${ratio.toFixed(2)}: a smaller inverter would cost less and run more efficiently.`);
  else add("ok", "DC/AC ratio", `${dcKwp.toFixed(2)} kWp DC on ${acKw} kW AC = ${ratio.toFixed(2)} (good range 0.9–1.3).`);
  if (d.groups.length > 1 && inv.mpptCount * nInv < d.groups.length) add("warn", "More directions than MPPTs", `${d.groups.length} panel directions but ${inv.mpptCount * nInv} MPPT input${inv.mpptCount * nInv > 1 ? "s" : ""}. A dual-MPPT inverter lets each direction work at its own best point.`);
  if (!m.dcr) add("warn", "Module is not DCR", "PM Surya Ghar subsidy needs DCR (domestic content) modules.");
  if (inv.phase === 1 && acKw > 7) add("warn", "Single-phase above 7 kW", "Most DISCOMs (WBSEDCL / CESC) need a three-phase connection above about 5–7 kW. Check the sanctioned load.");
  // the inverter's phase must fit its own AC current (an OND file can say "Tri" for a single-phase model)
  const pi = phaseIssue(inv);
  if (pi) add("fail", `Inverter phase looks wrong: ${pi.looks === 1 ? "single" : "three"} phase?`, `${pi.text} Fix it in Library → Inverters; the AC cable, MCB, SPD and meter all follow the phase.`);
  else add("ok", `Inverter: ${inv.phase === 1 ? "single" : "three"} phase, ${acVolts(inv)} V`, `Rated ${inv.acKw} kW → ${acAmps(inv.acKw, inv.phase, acVolts(inv)).toFixed(1)} A AC (${inv.phase === 1 ? `${inv.acKw * 1000} W ÷ ${acVolts(inv)} V` : `${inv.acKw * 1000} W ÷ (√3 × ${acVolts(inv)} V)`})${inv.nomAcA ? `; the datasheet says ${inv.nomAcA} A` : ""}, max ${inv.maxAcA} A.${inv.phaseNote ? ` ${inv.phaseNote}` : ""}`);
  // the site's supply (survey): a three-phase inverter can't go on a single-phase supply
  const sup = ctx.supply;
  if (sup?.phase === 1 && inv.phase === 3) add("fail", "Three-phase inverter on a single-phase supply", `The survey says this site has a single-phase supply${sup.sanctionedKw ? ` (${sup.sanctionedKw} kW sanctioned)` : ""}. A three-phase inverter cannot connect: choose a single-phase inverter, or the customer applies to the DISCOM for a three-phase connection first.`);
  else if (sup?.phase === 3 && inv.phase === 1) add(acKw > 5 ? "warn" : "ok", "Single-phase inverter on a three-phase supply", `The site has a three-phase supply; a single-phase inverter feeds one phase only.${acKw > 5 ? ` At ${acKw} kW that unbalances the phases — DISCOMs usually want a three-phase inverter above about 5 kW.` : " Fine at this size."}`);
  else if (sup?.phase) add("ok", "Inverter matches the supply", `${sup.phase === 1 ? "Single" : "Three"}-phase supply (survey) and a ${inv.phase === 1 ? "single" : "three"}-phase inverter.`);
  if (sup?.sanctionedKw && acKw > sup.sanctionedKw) add("warn", "Above the sanctioned load", `${acKw} kW AC is more than the ${sup.sanctionedKw} kW sanctioned load in the survey. Rooftop solar is normally allowed up to the sanctioned load: the customer may need a load enhancement from the DISCOM.`);
  // output by temperature (OND file): the inverter is usually in a shaded, airy spot, but a hot wall cuts its power
  const dt = derateText(inv);
  if (dt && inv.derate) {
    const hot = d.site.maxAmbC;
    const cut = inv.derate.nomC !== undefined && hot > inv.derate.nomC;
    add(cut ? "warn" : "ok", "Inverter heat derating", `${dt}. Hottest day here ${hot} °C${cut ? `: above ${inv.derate.nomC} °C the inverter gives less than ${inv.acKw} kW — mount it in shade with free air around it (not in a closed box or on a sunny wall).` : " — full rated power as long as it is mounted in shade with free air around it."}`);
  }

  // losses
  const totMis = mppts.reduce((a, r) => a + r.mismatchPct * r.kwp, 0) / (mppts.reduce((a, r) => a + r.kwp, 0) || 1);
  const totVolt = mppts.reduce((a, r) => a + r.volt.lossPct * r.kwp, 0) / (mppts.reduce((a, r) => a + r.kwp, 0) || 1);

  // cables
  const acI = inv.maxAcA;
  const acV = acVolts(inv);
  const acType = AC_CABLE_TYPES[d.acCable ?? "cu"] ?? AC_CABLE_TYPES.cu;
  const acAl = acType.metal === "Al";
  const acDrop = (mm2: number) => ((inv.phase === 1 ? 2 : Math.sqrt(3)) * d.acRunM * acI * (acAl ? RHO_AL : RHO_CU) / (mm2 * acV)) * 100;
  const acBr = old ? { kind: "MCB" as const, a: STD(MCBS, 1.25 * acI) } : acBreaker(1.25 * acI);
  const mcb = acBr.a;
  // sizes above the usual list are offered only when the breaker needs them
  const acTable = !old && acType.table[acType.table.length - 1][1] < mcb ? [...acType.table, ...acType.big] : acType.table;
  const acAuto = pickCable(acTable, mcb, acDrop, 1.5);
  const acMm2 = d.acMm2 && acTable.some(([s]) => s === d.acMm2) ? d.acMm2 : acAuto;
  const acCores = d.acCores && acCoreChoices(inv.phase).includes(d.acCores) ? d.acCores : inv.phase === 1 ? "2C" : "4C";
  const acMetal = acType.metal;
  const ampOf = (t: [number, number][], mm2: number) => t.find(([s]) => s === mm2)?.[1] ?? 0;
  const acAmp = ampOf(acTable, acMm2);
  if (acMm2 !== acAuto && acAmp < mcb) add("fail", "AC cable too thin", `${acMm2} mm² ${acType.label.toLowerCase()} carries about ${acAmp} A — less than the ${mcb} A ${acBr.kind}. Use ${acAuto} mm² or more.`);
  else if (!old && acAmp < mcb) add("fail", "AC cable too thin", `Even ${acMm2} mm² ${acType.label.toLowerCase()} carries only about ${acAmp} A — less than the ${mcb} A ${acBr.kind}. Use ${acAl ? "" : "another cable type or "}parallel cables sized by an engineer.`);
  if (dcMm2 !== dcAuto && ampOf(DC_CABLE, dcMm2) < dcDesignA) add("fail", "DC cable too thin", `${dcMm2} mm² carries ${ampOf(DC_CABLE, dcMm2)} A — less than ${dcDesignA.toFixed(1)} A (1.25 × Isc).`);
  const cableOptions = {
    dcAuto, acAuto,
    dc: DC_CABLE.map(([mm2, amp]) => ({ mm2, amp, dropPct: Math.round(dcDrop(mm2) * 100) / 100, ok: amp >= dcDesignA })),
    ac: acTable.map(([mm2, amp]) => ({ mm2, amp, dropPct: Math.round(acDrop(mm2) * 100) / 100, ok: amp >= mcb })),
    acCores: acCoreChoices(inv.phase), acCoresAuto: inv.phase === 1 ? "2C" : "4C",
  };
  // earth conductor sized against the copper-equivalent area of the phase conductor
  // several inverters: everything after the ACDB carries their combined current
  const mainBr = nInv > 1 && !old ? acBreaker(1.25 * acI * nInv) : null;
  const mainCable = mainBr ? cableByCurrent([...acType.table, ...acType.big], mainBr.a) : null;
  const acBig = mainCable && mainCable.mm2 > acMm2 ? mainCable.mm2 : acMm2; // the thickest AC phase conductor
  const acRuns = mainCable?.runs ?? 1, acCu = acAl ? acBig * 0.61 : acBig;
  const E = earthConductors(d.earthing.material ?? "copper", acCu, acRuns);
  const acPhase = `The AC ${acBig > acMm2 || acRuns > 1 ? "main " : ""}cable is ${acRuns > 1 ? `${acRuns} × ` : ""}${acBig} mm² ${acMetal}`;
  if (E.acBumped) add(asNow ? "ok" : "warn", "AC earth conductor", `${acPhase}, so a 4 mm² earth wire is too small for the inverter/ACDB earth (IS 3043: at least half the phase conductor). Use ${acRuns > 1 ? `${acRuns} × ` : ""}${E.acMm2} mm² Cu${acRuns > 1 ? ", one with each parallel cable" : ""}${E.stripOk ? ", or 19 × 3 mm GI strip" : ""}.${asNow ? " This design already has it, in the cable list and on the drawings." : ""}`);
  else if (!E.stripOk) add("warn", "AC earth conductor", `${acPhase}. One 19 × 3 mm GI strip is less than half of that (IS 3043), so it is too small for the inverter/ACDB earth: use a larger strip sized by an engineer, or copper.`);
  const cables: CableSize[] = [
    { label: "DC string cable", mm2: dcMm2, designA: dcDesignA, dropPct: dcDrop(dcMm2), lengthM: d.dcRunM, spec: `${dcMm2} mm² Cu solar cable, 1.5 kV DC, EN 50618 / IS 17293 (red +, black −)` },
    { label: mainBr && asNow ? "AC cable (each inverter → ACDB)" : "AC cable (inverter → ACDB → meter)", mm2: acMm2, designA: 1.25 * acI, dropPct: acDrop(acMm2), lengthM: d.acRunM, spec: `${acCores} × ${acMm2} mm² ${acType.spec}${acAl ? ", Al-Cu bimetallic lugs at the inverter & MCB" : ""}` },
    { label: "Equipment earthing (DC side)", mm2: E.dcMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.dc },
    { label: "Equipment earthing (AC side)", mm2: E.acMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.ac },
    { label: "Lightning arrester down conductor", mm2: E.laMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.la },
  ];
  if (mainBr && mainCable) cables.push({ label: `AC main cable (ACDB → meter → busbar, ${nInv} inverters together)`, mm2: mainCable.mm2, designA: 1.25 * acI * nInv, dropPct: 0, lengthM: 0, spec: `${mainCable.runs > 1 ? `${mainCable.runs} in parallel, each ` : ""}${acCores} × ${mainCable.mm2} mm² ${acType.spec}, sized for the ${mainBr.a} A main breaker` });
  if (dcDrop(dcMm2) > MAX_DROP_PCT) add("warn", "DC voltage drop", asNow ? `${dropText(dcDrop(dcMm2), d.dcRunM, dcMm2, "Cu")} ${dropAdvice(DC_CABLE, dcMm2, dcDesignA, dcDrop)}` : `${dcDrop(dcMm2).toFixed(2)} % over ${d.dcRunM} m even with ${dcMm2} mm² — shorten the run.`);
  if (acDrop(acMm2) > MAX_DROP_PCT) add("warn", "AC voltage drop", asNow ? `${dropText(acDrop(acMm2), d.acRunM, acMm2, acMetal)} ${dropAdvice(acTable, acMm2, mcb, acDrop, acType.big)}` : `${acDrop(acMm2).toFixed(2)} % over ${d.acRunM} m even with ${acMm2} mm² ${acMetal}.`);

  // module behaviour from its datasheet / PAN file: glass reflection, weak-light efficiency, power tolerance, LID
  const ml = moduleLossesFromRun(m, runDesign);
  if (m.diode) add("ok", "Module electrical model", `Panel voltages through the day use the module's PVsyst one-diode model (Rs ${m.diode.rs} Ω, Rsh ${m.diode.rsh} Ω, γ ${m.diode.gamma}) — Vmp ${L.vmpHot.toFixed(1)} V on hot afternoons, ${L.vmpCold.toFixed(1)} V on cold mornings.`);

  const ss = ctx.stringShade !== undefined ? ctx.stringShade : d.stringShade ?? null;
  if (ss) {
    for (const row of ss.rows) {
      const extra = row.stringLossPct - row.panelLossPct;
      const tag = `String ${row.no} (${nInv > 1 ? `inverter ${row.inverter}, ` : ""}MPPT ${row.mppt})`;
      const who = row.worst ? `${row.shadedPanels ? `${row.shadedPanels} of ${row.panels} panels ${asNow && row.shadedPanels === 1 ? "loses" : "lose"} more than 1 % of ${asNow && row.shadedPanels === 1 ? "its" : "their"} own sun to shade: panel` : "Panel"} ${row.worst.pos} of the string loses ${row.shadedPanels ? "most" : "a little"}, ${row.worst.lossPct} %` : "";
      if (row.stringLossPct >= 3 && extra >= 1) add("warn", `${tag}: shade costs the whole string ${row.stringLossPct} %`, `${who}. Panel by panel that is only ${row.panelLossPct} %, but in series the string loses ${row.stringLossPct} % a year. Put the shaded panels on their own string / MPPT, move them out of the shade, or use optimisers.`);
      else if (row.stringLossPct >= 1) add("ok", `${tag}: shading ${row.stringLossPct} %${rules >= 4 ? " of its light" : ""}`, `${who}. In series the string loses ${row.stringLossPct} % a year (${row.panelLossPct} % panel by panel).`);
    }
  }
  const bif = bifacialResult(d);

  // the design's yield: the estimate's chain with this module, mounting, strings, cables and inverter
  const ic = inverterCurve(inv);
  const inom = inv.nomAcA && inv.nomAcA > 0 ? inv.nomAcA : acAmps(inv.acKw, inv.phase, acV);
  const acNomDrop = (mm2: number) => (acDrop(mm2) * inom) / (acI || inom);
  const lid = moduleLid(m);
  const yieldModel: DesignYieldModel = {
    ratio: stepRatios(runDesign, runBase),
    baseDc: runBase.at.map((days) => days.map((steps) => steps.map((x) => Math.round(x.dc * 1e4) / 1e4))),
    bifacialPct: bif.gainPct ?? 0, shadeElecPct: ss?.extraPct ?? 0, ...(ss?.k ? { shadeK: ss.k } : {}), qualityPct: ml.qualityPct, mismatchStringsPct: totMis, voltagePct: totVolt,
    inverter: {
      curve: ic.curve, from: ic.from, euroPct: ic.euroPct, acKw: inv.acKw, kwp: inverters.map((x) => x.kwp),
      thresholdW: inv.thresholdW ?? 0, nightLossW: inv.nightLossW ?? 0, acOhmicNomPct: acNomDrop(acMm2),
    },
    notes: {}, sources: {},
  };
  const notes = designNotes({ d, m, inv, ml, lid, th, ss, bif, ic, totMis, totVolt, dcPct: dcDrop(dcMm2), dcMm2, acPct: acNomDrop(acMm2), acMm2, acMetal, nInv,
    voltEffOnly: asNow && totVolt >= 0.05 && mppts.every((x) => x.volt.startLossPct + x.volt.windowLossPct < 0.05),
    voltNearBest: mppts.every((x) => !x.strings || nearBestV(x.vmpHot, inv)) });
  yieldModel.notes = notes.notes; yieldModel.sources = notes.sources;
  const yld = est ? designYield(est, yieldModel) : null;
  // without an estimate: the inverter stage on the unshaded sky, for the clipping figure
  const skyYld = yld ? null : designYield(skyEstimate(runBase, ea), yieldModel);
  const stepPct = (y: DesignYield | null, k: LossKey) => y?.chain.find((x) => x.key === k)?.pct ?? 0;
  const clip = stepPct(yld ?? skyYld, "invClip");
  const clipSunny = (yld ?? skyYld)?.clipSunnyPct ?? 0;
  const chain = yld?.chain;
  // one heat figure everywhere: the year's loss is the chain's temperature step (weighted by the energy of the year),
  // the months keep their shape around it (a design approved before rules 4 keeps its own)
  const heat = heatLossPct(chain), heatModel = heatLossPct(est?.lossChain);
  if (rules >= 4 && heat !== null && heat > 0 && th.annualLossPct > 0) {
    const k = heat / th.annualLossPct;
    th.months = th.months.map((x) => ({ ...x, lossPct: x.lossPct * k }));
    th.annualLossPct = heat;
    if (heatModel !== null) th.modelLossPct = heatModel;
    const said = checks.find((x) => x.title === "Panel temperature");
    if (said) said.detail = heatText();
  }
  // hybrid / off-grid: battery sizing, checks, simulation and storage losses (an on-grid design never enters here)
  const sysType: SystemType = d.systemType ?? "ON_GRID";
  let bev: BatteryEval | null = null;
  if (sysType !== "ON_GRID" && d.battery) {
    bev = evaluateBattery({ ...d, battery: d.battery }, {
      systemType: sysType, inv, nInv, dcKwp, profile: yld?.profile ?? null, profileClear: yld?.profileClear ?? null,
      days: est?.months.map((x) => x.days), pvAnnualKwh: yld ? yld.p50 * dcKwp : null,
      surveyUnits: sup?.monthlyUnits ?? null, surveyBackup: sup?.backup ?? null, financeUnits: ctx.monthlyUnits ?? null, ...(old ? { oldRatings: true } : {}),
    });
    checks.push(...bev.checks);
  } else if (sysType !== "ON_GRID") {
    if (!takesBattery(inv)) add("fail", "Battery: inverter has no battery port", `A ${sysType === "OFF_GRID" ? "off-grid" : "hybrid"} system needs a hybrid inverter or a solar PCU; ${inv.make} ${inv.model} is grid-tie.`);
    add("warn", "Battery: none chosen yet", "Pick a battery in the Battery & backup card to size the backup and see the battery's day.");
  } else if (d.battery) add("warn", "Battery not used", "The system type is on-grid, so the battery in this design is ignored. Set the system type to hybrid to use it.");
  const losses = chain ? lossRows(chain, notes.rows, !!ss) : fallbackLosses({
    ss, shadingPct: ctx.energy && ctx.energy.annual?.noShade > 0 ? (1 - ctx.energy.annual.clean / ctx.energy.annual.noShade) * 100 : ctx.shadingPct ?? null,
    shadingFromEnergy: !!(ctx.energy && ctx.energy.annual?.noShade > 0), ml, th, lid, totMis, totVolt, clip, clipSunny, inv, ic,
    dcPct: dcOhmicYear(runDesign), acPct: stepPct(skyYld, "acOhmic"), notes: notes.rows, bif, d, m,
  });

  const vocMax = Math.max(0, ...mppts.map((r) => r.vocCold));
  const spdV = [600, 1000, 1200].find((v) => v >= vocMax * 1.2) ?? 1500;
  const isoA = Math.max(16, ...mppts.map((r) => r.isolatorA));
  const fuse = mppts.find((r) => r.fuseA)?.fuseA ?? null;
  const poles = inv.phase === 1 ? "2-pole" : "4-pole";
  const protection = {
    dcIsolator: `2-pole DC isolator ${isoA} A, ${old ? (vocMax > 600 ? "1000" : "600") : dcClass(vocMax)} V DC, one per MPPT`,
    dcSpd: `Type II DC SPD, Ucpv ≥ ${Math.ceil(vocMax * 1.2)} V (use ${spdV} V DC), 20/40 kA`,
    fuses: fuse ? `gPV string fuses ${fuse} A, ${!old && vocMax > 1000 ? "1500" : "1000"} V DC, on + and − of each string` : null,
    acMcb: `${breakerText(acBr, poles)}${mainBr ? `, one for each of the ${nInv} inverters` : ""}`,
    ...(mainBr ? { acMain: `${breakerText(mainBr, poles)}, common to the ${nInv} inverters (${nInv} × ${acI} A × 1.25)` } : {}),
    acSpd: `Type II AC SPD, 275 V, ${inv.phase === 1 ? "1P + N" : "3P + N"}, 20/40 kA`,
    rccb: old ? `${poles} RCCB ${STD([25, 40, 63, 80, 100], mcb)} A, 300 mA (where the DISCOM requires it)` : residualText((mainBr ?? acBr).a, poles),
    ...(bev ? bev.protection : {}),
  };
  if (bev) cables.push(...bev.cables);

  const earthing = [
    { pit: "E1 · DC earth pit", purpose: "PV array and DC side", connects: ["Module frames (earthing clips / lugs on every module)", "Mounting structure (each row bonded)", "DCDB enclosure and DC SPD earth terminal"], conductor: `${E.dc} to a chemical earth electrode, 3 m (IS 3043)` },
    { pit: "E2 · AC earth pit", purpose: "Inverter and AC side", connects: ["Inverter body / PE terminal", "ACDB enclosure and AC SPD earth terminal", "Meter box / RCCB earth"], conductor: `${E.ac} to a chemical earth electrode, 3 m (IS 3043)` },
    { pit: "E3 · Lightning arrester pit", purpose: "Lightning protection", connects: [d.earthing.laType === "ese" ? "ESE lightning arrester on a mast above the highest module" : "Conventional lightning arrester (spike) at least 1 m above the highest module", "Separate down conductor, not run with PV cables"], conductor: `${E.la} down conductor, dedicated chemical earth electrode` },
  ].slice(0, Math.max(3, d.earthing.pits));
  if (bev) earthing[1] = { ...earthing[1], connects: [...earthing[1].connects, ...bev.earthing] };
  add("ok", "Earthing", "Three separate earth pits — DC, AC and lightning arrester — each to be tested ≤ 5 Ω and recorded at commissioning.");

  // BOM
  const strLen = strCount * 2 * d.dcRunM * 1.1;
  // Indicative BOM — main items only. The final BOM is made after the project is confirmed.
  const invBom = inverterBomItem(inv);
  const bom: BomLine[] = [
    { item: "Solar PV module", spec: `${m.make} ${m.model} · ${m.wp} Wp ${m.tech}${m.dcr ? " · DCR" : ""}`, qty: usedPanels, unit: "nos" },
    { item: invBom.item, spec: `${inv.make} ${inv.model} · ${inv.acKw} kW · ${inv.phase === 1 ? "single" : "three"} phase · ${inv.mpptCount} MPPT${invBom.extra}`, qty: nInv, unit: "nos" },
    { item: "Mounting structure", spec: "As per the 3D design", qty: 1, unit: "set" },
    { item: "DC cable", spec: `${dcMm2} mm² Cu solar cable (red & black)`, qty: Math.ceil(strLen / 10) * 10, unit: "m (approx.)" },
    { item: "AC cable", spec: `${acCores} × ${acMm2} mm² ${acType.label}${acAl ? " + bimetallic lugs" : ""}`, qty: Math.ceil((d.acRunM * 1.1 * (old ? 1 : nInv)) / 5) * 5, unit: "m (approx.)" },
    ...(mainBr && mainCable && asNow ? [{ item: "AC main cable", spec: `ACDB → meter → busbar: ${acCores} × ${mainCable.mm2} mm² ${acType.label}${acAl ? " + bimetallic lugs" : ""}; length to be measured on site`, qty: mainCable.runs, unit: mainCable.runs > 1 ? "runs" : "run" }] : []),
    ...(mainBr ? [
      { item: "DCDB", spec: "With isolators and SPDs (ratings in Protection)", qty: nInv, unit: "nos" },
      { item: "ACDB", spec: `Common: ${nInv} × ${acBr.kind} ${acBr.a} A, main ${mainBr.kind} ${mainBr.a} A, SPD (ratings in Protection)`, qty: 1, unit: "nos" },
    ] : [{ item: "DCDB & ACDB", spec: `With isolator, SPDs, ${acBr.kind} (ratings in Protection)`, qty: nInv, unit: "set" }]),
    { item: "Earthing", spec: `3 chemical earth pits (DC, AC, LA) · ${E.short}`, qty: Math.max(3, d.earthing.pits), unit: "pits" },
    { item: "Lightning arrester", spec: d.earthing.laType === "ese" ? "ESE with mast" : "Conventional, 1 m spike", qty: 1, unit: "nos" },
    sysType === "OFF_GRID"
      ? { item: "Energy meter", spec: `Solar generation meter (${inv.phase === 1 ? "1-phase" : "3-phase"}; no grid connection)`, qty: 1, unit: "nos" }
      : { item: "Net meter & solar meter", spec: `As per DISCOM (${inv.phase === 1 ? "1-phase" : "3-phase"})`, qty: 1, unit: "set" },
  ];
  if (bev) bom.splice(bom.findIndex((x) => /ACDB$/.test(x.item)) + 1, 0, ...bev.bom);

  if (bif.bifacial && !bif.flush && bif.parts?.some((x) => x.flush)) add("ok", `Bifacial rear gain +${bif.gainPct} % (raised panels only)`, `${bif.note} ${bif.parts.filter((x) => !x.flush).map((x) => `${d.groups.find((g) => g.id === x.group)?.label ?? x.group}: +${x.gainPct} %`).join(", ")}; flush panels: none.`);
  else if (bif.bifacial && bif.flush) add("warn", "Bifacial module, but flush mounted", `${m.make} ${m.model} is bifacial, but flush on the roof its rear side gets no light — no extra generation. On a raised structure (about 2 m) it would add about ${bif.if2m} %. Otherwise a monofacial module does the same job.`);
  else if (bif.bifacial) add("ok", `Bifacial rear gain +${bif.gainPct} %`, `${bif.note} Bifaciality ${Math.round(bif.phi * 100)} %, roof albedo ${bif.albedo}.${bif.albedo < 0.5 ? ` A white reflective roof coating would make it about +${bif.ifWhite} %.` : ""}${bif.heightM < 1.5 ? ` At 2 m height: about +${bif.if2m} %.` : ""}`);

  const score: CheckLevel = checks.some((c) => c.level === "fail") ? "fail" : checks.some((c) => c.level === "warn") ? "warn" : "ok";
  return {
    panelsUsed: usedPanels, panelsAvailable: ctx.panelsAvailable, dcKwp, acKw, dcAcRatio: ratio, mppts, checks: checks.sort((a, b) => rank(a.level) - rank(b.level)),
    losses, mismatchPct: totMis, clippingPct: clip, voltageLossPct: totVolt, stringRange: { min: L.nMin, rec: nRec, max: Math.min(L.nMax, L.nMppt || L.nMax) }, thermal: th, inverters, cables, cableOptions, protection, earthing, bom, score,
    stringShade: ss,
    bifacial: bif,
    moduleLoss: ml,
    ...(chain ? { chain } : {}),
    yieldModel,
    ...(bev ? { battery: bev.result } : {}),
    ...(old ? { oldRatings: true as const } : {}),
    ...(rules >= RATING_RULES ? {} : { rules }),
  };
}

const rank = (l: CheckLevel) => (l === "fail" ? 0 : l === "warn" ? 1 : 2);

// ---------------------------------------------------------------- the design's chain and yield

type Tiers = { ucFlush: number; ucLow: number; ucRaised: number };

/**
 * PVsyst Uc of a panel group with this design's mounting: flush → the flush value; raised → by its height (at least the
 * low-rack value). A design that says nothing about mounting keeps what the 3D model measured (the estimate's own rule).
 */
export function designUc(d: Pick<EngineeringDesign, "mounting" | "rear" | "mounts">, g: Pick<OrientationGroup, "id" | "heightM">, t: Tiers) {
  if (!d.mounts?.[g.id] && d.mounting === undefined) return ucFor(g.heightM ?? null, t);
  const mo = mountOf(d, g.id);
  if (mo.flush) return t.ucFlush;
  return Math.max(t.ucLow, ucFor(mo.rear?.heightM ?? g.heightM ?? null, t));
}

/** A revision-4 estimate with its loss chain (older stored figures converted), or null. */
export function usableEstimate(e: EnergyEstimate | null | undefined): EnergyEstimate | null {
  if (!e || !Array.isArray(e.months) || e.months.length !== 12) return null;
  if ((e as { designApplied?: boolean }).designApplied) return null; // already a design's figures (yield.ts finalEstimate)
  if (e.rev === MODEL_REV && e.lossChain?.length) return e;
  if (!Array.isArray(e.profile)) return null;
  try {
    const r = readEstimate(e);
    return r && r.rev === MODEL_REV && r.lossChain?.length ? r : null;
  } catch { return null; }
}

const ucText = (uc: Record<string, number> | undefined, counts: Record<string, number>) => {
  const vals = [...new Set(Object.entries(uc ?? {}).filter(([id]) => (counts[id] ?? 0) > 0).map(([, u]) => u))].sort((a, b) => a - b);
  return vals.length ? vals.join(" / ") : "25";
};

/** Year DC wiring loss (%) of a DC run (the I² law over the day mixture). */
const dcOhmicYear = (run: ReturnType<typeof dcRun>) => (run.year.mis > 0 ? (1 - run.year.dc / run.year.mis) * 100 : 0);

/** A stand-in estimate on the unshaded sky (the estimate's assumptions), for designs evaluated before any estimate exists. */
function skyEstimate(run: ReturnType<typeof dcRun>, a: ReturnType<typeof estimateAssumptions>): EnergyEstimate {
  const DAYS_M = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return {
    hours: [], profile: [], annual: { clean: 0, dirty: 0, noShade: 0 }, performanceRatio: 0, assumptions: a, method: "unshaded sky",
    months: run.mix.map((w, i) => ({ month: i + 1, days: DAYS_M[i], clean: 0, dirty: 0, noShade: 0, poa: 0, eArray: (w.wClear * run.day[1][i].dc + w.wCloudy * run.day[2][i].dc) * DAYS_M[i] })),
    profileClearDc: run.at[1].map((st) => st.map((x) => x.dc)), profileCloudyDc: run.at[2].map((st) => st.map((x) => x.dc)),
  };
}

/** Plain-words labels of the chain steps in the design's loss list. */
const LOSS_LABEL: Partial<Record<LossKey, string>> = {
  farShade: "Far shading / horizon",
  nearShade: "Shading (year average)",
  iam: "Reflection at the glass (incidence angle, IAM)",
  soiling: "Dust on the panels (cleaned every 1–2 weeks)",
  bifacial: "Bifacial rear gain",
  irrLevel: "Low light (efficiency in weak sun)",
  temperature: "Panel temperature",
  spectral: "Spectral correction",
  shadeElec: "Shade: electrical loss in the string",
  quality: "Module quality (power tolerance)",
  lid: "Light-induced degradation (LID, first months)",
  mismatch: "Module mismatch",
  mismatchStrings: "Orientation / string mismatch",
  dcOhmic: "DC cable (over the year)",
  invEff: "Inverter conversion",
  invClip: "Inverter clipping",
  invVoltage: "String voltage (start-up, MPPT range, efficiency)",
  invThreshold: "Inverter power threshold",
  invNight: "Inverter night consumption",
  acOhmic: "AC cable (over the year)",
  unavailability: "Grid outages and downtime (unavailability)",
};
/** Steps listed only when they do something (the chain keeps them, at 0). */
const ONLY_IF_ANY = new Set<LossKey>(["farShade", "spectral", "bifacial", "shadeElec", "quality", "invThreshold", "invNight"]);

interface NotesIn {
  d: EngineeringDesign; m: ModuleSpec; inv: InverterSpec; ml: NonNullable<EngineeringResult["moduleLoss"]>; lid: ReturnType<typeof moduleLid>;
  th: EngineeringResult["thermal"]; ss: EngineeringResult["stringShade"]; bif: EngineeringResult["bifacial"]; ic: ReturnType<typeof inverterCurve>;
  totMis: number; totVolt: number; dcPct: number; dcMm2: number; acPct: number; acMm2: number; acMetal: string; nInv: number;
  /** The voltage loss is only the inverter's slightly lower efficiency (no late start, nothing outside the MPPT range). */
  voltEffOnly: boolean;
  voltNearBest: boolean;
}

/** Notes and source tags of the design's own steps (chain and loss list). */
function designNotes(o: NotesIn) {
  const { d, m, inv, ml, lid, th, ss, bif, ic } = o;
  const f2 = (x: number) => x.toFixed(2), f1 = (x: number) => x.toFixed(1);
  const counts = Object.fromEntries(d.groups.map((g) => [g.id, g.count]));
  const mounts = [...new Set(d.groups.filter((g) => g.count > 0).map((g) => (mountOf(d, g.id).flush ? "flush" : "raised")))].join(" + ") || "raised";
  const notes: Partial<Record<LossKey, string>> = {
    nearShade: ss ? "Ray-traced from the 3D model; each panel loses only its own shaded part (direct and sky light)" : "Ray-traced from the 3D model (direct light every 30 min, sky light by each panel's view of the sky)",
    iam: ml.iamSource === "pan" ? `Module's own IAM profile from its PAN file${m.frontSurface ? ` (${m.frontSurface})` : ""}` : "PVsyst default Fresnel profile (anti-reflective glass) — import the PAN file for the module's own profile",
    bifacial: bif.bifacial ? (bif.gainPct > 0 ? bif.note : "Bifacial module, but flush mounted: no rear light") : "Monofacial module",
    irrLevel: ml.lowLightSource === "pan" ? `Module's measured efficiency at 200–800 W/m² (${(m.lowLight ?? []).map(([g, v]) => `${g}: ${v > 0 ? "+" : ""}${v} %`).join(", ")})` : ml.lowLightSource === "diode" ? "From the module's PVsyst one-diode model" : "Typical crystalline module — import the PAN file for the module's own data",
    temperature: `PVsyst thermal model, Uc ${ucText(th.uc, counts)} W/m²K (${mounts}), ${m.tkPmax} %/°C · ${th.hotDay.cellC.toFixed(0)} °C cells on a ${d.site.maxAmbC} °C day${th.noctLossPct !== undefined ? ` (NOCT ${th.noct} °C model, for comparison: ${f1(th.noctLossPct)} %)` : ""}`,
    shadeElec: ss ? (ss.extraPct < 0.3 ? "No string is held back by a shaded panel" : `A shaded panel holds back the current of its whole string (or is bypassed): ${f1(ss.panelLossPct)} % panel by panel becomes ${f1(ss.stringLossPct)} % as wired`) : "No string-by-string shade data for this design",
    quality: ml.qualityPct ? `Tolerance ${m.tolLowPct ?? 0} / +${m.tolUpPct} % — modules are sorted, so they deliver a little above the label on average (gain)` : "No positive-only power tolerance on the datasheet",
    lid: lid.source === "pan" ? `From the module's PAN file (${lid.pct} %)` : isNType(m) ? "n-type cells: no boron-oxygen LID; 0.5 % allowance for UV-induced loss" : "PVsyst proposed default for p-type (PERC) modules",
    mismatchStrings: o.totMis < 0.5 ? "Each direction has its own MPPT or equal strings" : "Panels facing different ways share an MPPT or a string (applied in full)",
    dcOhmic: `${d.dcRunM} m of ${o.dcMm2} mm² Cu: ${f2(o.dcPct)} % at full sun; the loss follows the current squared`,
    invEff: (ic.from === "ond" ? `Efficiency curve from the OND file (European ${ic.euroPct} %)` : ic.from === "euro" ? `Generic curve scaled to the datasheet's European efficiency ${ic.euroPct} %` : `Generic curve scaled to the ${inv.effPct} % maximum efficiency (European about ${ic.euroPct} %)`) + ", half hour by half hour on clear and cloudy days",
    invClip: `${o.nInv > 1 ? `${o.nInv} × ` : ""}${inv.acKw} kW AC on clear and cloudy days; clipping within the half hour and at cloud edges is not modelled`,
    invVoltage: o.voltEffOnly ? `Strings long enough all year, ${o.voltNearBest ? "a little " : ""}below the inverter's best voltage` : o.totVolt < 0.5 ? "Strings long enough all year" : "Strings too short (or too long) for this inverter",
    invThreshold: inv.thresholdW ? `Below ${inv.thresholdW} W of PV per inverter it feeds nothing (OND file)` : "No power threshold in the inverter data",
    invNight: inv.nightLossW ? `${inv.nightLossW} W${o.nInv > 1 ? ` × ${o.nInv} inverters` : ""} drawn from the grid at night (OND file)` : "No night consumption in the inverter data",
    acOhmic: `${f2(o.acPct)} % at rated output, the loss follows the current squared · ${d.acRunM} m of ${o.acMm2} mm² ${o.acMetal}`,
  };
  const sources: Partial<Record<LossKey, LossStep["source"]>> = {
    iam: ml.iamSource === "pan" ? "pan" : "pvsyst", bifacial: "design", irrLevel: ml.lowLightSource === "typical" ? "model" : "pan", temperature: "design",
    shadeElec: "ray-traced", quality: ml.qualityPct ? "pan" : "design", lid: lid.source === "pan" ? "pan" : "pvsyst", mismatchStrings: "design", dcOhmic: "design",
    invEff: ic.from === "ond" ? "ond" : "design", invClip: "design", invVoltage: "design", invThreshold: inv.thresholdW ? "ond" : "design",
    invNight: inv.nightLossW ? "ond" : "design", acOhmic: "design",
  };
  return { notes, sources, rows: notes };
}

/** The design's loss list (label, % of the step before, why) from its chain: every non-level step once; gains negative. */
function lossRows(chain: LossStep[], notes: Partial<Record<LossKey, string>>, panelByPanel: boolean): EngineeringResult["losses"] {
  return chain.filter((s) => s.kind !== "level" && !(ONLY_IF_ANY.has(s.key) && Math.abs(s.pct) < 0.005)).map((s) => ({
    label: s.key === "nearShade" && panelByPanel ? "Shading — panel by panel" : LOSS_LABEL[s.key] ?? s.label,
    pct: s.kind === "gain" ? -s.pct : s.pct,
    note: notes[s.key] ?? s.note ?? "",
  }));
}

/** The loss list without an energy estimate (design-side figures on the unshaded sky; no chain yet). */
function fallbackLosses(o: {
  ss: EngineeringResult["stringShade"]; shadingPct: number | null; shadingFromEnergy: boolean; ml: NonNullable<EngineeringResult["moduleLoss"]>;
  th: EngineeringResult["thermal"]; lid: ReturnType<typeof moduleLid>; totMis: number; totVolt: number; clip: number; clipSunny: number;
  inv: InverterSpec; ic: ReturnType<typeof inverterCurve>; dcPct: number; acPct: number; notes: Partial<Record<LossKey, string>>;
  bif: EngineeringResult["bifacial"]; d: EngineeringDesign; m: ModuleSpec;
}): EngineeringResult["losses"] {
  const n = o.notes;
  const rows: EngineeringResult["losses"] = [];
  if (o.ss) rows.push(
    { label: "Shading — panel by panel", pct: o.ss.panelLossPct, note: "Ray-traced from the 3D model; each panel loses only its own shaded part" },
    { label: LOSS_LABEL.shadeElec!, pct: o.ss.extraPct, note: n.shadeElec ?? "" },
  );
  else if (o.shadingPct != null) rows.push({ label: "Shading (year average)", pct: o.shadingPct, note: o.shadingFromEnergy ? "Ray-traced from the 3D model: energy lost to shade over the year" : "Ray-traced from the 3D model: share of the panel area in shade 9 AM–4 PM (no energy estimate yet)" });
  rows.push(
    { label: LOSS_LABEL.iam!, pct: o.ml.iamPct, note: n.iam ?? "" },
    ...(o.bif.gainPct ? [{ label: LOSS_LABEL.bifacial!, pct: -o.bif.gainPct, note: n.bifacial ?? "" }] : []),
    { label: LOSS_LABEL.irrLevel!, pct: o.ml.lowLightPct, note: n.irrLevel ?? "" },
    { label: LOSS_LABEL.temperature!, pct: o.th.annualLossPct, note: n.temperature ?? "" },
    ...(o.ml.qualityPct ? [{ label: LOSS_LABEL.quality!, pct: o.ml.qualityPct, note: n.quality ?? "" }] : []),
    { label: LOSS_LABEL.lid!, pct: o.lid.pct, note: n.lid ?? "" },
    { label: LOSS_LABEL.mismatchStrings!, pct: o.totMis, note: n.mismatchStrings ?? "" },
    { label: LOSS_LABEL.dcOhmic!, pct: o.dcPct, note: n.dcOhmic ?? "" },
    (() => { const e = yearEff(o.inv); return { label: LOSS_LABEL.invEff!, pct: 100 - e.pct, note: e.from === "euro" ? `European weighted efficiency ${e.pct} % (max ${o.inv.effPct} %)` : e.from === "curve" ? `Weighted from the efficiency curve: ${e.pct} % (max ${o.inv.effPct} %)` : `${o.inv.effPct} % max efficiency` }; })(),
    { label: LOSS_LABEL.invClip!, pct: o.clip, note: `${o.clipSunny.toFixed(1)} % on clear sunny days (unshaded sky; no energy estimate yet)` },
    { label: LOSS_LABEL.invVoltage!, pct: o.totVolt, note: n.invVoltage ?? "" },
    { label: LOSS_LABEL.acOhmic!, pct: o.acPct, note: n.acOhmic ?? "" },
  );
  return rows;
}

export interface AdjustedYield {
  /** Units a year of the estimate as it stands × the design's kWp (before this design's own losses). */
  base: number;
  /** Units a year of this design = P50 (expected, average year). */
  adjusted: number;
  /** The design's loss chain (per kWp; empty when the estimate has no chain). */
  chain: LossStep[];
  /** P50 and P90 (poor year, 1 in 10), units a year. */
  p50: number;
  p90: number;
  /** Month by month: kWh per kWp at the array (eArray) and at the meter (eGrid), and units for the system. */
  months: { month: number; days: number; eArray: number | null; eGrid: number; kwh: number }[];
  /** kWp the figures are for (the PV connected in strings). */
  kwp: number;
  /** P50 per kWp, performance ratio. */
  perKwp: number;
  pr: number | null;
  /** The design's year in detail (null for an estimate without a loss chain). */
  detail: DesignYield | null;
}

const yieldCache = new WeakMap<object, { e: EnergyEstimate; y: DesignYield | null }>();

/**
 * Expected units a year of this design: the estimate's chain with this design's module, mounting, strings, cables and
 * inverter, every step once (no base inverter, AC or unavailability counted twice). `base` stays the estimate × kWp.
 */
export function adjustedYield(e: EnergyEstimate | null, r: EngineeringResult, _inv?: InverterSpec): AdjustedYield | null {
  if (!e) return null;
  const kwp = r.dcKwp;
  const base = e.annual.clean * kwp;
  const est = usableEstimate(e);
  const a = estimateAssumptions(est ?? e);
  const p90k = p90Factor(a.uncertainty);
  if ((e as { designApplied?: boolean }).designApplied) {
    // already this design's figures (yield.ts finalEstimate): nothing more to apply
    return {
      base, adjusted: base, chain: e.lossChain ?? [], p50: base, p90: base * p90k, kwp, perKwp: e.annual.clean, pr: e.performanceRatio ?? null, detail: null,
      months: e.months.map((m) => ({ month: m.month, days: m.days, eArray: m.eArray ?? null, eGrid: m.clean, kwh: m.clean * kwp })),
    };
  }
  let y: DesignYield | null = null;
  if (est && r.yieldModel) {
    const hit = yieldCache.get(r.yieldModel);
    if (hit && hit.e === est) y = hit.y;
    else { y = designYield(est, r.yieldModel); yieldCache.set(r.yieldModel, { e: est, y }); }
  }
  if (!y) {
    // an estimate without a loss chain: its figure with the design's own extra factors
    const ym = r.yieldModel;
    const k = ym ? (1 + ym.bifacialPct / 100) * (1 - ym.shadeElecPct / 100) * (1 - ym.qualityPct / 100) * (1 - ym.mismatchStringsPct / 100) * (1 - ym.voltagePct / 100) * (1 - r.clippingPct / 100) : 1;
    const adjusted = base * k;
    return {
      base, adjusted, chain: [], p50: adjusted, p90: adjusted * p90k, kwp, perKwp: kwp ? adjusted / kwp : 0, pr: null, detail: null,
      months: e.months.map((m) => ({ month: m.month, days: m.days, eArray: m.eArray ?? null, eGrid: m.clean * k, kwh: m.clean * k * kwp })),
    };
  }
  const adjusted = y.p50 * kwp;
  return {
    base, adjusted, chain: y.chain, p50: adjusted, p90: adjusted * p90k, kwp, perKwp: y.p50, pr: y.pr, detail: y,
    months: y.months.map((m) => ({ ...m, kwh: m.eGrid * kwp })),
  };
}

/** Recommended inverters for a design: fits the PV power and has enough MPPTs for the directions. */
/** How many identical inverters a PV array needs (DC/AC per inverter at most ≈ 1.25, or the inverter's PV limit). */
export function invertersNeeded(inv: InverterSpec, kwp: number) {
  const perUnit = Math.min(inv.maxDcKw ?? inv.acKw * 1.4, inv.acKw * 1.25);
  return Math.max(1, Math.ceil(kwp / perUnit - 1e-9));
}

/**
 * Recommended inverters for a design: fits the PV power (several units for large roofs) and has enough MPPTs for the directions.
 * A hybrid / PCU is never preferred for an on-grid design (the default), and a grid-tie inverter does not fit a hybrid or off-grid one.
 */
export function rankInverters<T extends { spec: InverterSpec }>(list: T[], kwp: number, directions: number, systemType: SystemType = "ON_GRID") {
  return [...list]
    .map((x) => {
      const count = invertersNeeded(x.spec, kwp);
      const r = kwp / (x.spec.acKw * count);
      let s = Math.abs(r - 1.1) * 10; // aim for DC/AC ≈ 1.1
      if (r < 0.75) s += 20;
      s += (count - 1) * 3; // fewer, larger inverters are simpler to install
      if (x.spec.mpptCount * count < Math.min(2, directions)) s += 8;
      if (x.spec.phase === 1 && x.spec.acKw * count > 7) s += 15; // DISCOMs want three-phase above ~7 kW
      if (phaseIssue(x.spec)) s += 12; // its phase and AC current disagree: check its data first
      if (systemType === "ON_GRID" ? takesBattery(x.spec) : !takesBattery(x.spec)) s += systemType === "ON_GRID" ? 25 : 60;
      return { ...x, count, score: s, fits: s < 50 };
    })
    .sort((a, b) => a.score - b.score);
}

/**
 * Default design for a version when nothing is saved yet. With `hybrid.systemType` HYBRID / OFF_GRID it also carries the
 * system type, the backup need and load from the survey (or the defaults) and, when a battery is given, a bank sized for
 * that need; without it (or ON_GRID) the design is exactly the on-grid one.
 */
export function suggestDesign(groups: OrientationGroup[], m: ModuleSpec & { id?: string }, inv: InverterSpec & { id?: string }, inverterCount = 1, site: { minC: number; maxAmbC: number } = WB_SITE,
  hybrid?: { systemType?: SystemType | null; battery?: (BatterySpec & { id?: string }) | null; supply?: Supply | null }): EngineeringDesign {
  const d: EngineeringDesign = {
    version: 1, moduleId: m.id ?? null, module: strip(m), inverterId: inv.id ?? null, inverter: strip(inv), inverterCount,
    mppts: autoStrings(groups, m, inv, inverterCount, site), groups, dcRunM: 20, acRunM: 15, acCable: "al", site: { minC: site.minC, maxAmbC: site.maxAmbC }, earthing: { pits: 3, laType: "conventional", material: "copper" },
  };
  const st = hybrid?.systemType;
  if (!st || st === "ON_GRID") return d;
  const backup = resolveBackup({}, hybrid?.supply?.backup ?? null);
  return {
    ...d, systemType: st, backup, load: resolveLoad({}, hybrid?.supply?.monthlyUnits ?? null),
    ...(hybrid?.battery ? { battery: suggestBattery(hybrid.battery, d.inverter, backup) } : {}),
  };
}

function strip<T extends { id?: string }>(x: T): Omit<T, "id"> {
  const { id: _id, ...rest } = x;
  return rest;
}
