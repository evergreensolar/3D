// Server-side helpers: equipment catalogue in the database and the inputs of a version's electrical design.
import type { DesignVersion, Project } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import type { PanelsFile } from "@/lib/scene/panels";
import type { EnergyEstimate } from "@/lib/energy/model";
import type { ShadingSummary } from "@/lib/scene/shading";
import { defaultInverters, defaultModules } from "./catalog";
import { evaluate, orientationGroups } from "./calc";
import { buildSld } from "./sld";
import type { EngineeringDesign, EngineeringResult, InverterSpec, ModuleSpec, OrientationGroup } from "./types";

export interface EquipmentRow<T> { id: string; make: string; model: string; rating: number; spec: T; seeded: boolean; active: boolean }

let seeding: Promise<void> | null = null;
/** Fills the catalogue with the default modules and inverters the first time it is used. */
export async function ensureCatalog() {
  if (!seeding) {
    seeding = (async () => {
      if ((await db.equipment.count()) > 0) return;
      await db.equipment.createMany({
        data: [
          ...defaultModules().map((m) => ({ kind: "module", make: m.make, model: m.model, rating: m.wp, spec: m as object, seeded: true })),
          ...defaultInverters().map((i) => ({ kind: "inverter", make: i.make, model: i.model, rating: i.acKw * 1000, spec: i as object, seeded: true })),
        ],
      });
    })().catch((e) => { seeding = null; throw e; });
  }
  await seeding;
}

export async function listEquipment<T extends ModuleSpec | InverterSpec>(kind: "module" | "inverter", includeInactive = false): Promise<EquipmentRow<T>[]> {
  await ensureCatalog();
  const rows = await db.equipment.findMany({ where: { kind, ...(includeInactive ? {} : { active: true }) }, orderBy: [{ make: "asc" }, { rating: "asc" }, { model: "asc" }] });
  return rows.map((r) => ({ id: r.id, make: r.make, model: r.model, rating: r.rating, spec: { ...(r.spec as object), make: r.make, model: r.model } as T, seeded: r.seeded, active: r.active }));
}

/** Panel directions of a processed version (from its panels.json). */
export async function versionGroups(p: Pick<Project, "northOffsetDeg">, v: Pick<DesignVersion, "panelsKey">): Promise<{ groups: OrientationGroup[]; panelCount: number; wp: number | null }> {
  if (!v.panelsKey) return { groups: [], panelCount: 0, wp: null };
  const buf = await storage().get(v.panelsKey).catch(() => null);
  if (!buf) return { groups: [], panelCount: 0, wp: null };
  const f = JSON.parse(buf.toString("utf8")) as PanelsFile;
  const normals = f.panels.map((x) => x.normal as [number, number, number]);
  const wps = f.panels.map((x) => x.wp).filter((x): x is number => !!x);
  const wp = wps.length ? Math.round(wps.reduce((a, b) => a + b, 0) / wps.length) : null;
  return { ...orientationGroups(normals, p.northOffsetDeg), panelCount: f.panels.length, wp };
}

/** The saved electrical design of a version, evaluated (null when none is saved). */
export function savedEngineering(p: Pick<Project, "latitude" | "longitude" | "northOffsetDeg">, v: Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount">): { design: EngineeringDesign; result: EngineeringResult } | null {
  const design = v.engineering as unknown as EngineeringDesign | null;
  if (!design?.module || !design.inverter) return null;
  const result = evaluate(design, {
    lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg,
    energy: v.energyEstimate as unknown as EnergyEstimate | null, panelsAvailable: v.detectedPanelCount ?? 0,
    shadingPct: (v.shadingSummary as unknown as ShadingSummary | null)?.annualPct ?? null,
  });
  return { design, result };
}

export interface ElectricalView {
  sld: import("./sld").Sld;
  rows: { label: string; value: string }[];
  earthing: { pit: string; purpose: string; connects: string[] }[];
  score: EngineeringResult["score"];
}

/** What the 3D viewer shows about the electrical design (customer link and team page). */
export function electricalView(p: Pick<Project, "latitude" | "longitude" | "northOffsetDeg" | "code" | "customerName">, v: Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount">, customer?: string): ElectricalView | null {
  const eng = savedEngineering(p, v);
  if (!eng) return null;
  const { design: d, result: r } = eng;
  const used = r.mppts.filter((m) => m.strings > 0);
  return {
    sld: buildSld(d, r, { code: p.code, customer: customer ?? p.customerName, date: d.savedAt?.slice(0, 10) }),
    rows: [
      { label: "Solar modules", value: `${r.panelsUsed} × ${d.module.make} ${d.module.wp} Wp${d.module.dcr ? " (DCR)" : ""}` },
      { label: "Inverter", value: `${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${d.inverter.make} ${d.inverter.model}` },
      { label: "Inverter type", value: `${d.inverter.acKw} kW · ${d.inverter.phase === 1 ? "single" : "three"} phase · ${d.inverter.mpptCount === 1 ? "single MPPT" : `${d.inverter.mpptCount} MPPT`}` },
      { label: "Strings", value: used.map((m) => `${m.strings} × ${m.seriesMax}`).join(" + ") + ` on ${used.length} MPPT${used.length > 1 ? "s" : ""}` },
      { label: "DC / AC", value: `${r.dcKwp.toFixed(2)} kWp / ${r.acKw} kW (ratio ${r.dcAcRatio.toFixed(2)})` },
      { label: "Electrical losses", value: `${(r.mismatchPct + r.clippingPct).toFixed(1)} % (mismatch + clipping)` },
      { label: "Protection", value: `DC & AC surge protection, ${r.protection.acMcb.split(",")[0]}` },
    ],
    earthing: r.earthing.map((e) => ({ pit: e.pit, purpose: e.purpose, connects: e.connects })),
    score: r.score,
  };
}
