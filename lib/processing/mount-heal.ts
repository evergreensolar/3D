// Versions whose mounting was measured by an older method (lib/engineering/mounting.ts LAYOUT_REV): a thin sheet close under the
// panels was missed, so flush panels on a tin shed were taken for a raised structure. That gave too little heat loss, a
// rear gain that is not there and heights down to the ground. Each is measured again once in the background from its
// stored 3D model and panels, in its own process (scripts/shade-area-child.ts), and everything that follows is corrected
// together: layout, panel heights, units, shade-free area, the saved electrical design where the old measurement had
// filled it in, and the PDF. Customer-approved (locked) versions are never touched: figures, pages and PDF stay.
//
// Never turned from raised to flush here when the surface close under the panels ends where the panels end (the back of a
// table, or a roof just as large): the figures stay, the project's log and the editor ask a person to check.
//
// Not corrected here but processed again when the team opens the project (layout.remeasure, shade-heal.ts
// needsReprocessing): models too big for the separate process, models it could not finish, versions whose stored units do
// not come out of their stored panels, and every version when the process is not built on this server.
import { existsSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { designStringShade } from "@/lib/engineering/store";
import { LAYOUT_REV, panelDirections, remeasuredDesign } from "@/lib/engineering/mounting";
import type { EngineeringDesign } from "@/lib/engineering/types";
import type { EnergyEstimate } from "@/lib/energy/model";
import { customerVersion, logEvent } from "@/lib/projects";
import type { Layout } from "@/lib/scene/layout";
import type { PanelsFile } from "@/lib/scene/panels";
import { readShadeArea } from "@/lib/scene/shade-area-result";
import type { MountResult } from "./measure-mount";
import { healShadeLoss } from "./shade-heal";
import { MAX_MODEL_BYTES, runChild, SCRIPT } from "./shade-area-store";

/** Kept beside the 3D model while it is measured: a model that stopped the server twice is not tried again. */
const triesKeyOf = (modelKey: string) => `${modelKey}.mount.json`;
const MAX_TRIES = 2;

const select = {
  id: true, number: true, projectId: true, status: true, lockedAt: true, processedAt: true, pipelineVersion: true, modelKey: true, panelsKey: true, reportKey: true,
  detectedPanelCount: true, layout: true, energyEstimate: true, engineering: true, shadingSummary: true,
  project: { select: { latitude: true, longitude: true, northOffsetDeg: true, panelWattage: true } },
} as const;
const read = (id: string) => db.designVersion.findUnique({ where: { id }, select });
type Row = NonNullable<Awaited<ReturnType<typeof read>>>;

/** Whether the mounting of this version still has to be measured again here. Before pipeline 8 it is processed again anyway. */
export function mountIsOld(v: { status: string; lockedAt: Date | null; pipelineVersion: number; layout: unknown; detectedPanelCount: number | null }): boolean {
  const l = v.layout as Layout | null;
  return v.status === "READY" && !v.lockedAt && v.pipelineVersion >= 8 && !!l && !!v.detectedPanelCount && (l.rev ?? 1) < LAYOUT_REV && !l.remeasure;
}

/** Writes only if nothing changed meanwhile: not approved, not processed again, the same saved design and panels. */
async function write(v: Row, data: Prisma.DesignVersionUpdateInput): Promise<boolean> {
  const savedAt = (x: unknown) => (x as { savedAt?: string } | null)?.savedAt ?? null;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM DesignVersion WHERE id = ${v.id} FOR UPDATE`;
    const now = await tx.designVersion.findUnique({ where: { id: v.id }, select: { status: true, lockedAt: true, processedAt: true, engineering: true, panelsKey: true } });
    if (!now || now.status !== "READY" || now.lockedAt || now.processedAt?.getTime() !== v.processedAt?.getTime() || now.panelsKey !== v.panelsKey || savedAt(now.engineering) !== savedAt(v.engineering)) return false;
    await tx.designVersion.update({ where: { id: v.id }, data });
    return true;
  });
}

const json = (x: unknown) => x as Prisma.InputJsonValue;

/** Measures one version again. "changed": figures corrected; "same": measured, nothing to correct; "unsure": left for a person; "later": processed again when opened. */
export async function healMount(versionId: string, script = SCRIPT): Promise<"changed" | "same" | "unsure" | "later" | null> {
  let v = await read(versionId);
  if (!v || !mountIsOld(v) || !v.modelKey || !v.panelsKey) return null;
  // the units get the electrical effect of shade first (older versions)
  if (await healShadeLoss(versionId).catch(() => false)) v = await read(versionId);
  if (!v || !mountIsOld(v) || !v.modelKey || !v.panelsKey) return null;
  const s = storage(), p = v.project, was = v.layout as unknown as Layout;
  let directions = was.directions;
  const later = async (row: Row) => ((await write(row, { layout: json({ ...was, ...(directions ? { directions } : {}), remeasure: true }) })) ? "later" as const : null);

  // first: if this model stops the server, or a file of it is missing, it is not tried for ever
  const key = triesKeyOf(v.modelKey), made = String(v.processedAt?.getTime() ?? 0);
  const seen = (await s.exists(key).catch(() => false)) ? await s.get(key).then((b) => JSON.parse(b.toString("utf8")) as { for?: string; tries?: number }).catch(() => null) : null;
  const tries = seen?.for === made ? seen.tries ?? 0 : 0;
  if (tries >= MAX_TRIES) return later(v);
  await s.put(key, Buffer.from(JSON.stringify({ for: made, tries: tries + 1 })), { contentType: "application/json" });
  const f = JSON.parse((await s.get(v.panelsKey)).toString("utf8")) as PanelsFile;
  directions = panelDirections(f.panels.map((x) => x.normal as [number, number, number]), p.northOffsetDeg);
  if (!existsSync(script)) { await s.delete(key).catch(() => {}); return later(v); }
  const glb = await s.get(v.modelKey);
  const r = glb.byteLength > MAX_MODEL_BYTES ? null : await runChild<{ mount: MountResult }>({
    glb, panels: f, lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg,
    mount: { layout: was, energy: v.energyEstimate as unknown as EnergyEstimate | null, defaultWp: p.panelWattage },
  }, script).then((x) => x.mount, (e) => { console.error("[mounting] could not measure", v!.id, (e as Error).message); return null; });
  await s.delete(key).catch(() => {});
  if (!r || !r.safe || r.heights.length !== f.panels.length || r.layout.panelCount !== f.panels.length) return later(v);
  if (r.unsure) {
    if (!(await write(v, { layout: json({ ...was, rev: LAYOUT_REV, directions, mountUnsure: true }) }))) return null;
    await logEvent(v.projectId, "mount.unsure", "system", { version: v.number, kept: was.structureType }).catch(() => {});
    return "unsure";
  }
  if (!r.changed) return (await write(v, { layout: json({ ...was, rev: LAYOUT_REV, directions }) })) ? "same" : null;

  const file: PanelsFile = { ...f, panels: f.panels.map((x, i) => ({ ...x, heightM: r.heights[i] })) };
  const energy = r.energy ?? (v.energyEstimate as unknown as EnergyEstimate | null);
  const d = v.engineering as unknown as EngineeringDesign | null;
  let engineering: EngineeringDesign | null = null;
  if (d?.module && d.inverter) {
    engineering = remeasuredDesign(d, f.panels, p.northOffsetDeg, { layout: was, heights: f.panels.map((x) => x.heightM ?? null) }, { layout: r.layout, heights: r.heights }).design;
    engineering = { ...engineering, stringShade: designStringShade(p, file, engineering, energy) };
  }
  const area = r.area ? readShadeArea(r.area) : null;
  // under its own name: an approval in this very moment keeps the file it was approved with
  const panelsKey = `${v.panelsKey.replace(/\.json$/, "")}-m${LAYOUT_REV}.json`;
  await s.put(panelsKey, Buffer.from(JSON.stringify(file)), { contentType: "application/json" });
  const done = await write(v, {
    layout: json(r.layout), panelsKey, ...(r.energy ? { energyEstimate: json(r.energy) } : {}), ...(engineering ? { engineering: json(engineering) } : {}),
    ...(area && v.shadingSummary ? { shadingSummary: json({ ...(v.shadingSummary as object), shadeArea: area }) } : {}),
  });
  if (!done) { await s.delete(panelsKey).catch(() => {}); return null; }

  const newest = await db.designVersion.findFirst({ where: { projectId: v.projectId, status: "READY" }, orderBy: { number: "desc" }, select: { id: true } });
  if (newest?.id === v.id) await db.project.update({ where: { id: v.projectId }, data: { structureHeightM: r.layout.structureHeightM, structureType: r.layout.structureType } });
  const units = (e: EnergyEstimate | null) => (e?.annual ? Math.round(e.annual.clean) : null);
  await logEvent(v.projectId, "mount.corrected", "system", { version: v.number, from: was.structureType, to: r.layout.structureType, unitsPerKwpFrom: units(v.energyEstimate as unknown as EnergyEstimate | null), unitsPerKwpTo: units(energy) }).catch(() => {});
  if (v.reportKey) {
    const { rebuildReport, staleReport } = await import("./server");
    await rebuildReport(v.id, { strict: true }).catch((e) => { console.error("[mounting] PDF of", v!.id, (e as Error).message); return staleReport(v!.reportKey!); });
  }
  return "changed";
}

/** Once after start, one at a time: the newest processed version of every project, and the one its customer sees when that is another. */
export async function healMounts(script = SCRIPT): Promise<{ checked: number; corrected: number; unsure: number; later: number }> {
  let checked = 0, corrected = 0, unsure = 0, later = 0, cursor: string | undefined;
  const small = { id: true, status: true, lockedAt: true, pipelineVersion: true, layout: true, detectedPanelCount: true } as const;
  for (;;) {
    const batch = await db.project.findMany({
      where: { versions: { some: { status: "READY", lockedAt: null, pipelineVersion: { gte: 8 } } } },
      select: { id: true, versions: { where: { status: "READY" }, orderBy: { number: "desc" }, take: 1, select: small } },
      orderBy: { id: "desc" }, take: 50, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const { id, versions: [newest] } of batch) {
      for (const v of [newest, await customerVersion(id)].filter((x, i, a) => x && (!i || x.id !== a[0]?.id))) {
        if (!v || !mountIsOld(v)) continue;
        checked++;
        const r = await healMount(v.id, script).catch((e) => { console.error("[mounting]", v.id, (e as Error).message); return null; });
        if (r === "changed") corrected++; else if (r === "unsure") unsure++; else if (r === "later") later++;
        await new Promise((ok) => setTimeout(ok, r ? 2000 : 20)); // requests first
      }
    }
    if (batch.length < 50) break;
    cursor = batch[batch.length - 1].id;
  }
  if (checked) console.log(`[mounting] ${checked} designs measured again: ${corrected} corrected, ${unsure} for a person to check, ${later} to be processed again when opened`);
  return { checked, corrected, unsure, later };
}
