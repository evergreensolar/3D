// Server-side helpers: equipment catalogue in the database and the inputs of a version's electrical design.
import type { DesignVersion, Project } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { nullIfMissing } from "@/lib/storage/errors";
import type { PanelsFile } from "@/lib/scene/panels";
import { readEstimate, type EnergyEstimate } from "@/lib/energy/model";
import { seriesYear, YearShade, type SeriesInfo } from "@/lib/energy/shadeloss";
import { chainFactor, type LossKey } from "@/lib/energy/losschain";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules, vikram630 } from "./catalog";
import { equipmentKey } from "./equipment-key";
import { adjustedYield, orientationGroups } from "./calc";
import { stringsOnMppts } from "./ratings";
import { buildSld } from "./sld";
import { buildConnection, discomFor } from "./connection";
import { BATTERY_CHEM_LABEL, type BatterySpec, type EngineeringDesign, type EngineeringResult, type InverterSpec, type ModuleSpec, type OrientationGroup } from "./types";
import type { EquipmentKind } from "./schema";
import { supplyFromPayload, type ProjectSupply } from "./supply";
import type { ModelPanelSize, Supply } from "./calc";
import { panelShade, stringShading, type StringShade } from "./stringshade";
import { mountingSummary } from "./bifacial";
import { planFromPanels } from "./stringplan";
import { evaluateSaved, finalEstimate } from "./yield";
import { shadeView } from "@/lib/energy/shade-view";
import { MONTHS } from "@/lib/time";

/** Long and short side (m) of a panel's top surface: smallest rectangle around its corners in the panel plane. */
function panelSides(tris: ArrayLike<number>): { long: number; short: number } | null {
  const P: number[][] = [];
  for (let i = 0; i + 2 < tris.length; i += 3) P.push([tris[i], tris[i + 1], tris[i + 2]]);
  if (P.length < 3) return null;
  // plane normal from the largest triangle
  let n = [0, 0, 0], best = 0;
  for (let i = 0; i + 2 < P.length; i += 3) {
    const [a, b, c] = [P[i], P[i + 1], P[i + 2]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const m = Math.hypot(x[0], x[1], x[2]);
    if (m > best) { best = m; n = x.map((q) => q / m); }
  }
  if (!best) return null;
  const e1 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const d = e1[0] * n[0] + e1[1] * n[1] + e1[2] * n[2];
  let u = [e1[0] - d * n[0], e1[1] - d * n[1], e1[2] - d * n[2]];
  const um = Math.hypot(u[0], u[1], u[2]); u = u.map((q) => q / um);
  const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const pts = P.map((q) => [q[0] * u[0] + q[1] * u[1] + q[2] * u[2], q[0] * w[0] + q[1] * w[1] + q[2] * w[2]]);
  // convex hull, then the smallest-area rectangle aligned with one hull edge
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: number[][] = [], up: number[][] = [];
  for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 1e-12) lo.pop(); lo.push(q); }
  for (const q of [...pts].reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 1e-12) up.pop(); up.push(q); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  let res: { long: number; short: number; area: number } | null = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-6) continue;
    const c = (b[0] - a[0]) / L, s2 = (b[1] - a[1]) / L;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of h) { const x = q[0] * c + q[1] * s2, y = -q[0] * s2 + q[1] * c; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const A = (x1 - x0) * (y1 - y0);
    if (!res || A < res.area) res = { long: Math.max(x1 - x0, y1 - y0), short: Math.min(x1 - x0, y1 - y0), area: A };
  }
  return res;
}

/** Median panel size in the model and whether it mixes sizes. */
export function modelPanelSize(panels: { tris: ArrayLike<number>; sizeMm?: number[] }[]): ModelPanelSize | null {
  const dims = panels.map((p) => (p.sizeMm?.length === 2 ? { long: p.sizeMm[0] / 1000, short: p.sizeMm[1] / 1000 } : panelSides(p.tris))).filter((x): x is NonNullable<typeof x> => !!x && x.long > 0.3).map((x) => [Math.round(x.long * 1000), Math.round(x.short * 1000)] as const);
  if (!dims.length) return null;
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const longMm = med(dims.map((d) => d[0])), shortMm = med(dims.map((d) => d[1]));
  // distinct sizes, rounded to 10 mm, ignoring tiny drawing differences
  const sizes = [...new Set(dims.map(([l, w]) => `${Math.round(l / 10) * 10} × ${Math.round(w / 10) * 10}`))];
  const varies = dims.some(([l, w]) => Math.abs(l - longMm) > 30 || Math.abs(w - shortMm) > 30);
  return { longMm, shortMm, varies, sizes: varies ? sizes.slice(0, 4) : [] };
}

export interface EquipmentRow<T> { id: string; make: string; model: string; rating: number; spec: T; seeded: boolean; active: boolean }

let seeding: Promise<void> | null = null;
/** Adds the typical modules and inverters on first use, the generic hybrid inverters and batteries, and the Vikram 630 Wp (each once; never again after that). */
export async function ensureCatalog() {
  if (!seeding) {
    seeding = (async () => {
      await seedEquipment();
      await seedBatteries();
      await seedVikram630();
    })().catch((e) => { seeding = null; throw e; });
  }
  await seeding;
}

async function seedEquipment() {
  // the typical catalogue is added once only, so items the team deletes do not come back
  if (await db.appSetting.findUnique({ where: { key: "equipment-seeded" } })) return;
  const mark = () => db.appSetting.upsert({ where: { key: "equipment-seeded" }, create: { key: "equipment-seeded", value: true }, update: {} });
  if (await db.equipment.count()) { await mark(); return; }
  const data = [
    ...defaultModules().map((m) => ({ kind: "module", make: m.make, model: m.model, rating: m.wp, spec: m as object, seeded: true })),
    ...defaultInverters().map((i) => ({ kind: "inverter", make: i.make, model: i.model, rating: i.acKw * 1000, spec: i as object, seeded: true })),
  ];
  if (data.length) await db.equipment.createMany({ data });
  await mark();
}

/** Rows the generic hybrid / battery seed adds: those whose kind, make and model are not in the list yet. */
export function batterySeedRows(have: { kind: string; make: string; model: string }[]) {
  const key = (k: string, make: string, model: string) => `${k}|${make.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
  const got = new Set(have.map((e) => key(e.kind, e.make, e.model)));
  return [
    ...defaultHybridInverters().map((i) => ({ kind: "inverter", make: i.make, model: i.model, rating: i.acKw * 1000, spec: i as object, seeded: true })),
    ...defaultBatteries().map((b) => ({ kind: "battery", make: b.make, model: b.model, rating: Math.round(b.kwh * 1000), spec: b as object, seeded: true })),
  ].filter((x) => !got.has(key(x.kind, x.make, x.model)));
}

/** Generic hybrid inverters and batteries, added once to every install (new and existing) — AppSetting "battery-seeded". */
async function seedBatteries() {
  if (await db.appSetting.findUnique({ where: { key: "battery-seeded" } })) return;
  const have = await db.equipment.findMany({ where: { kind: { in: ["inverter", "battery"] } }, select: { kind: true, make: true, model: true } });
  const data = batterySeedRows(have);
  if (data.length) await db.equipment.createMany({ data });
  await db.appSetting.upsert({ where: { key: "battery-seeded" }, create: { key: "battery-seeded", value: true }, update: {} });
}

/** Is this panel (same maker and model, however they are written) in the list already? */
export function hasModule(have: { make: string; model: string }[], m: { make: string; model: string }) {
  return have.some((e) => equipmentKey(e) === equipmentKey(m));
}

/** Vikram Solar HYPERSOL 630 Wp, added once to every install (AppSetting "vikram-630-seeded"); not again if the team deletes it. */
async function seedVikram630() {
  const key = "vikram-630-seeded";
  if (await db.appSetting.findUnique({ where: { key } })) return;
  const m = vikram630();
  const have = await db.equipment.findMany({ where: { kind: "module" }, select: { make: true, model: true } });
  if (!hasModule(have, m)) await db.equipment.create({ data: { kind: "module", make: m.make, model: m.model, rating: m.wp, spec: m as object, seeded: false } });
  await db.appSetting.upsert({ where: { key }, create: { key, value: true }, update: {} });
}

export async function listEquipment<T extends ModuleSpec | InverterSpec | BatterySpec>(kind: EquipmentKind, includeInactive = false): Promise<EquipmentRow<T>[]> {
  await ensureCatalog();
  const rows = await db.equipment.findMany({ where: { kind, ...(includeInactive ? {} : { active: true }) }, orderBy: [{ make: "asc" }, { rating: "asc" }, { model: "asc" }] });
  return rows.map((r) => ({ id: r.id, make: r.make, model: r.model, rating: r.rating, spec: { ...(r.spec as object), make: r.make, model: r.model } as T, seeded: r.seeded, active: r.active }));
}

/** A panel's centre and plan outline (outline corners as x, y, z triplets) for the string layout drawing. */
export interface PanelShape { center: number[]; tris: number[]; normal: number[]; bypass?: string; shade?: string; skyShade?: number }
function panelShape(p: PanelsFile["panels"][number]): PanelShape {
  const pts: [number, number, number][] = [];
  for (let i = 0; i + 2 < p.tris.length; i += 3) pts.push([p.tris[i], p.tris[i + 1], p.tris[i + 2]]);
  pts.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[2] - o[2]) - (a[2] - o[2]) * (b[0] - o[0]);
  const lo: number[][] = [], up: number[][] = [];
  for (const q of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...pts].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  const h = pts.length < 3 ? pts : lo.slice(0, -1).concat(up.slice(0, -1));
  return { center: p.center.map((x) => Math.round(x * 100) / 100), tris: h.flat().map((x) => Math.round(x * 100) / 100), normal: p.normal.map((x) => Math.round(x * 1e4) / 1e4), ...(p.shade !== undefined ? { shade: p.shade } : { bypass: p.bypass }), skyShade: p.skyShade };
}

/**
 * Panel directions of a processed version (from its panels.json). With the site and estimate also the shaded area of the
 * older shade codes by month (fileShade), so the open editor works out the strings' loss exactly as saving does.
 */
export async function versionGroups(p: Pick<Project, "northOffsetDeg">, v: Pick<DesignVersion, "panelsKey">, o?: { site: ShadeSite; estimate: EnergyEstimate | null }): Promise<{ groups: OrientationGroup[]; of: string[]; shapes: PanelShape[]; panelCount: number; wp: number | null; panelSize: ModelPanelSize | null; shadeMoments?: number; shadeArea?: number[] }> {
  const none = { groups: [], of: [], shapes: [], panelCount: 0, wp: null, panelSize: null };
  if (!v.panelsKey) return none;
  const buf = await storage().get(v.panelsKey).catch(nullIfMissing);
  if (!buf) return none;
  const f = JSON.parse(buf.toString("utf8")) as PanelsFile;
  const normals = f.panels.map((x) => x.normal as [number, number, number]);
  const wps = f.panels.map((x) => x.wp).filter((x): x is number => !!x);
  const wp = wps.length ? Math.round(wps.reduce((a, b) => a + b, 0) / wps.length) : null;
  return { ...orientationGroups(normals, p.northOffsetDeg, f.panels.map((x) => x.heightM ?? null)), shapes: f.panels.map(panelShape), panelCount: f.panels.length, wp, panelSize: modelPanelSize(f.panels), shadeMoments: f.shadeMoments, ...(o ? { shadeArea: fileShade(o.site, f, o.estimate)?.area } : {}) };
}

type ShadeFile = Pick<PanelsFile, "panels" | "shadeMoments">;
type ShadeSite = Pick<Project, "latitude" | "longitude" | "northOffsetDeg">;

/**
 * Shade of a version's panels for the string calculation. The older codes hold no exact area: with the version's
 * estimate its month-by-month light loss sets it, so the light lost and the string effect fit together.
 */
export function fileShade(p: ShadeSite, f: ShadeFile, estimate?: EnergyEstimate | null): { shade: YearShade; from: SeriesInfo["from"]; area?: number[] } | null {
  const found = panelShade(f.panels, f.shadeMoments);
  if (!found || found.from === "traced" || !estimate) return found;
  // an estimate that has its string effect keeps the area it was worked out with
  const kept = estimate.series?.area;
  if (estimate.series && !kept) return found;
  if (kept) return { ...panelShade(f.panels, undefined, (m) => kept[m])!, area: kept };
  const light = (k: number) => seriesYear({ lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg, panels: f.panels, shade: YearShade.fromCodes(f.panels, () => k)!, mppts: [f.panels.map((_, i) => [i])] }).months;
  const none = light(0), full = light(1);
  const area = none.map((n, m) => {
    const e = estimate.months[m], beam = n.area - full[m].area;
    const got = e && e.noShade > 0 ? Math.min(1, e.clean / e.noShade) : 1;
    return beam > 1e-6 * n.free ? Math.round(Math.min(1.5, Math.max(0, (n.area - got * n.free) / beam)) * 1e4) / 1e4 : 1;
  });
  return { ...panelShade(f.panels, undefined, (m) => area[m])!, area };
}

/** String-wise shading of a design on a version's panels (null without panels or per-section shade data). */
export function designStringShade(p: ShadeSite, f: ShadeFile | null | undefined, d: Pick<EngineeringDesign, "mppts" | "inverter" | "groups"> & { module?: EngineeringDesign["module"] }, estimate?: EnergyEstimate | null): StringShade | null {
  if (!f?.panels?.length) return null;
  return stringShading(planFromPanels(f.panels, d, p.northOffsetDeg), f.panels, { lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg }, fileShade(p, f, estimate)?.shade, d.module);
}

/** Reads the version's panels.json and works out the design's string-wise shading. */
export async function versionStringShade(p: ShadeSite, v: Pick<DesignVersion, "panelsKey"> & { energyEstimate?: unknown }, d: Pick<EngineeringDesign, "mppts" | "inverter" | "groups"> & { module?: EngineeringDesign["module"] }): Promise<StringShade | null> {
  if (!v.panelsKey) return null;
  const buf = await storage().get(v.panelsKey).catch(nullIfMissing);
  if (!buf) return null;
  return designStringShade(p, JSON.parse(buf.toString("utf8")) as PanelsFile, d, readEstimate(v.energyEstimate));
}

/** The saved electrical design of a version, evaluated (null when none is saved). */
/**
 * The site's supply (phase, sanctioned load) from the survey this project was made from, when it has one, with what
 * the survey says about the system: type wanted (on-grid / hybrid / off-grid), monthly units and the backup block.
 */
export async function projectSupply(projectId: string): Promise<ProjectSupply | null> {
  const s = await db.surveyRequest.findUnique({ where: { projectId }, select: { payload: true } }).catch(() => null);
  return supplyFromPayload(s?.payload);
}

export function savedEngineering(p: Pick<Project, "latitude" | "longitude" | "northOffsetDeg">, v: Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount"> & { layout?: unknown }, supply?: Supply | null, o: { monthlyUnits?: number | null } = {}): { design: EngineeringDesign; result: EngineeringResult } | null {
  return evaluateSaved(p, v, supply, o);
}

/** Monthly units from the project's savings inputs (null when not entered). */
export function financeUnitsOf(p: Pick<Project, "finance">): number | null {
  const fu = (p.finance as { monthlyUnits?: unknown } | null)?.monthlyUnits;
  return typeof fu === "number" && Number.isFinite(fu) && fu > 0 ? fu : null;
}

/** Does the saved design have a battery / is it hybrid or off-grid? */
export function storageDesign(v: Pick<DesignVersion, "engineering">) {
  const raw = v.engineering as unknown as Pick<EngineeringDesign, "battery" | "systemType"> | null;
  return !!raw?.battery || (!!raw?.systemType && raw.systemType !== "ON_GRID");
}

/**
 * The saved design evaluated the same way on every surface (team page, customer link, design link, PDF, ERP) and in the
 * editor: with a battery, the survey's supply and backup block and the savings inputs' monthly units go in, so the
 * battery simulation, the savings split and the backup figures agree everywhere. An on-grid design is evaluated
 * exactly as before: with `supply` when the caller passes one (the PDF), else without.
 */
export async function projectEngineering(p: Pick<Project, "id" | "latitude" | "longitude" | "northOffsetDeg" | "finance">, v: Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount"> & { layout?: unknown }, supply?: Supply | null): Promise<{ design: EngineeringDesign; result: EngineeringResult } | null> {
  if (!storageDesign(v)) return savedEngineering(p, v, supply);
  const sup = supply !== undefined ? supply : await projectSupply(p.id);
  return savedEngineering(p, v, sup, { monthlyUnits: financeUnitsOf(p) });
}

/** Steps of the chain that belong to the electrical design (strings, cables, inverter). */
const ELECTRICAL_STEPS: LossKey[] = ["mismatchStrings", "dcOhmic", "invEff", "invClip", "invVoltage", "invThreshold", "invNight", "acOhmic"];

/** The design's electrical losses (%) from its chain: strings, DC and AC cables, inverter; null without a chain. */
export function electricalLossPct(r: Pick<EngineeringResult, "chain">) {
  const steps = (r.chain ?? []).filter((s) => ELECTRICAL_STEPS.includes(s.key));
  if (!steps.length) return null;
  return (1 - steps.reduce((k, s) => k * chainFactor(s), 1)) * 100;
}

const h1 = (x: number) => (Math.round(x * 10) / 10).toString();
/** Viewer rows for a design with a battery (none for an on-grid design). */
export function batteryRows(d: Pick<EngineeringDesign, "battery" | "backup">, r: Pick<EngineeringResult, "battery">): { label: string; value: string }[] {
  const b = r.battery, bat = d.battery;
  if (!b || !bat) return [];
  const n = bat.series * bat.parallel;
  const rows = [{
    label: "Battery",
    value: `${n > 1 ? `${n} × ` : ""}${bat.spec.make} ${bat.spec.model}${n > 1 ? ` (${bat.series} in series × ${bat.parallel} in parallel)` : ""} · ${b.nomKwh.toFixed(1)} kWh, ${b.usableKwh.toFixed(1)} kWh usable · ${BATTERY_CHEM_LABEL[bat.spec.chem]}`,
  }];
  if (d.backup) {
    const lo = h1(b.backupHoursGuaranteed), hi = h1(b.backupHoursFull);
    rows.push({ label: "Backup", value: `About ${lo === hi ? lo : `${lo}–${hi}`} hours for ${d.backup.criticalKw} kW of essential load (fans, lights, fridge, router) in a power cut` });
  }
  const sf = b.sim?.annual.solarFractionPct;
  if (typeof sf === "number" && Number.isFinite(sf)) rows.push({ label: "Solar fraction", value: `${Math.round(sf)} % of the electricity used comes from solar, directly or through the battery` });
  return rows;
}

export interface ElectricalView {
  sld: import("./sld").Sld;
  connection: import("./connection").Diagram;
  rows: { label: string; value: string }[];
  earthing: { pit: string; purpose: string; connects: string[] }[];
  score: EngineeringResult["score"];
}

/** What the 3D viewer shows about the electrical design (customer link and team page). */
export function electricalView(p: Pick<Project, "latitude" | "longitude" | "northOffsetDeg" | "code" | "customerName">, v: Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount"> & { layout?: unknown }, customer?: string, evaluated?: { design: EngineeringDesign; result: EngineeringResult } | null): ElectricalView | null {
  // the caller's evaluation (projectEngineering: same figures as the page around it), else the saved design on its own
  const eng = evaluated !== undefined ? evaluated : savedEngineering(p, v);
  if (!eng) return null;
  const { design: d, result: r } = eng;
  const used = r.mppts.filter((m) => m.strings > 0);
  const y = adjustedYield(readEstimate(v.energyEstimate), r, d.inverter);
  const elec = electricalLossPct(r);
  // the units lost to shade, as the pages show them (older designs: the strings' own figure)
  const fin = r.stringShade?.k ? shadeView(finalEstimate({ ...p, systemSizeKw: null }, v, { engineering: eng }).estimate) : null;
  return {
    sld: buildSld(d, r, { code: p.code, customer: customer ?? p.customerName, date: d.savedAt?.slice(0, 10) }),
    connection: buildConnection(d, r, {
      code: p.code, customer: customer ?? p.customerName, discom: discomFor(p.latitude, p.longitude),
      unitsYear: y ? Math.round(y.adjusted) : null,
    }),
    rows: [
      { label: "Solar modules", value: `${r.panelsUsed} × ${d.module.make} ${d.module.wp} Wp${d.module.dcr ? " (DCR)" : ""}` },
      { label: "Inverter", value: `${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${d.inverter.make} ${d.inverter.model}` },
      { label: "Inverter type", value: `${d.inverter.acKw} kW · ${d.inverter.phase === 1 ? "single" : "three"} phase · ${d.inverter.mpptCount === 1 ? "single MPPT" : `${d.inverter.mpptCount} MPPT`}` },
      { label: "Strings", value: stringsOnMppts(d, used, " × ", r.oldRatings) },
      { label: "DC / AC", value: `${r.dcKwp.toFixed(2)} kWp / ${r.acKw} kW (ratio ${r.dcAcRatio.toFixed(2)})` },
      ...batteryRows(d, r),
      ...(y && y.adjusted > 0 ? [{ label: "Expected generation", value: `${Math.round(y.p50).toLocaleString("en-IN")} units a year (P50, average year) · poor year, 1 in 10 (P90): ${Math.round(y.p90).toLocaleString("en-IN")}${y.pr ? ` · PR ${y.pr.toFixed(2)}` : ""}` }] : []),
      elec !== null
        ? { label: "Electrical losses", value: `${elec.toFixed(1)} % (string mismatch, DC & AC cables, inverter, clipping, voltage window)` }
        : { label: "Electrical losses", value: `${(r.mismatchPct + r.clippingPct + r.voltageLossPct).toFixed(1)} % (mismatch, voltage, clipping)` },
      ...(fin?.electrical ? [{ label: "Lost to shade", value: fin.none ? "Practically nothing" : `${fin.yearPct.toFixed(1)} % of the units a year, ${fin.worst.pct.toFixed(1)} % in ${MONTHS[fin.worst.month - 1]} (light blocked ${(fin.lightPct ?? 0).toFixed(1)} %, strings held back ${(fin.stringPct ?? 0).toFixed(1)} %)` }]
        : r.stringShade ? [{ label: "Shading (string by string)", value: `${r.stringShade.stringLossPct.toFixed(1)} % a year${r.stringShade.extraPct >= 0.1 ? ` (${r.stringShade.panelLossPct.toFixed(1)} % panel by panel + ${r.stringShade.extraPct.toFixed(1)} % from series strings)` : ""}` }] : []),
      ...(mountingSummary(d) ? [{ label: "Mounting", value: mountingSummary(d)! }] : []),
      ...(r.bifacial.bifacial ? [{ label: "Bifacial rear gain", value: r.bifacial.flush ? "None — flush on the roof, the rear side gets no light" : `+${r.bifacial.gainPct.toFixed(1)} % (light reflected from the roof, ${r.bifacial.heightM.toFixed(1)} m below${r.bifacial.parts?.some((x) => x.flush) ? "; raised panels only" : ""})` }] : []),
      { label: "Heat loss", value: `${r.thermal.annualLossPct.toFixed(1)} % a year · ${Math.round(r.thermal.hotDay.wpAtHot)} W per panel on a ${r.thermal.hotDay.ambC} °C day` },
      { label: "Protection", value: `DC & AC surge protection, ${r.protection.acMain ? `${d.inverterCount} × ` : ""}${r.protection.acMcb.split(",")[0]}${r.protection.acMain ? `, main ${r.protection.acMain.split(",")[0]}` : ""}` },
    ],
    earthing: r.earthing.map((e) => ({ pit: e.pit, purpose: e.purpose, connects: e.connects })),
    score: r.score,
  };
}
