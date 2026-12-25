// The saved satellite photo under the 3D model (lib/site-photo.ts, lib/scene/sitePhoto.ts): what it is cut from, how it
// lies on the ground, when it is made (and when not), and who gets it. The map is one of our own (invented places), the
// database and the folder too.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import * as THREE from "three";
import { mercator, metersPerPixel, photoAcross, photoPlan, photoUv, validPoint, type TilePack } from "@/lib/scene/sitePhoto";
import { bearingVector, sunDirection } from "@/lib/scene/sun";
import { stubNextServer } from "./helpers/next-stubs";

const jar = stubNextServer();
const BASE = process.env.DATABASE_URL;
const NAME = `evg_photo_${randomBytes(5).toString("hex")}`;
const data = mkdtempSync(path.join(tmpdir(), "evg-photo-"));
process.env.EVG_DATA_DIR = data;
process.env.STORAGE_LOCAL_DIR = path.join(data, "storage");
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-1234";
for (const n of ["STORAGE_DRIVER", "MAP_TILE_URL", "MAP_ATTRIBUTION"]) delete process.env[n];
const skip = BASE ? false : "needs DATABASE_URL";
const LAT = 21.4321, LNG = 86.5432; // an invented place

let root: PrismaClient, db: PrismaClient;
let lib: typeof import("@/lib/site-photo");
let route: typeof import("@/app/api/site-photo/[id]/route");
let userId = "";

// ---- a satellite map of our own: grey noise, a red spot where the site is, imagery down to `deepest`
const net = globalThis.fetch;
const map = { deepest: 19, asked: [] as string[], fail: (_url: string): Response | null | Promise<Response | null> => null };
async function tile(z: number, x: number, y: number) {
  const px = Buffer.from(Array.from(randomBytes(256 * 256), (v) => [90 + (v >> 3), 100 + (v >> 3), 90 + (v >> 3)]).flat());
  const o = mercator(LAT, LNG, z), cx = o.x - x * 256, cy = o.y - y * 256, r = 3 / metersPerPixel(LAT, z);
  for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) if (Math.hypot(i + 0.5 - cx, j + 0.5 - cy) < r) px.set([250, 0, 0], (j * 256 + i) * 3);
  return sharp(px, { raw: { width: 256, height: 256, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}
const mapFetch: typeof fetch = async (u) => {
  const url = String(u);
  map.asked.push(url);
  const bad = await map.fail(url);
  if (bad) return bad;
  const list = /\/tilemap\/(?:\d+\/)?(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  if (list) return Response.json({ data: new Array(Number(list[4]) * Number(list[5])).fill(Number(list[1]) <= map.deepest ? 1 : 0) });
  const t = /\/tile\/(?:\d+\/)?(\d+)\/(\d+)\/(\d+)(\?|$)/.exec(url);
  if (!t || Number(t[1]) > map.deepest) return new Response("nothing", { status: 404 });
  return new Response(new Uint8Array(await tile(Number(t[1]), Number(t[3]), Number(t[2]))), { headers: { "content-type": "image/jpeg" } });
};
const tilesAsked = () => map.asked.filter((u) => /\/tile\/\d/.test(u)).length;

before(async () => {
  if (skip) return;
  root = new PrismaClient({ datasourceUrl: BASE });
  await root.$executeRawUnsafe(`CREATE DATABASE ${NAME} CHARACTER SET utf8mb4`);
  const u = new URL(BASE!);
  u.pathname = `/${NAME}`;
  process.env.DATABASE_URL = u.toString();
  db = (await import("@/lib/db")).getDb();
  await (await import("@/lib/setup/migrate")).runMigrations(db);
  lib = await import("@/lib/site-photo");
  route = await import("@/app/api/site-photo/[id]/route");
  userId = (await db.user.create({ data: { name: "Photo Tester", email: "photo@test.local", role: "DESIGNER", passwordHash: "x" } })).id;
  globalThis.fetch = mapFetch;
});
after(async () => {
  globalThis.fetch = net;
  if (skip) return;
  await db.$disconnect();
  await root.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${NAME}`);
  await root.$disconnect();
  rmSync(data, { recursive: true, force: true });
});
beforeEach(() => { map.deepest = 19; map.asked = []; map.fail = () => null; });

let n = 0;
async function project(o: { lat?: number; lng?: number; designJson?: object } = {}) {
  const p = await db.project.create({ data: { code: `P-${++n}`, customerName: "Test Customer", customerMobile: "+919800000001", address: "1 Sample Road, Testpur", latitude: o.lat ?? LAT, longitude: o.lng ?? LNG, shareToken: `share-token-of-test-${n}`, createdById: userId } });
  const v = await db.designVersion.create({ data: { projectId: p.id, number: 1, status: "READY", originalKey: "x", originalFormat: "GLB", originalFilename: "x.glb", originalBytes: 1, uploadedById: userId, designJson: o.designJson } });
  return { p, v };
}
/** Opens the page and waits until what it started is over. */
async function open(p: Parameters<typeof lib.siteGround>[0], v: Parameters<typeof lib.siteGround>[1]) {
  const g = await lib.siteGround(p, v);
  await Promise.all([...((globalThis as unknown as { __evgSitePhotos?: Map<string, Promise<void>> }).__evgSitePhotos ?? new Map()).values()]);
  return g;
}
const quiet = async <T>(f: () => Promise<T>) => { const e = console.error; console.error = () => {}; try { return await f(); } finally { console.error = e; } };
const folder = (projectId: string) => { const d = path.join(process.env.STORAGE_LOCAL_DIR!, "projects", projectId, "site"); return existsSync(d) ? readdirSync(d).filter((f) => !f.endsWith(".meta.json")) : []; };
async function middle(buf: Buffer) {
  const { data: px, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...px.subarray((Math.floor(y) * info.width + Math.floor(x)) * info.channels).subarray(0, 3)];
  return { size: info.width, height: info.height, centre: at(info.width / 2, info.height / 2), side: at(info.width * 0.62, info.height / 2) };
}

// ---------------------------------------------------------------- maths

test("the cut: the site is in the middle to within a map pixel, the tiles cover it and nothing more", () => {
  for (const [lat, lng] of [[LAT, LNG], [-33.21, 18.77], [51.03, -0.0001]]) for (const z of [16, 17, 19, 20]) {
    const p = photoPlan(lat, lng, 160, z), o = mercator(lat, lng, z);
    const left = p.tiles[0].x * 256 - p.tiles[0].dx, top = p.tiles[0].y * 256 - p.tiles[0].dy;
    assert.ok(Math.abs(o.x - left - p.n / 2) <= 0.5 && Math.abs(o.y - top - p.n / 2) <= 0.5);
    assert.ok(Math.abs(p.across - 160) <= metersPerPixel(lat, z));
    assert.equal(p.tiles.length, p.cols * p.rows);
    const last = p.tiles[p.tiles.length - 1];
    assert.ok(p.tiles[0].dx <= 0 && p.tiles[0].dx > -256 && p.tiles[0].dy <= 0 && p.tiles[0].dy > -256);
    assert.ok(last.dx + 256 >= p.n && last.dx < p.n && last.dy + 256 >= p.n && last.dy < p.n);
  }
  assert.ok(photoPlan(LAT, LNG, 160, 20).tiles.length <= 49);
});

test("only a real point gets a photo; a big plant gets a wider one", () => {
  assert.ok(validPoint(LAT, LNG));
  for (const [a, b] of [[0, 0], [NaN, 88], [91, 10], [22, 200], ["22", 88], [null, null]]) assert.equal(validPoint(a, b), false);
  assert.deepEqual([null, { min: [0, 0, 0], max: [12, 9, 14] }, { min: [0, 0, 0], max: [90, 9, 14] }, { min: [0, 0, -100], max: [9, 9, 100] }].map(photoAcross), [160, 160, 320, 640]);
});

test("north in the photo is where the compass and the sun path have it, at any turn of the model", () => {
  for (const off of [0, 30, 90, 215, -45]) {
    const at = (v: readonly number[], m = 40) => photoUv(5 + v[0] * m, -7 + v[2] * m, { x: 5, z: -7 }, 160, off);
    const near = (a: number[], b: number[]) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-9, `${off}: ${a} ≠ ${b}`));
    near(at(bearingVector(0, off)), [0.5, 0.75]); // north: up
    near(at(bearingVector(90, off)), [0.75, 0.5]); // east: right
    near(at(sunDirection(0, 180, off)), [0.5, 0.25]); // the noon sun stands in the south
  }
  // a model whose own north points east (90°): the model's −z side shows what is east of the site
  assert.ok(photoUv(0, -40, { x: 0, z: 0 }, 160, 90)[0] > 0.7);
});

test("on the stage: under the middle of an uploaded model, on the origin of a studio one, none on its own terrain", async () => {
  (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas ??= class { width = 256; height = 256; getContext() { return new Proxy({}, { get: () => () => {}, set: () => true }); } };
  const { DesignStage } = await import("@/lib/scene/stage");
  const { layPhoto } = await import("@/lib/scene/sitePhoto");
  const make = (terrain: boolean) => {
    const m = new THREE.Group(), b = new THREE.Mesh(new THREE.BoxGeometry(10, 6, 8), new THREE.MeshStandardMaterial());
    b.position.set(500, 3, -300); // an uploaded model's origin is anywhere
    m.add(b);
    if (terrain) { const t = new THREE.Mesh(new THREE.BoxGeometry(200, 0.1, 200), new THREE.MeshStandardMaterial()); t.position.set(500, 0, -300); m.add(t); }
    return new DesignStage(m, { lat: LAT, lng: LNG, northOffsetDeg: 30 });
  };
  const uvAt = (st: InstanceType<typeof DesignStage>, x: number, z: number) => {
    st.group.updateMatrixWorld(true);
    const hits = new THREE.Raycaster(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0)).intersectObject(st.group, true).filter((h) => h.object.name.startsWith("__ground"));
    assert.equal(hits.length, 1); // one ground, never two over each other
    return { uv: hits[0].uv!, name: hits[0].object.name };
  };
  const stage = make(false), tex = new THREE.Texture(), ground = stage.group.getObjectByName("__ground") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  const before = { box: stage.bbox.clone(), count: stage.group.children.length, colour: ground.material.color.getHex() };
  const off = layPhoto(stage, tex, 160, false)!;
  assert.equal(ground.material.map, tex);
  const c = uvAt(stage, 500 + 20, -300);
  assert.equal(c.name, "__ground"); // measuring and pins still find the ground itself
  const mid = photoUv(520, -300, { x: 500, z: -300 }, 160, 30);
  assert.ok(Math.abs(c.uv.x - mid[0]) < 1e-5 && Math.abs(c.uv.y - mid[1]) < 1e-5);
  // the way the compass rose on the ground points is up in the photo
  const compass = stage.group.getObjectByName("__compass")!;
  const north = new THREE.Vector3(0, 1, 0).applyQuaternion(compass.quaternion);
  const far = uvAt(stage, 500 + north.x * 60, -300 + north.z * 60);
  assert.equal(far.name, "__ground_more"); // past the small house's own ground
  assert.ok(Math.abs(far.uv.x - 0.5) < 1e-4 && Math.abs(far.uv.y - 0.875) < 1e-4, `${far.uv.x} ${far.uv.y}`);
  assert.ok(stage.bbox.equals(before.box));
  off();
  assert.deepEqual([ground.material.map, ground.material.color.getHex(), stage.group.children.length], [null, before.colour, before.count]);
  const studio = layPhoto(stage, tex, 160, true)!;
  assert.ok(Math.abs(uvAt(stage, 520, -300).uv.x - photoUv(520, -300, { x: 0, z: 0 }, 160, 30)[0]) < 1e-4);
  studio();
  assert.equal(layPhoto(make(true), tex, 160, false), null);
  // the wide flat roof of a factory is no terrain: there is ground under it, and the photo on that
  const hall = new THREE.Group();
  const part = (w: number, h: number, d: number, x: number, y: number) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial()); o.position.set(x, y, 0); hall.add(o); };
  part(80, 0.4, 50, 0, 9.2); part(0.5, 9, 48, -39, 4.5); part(0.5, 9, 48, 39, 4.5); part(80, 5, 0.3, 0, 2.5);
  const big = new DesignStage(hall, { lat: LAT, lng: LNG, northOffsetDeg: 0 });
  assert.deepEqual([big.ownGround, big.groundY], [true, 0]);
  assert.ok(layPhoto(big, tex, 320, false));
});

// ---------------------------------------------------------------- making it

test("an uploaded design: the page does not wait, the photo is made once and has the site in its middle", { skip }, async () => {
  const { p, v } = await project();
  const first = await lib.siteGround(p, v);
  assert.equal(first!.photo, null);
  assert.equal(first!.tiles, null); // uploads: plain ground until then
  assert.match(first!.poll!, /^\/api\/site-photo\/[0-9a-f]{32}\?exp=\d+&sig=/);
  // more visitors at the same moment, and a new version processed: still one
  await Promise.all([open(p, v), open(p, v), lib.prepareSitePhoto(v.id)]);
  assert.equal(tilesAsked(), photoPlan(LAT, LNG, 160, 19).tiles.length);
  const g = await open(p, v);
  assert.equal(g!.poll, null);
  assert.ok(Math.abs(g!.photo!.across - 160) < 0.3);
  assert.equal(g!.photo!.attribution, "Imagery © Esri, Maxar, Earthstar Geographics");
  const row = (await db.sitePhoto.findMany({ where: { projectId: p.id } }))[0];
  assert.deepEqual([row.lat, row.lng, row.zoom, row.release, row.attempts], [LAT, LNG, 19, null, 1]);
  const { storage } = await import("@/lib/storage");
  const shot = await storage().get(row.storageKey!), m = await middle(shot);
  assert.deepEqual([m.size, m.height], [1024, 1024]);
  assert.ok(m.centre[0] > 200 && m.centre[1] < 60, `the red spot of the site: ${m.centre}`);
  assert.ok(m.side[0] < 160 && m.side[1] > 60, `not elsewhere: ${m.side}`);
  assert.ok(map.asked.every((u) => u.startsWith("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/")));
  // a file lost from the storage is made again
  await storage().delete(row.storageKey!);
  assert.equal((await open(p, v))!.photo, null);
  assert.ok((await open(p, v))!.photo);
});

test("two server processes: the one that comes second leaves it to the first", { skip }, async () => {
  const { p, v } = await project();
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  map.fail = async () => { await gate; return null; };
  await lib.siteGround(p, v);
  const g = globalThis as unknown as { __evgSitePhotos?: Map<string, Promise<void>> };
  while (!map.asked.length) await new Promise((r) => setTimeout(r, 5));
  const running = g.__evgSitePhotos;
  g.__evgSitePhotos = undefined; // the other process knows nothing of it
  const other = await open(p, v);
  assert.equal(map.asked.length, 1);
  assert.ok(other!.poll); // but its visitor is told to wait for the photo
  go();
  await Promise.all(running!.values());
  g.__evgSitePhotos = undefined;
  assert.ok((await open(p, v))!.photo);
});

test("a tile that fails: nothing is saved, and not every visit tries again", { skip }, async () => {
  const { p, v } = await project();
  let bad = 0;
  map.fail = (u) => (/\/tile\/19\//.test(u) && ++bad >= 5 ? new Response("busy", { status: 503 }) : null);
  await quiet(() => open(p, v));
  const row = (await db.sitePhoto.findMany({ where: { projectId: p.id } }))[0];
  assert.equal(row.storageKey, null);
  assert.match(row.lastError!, /503/);
  assert.deepEqual(folder(p.id), []);
  const asked = map.asked.length, again = await open(p, v);
  assert.equal(map.asked.length, asked);
  assert.deepEqual([again!.photo, again!.poll], [null, null]); // the viewer does not keep asking either
  assert.deepEqual(await lib.sitePhotoNow(row.id), { photo: null, again: false });
  // cut off half way, or something that is no picture: the same; the wait grows
  for (const f of [() => new Response("<html>sign in</html>"), () => { throw new TypeError("network"); }, async () => new Response(new Uint8Array((await tile(19, 1, 1)).subarray(0, 9000)))]) {
    await db.sitePhoto.update({ where: { id: row.id }, data: { nextTryAt: new Date() } });
    map.fail = (u) => (/\/tile\/19\//.test(u) ? f() : null);
    await quiet(() => open(p, v));
  }
  const late = (await db.sitePhoto.findUnique({ where: { id: row.id } }))!;
  assert.deepEqual([late.storageKey, late.attempts, folder(p.id).length], [null, 4, 0]);
  assert.ok(late.nextTryAt.getTime() > Date.now() + 11 * 3600_000);
  // the map is back and the wait is over
  map.fail = () => null;
  await db.sitePhoto.update({ where: { id: row.id }, data: { nextTryAt: new Date() } });
  await open(p, v);
  assert.ok((await open(p, v))!.photo);
});

test("never the map's grey stand-in: the deepest level with real imagery all over is used", { skip }, async () => {
  // another provider: no list of tiles, the same grey picture wherever it has nothing
  process.env.MAP_TILE_URL = "https://tiles.example/{z}/{x}/{y}.jpg";
  process.env.MAP_ATTRIBUTION = "© Example Maps";
  try {
    const { p, v } = await project();
    const grey = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#cccccc" } }).jpeg().toBuffer();
    map.fail = async (u) => {
      const [, z, x, y] = /example\/(\d+)\/(\d+)\/(\d+)\.jpg$/.exec(u)!.map(Number);
      return new Response(new Uint8Array(z > 17 ? grey : await tile(z, x, y)));
    };
    await open(p, v);
    const g = await open(p, v);
    assert.equal(g!.photo!.attribution, "© Example Maps");
    assert.equal((await db.sitePhoto.findFirst({ where: { projectId: p.id } }))!.zoom, 17);
  } finally { delete process.env.MAP_TILE_URL; delete process.env.MAP_ATTRIBUTION; }
});

test("another place or another imagery release: a new photo; a studio design keeps to where it was drawn", { skip }, async () => {
  const { p, v } = await project();
  await open(p, v);
  const one = (await open(p, v))!.photo!.url;
  const moved = { ...p, latitude: LAT + 0.001 };
  assert.equal((await open(moved, v))!.photo, null); // never the old place's photo
  assert.notEqual((await open(moved, v))!.photo!.url, one);
  assert.equal((await open(p, v))!.photo!.url.split("?")[0], one.split("?")[0]);

  const drawn = { designJson: { site: { lat: LAT, lng: LNG, imagery: 32246 } } };
  const g = await open(moved, drawn);
  assert.equal(g!.atOrigin, true);
  assert.deepEqual([g!.tiles!.lat, g!.tiles!.lng], [LAT, LNG]); // its map tiles until the photo is there
  assert.match(g!.tiles!.tileUrl, /^https:\/\/wayback\.maptiles\.arcgis\.com\/.+\/32246\/\{z\}\/\{y\}\/\{x\}$/);
  assert.ok((await open(moved, drawn))!.photo);
  const row = await db.sitePhoto.findFirst({ where: { projectId: p.id, release: 32246 } });
  assert.deepEqual([row!.lat, row!.release], [LAT, 32246]);
  // only whole release numbers become an address
  map.asked = [];
  await open(p, { designJson: { site: { lat: LAT, lng: LNG, imagery: "https://evil.example/{z}" } } });
  assert.ok(map.asked.every((u) => !u.includes("evil")));
  assert.equal(await lib.siteGround({ ...p, latitude: 0, longitude: 0 }, v), null); // no point: plain ground

  // many moves do not fill the disk
  for (let i = 2; i < 6; i++) await open({ ...p, latitude: LAT + i * 0.001 }, v);
  assert.equal(await db.sitePhoto.count({ where: { projectId: p.id } }), 4);
  assert.equal(folder(p.id).length, 4);
});

test("a host without the image library: the tiles are kept as they are for the browser", { skip }, async () => {
  const load = lib.imageLibrary.load;
  lib.imageLibrary.load = async () => null;
  try {
    const { p, v } = await project();
    await open(p, v);
    assert.match((await open(p, v))!.photo!.url, /\.json\?/);
    const { storage } = await import("@/lib/storage");
    const pack = JSON.parse((await storage().get((await db.sitePhoto.findFirst({ where: { projectId: p.id } }))!.storageKey!)).toString()) as TilePack;
    const plan = photoPlan(LAT, LNG, 160, 19);
    assert.deepEqual([pack.n, pack.tiles.map((t) => [t.dx, t.dy])], [plan.n, plan.tiles.map((t) => [t.dx, t.dy])]);
    // the site's red spot is where the middle of the photo falls
    const t = pack.tiles.find((x) => x.dx <= plan.n / 2 && x.dx + 256 > plan.n / 2 && x.dy <= plan.n / 2 && x.dy + 256 > plan.n / 2)!;
    const { data: px, info } = await sharp(Buffer.from(t.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    const at = (Math.floor(plan.n / 2 - t.dy) * info.width + Math.floor(plan.n / 2 - t.dx)) * info.channels;
    assert.ok(px[at] > 200 && px[at + 1] < 60);
  } finally { lib.imageLibrary.load = load; }
});

// ---------------------------------------------------------------- who gets it

test("the waiting viewer's question needs the page's signed address", { skip }, async () => {
  const { p, v } = await project(), b = await project();
  const poll = (await open(p, v))!.poll!, other = (await open(b.p, b.v))!.poll!;
  const ask = (u: string) => { const url = new URL(u, "https://portal.example"); return route.GET(new Request(url), { params: Promise.resolve({ id: url.pathname.split("/").pop()! }) }); };
  const r = await ask(poll);
  assert.equal(r.status, 200);
  assert.match(((await r.json()) as { photo: { url: string } }).photo.url, new RegExp(`^/api/files/projects/${p.id}/site/.+sig=`));
  const q = new URL(poll, "https://x").search, id = new URL(other, "https://x").pathname;
  for (const bad of [poll.split("?")[0], id + q, poll.replace(/exp=\d+/, "exp=9999999999"), "/api/site-photo/..%2f..%2fetc" + q]) assert.equal((await ask(bad)).status, 403);
});

test("a customer gets it on their own link only after the code; making it changes no project, version or approval", { skip }, async () => {
  const { p, v } = await project();
  await db.designVersion.update({ where: { id: v.id }, data: { modelKey: "projects/x/model.glb", lockedAt: new Date() } });
  const { recordHash, verifyRecord } = await import("@/lib/approval");
  const otp = await db.otpChallenge.create({ data: { projectId: p.id, mobile: p.customerMobile, purpose: "APPROVAL", codeHash: "x", expiresAt: new Date() } as never });
  const rec = { projectId: p.id, versionId: v.id, versionNumber: 1, customerName: "Test Customer", customerMobile: "+919800000001", consentText: "ok", videoSha256: "0".repeat(64), videoBytes: 1, videoMime: "video/webm", otpChallengeId: otp.id, ip: null, userAgent: null, approvedAt: new Date("2026-01-02T03:04:05Z") };
  await db.approval.create({ data: { ...rec, videoKey: "v", recordHash: recordHash(rec as never) } as never });
  const all = async () => JSON.stringify([await db.project.findUnique({ where: { id: p.id } }), await db.designVersion.findUnique({ where: { id: v.id } }), await db.approval.findFirst({ where: { projectId: p.id } })]);
  const was = await all();
  (globalThis as { React?: unknown }).React ??= await import("react"); // tsx makes React.createElement calls
  const Page = (await import("@/app/p/[token]/page")).default;
  const show = async () => JSON.stringify(await Page({ params: Promise.resolve({ token: p.shareToken }) }), (k, x) => (k === "_owner" || k === "_store" ? undefined : x));
  assert.doesNotMatch(await show(), /site-photo|\/site\//);
  assert.equal(await db.sitePhoto.count({ where: { projectId: p.id } }), 0);
  await (await import("@/lib/auth/session")).startCustomerSession(p.id, p.customerMobile);
  assert.ok(jar.size);
  assert.match(await show(), /"poll":"\/api\/site-photo\//);
  await open(p, v);
  assert.match(await show(), new RegExp(`/api/files/projects/${p.id}/site/`));
  assert.equal(await all(), was);
  assert.ok(verifyRecord((await db.approval.findFirst({ where: { projectId: p.id } }))!));
});
