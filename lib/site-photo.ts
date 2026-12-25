// The satellite photo that lies under the 3D model: the map tiles around the site put together once, on the server, and
// kept with the project's files. Visitors load one picture instead of dozens of map tiles, and it stays the same.
// Made in the background when a version has been processed, and for older projects the first time one is opened; again
// when the site's point, the chosen imagery release or the map provider changes (each is a row of its own, SitePhoto).
// Only a complete photo is saved: a tile that is missing or does not come fails the whole try, and the next one waits
// (longer each time). Only the configured map and Esri's Wayback archive are ever asked, never an address from a user.
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { signedQuery } from "@/lib/storage/sign";
import { mapTiles, WAYBACK_ATTRIBUTION } from "@/lib/map";
import { tilemapUrl, waybackTileUrl } from "@/lib/design/imagery";
import { photoAcross, photoPlan, validPoint, type PhotoPlan, type TilePack } from "@/lib/scene/sitePhoto";

/** What the 3D viewer gets (components/viewer/useSitePhoto.ts). */
export interface SitePhotoView { url: string; across: number; attribution: string }
export interface SiteGround {
  photo: SitePhotoView | null;
  /** No photo yet: where to ask for it (a signed address, like the model's). Null: it is not coming soon. */
  poll: string | null;
  /** The site is the model's origin (Design Studio); else under the middle of the model. */
  atOrigin: boolean;
  /** Live map tiles until the photo is there (Design Studio designs, as they were drawn on them). */
  tiles: { tileUrl: string; lat: number; lng: number; attribution: string } | null;
}

type ProjectSite = { id: string; latitude: number; longitude: number };
type VersionSite = { designJson?: unknown; bbox?: unknown };
interface Want { id: string; projectId: string; lat: number; lng: number; release: number | null; across: number; tileUrl: string; attribution: string }

const DEEPEST = 20, SHALLOWEST = 16;
/** The photo's own size limits, px. Fewer map pixels than MIN_PX are enlarged; a level with more than MAX_CUT is not used. */
const MIN_PX = 1024, MAX_PX = 1536, MAX_CUT = 1800;
const TILE_MS = 10_000, BUILD_MS = 90_000, TILE_BYTES = 1024 * 1024, AT_ONCE = 6;
/** While a photo is being made nobody else starts it; if the server stops meanwhile it is free again after this. */
const LEASE_MS = 3 * 60_000;
const MIN = 60_000;
const WAIT_MS = [5 * MIN, 30 * MIN, 3 * 60 * MIN, 12 * 60 * MIN, 24 * 60 * MIN];
/** Photos kept for one project (its versions can be drawn on different imagery); the oldest go. */
const KEEP = 4;

const six = (v: number) => Math.round(v * 1e6) / 1e6;

/** The photo a version needs, or null without a usable point. A studio design lies where it was drawn. */
function wanted(p: ProjectSite, v: VersionSite): Want | null {
  const drawn = (v.designJson as { site?: { lat?: unknown; lng?: unknown; imagery?: unknown } } | null | undefined)?.site;
  const [la, ln] = drawn && validPoint(drawn.lat, drawn.lng) ? [drawn.lat as number, drawn.lng as number] : [p.latitude, p.longitude];
  if (!validPoint(la, ln)) return null;
  const old = waybackTileUrl(drawn?.imagery), map = mapTiles();
  const lat = six(la), lng = six(ln), across = photoAcross(v.bbox), tileUrl = old ?? map.tileUrl;
  const id = createHash("sha256").update(["1", p.id, lat, lng, across, tileUrl].join("|")).digest("hex").slice(0, 32);
  return { id, projectId: p.id, lat, lng, release: old ? (drawn!.imagery as number) : null, across, tileUrl, attribution: old ? WAYBACK_ATTRIBUTION : map.attribution };
}

const pollKey = (id: string) => `site-photo/${id}`;
const view = async (r: { storageKey: string | null; across: number; attribution: string | null }): Promise<SitePhotoView> =>
  ({ url: await storage().getUrl(r.storageKey!, { expiresInSec: 6 * 3600 }), across: r.across, attribution: r.attribution ?? "" });

/**
 * The ground of a version's 3D view, for the page that shows it (the page has checked who may see it, as for the
 * model). Never waits for the map: a photo that is not there yet is started here and asked for by the viewer.
 */
export async function siteGround(p: ProjectSite, v: VersionSite): Promise<SiteGround | null> {
  const w = wanted(p, v);
  if (!w) return null;
  const studio = !!v.designJson;
  const ground: SiteGround = { photo: null, poll: null, atOrigin: studio, tiles: studio ? { tileUrl: w.tileUrl, lat: w.lat, lng: w.lng, attribution: w.attribution } : null };
  try {
    const row = await db.sitePhoto.findUnique({ where: { id: w.id } });
    if (row?.storageKey) {
      // (a storage that does not answer now is no reason to make it again)
      if (await storage().exists(row.storageKey).catch(() => true)) return { ...ground, photo: await view(row) };
      await db.sitePhoto.updateMany({ where: { id: w.id, storageKey: row.storageKey }, data: { storageKey: null, nextTryAt: new Date() } });
    } else if (row && row.nextTryAt.getTime() > Date.now() + LEASE_MS) return ground; // failed lately
    void make(w);
    return { ...ground, poll: `/api/site-photo/${w.id}?${signedQuery(pollKey(w.id), 6 * 3600)}` };
  } catch (e) {
    console.error("[site photo]", (e as Error).message); // the page opens without it
    return ground;
  }
}

/** After processing: the photo is made before anyone opens the design. Never throws. */
export async function prepareSitePhoto(versionId: string): Promise<void> {
  try {
    const v = await db.designVersion.findUnique({ where: { id: versionId }, select: { designJson: true, bbox: true, project: { select: { id: true, latitude: true, longitude: true } } } });
    const w = v && wanted(v.project, v);
    if (w) await make(w);
  } catch (e) {
    console.error("[site photo]", (e as Error).message);
  }
}

/** For the viewer that waits for a photo: the photo, or whether asking again makes sense. */
export async function sitePhotoNow(id: string): Promise<{ photo: SitePhotoView | null; again: boolean }> {
  const row = await db.sitePhoto.findUnique({ where: { id } });
  if (row?.storageKey) return { photo: await view(row), again: false };
  // no row yet: it is being started this very moment
  return { photo: null, again: !row || row.nextTryAt.getTime() <= Date.now() + LEASE_MS };
}
export { pollKey as sitePhotoTicket };

// shared by the server's bundles (pages and routes each hold their own copy of this module)
const g = globalThis as unknown as { __evgSitePhotos?: Map<string, Promise<void>> };

/** Makes the photo unless it is there, being made, or waiting for its next try. Never throws. */
function make(w: Want): Promise<void> {
  const running = (g.__evgSitePhotos ??= new Map());
  const now = running.get(w.id);
  if (now) return now;
  const job = build(w).catch((e) => console.error("[site photo]", (e as Error).message)).finally(() => running.delete(w.id));
  running.set(w.id, job);
  return job;
}

async function build(w: Want) {
  const { id, projectId, lat, lng, release, across } = w;
  await db.sitePhoto.createMany({ data: [{ id, projectId, lat, lng, release, across, nextTryAt: new Date(0) }], skipDuplicates: true });
  // taken in one step, so two server processes never make the same photo
  const mine = await db.sitePhoto.updateMany({ where: { id, storageKey: null, nextTryAt: { lte: new Date() } }, data: { nextTryAt: new Date(Date.now() + LEASE_MS), attempts: { increment: 1 } } });
  if (!mine.count) return;
  try {
    const cut = await cutPhoto(w);
    const storageKey = `projects/${projectId}/site/${id}.${cut.ext}`;
    await storage().put(storageKey, cut.body, { contentType: cut.contentType });
    await db.sitePhoto.update({ where: { id }, data: { storageKey, across: cut.across, zoom: cut.zoom, attribution: w.attribution, lastError: null } });
  } catch (e) {
    const row = await db.sitePhoto.findUnique({ where: { id }, select: { attempts: true } });
    const wait = WAIT_MS[Math.min(Math.max(1, row?.attempts ?? 1), WAIT_MS.length) - 1];
    await db.sitePhoto.updateMany({ where: { id }, data: { nextTryAt: new Date(Date.now() + wait), lastError: String((e as Error).message ?? e).slice(0, 500) } });
    throw e;
  }
  await dropOld(projectId, id).catch((e) => console.error("[site photo]", (e as Error).message));
}

async function dropOld(projectId: string, id: string) {
  const old = await db.sitePhoto.findMany({ where: { projectId, id: { not: id } }, orderBy: { createdAt: "desc" }, skip: KEEP - 1 });
  for (const r of old) {
    if (r.storageKey) await storage().delete(r.storageKey);
    await db.sitePhoto.deleteMany({ where: { id: r.id } });
  }
}

// ---------------------------------------------------------------- the map

/** No picture at this level here (as opposed to a map that does not answer). */
class NoImagery extends Error {}

/** One GET to the map, size and time limited. Null: the map says it has nothing there. The address stays out of errors (it can hold a key). */
async function ask(url: string, what: string, until: number): Promise<Buffer | null> {
  for (let tries = 1; ; tries++) {
    const left = Math.min(TILE_MS, until - Date.now());
    if (left <= 0) throw new Error("The satellite map is too slow");
    try {
      const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(left), headers: { "user-agent": "DesignPortal/1 (site photo)" } });
      if (r.status === 404 || r.status === 204 || r.status === 410) { await r.body?.cancel(); return null; }
      if (!r.ok || !r.body) { await r.body?.cancel(); throw new Error(`HTTP ${r.status}`); }
      const parts: Uint8Array[] = [];
      let n = 0;
      for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
        if ((n += c.byteLength) > TILE_BYTES) throw new Error("answer too large");
        parts.push(c);
      }
      return Buffer.concat(parts);
    } catch (e) {
      if (tries >= 2) throw new Error(`Satellite map, ${what}: ${(e as Error).message}`);
    }
  }
}

const isPicture = (b: Buffer) => (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 4).toString("latin1") === "\x89PNG" || (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP");

/** Every tile of the photo at one level. NoImagery when a single one is missing or is the map's grey stand-in. */
async function tilesOf(w: Want, plan: PhotoPlan, until: number): Promise<Buffer[]> {
  const { z } = plan;
  const map = tilemapUrl(w.tileUrl, w.lat, w.lng, z)?.replace(/\/\d+\/\d+\/\d+\/1\/1$/, `/${z}/${plan.ty}/${plan.tx}/${plan.cols}/${plan.rows}`);
  if (map) {
    const said = await ask(map, `list of tiles, level ${z}`, until);
    const have = said ? (JSON.parse(said.toString("utf8")) as { data?: unknown }).data : null;
    if (!Array.isArray(have) || have.length !== plan.tiles.length || have.some((x) => x !== 1)) throw new NoImagery();
  }
  // Esri: "not found" instead of its "Map data not yet available" picture
  const blank = map && w.release === null && !w.tileUrl.includes("?") ? "?blankTile=false" : "";
  const out: Buffer[] = new Array(plan.tiles.length);
  let next = 0, stop = false;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (!stop && next < plan.tiles.length) {
      const i = next++, t = plan.tiles[i];
      try {
        const b = await ask(w.tileUrl.replace("{z}", String(z)).replace("{x}", String(t.x)).replace("{y}", String(t.y)) + blank, `tile ${z}/${t.y}/${t.x}`, until);
        if (!b) throw new NoImagery();
        if (!isPicture(b)) throw new Error(`Satellite map, tile ${z}/${t.y}/${t.x}: not a picture`);
        out[i] = b;
      } catch (e) { stop = true; throw e; }
    }
  }));
  // two real photos are never the same to the byte: this is a provider's "nothing here" tile
  if (new Set(out.map((b) => createHash("sha256").update(b).digest("hex"))).size < out.length) throw new NoImagery();
  return out;
}

interface Cut { body: Buffer; contentType: string; ext: string; across: number; zoom: number }

/** The photo at the deepest level that has real imagery all over it. */
async function cutPhoto(w: Want): Promise<Cut> {
  const until = Date.now() + BUILD_MS;
  for (let z = DEEPEST; z >= SHALLOWEST; z--) {
    const plan = photoPlan(w.lat, w.lng, w.across, z);
    if (plan.n > MAX_CUT) continue;
    let tiles: Buffer[];
    try { tiles = await tilesOf(w, plan, until); } catch (e) { if (e instanceof NoImagery) continue; throw e; }
    return { ...(await join(plan, tiles)), across: plan.across, zoom: z };
  }
  throw new Error("The satellite map has no imagery here");
}

type Sharp = typeof import("sharp").default;
/** For tests: a host without the image library. */
export const imageLibrary = { load: async (): Promise<Sharp | null> => { try { return (await import("sharp")).default; } catch { return null; } } };

/** One JPEG; where the host has no image library the tiles go into one file as they are and the browser joins them. */
async function join(plan: PhotoPlan, tiles: Buffer[]): Promise<Pick<Cut, "body" | "contentType" | "ext">> {
  const sharp = await imageLibrary.load();
  if (!sharp) {
    const pack: TilePack = { v: 1, n: plan.n, tiles: plan.tiles.map((t, i) => ({ dx: t.dx, dy: t.dy, data: tiles[i].toString("base64") })) };
    return { body: Buffer.from(JSON.stringify(pack)), contentType: "application/json", ext: "json" };
  }
  const width = plan.cols * 256, height = plan.rows * 256, { dx, dy } = plan.tiles[0];
  // (a provider's 512 px tiles are brought to 256)
  const input = await Promise.all(tiles.map((b) => sharp(b).resize(256, 256, { fit: "fill" }).toColourspace("srgb").removeAlpha().raw().toBuffer()));
  const sheet = await sharp({ create: { width, height, channels: 3, background: "#808080" } })
    .composite(input.map((b, i) => ({ input: b, raw: { width: 256, height: 256, channels: 3 as const }, left: plan.tiles[i].dx - dx, top: plan.tiles[i].dy - dy }))).removeAlpha().raw().toBuffer();
  const px = Math.min(MAX_PX, Math.max(MIN_PX, plan.n));
  const body = await sharp(sheet, { raw: { width, height, channels: 3 } }).extract({ left: -dx, top: -dy, width: plan.n, height: plan.n })
    .resize(px, px).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  return { body, contentType: "image/jpeg", ext: "jpg" };
}
