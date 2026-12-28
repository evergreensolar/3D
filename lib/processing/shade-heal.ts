// Versions processed before the estimate held the electrical effect of shade (pipeline 8 and older): their stored
// panels.json already has each panel's shade by bypass section, so the figures are corrected on the server without
// processing the 3D model again. Customer-approved (locked) versions are never touched: figures and PDF stay as approved.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { MODEL_REV, readEstimate, type EnergyEstimate } from "@/lib/energy/model";
import { withSeries } from "@/lib/energy/shadeloss";
import { typicalSeries } from "@/lib/engineering/typical";
import { designStringShade, fileShade } from "@/lib/engineering/store";
import type { EngineeringDesign } from "@/lib/engineering/types";
import type { PanelsFile } from "@/lib/scene/panels";
import { customerVersion, logEvent } from "@/lib/projects";
import { PIPELINE_VERSION } from "./version";

/** Shade loss (%) from which an older version is worth processing again for the finer shade. */
const RETRACE_FROM_PCT = 1;

/**
 * Process this version again when the team opens it? Always when it is older than the PVsyst-style chain (8). From 8 on
 * the string effect is put on the stored figures (healShadeLoss); only a design that shade really costs something is
 * traced again, cell by cell. Also a version whose mounting could not be measured again in the background (mount-heal.ts).
 */
export function needsReprocessing(v: { pipelineVersion: number; energyEstimate: unknown; layout?: unknown }): boolean {
  if ((v.layout as { remeasure?: boolean } | null | undefined)?.remeasure) return true;
  if (v.pipelineVersion >= PIPELINE_VERSION) return false;
  if (v.pipelineVersion < 8) return true;
  const e = readEstimate(v.energyEstimate);
  if (!e?.series) return true; // could not be corrected
  return e.annual.noShade > 0 && (1 - e.annual.clean / e.annual.noShade) * 100 >= RETRACE_FROM_PCT;
}

type Site = { latitude: number; longitude: number; northOffsetDeg: number };

/** The estimate and the design with the electrical effect of shade, from a version's stored panels; null when there is nothing to correct. */
export function correctedShade(p: Site & { panelWattage?: number | null }, v: { energyEstimate: unknown; engineering: unknown }, f: PanelsFile): { energy: EnergyEstimate; engineering: EngineeringDesign | null } | null {
  const raw = v.energyEstimate as Partial<EnergyEstimate> | null;
  if (!raw || raw.rev !== MODEL_REV || raw.series) return null;
  const e = readEstimate(raw);
  const found = e ? fileShade(p, f, e) : null;
  if (!e || !found) return null;
  const { series, shade } = typicalSeries({ lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg, panels: f.panels, shade: found.shade, from: found.from, defaultWp: p.panelWattage });
  const energy = withSeries(e, { ...series, ...(found.area ? { area: found.area } : {}) }, shade);
  if (!energy.series) return null;
  const d = v.engineering as EngineeringDesign | null;
  return { energy, engineering: d?.module && d.inverter ? { ...d, stringShade: designStringShade(p, f, d, energy) } : null };
}

/** Corrects one version (see the top of this file). Returns whether its figures changed. */
export async function healShadeLoss(versionId: string): Promise<boolean> {
  const v = await db.designVersion.findUnique({
    where: { id: versionId },
    select: { status: true, lockedAt: true, processedAt: true, panelsKey: true, number: true, projectId: true, energyEstimate: true, engineering: true, project: { select: { latitude: true, longitude: true, northOffsetDeg: true, panelWattage: true } } },
  });
  if (!v || v.status !== "READY" || v.lockedAt || !v.panelsKey) return false;
  const raw = v.energyEstimate as { rev?: number; series?: unknown } | null;
  if (!raw || raw.rev !== MODEL_REV || raw.series) return false;
  const f = JSON.parse((await storage().get(v.panelsKey)).toString("utf8")) as PanelsFile;
  const c = correctedShade(v.project, v, f);
  if (!c) return false;
  // only if nothing changed meanwhile: not approved, not processed again, the same saved design
  const savedAt = (x: unknown) => (x as { savedAt?: string } | null)?.savedAt ?? null;
  const done = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM DesignVersion WHERE id = ${versionId} FOR UPDATE`;
    const now = await tx.designVersion.findUnique({ where: { id: versionId }, select: { status: true, lockedAt: true, processedAt: true, engineering: true } });
    if (!now || now.status !== "READY" || now.lockedAt || now.processedAt?.getTime() !== v.processedAt?.getTime() || savedAt(now.engineering) !== savedAt(v.engineering)) return false;
    await tx.designVersion.update({ where: { id: versionId }, data: { energyEstimate: c.energy as unknown as Prisma.InputJsonValue, ...(c.engineering ? { engineering: c.engineering as unknown as Prisma.InputJsonValue } : {}) } });
    return true;
  });
  if (!done) return false;
  const was = (v.energyEstimate as unknown as EnergyEstimate).annual.clean, now = c.energy.annual.clean;
  if (was - now >= 1) await logEvent(v.projectId, "shade.corrected", "system", { version: v.number, from: Math.round(was), to: Math.round(now) }).catch(() => {});
  return true;
}

/**
 * Once after start, one at a time (the PDFs follow when next opened): the newest processed version of every project, and
 * the one its customer sees when that is another (lib/projects.ts customerVersion: the newest with an electrical design).
 */
export async function healShadeLosses(): Promise<{ checked: number; corrected: number }> {
  let checked = 0, corrected = 0, cursor: string | undefined;
  for (;;) {
    const batch = await db.project.findMany({
      where: { versions: { some: { status: "READY", lockedAt: null, pipelineVersion: { lt: PIPELINE_VERSION } } } },
      select: { id: true, versions: { where: { status: "READY" }, orderBy: { number: "desc" }, take: 1, select: { id: true, lockedAt: true } } },
      orderBy: { id: "asc" }, take: 50, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const { id, versions: [newest] } of batch) for (const v of [newest, await customerVersion(id)].filter((x, i, a) => x && (!i || x.id !== a[0]?.id))) {
      if (!v || v.lockedAt) continue;
      checked++;
      if (await healShadeLoss(v.id).catch((e) => { console.error("[shade] could not correct", v.id, e); return false; })) corrected++;
      await new Promise((r) => setTimeout(r, 20)); // requests first
    }
    if (batch.length < 50) break;
    cursor = batch[batch.length - 1].id;
  }
  if (corrected) console.log(`[shade] ${corrected} of ${checked} designs now hold the electrical effect of shade on their strings`);
  return { checked, corrected };
}
