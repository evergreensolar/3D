// Server side of processing: claiming a version, and turning the processor's output into the
// stored model, snapshots and PDF report. Used by the browser-processing API and by the worker.
import { optimizeGlbIsolated as optimizeGlb } from "./optimize-child";
import { storeModel } from "./modelfiles";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage, keys } from "@/lib/storage";
import { nullIfMissing } from "@/lib/storage/errors";
import { buildReportPdf, type ReportImage } from "@/lib/report/pdf";
import type { ShadingSummary } from "@/lib/scene/shading";
import { withCheckedShadeArea } from "@/lib/scene/shade-area-result";
import { logEvent } from "@/lib/projects";
import type { SnapshotMeta } from "./types";
import { PIPELINE_VERSION, PXX_REV, REPORT_REV, SAVINGS_REV } from "./version";
import { type EnergyEstimate, readEstimate } from "@/lib/energy/model";
import type { Layout } from "@/lib/scene/layout";
import { LAYOUT_REV, panelDirections, remeasuredDesign } from "@/lib/engineering/mounting";
import type { PanelsFile } from "@/lib/scene/panels";
import { designStringShade, projectEngineering, projectSupply, savedEngineering } from "@/lib/engineering/store";
import type { EngineeringDesign } from "@/lib/engineering/types";
import { projectFinance } from "@/lib/finance/view";
import { finalEstimate, type FinalEstimate } from "@/lib/engineering/yield";
import { env } from "@/lib/env";
import { customerVersion } from "@/lib/projects";
import { healShadeLoss } from "./shade-heal";
import { designSize } from "@/lib/engineering/size";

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
  r = { ...r, summary: withCheckedShadeArea(r.summary) }; // it comes from a browser: a shade-free area not in order is left out
  const found = await db.designVersion.findUnique({ where: { id: versionId }, include: { project: true } });
  if (!found) throw new Error("Version not found");
  // System size and structure come from the model, not from the form. With a saved electrical design the size is its
  // module's Wp × the panels found now (lib/engineering/size.ts): panel names and tags may carry another rating.
  const sized = designSize(found.project, { engineering: found.engineering, detectedPanelCount: r.panelCount });
  const project = await db.project.update({
    where: { id: found.projectId },
    data: {
      panelCount: r.panelCount,
      // Sum of each panel's rating (tagged Wp, else the Wp in its name, else the project's Wp).
      systemSizeKw: sized ? sized.kwp : r.totalWp ? Math.round(r.totalWp) / 1000 : null,
      ...(sized ? { panelWattage: Math.round(sized.wp), panelMake: sized.design.module.make, panelModel: sized.design.module.model } : {}),
      structureHeightM: r.layout.structureHeightM,
      structureType: r.layout.structureType,
    },
  });
  if (sized && r.totalWp && Math.abs(Math.round(r.totalWp) / 1000 - sized.kwp) >= 0.0005) {
    r.log.push(`System size ${sized.kwp} kWp from the electrical design (${r.panelCount} × ${sized.wp} Wp ${sized.design.module.make} ${sized.design.module.model}); the model's panel ratings add up to ${Math.round(r.totalWp) / 1000} kWp`);
  }
  const version = { ...found, project, detectedPanelCount: r.panelCount };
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
  let saved = version.engineering as unknown as EngineeringDesign | null;
  if (saved?.module && saved.inverter) saved = await withNewMounting(saved, version, r).catch((e) => { console.error("[mounting]", e); return saved; });
  const engineering = saved?.module && saved.inverter ? { ...saved, stringShade: designStringShade(project, r.panelsFile, saved) } : null;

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
  await markReportRev(reportKey, project.systemSizeKw);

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

/**
 * A saved design of a version whose mounting was measured by an older method: what that had filled in follows the new
 * measurement, as when it is measured again in the background (mount-heal.ts).
 */
async function withNewMounting(d: EngineeringDesign, v: { layout: unknown; panelsKey: string | null; project: { northOffsetDeg: number } }, r: FinalizeInput): Promise<EngineeringDesign> {
  const was = v.layout as Layout | null;
  if (!was || (was.rev ?? 1) >= LAYOUT_REV || !v.panelsKey) return d;
  const old = (JSON.parse((await storage().get(v.panelsKey)).toString("utf8")) as PanelsFile).panels, now = r.panelsFile.panels;
  if (old.length !== now.length || old.some((x, i) => x.center.some((c, k) => Math.abs(c - now[i].center[k]) > 0.05))) return d; // other panels: the editor asks to do the design again
  return remeasuredDesign(d, now, v.project.northOffsetDeg, { layout: was, heights: old.map((x) => x.heightM ?? null) }, { layout: r.layout, heights: now.map((x) => x.heightM ?? null) }).design;
}

/**
 * Rebuilds the PDF of a processed version from its stored snapshots (e.g. after the electrical design is saved).
 * Rebuilds of one version run one after another (a later save always writes last). `strict` (automatic rebuilds of an
 * older layout): fail instead of leaving out a picture or the panels that cannot be read, and do not write if the
 * version was approved (locked) while it was being rebuilt.
 */
export function rebuildReport(versionId: string, opts: { strict?: boolean } = {}): Promise<void> {
  const prev = rebuildChain.get(versionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => doRebuildReport(versionId, opts));
  rebuildChain.set(versionId, next);
  void next.catch(() => {}).finally(() => { if (rebuildChain.get(versionId) === next) rebuildChain.delete(versionId); });
  return next;
}
const rebuildChain = new Map<string, Promise<void>>();

async function doRebuildReport(versionId: string, opts: { strict?: boolean }) {
  const v = await db.designVersion.findUnique({ where: { id: versionId }, include: { project: true } });
  if (!v || v.status !== "READY" || !v.energyEstimate || !v.shadingSummary || !v.layout) throw new Error("Version is not processed");
  const s = storage();
  const read = (key: string) => (opts.strict ? s.get(key) : s.get(key).catch(nullIfMissing));
  const images: ReportImage[] = [];
  for (const meta of (v.snapshots as unknown as (SnapshotMeta & { key?: string })[] | null) ?? []) {
    if (!meta.key) continue;
    const jpeg = await read(meta.key);
    if (jpeg) images.push({ label: meta.label, kind: meta.kind, jpeg, shadedPct: meta.shadedPct, shadedPanels: meta.shadedPanels });
  }
  const appUrl = env.appUrl;
  const energy = readEstimate(v.energyEstimate)!;
  const eng = await projectEngineering(v.project, v, await projectSupply(v.project.id));
  const final = finalOf(v.project, v, eng);
  const panelsBuf = v.panelsKey ? await read(v.panelsKey) : null;
  const panels = panelsBuf ? (() => { try { return (JSON.parse(panelsBuf.toString("utf8")) as PanelsFile).panels; } catch (e) { if (opts.strict) throw e; return null; } })() : null;
  // a version processed before the directions were kept: from its panels (an approved one keeps the text it was approved with)
  let layout = v.layout as unknown as Layout;
  if (!layout.directions && !v.lockedAt && panels) layout = { ...layout, directions: panelDirections(panels.map((x) => x.normal as [number, number, number]), v.project.northOffsetDeg) };
  const pdf = await buildReportPdf({
    project: v.project, version: v, images, summary: v.shadingSummary as unknown as ShadingSummary,
    liveUrl: `${appUrl}/p/${v.project.shareToken}`, detectedPanelCount: v.detectedPanelCount ?? 0,
    energy, layout,
    engineering: eng,
    panels,
    final,
    finance: projectFinance(v.project, final?.estimate ?? energy, final?.kwp, eng?.result.battery, await savingsAsApproved(v)),
  });
  if (opts.strict) {
    const now = await db.designVersion.findUnique({ where: { id: versionId }, select: { lockedAt: true, status: true } });
    if (!now || now.lockedAt || now.status !== "READY") throw new Error("Version changed (approved or re-processed) while its PDF was rebuilt; the stored PDF is kept");
  }
  const reportKey = v.reportKey ?? keys.report(v.project.id, v.number);
  await s.put(reportKey, pdf, { contentType: "application/pdf" });
  await markReportRev(reportKey, v.project.systemSizeKw);
  if (!v.reportKey) await db.designVersion.update({ where: { id: versionId }, data: { reportKey } });
}

/** Where the layout revision of a stored PDF (and the system size it was made with) is kept. */
export const reportRevKey = (reportKey: string) => `${reportKey}.rev`;
/** "<rev>" then "kw=<system size>" on the next line (empty: no size), so a PDF of an older size is rebuilt too. */
async function markReportRev(reportKey: string, kw: number | null) {
  await storage().put(reportRevKey(reportKey), Buffer.from(`${REPORT_REV}\nkw=${kw ?? ""}`), { contentType: "text/plain" })
    .catch((e) => console.error("[report] could not store the layout revision", e));
}
/** Marks a stored PDF as made by an older layout: it is rebuilt when next opened. The savings it was made with stay known. */
export async function staleReport(reportKey: string) {
  const { rev, kw } = await storedReportStamp(reportKey);
  await storage().put(reportRevKey(reportKey), Buffer.from(`${Math.min(rev, REPORT_REV - 1)}${kw === undefined ? "" : `\nkw=${kw ?? ""}`}`), { contentType: "text/plain" });
}
/** A storage error that means "no such file" (local ENOENT, S3 NoSuchKey / 404), not a failed read. */
function isNotFound(e: unknown) {
  const x = e as { code?: string; name?: string; Code?: string; $metadata?: { httpStatusCode?: number } } | null;
  return !!x && (x.code === "ENOENT" || x.name === "NoSuchKey" || x.Code === "NoSuchKey" || x.name === "NotFound" || x.$metadata?.httpStatusCode === 404);
}
/**
 * Whether a version was approved with the savings of before SAVINGS_REV: the PDF locked with it tells (it is brought up
 * to date just before the approval). Then every page keeps showing those savings. When the mark cannot be read: yes.
 */
export async function savingsAsApproved(v: { lockedAt: Date | null; reportKey: string | null }): Promise<boolean> {
  if (!v.lockedAt) return false;
  if (!v.reportKey) return true;
  return (await storedReportRev(v.reportKey).catch(() => 0)) < SAVINGS_REV;
}
/**
 * Whether the pages show the P50 to P99 table for a version: always until it is approved; afterwards only when the PDF
 * approved with it has the table too, so an approved design's pages stay as approved. When the mark cannot be read: no.
 */
export async function showsPxx(v: { lockedAt: Date | null; reportKey: string | null }): Promise<boolean> {
  if (!v.lockedAt) return true;
  if (!v.reportKey) return false;
  return (await storedReportRev(v.reportKey).catch(() => 0)) >= PXX_REV;
}
/** The layout revision a stored PDF was made with (0 = none kept: made before revisions). A failed read throws. */
export async function storedReportRev(reportKey: string): Promise<number> {
  return (await storedReportStamp(reportKey)).rev;
}
/**
 * The layout revision and the system size a stored PDF was made with. `kw` is undefined when the PDF's size was not
 * kept (made before sizes were kept), null when it was made without a size. A failed read throws.
 */
export async function storedReportStamp(reportKey: string): Promise<{ rev: number; kw?: number | null }> {
  let b: Buffer;
  try {
    b = await storage().get(reportRevKey(reportKey));
  } catch (e) {
    if (isNotFound(e)) return { rev: 0 };
    throw e;
  }
  const [first, ...rest] = b.toString("utf8").split(/\r?\n/);
  const n = Number(first.trim());
  const line = rest.find((l) => l.startsWith("kw="));
  let kw: number | null | undefined;
  if (line !== undefined) {
    const raw = line.slice(3).trim();
    kw = !raw ? null : Number.isFinite(Number(raw)) ? Number(raw) : undefined;
  }
  return { rev: Number.isFinite(n) ? n : 0, kw };
}

/**
 * Keeps the project's stored system size (and its panel rating, make and model) with the saved electrical design of
 * its newest processed version (lib/engineering/size.ts): the size is the design module's Wp × the panels. Corrects
 * projects processed before the size followed the design, or whose panel names / tags / Wp carry another rating.
 * Nothing changes while a newer version is being processed (its processing sets the size), without a saved design
 * (the processed model's size stays), or for a customer-approved (locked) version: it keeps the size it was approved
 * with. `rebuild`: when the size changed, rebuild the version's PDF ("wait": before returning; "background": not
 * waited on). Returns whether the size changed and the stored size after the call.
 */
export async function syncSystemSize(projectId: string, o: { rebuild?: "wait" | "background" } = {}): Promise<{ changed: boolean; systemSizeKw: number | null; versionId: string | null }> {
  const p = await db.project.findUnique({ where: { id: projectId }, select: { systemSizeKw: true, panelCount: true, panelWattage: true, panelMake: true, panelModel: true } });
  if (!p) return { changed: false, systemSizeKw: null, versionId: null };
  const same = { changed: false, systemSizeKw: p.systemSizeKw, versionId: null };
  const v = await db.designVersion.findFirst({ where: { projectId, status: { not: "FAILED" } }, orderBy: { number: "desc" }, select: { id: true, status: true, lockedAt: true, engineering: true, detectedPanelCount: true } });
  if (!v || v.status !== "READY" || v.lockedAt) return same;
  const ds = designSize(p, v);
  if (!ds) return same;
  const m = ds.design.module;
  const data = {
    ...(p.systemSizeKw !== ds.kwp ? { systemSizeKw: ds.kwp } : {}),
    ...(p.panelWattage !== Math.round(ds.wp) ? { panelWattage: Math.round(ds.wp) } : {}),
    ...(m.make && p.panelMake !== m.make ? { panelMake: m.make } : {}),
    ...(m.model && p.panelModel !== m.model ? { panelModel: m.model } : {}),
  };
  if (!Object.keys(data).length) return { ...same, versionId: v.id };
  // only if nothing else changed the size meanwhile (a processing that just finished wins)
  const r = await db.project.updateMany({ where: { id: projectId, systemSizeKw: p.systemSizeKw }, data });
  const changed = r.count === 1 && "systemSizeKw" in data;
  if (changed) {
    await logEvent(projectId, "size.corrected", "system", { from: p.systemSizeKw, to: ds.kwp, panels: ds.panels, wp: ds.wp }).catch(() => {});
  }
  if (changed && o.rebuild) {
    const job = rebuildReport(v.id, { strict: true });
    if (o.rebuild === "wait") await job.catch((e) => console.error("[report] rebuild after the size was corrected", e));
    else void job.catch((e) => console.error("[report] rebuild after the size was corrected", e));
  }
  return { changed, systemSizeKw: changed ? ds.kwp : p.systemSizeKw, versionId: v.id };
}

/**
 * Once after start: corrects the stored size of every project whose newest processed version has a saved electrical
 * design (syncSystemSize), so lists, the home page and messages show the design's size without anyone opening the
 * project. One project at a time; the PDFs follow when they are next opened, downloaded or sent (freshReport).
 * Customer-approved versions are left as approved.
 */
export async function healSystemSizes(): Promise<{ checked: number; corrected: number }> {
  let checked = 0, corrected = 0, cursor: string | undefined;
  for (;;) {
    const batch = await db.project.findMany({
      where: { versions: { some: { status: "READY", lockedAt: null, engineering: { not: Prisma.DbNull } } } },
      select: { id: true }, orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const { id } of batch) {
      checked++;
      const r = await syncSystemSize(id).catch((e) => { console.error("[size] could not check", id, e); return null; });
      if (r?.changed) corrected++;
    }
    if (batch.length < 100) break;
    cursor = batch[batch.length - 1].id;
  }
  if (corrected) console.log(`[size] ${corrected} of ${checked} project sizes now follow their electrical design`);
  return { checked, corrected };
}

/** Automatic rebuilds of an older layout: one at a time per version, and not tried again for a while after an attempt. */
const autoJobs = new Map<string, { job: Promise<void>; at: number }>();
const autoTried = new Map<string, { at: number; ok?: boolean }>();
const RETRY_MS = 15 * 60_000;
const WAIT_MS = 20_000;

/**
 * Before a stored PDF is opened, downloaded or sent: if an older report layout made it, or another system size than
 * the project's (corrected first by syncSystemSize), rebuild it from the saved version. Only the project's newest
 * processed version is rebuilt (an older one would pick up the project's newer size and savings inputs), and the one the
 * customer sees when that is an older one with its own electrical design (its size is the design's, and its page shows
 * the same savings inputs); never a customer-approved (locked) one: those keep their PDF. Never throws; a request
 * waits at most WAIT_MS for the rebuild and is otherwise served the stored PDF while the rebuild finishes.
 */
export async function freshReport(
  versionId: string,
  rebuild: (id: string) => Promise<void> = (id) => rebuildReport(id, { strict: true }),
  waitMs = WAIT_MS,
): Promise<"fresh" | "locked" | "older" | "rebuilt" | "failed" | "waiting" | "none"> {
  try {
    const v = await db.designVersion.findUnique({ where: { id: versionId }, select: { status: true, reportKey: true, lockedAt: true, projectId: true, number: true } });
    if (!v?.reportKey || v.status !== "READY") return "none";
    if (v.lockedAt) return "locked";
    const newest = await db.designVersion.findFirst({ where: { projectId: v.projectId, status: "READY" }, orderBy: { number: "desc" }, select: { id: true } });
    const isNewest = newest?.id === versionId;
    if (!isNewest) {
      const seen = await customerVersion(v.projectId);
      if (seen?.id !== versionId || !seen.engineering) return "older";
    }
    // the stored size follows the saved electrical design first (lib/engineering/size.ts); a PDF made with another
    // size (or by an older layout) is rebuilt
    const sized = !isNewest ? null : await syncSystemSize(v.projectId).catch((e) => { console.error("[report] system size check", e); return null; });
    // and an older version's figures get the electrical effect of shade before its PDF is made again
    const healed = await healShadeLoss(versionId).catch((e) => { console.error("[report] shade check", e); return false; });
    const stamp = await storedReportStamp(v.reportKey);
    const sizeOk = !sized?.changed && (!sized || stamp.kw === undefined || stamp.kw === sized.systemSizeKw);
    if (stamp.rev >= REPORT_REV && sizeOk && !healed) return "fresh";
    const now = Date.now();
    let entry = autoJobs.get(versionId);
    if (entry && now - entry.at > 5 * 60_000) { autoJobs.delete(versionId); entry = undefined; } // a stuck job is not waited on forever
    if (!entry) {
      const tried = autoTried.get(versionId);
      // tried recently: done (its revision may not have been stored), or failed: not again for a while
      // (a size changed since a rebuild that went through is rebuilt again at once)
      if (tried && now - tried.at < RETRY_MS && (sizeOk || !tried.ok)) return tried.ok ? "rebuilt" : "failed";
      const attempt: { at: number; ok?: boolean } = { at: now };
      autoTried.set(versionId, attempt);
      const job = rebuild(versionId).then(() => { attempt.ok = true; }, (e) => { attempt.ok = false; throw e; });
      entry = { job, at: now };
      autoJobs.set(versionId, entry);
      const mine = entry;
      void job.catch((e) => console.error("[report] rebuild of an older PDF", e)).finally(() => { if (autoJobs.get(versionId) === mine) autoJobs.delete(versionId); });
    }
    const timer = new Promise<"waiting">((r) => setTimeout(() => r("waiting"), waitMs));
    return await Promise.race([entry.job.then(() => "rebuilt" as const, () => "failed" as const), timer]);
  } catch (e) {
    console.error("[report] could not check the PDF's layout revision", e);
    return "failed";
  }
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
