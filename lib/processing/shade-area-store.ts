// The shade-free area of designs processed before it was kept with them. The browser worked it out each time such a
// design was opened (6-10 s on a slow phone). Now the server does it once, in the background, in its own process at low
// priority (scripts/shade-area-child.ts: the viewer's own code, the same figures), and keeps it in a small file beside the
// 3D model. The version's row is never written: approved versions, their figures and their PDFs stay exactly as they are.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { customerVersion } from "@/lib/projects";
import { SHADE_AREA_REV, readShadeArea, storedShadeArea, type ShadeAreaResult } from "@/lib/scene/shade-area-result";
import type { PanelsFile } from "@/lib/scene/panels";
import type { MountJob } from "./measure-mount";

type Site = { latitude: number; longitude: number; northOffsetDeg: number };
type Version = { modelKey: string | null; panelsKey: string | null; processedAt: Date | null; shadingSummary: unknown };

export const areaKeyOf = (modelKey: string) => `${modelKey}.area.json`;
export const SCRIPT = path.join(process.cwd(), "scripts", "built", "shade-area.mjs");
const TIME_LIMIT_MS = 5 * 60_000;
const MAX_MB = 1024;
export const MAX_MODEL_BYTES = 80 * 1024 * 1024;
/** A model that stopped the server or the process twice is left to the browser. */
const MAX_TRIES = 2;

/** What the figures were worked out from: another place, north, model or method makes them void. */
const madeFrom = (p: Site, v: Version) => [SHADE_AREA_REV, p.latitude, p.longitude, p.northOffsetDeg, v.processedAt?.getTime() ?? 0, v.modelKey].join("|");

interface AreaFile { for: string; tries: number; area?: unknown }

async function readFile(key: string): Promise<AreaFile | null> {
  const s = storage();
  try {
    if (!(await s.exists(key))) return null;
    const f = JSON.parse((await s.get(key)).toString("utf8")) as AreaFile;
    return f && typeof f.for === "string" && typeof f.tries === "number" ? f : null;
  } catch {
    return null;
  }
}

/**
 * A version's shading summary for the pages with the 3D viewer: with the shade-free area the server worked out, when
 * the version holds none itself. Without either the viewer works it out as before.
 */
export async function summaryWithArea<T>(p: Site, v: Version): Promise<T | null> {
  const summary = v.shadingSummary as (T & { shadeArea?: unknown }) | null;
  if (!summary || !v.modelKey || storedShadeArea(summary)) return summary;
  const f = await readFile(areaKeyOf(v.modelKey));
  if (!f || f.for !== madeFrom(p, v)) return summary;
  const area = readShadeArea(f.area);
  return area && area.rev === SHADE_AREA_REV ? { ...summary, shadeArea: area } : summary;
}

type ChildJob = { glb: Uint8Array; panels: PanelsFile | null; lat: number; lng: number; northOffsetDeg: number };

/** Runs the separate process on one model for its shade-free area. */
export async function areaInChild(o: ChildJob, script = SCRIPT): Promise<ShadeAreaResult | null> {
  const { area } = await runChild<{ area?: unknown }>(o, script);
  return area == null ? null : readShadeArea(area);
}

/** Runs the separate process (scripts/shade-area-child.ts) on one model and returns its answer; throws when it failed. */
export async function runChild<T>(o: ChildJob & { mount?: MountJob }, script = SCRIPT): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evg-area-"));
  try {
    const model = path.join(dir, "model.glb"), job = path.join(dir, "job.json");
    await writeFile(model, o.glb);
    await writeFile(job, JSON.stringify({ model, panels: o.panels, lat: o.lat, lng: o.lng, northOffsetDeg: o.northOffsetDeg, mount: o.mount }));
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [`--max-old-space-size=${MAX_MB}`, script, job], { stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, NODE_OPTIONS: "" } });
      try { if (child.pid) os.setPriority(child.pid, 15); } catch { /* not allowed on this host */ }
      let text = "";
      child.stdout.on("data", (d: Buffer) => { text += d.toString(); });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIME_LIMIT_MS);
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", () => { clearTimeout(timer); resolve(text); });
    });
    const line = out.trim().split("\n").pop() ?? "";
    if (!line) throw new Error("the process stopped without an answer");
    const r = JSON.parse(line) as T & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? "failed");
    return r;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** One version: works its area out and keeps it. False when there is nothing to do or it did not work. */
export async function fillShadeArea(p: Site, v: Version, script = SCRIPT): Promise<boolean> {
  if (!v.modelKey || !v.shadingSummary || storedShadeArea(v.shadingSummary as { shadeArea?: unknown })) return false;
  const key = areaKeyOf(v.modelKey), made = madeFrom(p, v), was = await readFile(key);
  const same = was?.for === made ? was : null;
  if (same && ("area" in same || same.tries >= MAX_TRIES)) return false;
  const s = storage();
  const keep = (f: AreaFile) => s.put(key, Buffer.from(JSON.stringify(f)), { contentType: "application/json" });
  const tries = (same?.tries ?? 0) + 1;
  await keep({ for: made, tries }); // first: if this model stops the server, it is not tried for ever
  const glb = await s.get(v.modelKey);
  if (glb.byteLength > MAX_MODEL_BYTES) { await keep({ for: made, tries: MAX_TRIES }); return false; }
  const panels = v.panelsKey ? JSON.parse((await s.get(v.panelsKey)).toString("utf8")) as PanelsFile : null;
  const area = await areaInChild({ glb, panels, lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg }, script);
  if (!area) { await keep({ for: made, tries: MAX_TRIES }); return false; }
  await keep({ for: made, tries, area });
  return true;
}

/** Once after start, one at a time: of every project the newest version, the one its customer sees and the approved ones. */
export async function fillShadeAreas(): Promise<number> {
  if (!existsSync(SCRIPT)) return 0;
  let done = 0, cursor: string | undefined;
  const select = { id: true, modelKey: true, panelsKey: true, processedAt: true, shadingSummary: true } as const;
  for (;;) {
    const batch = await db.project.findMany({
      where: { versions: { some: { status: "READY", modelKey: { not: null } } } },
      select: { id: true, latitude: true, longitude: true, northOffsetDeg: true, versions: { where: { status: "READY" }, orderBy: { number: "desc" }, take: 1, select } },
      orderBy: { id: "desc" }, take: 25, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const p of batch) {
      const locked = await db.designVersion.findMany({ where: { projectId: p.id, status: "READY", lockedAt: { not: null } }, orderBy: { number: "desc" }, take: 3, select });
      const all = [...p.versions, await customerVersion(p.id), ...locked].filter((x): x is NonNullable<typeof x> => !!x);
      for (const v of new Map(all.map((x) => [x.id, x])).values()) {
        const ok = await fillShadeArea(p, v).catch((e) => { console.error("[shade area]", v.id, (e as Error).message); return false; });
        if (ok) done++;
        await new Promise((r) => setTimeout(r, ok ? 2000 : 20)); // requests first
      }
    }
    if (batch.length < 25) break;
    cursor = batch[batch.length - 1].id;
  }
  if (done) console.log(`[shade area] ${done} older designs now open with their shade-free area ready`);
  return done;
}
