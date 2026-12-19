// Server side of processing: claiming a version, and turning the processor's output into the
// stored model, snapshots and PDF report. Used by the browser-processing API and by the worker.
import { optimizeGlbIsolated as optimizeGlb } from "./optimize-child";
import { storeModel } from "./modelfiles";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage, keys } from "@/lib/storage";
import { buildReportPdf, type ReportImage } from "@/lib/report/pdf";
import type { ShadingSummary } from "@/lib/scene/shading";
import { logEvent } from "@/lib/projects";
import type { SnapshotMeta } from "./types";
import { PIPELINE_VERSION, REPORT_REV } from "./version";
import { type EnergyEstimate, readEstimate } from "@/lib/energy/model";
import type { Layout } from "@/lib/scene/layout";
import type { PanelsFile } from "@/lib/scene/panels";
import { designStringShade, projectEngineering, projectSupply, savedEngineering } from "@/lib/engineering/store";
import type { EngineeringDesign } from "@/lib/engineering/types";
import { projectFinance } from "@/lib/finance/view";
import { finalEstimate, type FinalEstimate } from "@/lib/engineering/yield";
import { env } from "@/lib/env";

/** A version left "processing" this long (closed browser, crashed worker) can be claimed again. */
export const STALE_MS = 4 * 60_000;

/** Atomically takes a version for processing. Returns false if someone else is on it or it is done. */
export async function claimVersion(versionId: string): Promise<boolean> {
  const r = await db.designVersion.updateMany({
    where: {
      id: versionId,
      lockedAt: null,
      OR: [{ status: "QUEUED" }, { status: "PROCESSING", processingStartedAt: { lt: new Date(Date.now() - STALE_MS) } }, { status: "PROCESSING", processingStartedAt: null }],
    },
    data: { status: "PROCESSING", processingStartedAt: new Date(), processingError: null },
  });
  return r.count === 1;
}

export async function failVersion(versionId: string, error: string, log?: string, final = true) {
  await db.designVersion.update({
    where: { id: versionId },
    data: { status: final ? "FAILED" : "QUEUED", processingError: error.slice(0, 2000), processingLog: log?.slice(0, 20000), processingStartedAt: null },
  });
}

export interface FinalizeInput {
  glb?: Buffer; // converted model (DAE/ZIP uploads); GLB uploads reuse the original
  snapshots: (SnapshotMeta & { jpeg: Buffer })[];
  summary: ShadingSummary;
  energy: EnergyEstimate;
  layout: Layout;
  panelCount: number;
  totalWp: number | null;
  panelsFile: PanelsFile;
  bbox: { min: number[]; max: number[] };
  log: string[];
}

/**
 * Compresses the model. A mark is kept while it runs: if the server stops during it (a model too big for the host's
 * memory), processing it again stores the model as it is instead of stopping the server for everyone once more.
 */
export async function optimizeWithMark(input: Buffer, log: string[], markKey: string): Promise<Uint8Array> {
  const s = storage();
  if (await s.exists(markKey).catch(() => false)) {
    log.push("optimise skipped: it stopped the server last time (model too big for it), stored as it is");
    return input;
  }
  try {
    await s.put(markKey, Buffer.from(new Date().toISOString()), { contentType: "text/plain" }).catch(() => {});
    const r = await optimizeGlb(new Uint8Array(input));
    log.push(r.note);
    return r.glb;
  } catch (e) {
    log.push(`optimise skipped: ${(e as Error).message}`);
    return input;
  } finally {
    // after a normal end (done or failed) the mark goes; only a stop of the whole server leaves it
    await s.delete(markKey).catch(() => {});
  }
}

export async function finalizeVersion(versionId: string, r: FinalizeInput) {
  const found = await db.designVersion.findUnique({ where: { id: versionId }, include: { project: true } });
  if (!found) throw new Error("Version not found");
  // System size and structure come from the model, not from the form.
  const project = await db.project.update({
    where: { id: found.projectId },
    data: {
      panelCount: r.panelCount,
      // Sum of each panel's rating (tagged Wp, else the project's Wp).
      systemSizeKw: r.totalWp ? Math.round(r.totalWp) / 1000 : null,
      structureHeightM: r.layout.structureHeightM,
      structureType: r.layout.structureType,
    },
  });
  const version = { ...found, project };
  const s = storage();

  const modelKey = keys.model(project.id, version.number);
  const glb = await optimizeWithMark(r.glb ?? (await s.get(version.originalKey)), r.log, `${modelKey}.optimizing`);
  await storeModel(modelKey, glb);

  const images: ReportImage[] = [];
  const snapMeta: Prisma.InputJsonValue[] = [];
  for (const snap of r.snapshots) {
    const { jpeg, ...meta } = snap;
    const key = keys.snapshot(project.id, version.number, meta.name.replace(/[^\w-]/g, ""));
    await s.put(key, jpeg, { contentType: "image/jpeg" });
    images.push({ label: meta.label, kind: meta.kind, jpeg, shadedPct: meta.shadedPct, shadedPanels: meta.shadedPanels });
    snapMeta.push({ ...meta, key });
  }

  // the saved electrical design's string-wise shading follows the newly processed model
  const saved = version.engineering as unknown as EngineeringDesign | null;
  const engineering = saved?.module && saved.inverter ? { ...saved, stringShade: designStringShade(project, r.panelsFile.panels, saved) } : null;

  const appUrl = env.appUrl;
  const processedAt = new Date();
  const row = { engineering: engineering as unknown as Prisma.JsonValue, energyEstimate: r.energy as unknown as Prisma.JsonValue, shadingSummary: r.summary as unknown as Prisma.JsonValue, detectedPanelCount: r.panelCount, layout: r.layout };
  const eng = engineering ? await projectEngineering(project, row, await projectSupply(project.id)) : null;
  // one figure for the whole report and its savings: the design's P50 for the kWp in its strings
  const final = finalOf(project, row, eng);
  const pdf = await buildReportPdf({
    project, version: { ...version, processedAt }, images, summary: r.summary,
    liveUrl: `${appUrl}/p/${project.shareToken}`, detectedPanelCount: r.panelCount, energy: r.energy, layout: r.layout,
    engineering: eng,
    panels: r.panelsFile.panels,
    final,
    finance: projectFinance(project, final?.estimate ?? r.energy, final?.kwp, eng?.result.battery),
  });
  const panelsKey = keys.panels(project.id, version.number);
  await s.put(panelsKey, Buffer.from(JSON.stringify(r.panelsFile)), { contentType: "application/json" });

  const reportKey = keys.report(project.id, version.number);
  await s.put(reportKey, pdf, { contentType: "application/pdf" });
  await markReportRev(reportKey);

  await db.designVersion.update({
    where: { id: versionId },
    data: {
      status: "READY", modelKey, panelsKey, pipelineVersion: PIPELINE_VERSION, modelBytes: glb.byteLength, reportKey, snapshots: snapMeta,
      shadingSummary: r.summary as unknown as Prisma.InputJsonValue, detectedPanelCount: r.panelCount,
      energyEstimate: r.energy as unknown as Prisma.InputJsonValue, layout: r.layout as unknown as Prisma.InputJsonValue,
      ...(engineering ? { engineering: engineering as unknown as Prisma.InputJsonValue } : {}),
      bbox: r.bbox, processedAt, processingError: null, processingLog: r.log.join("\n").slice(0, 20000),
    },
  });
  // The customer hears about a revised version once its electrical design is saved (engineering route).
  await logEvent(project.id, "version.ready", "system", { version: version.number, panels: r.panelCount, annualShadingPct: r.summary.annualPct });
}

/** Rebuilds the PDF of a processed version from its stored snapshots (e.g. after the electrical design is saved). */
export async function rebuildReport(versionId: string) {
  const v = await db.designVersion.findUnique({ where: { id: versionId }, include: { project: true } });
  if (!v || v.status !== "READY" || !v.energyEstimate || !v.shadingSummary || !v.layout) throw new Error("Version is not processed");
  const s = storage();
  const images: ReportImage[] = [];
  for (const meta of (v.snapshots as unknown as (SnapshotMeta & { key?: string })[] | null) ?? []) {
    if (!meta.key) continue;
    const jpeg = await s.get(meta.key).catch(() => null);
    if (jpeg) images.push({ label: meta.label, kind: meta.kind, jpeg, shadedPct: meta.shadedPct, shadedPanels: meta.shadedPanels });
  }
  const appUrl = env.appUrl;
  const energy = readEstimate(v.energyEstimate)!;
  const eng = await projectEngineering(v.project, v, await projectSupply(v.project.id));
  const final = finalOf(v.project, v, eng);
  const pdf = await buildReportPdf({
    project: v.project, version: v, images, summary: v.shadingSummary as unknown as ShadingSummary,
    liveUrl: `${appUrl}/p/${v.project.shareToken}`, detectedPanelCount: v.detectedPanelCount ?? 0,
    energy, layout: v.layout as unknown as Layout,
    engineering: eng,
    panels: v.panelsKey ? await s.get(v.panelsKey).then((b) => (JSON.parse(b.toString("utf8")) as PanelsFile).panels).catch(() => null) : null,
    final,
    finance: projectFinance(v.project, final?.estimate ?? energy, final?.kwp, eng?.result.battery),
  });
  const reportKey = v.reportKey ?? keys.report(v.project.id, v.number);
  await s.put(reportKey, pdf, { contentType: "application/pdf" });
  await markReportRev(reportKey);
  if (!v.reportKey) await db.designVersion.update({ where: { id: versionId }, data: { reportKey } });
}

/** Where the layout revision of a stored PDF is kept. */
export const reportRevKey = (reportKey: string) => `${reportKey}.rev`;
async function markReportRev(reportKey: string) {
  await storage().put(reportRevKey(reportKey), Buffer.from(String(REPORT_REV)), { contentType: "text/plain" })
    .catch((e) => console.error("[report] could not store the layout revision", e));
}
/** The layout revision a stored PDF was made with (0 = before revisions were kept). */
export async function storedReportRev(reportKey: string): Promise<number> {
  const b = await storage().get(reportRevKey(reportKey)).catch(() => null);
  const n = b ? Number(b.toString("utf8").trim()) : 0;
  return Number.isFinite(n) ? n : 0;
}

const rebuilding = new Map<string, Promise<void>>();
/**
 * Before a stored PDF is opened, downloaded or sent: if an older report layout made it, rebuild it from the saved
 * version (same data; figures as the saved design gives them now). A customer-approved (locked) version keeps the
 * PDF it was approved with. Never throws: on a failed rebuild the old PDF is served. One rebuild per version at a time.
 */
export async function freshReport(versionId: string, rebuild: (id: string) => Promise<void> = rebuildReport): Promise<"fresh" | "locked" | "rebuilt" | "failed" | "none"> {
  const v = await db.designVersion.findUnique({ where: { id: versionId }, select: { status: true, reportKey: true, lockedAt: true } });
  if (!v?.reportKey || v.status !== "READY") return "none";
  if (v.lockedAt) return "locked";
  if ((await storedReportRev(v.reportKey)) >= REPORT_REV) return "fresh";
  let job = rebuilding.get(versionId);
  if (!job) {
    job = rebuild(versionId).finally(() => rebuilding.delete(versionId));
    rebuilding.set(versionId, job);
  }
  return job.then(() => "rebuilt" as const, (e) => { console.error("[report] rebuild of an older PDF", e); return "failed" as const; });
}

/** The report's one generation figure (design P50 for the kWp in strings, else the estimate for the system size); null if it cannot be made. */
function finalOf(project: Parameters<typeof finalEstimate>[0], row: Parameters<typeof finalEstimate>[1], eng: ReturnType<typeof savedEngineering>): FinalEstimate | null {
  try {
    const f = finalEstimate(project, row, { engineering: eng });
    return f.estimate ? f : null;
  } catch (e) {
    console.error("[report] final estimate", e);
    return null;
  }
}
