// Electrical design engine for a rooftop PV system: orientation groups, automatic stringing per MPPT,
// voltage/current checks against the inverter, mismatch and clipping losses, cable sizing, protection,
// earthing plan and bill of materials. Pure / isomorphic (no DB, no DOM).
//
// Conventions follow IEC 62548 / IS 16221 practice used for Indian rooftop systems:
//   • string Voc at the coldest cell temperature must stay below the inverter's max DC voltage,
//   • string Vmp at the hottest cell temperature must stay above the MPPT minimum,
//   • DC design current = 1.25 × Isc, string fuses only with ≥ 3 strings in parallel (1.5–2.4 × Isc),
//   • voltage drop ≤ 1.5 % DC and ≤ 1.5 % AC (cable losses stay inside the 8 % general loss allowance).
import { irradianceTable, panelPoa, tiltAzimuth, type EnergyEstimate } from "@/lib/energy/model";
import { bifacialResult, FLUSH_MAX_M, mountOf } from "./bifacial";
import { diodePoint, moduleLosses } from "./module-model";
import { compassPoint } from "@/lib/scene/sun";
import { cellTemp, fmtHour, moduleV, mpptVoltage, nominalDcV, thermal, DEFAULT_NOCT } from "./sim";
import { acAmps, acVolts, derateText, phaseIssue, yearEff } from "./inverter-data";
import type {
  BomLine, CableSize, Check, CheckLevel, EngineeringDesign, EngineeringResult, InverterSpec, ModuleSpec,
  MpptInput, MpptResult, OrientationGroup, PvString,
} from "./types";

export const RHO_CU = 0.0225; // Ω·mm²/m, copper at ~70 °C
export const RHO_AL = 0.036; // Ω·mm²/m, aluminium at ~70 °C
export const WB_SITE = { minC: 5, maxAmbC: 42 }; // West Bengal plains: coldest morning, hottest afternoon
const CELL_RISE = 28; // °C above ambient at full sun (roof-mounted, ventilated)

const NAMES: Record<string, string> = { N: "North", NNE: "North-northeast", NE: "Northeast", ENE: "East-northeast", E: "East", ESE: "East-southeast", SE: "Southeast", SSE: "South-southeast", S: "South", SSW: "South-southwest", SW: "Southwest", WSW: "West-southwest", W: "West", WNW: "West-northwest", NW: "Northwest", NNW: "North-northwest" };
export const directionName = (az: number) => NAMES[compassPoint(az)] ?? compassPoint(az);

// ---------------------------------------------------------------- earthing conductors (company standard)

const CU_SIZES = [4, 6, 10, 16, 25, 35, 50];
/** DC / AC equipment earth and LA down conductor for the chosen material. */
export function earthConductors(material: "copper" | "gi", acMm2: number) {
  if (material === "gi") {
    const strip = "19 × 3 mm GI strip";
    return { dcMm2: 57, acMm2: 57, laMm2: 57, dc: strip, ac: strip, la: strip, acBumped: false, short: "19 × 3 mm GI strip for DC, AC and LA earth" };
  }
  // 4 mm² Cu is enough while the AC phase conductor is small; above 10 mm² follow IS 3043 (≥ half the phase size)
  const acNeed = acMm2 > 10 ? CU_SIZES.find((x) => x >= acMm2 / 2) ?? 50 : 4;
  return {
    dcMm2: 4, acMm2: acNeed, laMm2: 10,
    dc: "4 mm² Cu, green, PVC insulated", ac: `${acNeed} mm² Cu, green, PVC insulated`, la: "10 mm² Cu",
    acBumped: acNeed > 4, short: `${acNeed > 4 ? `4 / ${acNeed}` : "4"} mm² Cu green earth wire, 10 mm² Cu for LA`,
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

/**
 * Suggests strings for every MPPT of `inverterCount` identical inverters. One orientation per MPPT when
 * there are enough MPPTs; otherwise equal-length strings of each orientation in parallel; as a last resort
 * one series string across orientations (flagged by the checks).
 */
export function autoStrings(groups: OrientationGroup[], m: ModuleSpec, inv: InverterSpec, inverterCount = 1, site = WB_SITE): MpptInput[] {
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
    const share = gs.map(() => 1);
    let free = slots - gs.length;
    while (free > 0) {
      // give a spare MPPT to the group with the most strings per MPPT (if it has more than one string)
      let best = -1, bestLoad = 1;
      gs.forEach((_, i) => { const load = need[i] / share[i]; if (load > bestLoad && share[i] < need[i]) { best = i; bestLoad = load; } });
      if (best < 0) break;
      share[best]++; free--;
    }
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

/** Energy clipped by the inverter (fraction of AC energy), from the average-day output profile. */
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
const ISOLATORS = [16, 20, 25, 32, 40, 50, 63];
const MCBS = [6, 10, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125];
const DC_CABLE: [number, number][] = [[4, 44], [6, 57], [10, 79], [16, 104]]; // mm², A (EN 50618, on tray, derated)
const AC_CABLE: [number, number][] = [[2.5, 24], [4, 32], [6, 41], [10, 57], [16, 76], [25, 101], [35, 125]]; // Cu, multicore
const AC_CABLE_AL: [number, number][] = [[4, 25], [6, 32], [10, 44], [16, 59], [25, 78], [35, 96], [50, 116], [70, 145]]; // Al XLPE armoured, multicore, in air (IS 7098, derated)
const AC_CABLE_FLEX: [number, number][] = [[1.5, 15], [2.5, 20], [4, 27], [6, 34], [10, 46], [16, 62], [25, 80], [35, 99]]; // Cu flexible multicore PVC (IS 694, derated)
export const DC_SIZES = DC_CABLE.map(([s]) => s).concat([16]);

export type AcCableType = "al" | "cu" | "cu-flex";
export const AC_CABLE_TYPES: Record<AcCableType, { label: string; metal: "Al" | "Cu"; spec: string; table: [number, number][] }> = {
  al: { label: "Aluminium armoured (XLPE)", metal: "Al", spec: "Al XLPE armoured, 1.1 kV (IS 7098)", table: AC_CABLE_AL },
  cu: { label: "Copper armoured (XLPE)", metal: "Cu", spec: "Cu XLPE armoured, 1.1 kV (IS 7098)", table: AC_CABLE },
  "cu-flex": { label: "Copper flexible (unarmoured)", metal: "Cu", spec: "Cu flexible PVC, 1.1 kV (IS 694), in conduit", table: AC_CABLE_FLEX },
};
/** Cores of the AC cable: phase(s) + neutral, optionally with an earth core. */
export const acCoreChoices = (phase: 1 | 3) => (phase === 1 ? ["2C", "3C"] : ["3.5C", "4C", "5C"]);

function pickCable(table: [number, number][], designA: number, dropOf: (mm2: number) => number, maxDrop: number) {
  for (const [mm2, amp] of table) if (amp >= designA && dropOf(mm2) <= maxDrop) return mm2;
  return table[table.length - 1][0];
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
  supply?: Supply | null }

/** The site's supply as the survey records it. */
export interface Supply { phase: 1 | 3 | null; sanctionedKw: number | null; discom?: string | null }

export function evaluate(d: EngineeringDesign, ctx: EvalContext, poaCache?: Record<string, number[][]>): EngineeringResult {
  const m = d.module, inv = d.inverter, nInv = Math.max(1, d.inverterCount);
  const L = stringLimits(m, inv, d.site);
  const poa = poaCache ?? poaTable(d.groups, ctx);
  const checks: Check[] = [];
  const add = (level: CheckLevel, title: string, detail: string) => checks.push({ level, title, detail });

  // mounting per panel group (tin shed / flush runs hotter than a raised structure)
  const flushOf: Record<string, boolean> = Object.fromEntries(d.groups.map((g) => [g.id, mountOf(d, g.id).flush]));
  const flush = d.groups.length ? d.groups.some((g) => g.count > 0 && flushOf[g.id]) : d.mounting === "flush"; // the hottest panels set the string limits
  const allFlush = d.groups.length ? d.groups.filter((g) => g.count > 0).every((g) => flushOf[g.id]) : flush;
  const mpFlush = (mp: MpptInput) => mp.strings.some((s) => s.segments.some((x) => x.count > 0 && flushOf[x.group]));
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
      fuseA, isolatorA: STD(ISOLATORS, 1.25 * Math.max(m.isc, iscTotal)),
      volt: strings.length ? mpptVoltage(mp, m, inv, ctx.lat, poa, mpFlush(mp)) : { lossPct: 0, startLossPct: 0, windowLossPct: 0, effLossPct: 0, winterStart: { actual: null, ideal: null }, summerStop: { actual: null, ideal: null }, minVmp: 0 },
    };
    if (!strings.length) return r;
    const tag = `${nInv > 1 ? `Inverter ${Math.floor(i / inv.mpptCount) + 1} · ` : ""}MPPT ${(i % inv.mpptCount) + 1}`;
    if (r.vocCold > Math.min(inv.maxDcV, m.maxSystemV)) add("fail", `${tag}: voltage too high`, `${seriesMax} panels in series reach ${r.vocCold.toFixed(0)} V on a cold ${d.site.minC} °C morning — above the inverter's ${inv.maxDcV} V limit. Use at most ${L.nMax} panels per string.`);
    else if (r.vocCold > inv.maxDcV * 0.95) add("warn", `${tag}: close to the voltage limit`, `Cold-morning Voc ${r.vocCold.toFixed(0)} V is within 5 % of the ${inv.maxDcV} V limit.`);
    else add("ok", `${tag}: cold-morning voltage`, `Voc at ${d.site.minC} °C = ${r.vocCold.toFixed(0)} V (limit ${inv.maxDcV} V).`);
    if (r.vmpHot < inv.mpptMinV) add("fail", `${tag}: voltage too low in summer`, `${seriesMin} panels give only ${r.vmpHot.toFixed(0)} V at ${L.cellHotC.toFixed(0)} °C cell temperature — below the MPPT range (${inv.mpptMinV}–${inv.mpptMaxV} V). Use at least ${L.nMin} panels per string.`);
    else if (r.vmpHot < inv.startV) add("warn", `${tag}: late start-up`, `Hot-day Vmp ${r.vmpHot.toFixed(0)} V is below the start voltage ${inv.startV} V; the inverter starts later in the morning.`);
    else add("ok", `${tag}: hot-day voltage`, `Vmp at ${L.cellHotC.toFixed(0)} °C cell = ${r.vmpHot.toFixed(0)} V (MPPT from ${inv.mpptMinV} V).`);
    if (r.vmpCold > inv.mpptMaxV) add("warn", `${tag}: above the MPPT range on cold days`, `Vmp ${r.vmpCold.toFixed(0)} V on cold mornings is above ${inv.mpptMaxV} V — the inverter limits output then.`);
    const v = r.volt;
    if (v.lossPct >= 0.5) {
      const low = v.windowLossPct > 0 && r.vmpCold > inv.mpptMaxV && seriesMin >= nRec ? "high" : "low";
      const late = v.winterStart.actual !== null && v.winterStart.ideal !== null && v.winterStart.actual > v.winterStart.ideal + 0.1
        ? ` In December the inverter starts at ${fmtHour(v.winterStart.actual)} instead of ${fmtHour(v.winterStart.ideal)}${v.summerStop.actual !== null && v.summerStop.ideal !== null && v.summerStop.actual < v.summerStop.ideal - 0.1 ? `; in June it stops at ${fmtHour(v.summerStop.actual)} instead of ${fmtHour(v.summerStop.ideal)}` : ""}.`
        : "";
      add(v.lossPct > 3 ? "fail" : "warn", `${tag}: string voltage too ${low} — about ${v.lossPct.toFixed(1)} % less generation`,
        low === "low"
          ? `${seriesMin} panel${seriesMin > 1 ? "s" : ""} in series give only ${r.vmpHot.toFixed(0)} V on hot afternoons (lowest ${v.minVmp.toFixed(0)} V). The inverter starts at ${inv.startV} V, tracks from ${inv.mpptMinV} V and works best near ${nominalDcV(inv).toFixed(0)} V.${late}${v.startLossPct + v.windowLossPct > 0.05 ? ` Lost to late start / below the MPPT range: ${(v.startLossPct + v.windowLossPct).toFixed(1)} %.` : ""}${v.effLossPct > 0.05 ? ` Lower inverter efficiency at this low voltage: ${v.effLossPct.toFixed(1)} %.` : ""} Use at least ${nRec} panels per string.`
          : `Vmp reaches ${r.vmpCold.toFixed(0)} V on cold mornings, above the ${inv.mpptMaxV} V MPPT maximum. Use at most ${L.nMppt} panels per string.`);
    }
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
    const alt = mpptVoltage({ strings: parts.map((c) => ({ segments: [{ group: g.id, count: c }] })) }, m, inv, ctx.lat, poa, !!flushOf[g.id]);
    const now = on.reduce((a, r) => a + r.volt.lossPct * r.kwp, 0) / (on.reduce((a, r) => a + r.kwp, 0) || 1);
    if (now - alt.lossPct < 0.3) continue;
    add("warn", `${g.label}: join the short strings`, `${on.map((r) => `${tagOf(r.index)} has ${r.strings} × ${r.seriesMax}`).join(", ")} panels. Put all ${total} on one MPPT as ${parts.length > 1 ? `${parts.length} strings of ${parts.join(" / ")}` : `one string of ${total}`}: higher voltage, earlier start and about ${(now - alt.lossPct).toFixed(1)} % more energy from these panels. The spare MPPT can stay empty.`);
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
  // module temperature
  const th = thermal(m, ctx.lat, poa, groupCount, { flush: flushOf, maxAmbC: d.site.maxAmbC });
  add(m.tkPmax < -0.38 && th.hotDay.lossPct > 15 ? "warn" : "ok", "Panel temperature",
    `On a ${d.site.maxAmbC} °C day the panels reach about ${th.hotDay.cellC.toFixed(0)} °C${allFlush ? " (flush on the roof)" : flush ? " (panels flush on the roof / shed)" : ""}: each ${m.wp} Wp panel gives about ${th.hotDay.wpAtHot.toFixed(0)} W at full sun (−${th.hotDay.lossPct.toFixed(1)} %). Over the year the temperature loss is ${th.annualLossPct.toFixed(1)} % with this module (${m.tkPmax} %/°C).${m.tkPmax < -0.38 ? " A TOPCon / HJT module (≈ −0.30 %/°C) loses less in summer." : ""}`);
  const acKw = inv.acKw * nInv;
  const ratio = acKw ? dcKwp / acKw : 0;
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
  const kwpTot = dcKwp;
  const totMis = mppts.reduce((a, r) => a + r.mismatchPct * r.kwp, 0) / (mppts.reduce((a, r) => a + r.kwp, 0) || 1);
  const totVolt = mppts.reduce((a, r) => a + r.volt.lossPct * r.kwp, 0) / (mppts.reduce((a, r) => a + r.kwp, 0) || 1);
  const clip = clippingLoss(ctx.energy, kwpTot, acKw) * 100;
  const clipSunny = clippingLoss(ctx.energy, kwpTot, acKw, true) * 100;

  // cables
  const strCount = mppts.reduce((a, r) => a + r.strings, 0);
  const nSer = Math.max(1, ...mppts.map((r) => r.seriesMax));
  const vStr = nSer * m.vmp;
  const dcDesignA = 1.25 * m.isc;
  const dcDrop = (mm2: number) => ((2 * d.dcRunM * m.imp * RHO_CU) / (mm2 * vStr)) * 100;
  const dcAuto = pickCable(DC_CABLE.slice(0, 3), dcDesignA, dcDrop, 1.5);
  const dcMm2 = d.dcMm2 && DC_CABLE.some(([s]) => s === d.dcMm2) ? d.dcMm2 : dcAuto;
  const acI = inv.maxAcA;
  const acV = acVolts(inv);
  const acType = AC_CABLE_TYPES[d.acCable ?? "cu"] ?? AC_CABLE_TYPES.cu;
  const acAl = acType.metal === "Al";
  const acDrop = (mm2: number) => ((inv.phase === 1 ? 2 : Math.sqrt(3)) * d.acRunM * acI * (acAl ? RHO_AL : RHO_CU) / (mm2 * acV)) * 100;
  const mcb = STD(MCBS, 1.25 * acI);
  const acAuto = pickCable(acType.table, mcb, acDrop, 1.5);
  const acMm2 = d.acMm2 && acType.table.some(([s]) => s === d.acMm2) ? d.acMm2 : acAuto;
  const acCores = d.acCores && acCoreChoices(inv.phase).includes(d.acCores) ? d.acCores : inv.phase === 1 ? "2C" : "4C";
  const acMetal = acType.metal;
  const ampOf = (t: [number, number][], mm2: number) => t.find(([s]) => s === mm2)?.[1] ?? 0;
  if (acMm2 !== acAuto && ampOf(acType.table, acMm2) < mcb) add("fail", "AC cable too thin", `${acMm2} mm² ${acType.label.toLowerCase()} carries about ${ampOf(acType.table, acMm2)} A — less than the ${mcb} A MCB. Use ${acAuto} mm² or more.`);
  if (dcMm2 !== dcAuto && ampOf(DC_CABLE, dcMm2) < dcDesignA) add("fail", "DC cable too thin", `${dcMm2} mm² carries ${ampOf(DC_CABLE, dcMm2)} A — less than ${dcDesignA.toFixed(1)} A (1.25 × Isc).`);
  const cableOptions = {
    dcAuto, acAuto,
    dc: DC_CABLE.map(([mm2, amp]) => ({ mm2, amp, dropPct: Math.round(dcDrop(mm2) * 100) / 100, ok: amp >= dcDesignA })),
    ac: acType.table.map(([mm2, amp]) => ({ mm2, amp, dropPct: Math.round(acDrop(mm2) * 100) / 100, ok: amp >= mcb })),
    acCores: acCoreChoices(inv.phase), acCoresAuto: inv.phase === 1 ? "2C" : "4C",
  };
  // earth conductor sized against the copper-equivalent area of the phase conductor
  const E = earthConductors(d.earthing.material ?? "copper", acAl ? acMm2 * 0.61 : acMm2);
  if (E.acBumped) add("warn", "AC earth conductor", `The AC cable is ${acMm2} mm² ${acMetal}, so a 4 mm² earth wire is too small for the inverter/ACDB earth (IS 3043: at least half the phase conductor). Use ${E.acMm2} mm² Cu, or 19 × 3 mm GI strip.`);
  const cables: CableSize[] = [
    { label: "DC string cable", mm2: dcMm2, designA: dcDesignA, dropPct: dcDrop(dcMm2), lengthM: d.dcRunM, spec: `${dcMm2} mm² Cu solar cable, 1.5 kV DC, EN 50618 / IS 17293 (red +, black −)` },
    { label: "AC cable (inverter → ACDB → meter)", mm2: acMm2, designA: 1.25 * acI, dropPct: acDrop(acMm2), lengthM: d.acRunM, spec: `${acCores} × ${acMm2} mm² ${acType.spec}${acAl ? ", Al-Cu bimetallic lugs at the inverter & MCB" : ""}` },
    { label: "Equipment earthing (DC side)", mm2: E.dcMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.dc },
    { label: "Equipment earthing (AC side)", mm2: E.acMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.ac },
    { label: "Lightning arrester down conductor", mm2: E.laMm2, designA: 0, dropPct: 0, lengthM: 0, spec: E.la },
  ];
  if (dcDrop(dcMm2) > 1.5) add("warn", "DC voltage drop", `${dcDrop(dcMm2).toFixed(2)} % over ${d.dcRunM} m even with ${dcMm2} mm² — shorten the run.`);
  if (acDrop(acMm2) > 1.5) add("warn", "AC voltage drop", `${acDrop(acMm2).toFixed(2)} % over ${d.acRunM} m even with ${acMm2} mm² ${acMetal}.`);

  const losses = [
    { label: "Orientation / string mismatch", pct: totMis, note: totMis < 0.5 ? "Each direction has its own MPPT or equal strings" : "Panels facing different ways share an MPPT or a string" },
    { label: "Panel temperature", pct: th.annualLossPct, note: `NOCT ${th.noct} °C, ${m.tkPmax} %/°C · ${th.hotDay.cellC.toFixed(0)} °C cells on a ${d.site.maxAmbC} °C day` },
    { label: "String voltage (start-up, MPPT range, efficiency)", pct: totVolt, note: totVolt < 0.5 ? "Strings long enough all year" : "Strings too short (or too long) for this inverter" },
    { label: "Inverter clipping (average day)", pct: clip, note: `${clipSunny.toFixed(1)} % on clear sunny days` },
    (() => { const e = yearEff(inv); return { label: "Inverter conversion", pct: 100 - e.pct, note: e.from === "euro" ? `European weighted efficiency ${e.pct} % (max ${inv.effPct} %)` : e.from === "curve" ? `Weighted from the efficiency curve: ${e.pct} % (max ${inv.effPct} %)` : `${inv.effPct} % max efficiency` }; })(),
    { label: "DC cable (at full sun)", pct: dcDrop(dcMm2), note: `${d.dcRunM} m of ${dcMm2} mm²` },
    { label: "AC cable (at full output)", pct: acDrop(acMm2), note: `${d.acRunM} m of ${acMm2} mm² ${acMetal}` },
  ];
  // module behaviour from its datasheet / PAN file: glass reflection, weak-light efficiency, power tolerance
  const wired = Object.values(groupCount).some((n) => n > 0);
  const ml = moduleLosses(m, d.groups.map((g) => ({ ...g, count: wired ? groupCount[g.id] ?? 0 : g.count })), ctx);
  losses.splice(1, 0,
    { label: "Reflection at the glass (incidence angle, IAM)", pct: ml.iamPct, note: ml.iamSource === "pan" ? `Module's own IAM profile from its PAN file${m.frontSurface ? ` (${m.frontSurface})` : ""}` : "Typical glass (ASHRAE b0 = 0.05) — import the PAN file for the module's own profile" },
    { label: "Low light (efficiency in weak sun)", pct: ml.lowLightPct, note: ml.lowLightSource === "pan" ? `Module's measured efficiency at 200–800 W/m² (${m.lowLight!.map(([g, v]) => `${g}: ${v > 0 ? "+" : ""}${v} %`).join(", ")})` : ml.lowLightSource === "diode" ? "From the module's PVsyst diode model" : "Typical crystalline module — import the PAN file for the module's own data" },
  );
  if (ml.qualityPct) losses.splice(3, 0, { label: "Module quality (power tolerance)", pct: ml.qualityPct, note: `Tolerance ${m.tolLowPct ?? 0} / +${m.tolUpPct} % — modules are sorted, so they deliver a little above the label on average (gain)` });
  if (m.diode) add("ok", "Module electrical model", `Panel voltages through the day use the module's PVsyst one-diode model (Rs ${m.diode.rs} Ω, Rsh ${m.diode.rsh} Ω, γ ${m.diode.gamma}) — Vmp ${L.vmpHot.toFixed(1)} V on hot afternoons, ${L.vmpCold.toFixed(1)} V on cold mornings.`);

  const ss = ctx.stringShade !== undefined ? ctx.stringShade : d.stringShade ?? null;
  if (ss) {
    losses.unshift(
      { label: "Shading — panel by panel", pct: ss.panelLossPct, note: "Ray-traced from the 3D model; each panel loses only its own shaded part" },
      { label: "Shading — string effect (panels in series)", pct: ss.extraPct, note: ss.extraPct < 0.3 ? "No string is held back by a shaded panel" : "A shaded panel holds back the current of its whole string (or is bypassed)" },
    );
    for (const row of ss.rows) {
      const extra = row.stringLossPct - row.panelLossPct;
      const tag = `String ${row.no} (${nInv > 1 ? `inverter ${row.inverter}, ` : ""}MPPT ${row.mppt})`;
      const who = row.worst ? `${row.shadedPanels || 1} of ${row.panels} panels get shade (panel ${row.worst.pos} of the string loses ${row.worst.lossPct} % of its own sun)` : "";
      if (row.stringLossPct >= 3 && extra >= 1) add("warn", `${tag}: shade costs the whole string ${row.stringLossPct} %`, `${who}. Panel by panel that is only ${row.panelLossPct} %, but in series the string loses ${row.stringLossPct} % a year. Put the shaded panels on their own string / MPPT, move them out of the shade, or use optimisers.`);
      else if (row.stringLossPct >= 1) add("ok", `${tag}: shading ${row.stringLossPct} %`, `${who}. In series the string loses ${row.stringLossPct} % a year (${row.panelLossPct} % panel by panel).`);
    }
  } else if (ctx.shadingPct != null) losses.unshift({ label: "Shading (year average)", pct: ctx.shadingPct, note: "Ray-traced from the 3D model" });

  const vocMax = Math.max(0, ...mppts.map((r) => r.vocCold));
  const spdV = [600, 1000, 1200].find((v) => v >= vocMax * 1.2) ?? 1500;
  const isoA = Math.max(16, ...mppts.map((r) => r.isolatorA));
  const fuse = mppts.find((r) => r.fuseA)?.fuseA ?? null;
  const protection = {
    dcIsolator: `2-pole DC isolator ${isoA} A, ${vocMax > 600 ? "1000" : "600"} V DC, one per MPPT`,
    dcSpd: `Type II DC SPD, Ucpv ≥ ${Math.ceil(vocMax * 1.2)} V (use ${spdV} V DC), 20/40 kA`,
    fuses: fuse ? `gPV string fuses ${fuse} A, 1000 V DC, on + and − of each string` : null,
    acMcb: `${inv.phase === 1 ? "2-pole" : "4-pole"} MCB ${mcb} A, C-curve, 10 kA`,
    acSpd: `Type II AC SPD, 275 V, ${inv.phase === 1 ? "1P + N" : "3P + N"}, 20/40 kA`,
    rccb: `${inv.phase === 1 ? "2-pole" : "4-pole"} RCCB ${STD([25, 40, 63, 80, 100], mcb)} A, 300 mA (where the DISCOM requires it)`,
  };

  const earthing = [
    { pit: "E1 · DC earth pit", purpose: "PV array and DC side", connects: ["Module frames (earthing clips / lugs on every module)", "Mounting structure (each row bonded)", "DCDB enclosure and DC SPD earth terminal"], conductor: `${E.dc} to a chemical earth electrode, 3 m (IS 3043)` },
    { pit: "E2 · AC earth pit", purpose: "Inverter and AC side", connects: ["Inverter body / PE terminal", "ACDB enclosure and AC SPD earth terminal", "Meter box / RCCB earth"], conductor: `${E.ac} to a chemical earth electrode, 3 m (IS 3043)` },
    { pit: "E3 · Lightning arrester pit", purpose: "Lightning protection", connects: [d.earthing.laType === "ese" ? "ESE lightning arrester on a mast above the highest module" : "Conventional lightning arrester (spike) at least 1 m above the highest module", "Separate down conductor, not run with PV cables"], conductor: `${E.la} down conductor, dedicated chemical earth electrode` },
  ].slice(0, Math.max(3, d.earthing.pits));
  add("ok", "Earthing", "Three separate earth pits — DC, AC and lightning arrester — each to be tested ≤ 5 Ω and recorded at commissioning.");

  // BOM
  const strLen = strCount * 2 * d.dcRunM * 1.1;
  // Indicative BOM — main items only. The final BOM is made after the project is confirmed.
  const bom: BomLine[] = [
    { item: "Solar PV module", spec: `${m.make} ${m.model} · ${m.wp} Wp ${m.tech}${m.dcr ? " · DCR" : ""}`, qty: usedPanels, unit: "nos" },
    { item: "Grid-tie inverter", spec: `${inv.make} ${inv.model} · ${inv.acKw} kW · ${inv.phase === 1 ? "single" : "three"} phase · ${inv.mpptCount} MPPT`, qty: nInv, unit: "nos" },
    { item: "Mounting structure", spec: "As per the 3D design", qty: 1, unit: "set" },
    { item: "DC cable", spec: `${dcMm2} mm² Cu solar cable (red & black)`, qty: Math.ceil(strLen / 10) * 10, unit: "m (approx.)" },
    { item: "AC cable", spec: `${acCores} × ${acMm2} mm² ${acType.label}${acAl ? " + bimetallic lugs" : ""}`, qty: Math.ceil((d.acRunM * 1.1) / 5) * 5, unit: "m (approx.)" },
    { item: "DCDB & ACDB", spec: "With isolator, SPDs, MCB (ratings in Protection)", qty: nInv, unit: "set" },
    { item: "Earthing", spec: `3 chemical earth pits (DC, AC, LA) · ${E.short}`, qty: Math.max(3, d.earthing.pits), unit: "pits" },
    { item: "Lightning arrester", spec: d.earthing.laType === "ese" ? "ESE with mast" : "Conventional, 1 m spike", qty: 1, unit: "nos" },
    { item: "Net meter & solar meter", spec: `As per DISCOM (${inv.phase === 1 ? "1-phase" : "3-phase"})`, qty: 1, unit: "set" },
  ];

  const bif = bifacialResult(d);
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
  };
}

const rank = (l: CheckLevel) => (l === "fail" ? 0 : l === "warn" ? 1 : 2);

/** Expected units a year after the extra electrical losses (mismatch above the 1 % already in the model, clipping, inverter). */
export function adjustedYield(e: EnergyEstimate | null, r: EngineeringResult, inv: InverterSpec) {
  if (!e) return null;
  const base = e.annual.clean * r.dcKwp;
  // the estimate already holds 1 % mismatch and its own temperature model: correct both for this design
  const thermalK = r.thermal ? (1 - r.thermal.annualLossPct / 100) / (1 - r.thermal.modelLossPct / 100) : 1;
  // the estimate holds shade panel by panel; series wiring adds the string effect
  const shadeK = (1 - (r.stringShade?.extraPct ?? 0) / 100) * (1 + (r.bifacial?.gainPct ?? 0) / 100);
  // reflection, weak-light and tolerance are not in the estimate at all (older saved results lack them)
  const ml = r.moduleLoss;
  const modK = ml ? (1 - ml.iamPct / 100) * (1 - ml.lowLightPct / 100) * (1 - ml.qualityPct / 100) : 1;
  const k = modK * (1 - Math.max(0, r.mismatchPct - 1) / 100) * (1 - r.clippingPct / 100) * Math.min(1, yearEff(inv).pct / 97) * (1 - (r.voltageLossPct ?? 0) / 100) * thermalK * shadeK;
  return { base, adjusted: base * k };
}

/** Recommended inverters for a design: fits the PV power and has enough MPPTs for the directions. */
/** How many identical inverters a PV array needs (DC/AC per inverter at most ≈ 1.25, or the inverter's PV limit). */
export function invertersNeeded(inv: InverterSpec, kwp: number) {
  const perUnit = Math.min(inv.maxDcKw ?? inv.acKw * 1.4, inv.acKw * 1.25);
  return Math.max(1, Math.ceil(kwp / perUnit - 1e-9));
}

/** Recommended inverters for a design: fits the PV power (several units for large roofs) and has enough MPPTs for the directions. */
export function rankInverters<T extends { spec: InverterSpec }>(list: T[], kwp: number, directions: number) {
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
      return { ...x, count, score: s, fits: s < 50 };
    })
    .sort((a, b) => a.score - b.score);
}

/** Default design for a version when nothing is saved yet. */
export function suggestDesign(groups: OrientationGroup[], m: ModuleSpec & { id?: string }, inv: InverterSpec & { id?: string }, inverterCount = 1, site: { minC: number; maxAmbC: number } = WB_SITE): EngineeringDesign {
  return {
    version: 1, moduleId: m.id ?? null, module: strip(m), inverterId: inv.id ?? null, inverter: strip(inv), inverterCount,
    mppts: autoStrings(groups, m, inv, inverterCount, site), groups, dcRunM: 20, acRunM: 15, acCable: "al", site: { minC: site.minC, maxAmbC: site.maxAmbC }, earthing: { pits: 3, laType: "conventional", material: "copper" },
  };
}

function strip<T extends { id?: string }>(x: T): Omit<T, "id"> {
  const { id: _id, ...rest } = x;
  return rest;
}
