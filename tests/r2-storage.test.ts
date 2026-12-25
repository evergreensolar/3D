// Files on Cloudflare R2 (lib/storage/managed.ts, job.ts, connect.ts) against a small S3 service of our own, with a
// database and folders of their own: the other tests, which run at the same time, never see another storage stage.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { stubNextServer } from "./helpers/next-stubs";
import { fakeS3 } from "./helpers/fake-s3";

const jar = stubNextServer();
const BASE = process.env.DATABASE_URL;
const NAME = `evg_r2_${randomBytes(5).toString("hex")}`;
const data = mkdtempSync(path.join(tmpdir(), "evg-r2-"));
const dir = path.join(data, "storage");
process.env.EVG_DATA_DIR = data;
process.env.STORAGE_LOCAL_DIR = dir;
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-1234";
process.env.R2_ALLOW_ANY_ENDPOINT = "true";
process.env.R2_COPY_MBPS = "500";
delete process.env.STORAGE_DRIVER;
const HOST = ["R2_ACCOUNT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
for (const n of HOST) delete process.env[n];

const BUCKET = "test-files", KEY = "testaccesskey0001", SECRET = "invented-secret-value-for-tests-9z8y";
const skip = BASE ? false : "needs DATABASE_URL";
let s3: Awaited<ReturnType<typeof fakeS3>>;
let root: PrismaClient;
let m: {
  db: PrismaClient; storage: typeof import("@/lib/storage")["storage"]; state: typeof import("@/lib/storage/state"); job: typeof import("@/lib/storage/job"); connect: typeof import("@/lib/storage/connect");
};
let ahead = 0; // the clock of the job, in ms ahead of now
const HOUR = 3600_000;

before(async () => {
  if (skip) return;
  root = new PrismaClient({ datasourceUrl: BASE });
  await root.$executeRawUnsafe(`CREATE DATABASE ${NAME} CHARACTER SET utf8mb4`);
  const u = new URL(BASE!);
  u.pathname = `/${NAME}`;
  process.env.DATABASE_URL = u.toString();
  const { getDb } = await import("@/lib/db");
  const { runMigrations } = await import("@/lib/setup/migrate");
  await runMigrations(getDb());
  m = { db: getDb(), storage: (await import("@/lib/storage")).storage, state: await import("@/lib/storage/state"), job: await import("@/lib/storage/job"), connect: await import("@/lib/storage/connect") };
  m.state.clock.now = () => Date.now() + ahead;
  s3 = await fakeS3(BUCKET, KEY);
});
after(async () => {
  if (skip) return;
  forgetProcess();
  await new Promise((r) => setTimeout(r, 300));
  await s3.close();
  await m.db.$disconnect();
  await root.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${NAME}`);
  await root.$disconnect();
  rmSync(data, { recursive: true, force: true });
});

type G = { __evgFiles?: unknown; __evgFileJob?: { timer?: unknown; soon?: ReturnType<typeof setTimeout>; running?: Promise<void> | null } };
/** What a restart of the server does: everything kept in memory is gone. The timer is held, so a test runs the rounds. */
function forgetProcess(byItself = false) {
  const g = globalThis as G;
  if (g.__evgFileJob?.timer) clearInterval(g.__evgFileJob.timer as never);
  clearTimeout(g.__evgFileJob?.soon);
  g.__evgFiles = undefined;
  g.__evgFileJob = undefined;
  if (byItself || !m) return;
  m.job.jobRest(); // makes the job's memory
  g.__evgFileJob!.timer = setInterval(() => {}, 1e9).unref();
}
beforeEach(async () => {
  if (skip) return;
  await (globalThis as G).__evgFileJob?.running;
  forgetProcess();
  ahead = 0;
  s3.before = null; s3.objects.clear(); s3.log.length = 0;
  for (const n of HOST) delete process.env[n];
  await m.db.storageObject.deleteMany(); await m.db.storageState.deleteMany(); await m.db.storageLog.deleteMany(); await m.db.appSetting.deleteMany();
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  rmSync(path.join(data, "file-storage.json"), { force: true });
});

const stage = async () => (await m.state.fileState(true)).stage;
const fields = (o = {}) => ({ account: s3.url, bucket: BUCKET, accessKeyId: KEY, secretAccessKey: SECRET, ...o });
/** The button "Connect", with what the browser saw. */
async function connect(o = {}, read = true) {
  const r = await m.connect.connect(fields(o), "Test Admin");
  if (!r.ok || !r.test) return r;
  if (read) assert.equal(await (await fetch(r.test.link)).text(), r.test.text);
  return m.connect.finishConnect(r.test.id, { read, error: read ? undefined : "Failed to fetch" }, "Test Admin", "https://portal.example");
}
const put = (key: string, body: string | Buffer, contentType = "text/plain") => m.storage().put(key, Buffer.from(body as string), { contentType });
const text = async (key: string) => (await m.storage().get(key)).toString();
const onDisk = (key: string) => existsSync(path.join(dir, key));
const row = (key: string) => m.db.storageObject.findUnique({ where: { id: m.state.idOf(key) } });
const FILES: Record<string, string> = { "projects/p1/v1/model.glb": "model one", "projects/p1/v1/model.glb.gz": "zipped", "projects/p1/v1/report.pdf": "report", "surveys/s1/photo one.jpg": "photo", "library/বাংলা.glb": "library" };
async function seed() { for (const [k, v] of Object.entries(FILES)) await put(k, v, k.endsWith(".pdf") ? "application/pdf" : "model/gltf-binary"); }
/** Connected, copied, and reading from R2. */
async function onR2() {
  await seed();
  await connect();
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
}
/** …and a day later the server's copies are gone. */
async function cleaned() {
  await onR2();
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  for (const k of Object.keys(FILES)) assert.equal(onDisk(k), false, `${k} removed`);
}
async function until(what: string, ok: () => Promise<boolean>, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await ok()) return;
  assert.fail(`never happened: ${what}`);
}

// ------------------------------------------------------------------ nothing connected

test("without R2 nothing changes: files on the disk, the portal's links, no rows, no requests", { skip }, async () => {
  await seed();
  await m.job.runFileJob();
  assert.equal(await text("projects/p1/v1/model.glb"), "model one");
  assert.match(await m.storage().getUrl("projects/p1/v1/model.glb"), /^\/api\/files\/projects\/p1\/v1\/model\.glb\?exp=\d+&sig=[^#]+$/);
  await m.storage().delete("projects/p1/v1/report.pdf");
  assert.equal(await m.storage().exists("projects/p1/v1/report.pdf"), false);
  assert.equal(await m.db.storageObject.count(), 0);
  assert.equal(await m.db.storageState.count(), 0);
  assert.equal(s3.log.length, 0);
  assert.equal(existsSync(path.join(data, "file-storage.json")), false);
});

// ------------------------------------------------------------------ connecting

test("one press: the test passes, the copy starts and the portal changes over by itself", { skip }, async () => {
  forgetProcess(true); // with the real timer
  await seed();
  writeFileSync(path.join(dir, "projects/p1/v1/model.glb.123.456.part"), "left over");
  const r = await connect();
  assert.ok(r.ok && r.passed);
  assert.deepEqual(r.steps.map((s) => [s.id, s.ok]), [["put", true], ["get", true], ["link", true], ["browser", true], ["delete", true]]);
  await until("reading from R2", async () => (await stage()) === "R2");
  assert.deepEqual([...s3.objects.keys()].sort(), Object.keys(FILES).sort());
  assert.equal(s3.objects.get("projects/p1/v1/report.pdf")!.type, "application/pdf");
  assert.ok((await m.state.fileState(true)).data.notices!.some((n) => /Cloudflare R2/.test(n.text)));
  for (const [k, v] of Object.entries(FILES)) { assert.equal(await text(k), v); assert.ok(onDisk(k)); }
  // a file saved now follows by itself within seconds
  await put("projects/p2/new.glb", "new one");
  await until("the new file on R2", async () => s3.objects.get("projects/p2/new.glb")?.body.toString() === "new one");
});

test("a failed test starts nothing and says what to tell the bucket's owner", { skip }, async () => {
  await seed();
  const bad = await connect({ accessKeyId: "wrongkey" });
  assert.ok(bad.ok && !bad.passed);
  assert.match(bad.steps[0].detail!, /Access Key ID/);
  assert.match(bad.steps[0].tell!, /Object Read & Write/);
  const nob = await connect({ bucket: "other-files" });
  assert.ok(nob.ok && !nob.passed);
  assert.match(nob.steps[0].detail!, /bucket does not exist/);
  const cors = await connect({}, false);
  assert.ok(cors.ok && !cors.passed);
  const b = cors.steps.find((s) => s.id === "browser")!;
  assert.match(b.tell!, /"AllowedMethods": \[\s*"GET",\s*"HEAD"\s*\]/);
  assert.match(b.tell!, /https:\/\/portal\.example/);
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL");
  assert.equal(s3.objects.size, 0, "the test file is gone too");
  assert.equal(await m.db.storageObject.count(), 0);
  // an address that is not Cloudflare's is refused before any key is sent
  delete process.env.R2_ALLOW_ANY_ENDPOINT;
  try { const r = await m.connect.connect(fields(), "x"); assert.ok(!r.ok); } finally { process.env.R2_ALLOW_ANY_ENDPOINT = "true"; }
});

test("the secret is kept encrypted, never comes back and is not logged", { skip }, async (t) => {
  const said: string[] = [];
  for (const k of ["log", "error", "warn"] as const) t.mock.method(console, k, (...a: unknown[]) => { said.push(a.map(String).join(" ")); });
  await onR2();
  s3.before = () => 403;
  await m.job.runFileJob();
  const { GET, POST } = await import("@/app/api/team/file-storage/route");
  const { startTeamSession } = await import("@/lib/auth/session");
  const user = (role: "ADMIN" | "DESIGNER" | "SALES") => m.db.user.create({ data: { name: `T ${role}`, email: `${role}-${randomBytes(3).toString("hex")}@example.com`, role, passwordHash: "x" } });
  const url = "https://portal.example/api/team/file-storage";
  const ask = (body: unknown, origin = "https://portal.example") => POST(new Request(url, { method: "POST", headers: { origin, host: "portal.example", "content-type": "application/json" }, body: JSON.stringify(body) }));
  jar.clear();
  assert.equal((await GET(new Request(url))).status, 403);
  assert.equal((await ask({ action: "pause" })).status, 403);
  for (const role of ["DESIGNER", "SALES"] as const) {
    await startTeamSession(await user(role));
    assert.equal((await GET(new Request(url))).status, 403, role);
    assert.equal((await ask({ action: "back" })).status, 403, role);
  }
  await startTeamSession(await user("ADMIN"));
  assert.equal((await ask({ action: "pause" }, "https://evil.example")).status, 403);
  assert.equal((await ask({ action: "pause", extra: 1 })).status, 400);
  const r = await GET(new Request(url));
  assert.equal(r.status, 200);
  const view = await r.text();
  assert.ok(!view.includes(SECRET) && !view.includes(KEY));
  assert.equal(JSON.parse(view).conn.secretLast4, SECRET.slice(-4));
  const refused = await (await ask({ action: "connect", ...fields({ accessKeyId: "wrongkey" }) })).text();
  assert.ok(!refused.includes(SECRET));
  assert.ok(!JSON.stringify(await m.db.appSetting.findMany()).includes(SECRET));
  assert.ok(!said.join("\n").includes(SECRET) && !/X-Amz-Signature/.test(said.join("\n")));
  assert.equal((await m.connect.filesView(null)).stage, "R2", "keys that do not work never replace the ones in use");
  s3.before = null;
  assert.equal((await ask({ action: "pause" })).status, 200);
  assert.equal((await m.state.fileState(true)).data.paused, true);
});

test("the four values on the host start everything at server start; after Back it stays off until Connect", { skip }, async () => {
  await seed();
  [s3.url, BUCKET, KEY, SECRET].forEach((v, i) => { process.env[HOST[i]] = v; });
  s3.before = () => 500;
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL", "a failed test starts nothing");
  s3.before = null;
  ahead += 20 * 60_000; // it tries again by itself
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.ok((await m.connect.fileAction("back", "Test Admin")).ok);
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL");
  forgetProcess();
  ahead += 2 * HOUR;
  await m.job.runFileJob();
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL", "not switched on again by itself");
  await connect();
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
});

// ------------------------------------------------------------------ copying

test("a restart in the middle of the copy: goes on, and copies nothing twice", { skip }, async () => {
  await seed();
  await connect();
  let n = 0;
  s3.before = (method) => { if (method === "PUT" && ++n > 2) return "drop"; };
  await m.job.runFileJob();
  assert.equal(await stage(), "COPYING");
  const have = s3.objects.size;
  assert.ok(have >= 1 && have < 5);
  forgetProcess();
  s3.before = null;
  const puts = s3.count("PUT");
  ahead += 5 * 60_000;
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.equal(s3.count("PUT") - puts, 5 - have + 1, "the rest, and the last look's test file");
});

test("a file that keeps failing holds the change back, shows why, and is tried again by itself", { skip }, async () => {
  await seed();
  await connect();
  s3.before = (method, key) => (method === "PUT" && key.endsWith("report.pdf") ? 500 : null);
  await m.job.runFileJob();
  assert.equal(await stage(), "COPYING");
  const v = await m.connect.filesView(null);
  assert.equal(v.copied.files, 4);
  assert.deepEqual(v.failed.map((f) => f.key), ["projects/p1/v1/report.pdf"]);
  assert.match(v.failed[0].why, /HTTP 500/);
  assert.match(await m.storage().getUrl("projects/p1/v1/model.glb"), /^\/api\/files\//, "still from the server");
  for (let i = 0; i < 6; i++) { ahead += HOUR; await m.job.runFileJob(); }
  assert.ok((await m.state.fileState(true)).data.notices!.some((x) => /needs a look/.test(x.text)), "the admins are told when it is stuck");
  s3.before = null;
  ahead += 2 * HOUR;
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.equal((await m.connect.filesView(null)).problem, null);
});

test("a damaged upload is not counted as copied", { skip }, async () => {
  await seed();
  await connect();
  const set = s3.objects.set.bind(s3.objects);
  s3.objects.set = (k, o) => set(k, k.endsWith("report.pdf") ? { ...o, body: Buffer.from("rep0rt") } : o); // same size, other bytes
  try { await m.job.runFileJob(); } finally { s3.objects.set = set; }
  assert.equal(await stage(), "COPYING");
  assert.match((await row("projects/p1/v1/report.pdf"))!.lastError!, /checksum/);
  ahead += HOUR;
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.equal(s3.objects.get("projects/p1/v1/report.pdf")!.body.toString(), "report");
});

test("replaced and deleted while being copied: the newest version wins, a deleted file does not come back", { skip }, async () => {
  await seed();
  await connect();
  let once = false;
  s3.before = async (method, key) => {
    if (method !== "PUT" || once || !key.startsWith("projects/")) return;
    once = true;
    await put("projects/p1/v1/model.glb", "model TWO");
    await put("projects/p1/v1/model.glb.gz", "zipped TWO");
    await m.storage().delete("projects/p1/v1/report.pdf");
  };
  await m.job.runFileJob();
  s3.before = null;
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.equal(await text("projects/p1/v1/model.glb"), "model TWO");
  assert.equal(s3.objects.get("projects/p1/v1/model.glb")!.body.toString(), "model TWO");
  assert.equal(s3.objects.get("projects/p1/v1/model.glb.gz")!.body.toString(), "zipped TWO");
  assert.equal(s3.objects.has("projects/p1/v1/report.pdf"), false);
  assert.equal(await m.storage().exists("projects/p1/v1/report.pdf"), false);
  await assert.rejects(m.storage().get("projects/p1/v1/report.pdf"), { code: "ENOENT" });
});

// ------------------------------------------------------------------ on R2

test("links go straight to R2, stay the same for a while, and carry the way back to the portal", { skip }, async () => {
  await onR2();
  const key = "projects/p1/v1/model.glb";
  const a = await m.storage().getUrl(key), b = await m.storage().getUrl(key);
  assert.equal(a.split("#")[0], b.split("#")[0]);
  assert.ok(a.startsWith(`${s3.url}/${BUCKET}/${key}?`));
  const { directLink, fileOf } = await import("@/lib/net/fetchFile");
  const d = directLink(a)!;
  assert.deepEqual([d.size, d.sha256, fileOf(a)], [9, createHash("sha256").update("model one").digest("hex"), `/api/files/${key}`]);
  assert.equal(await (await fetch(d.url)).text(), "model one");
  const named = await m.storage().getUrl("projects/p1/v1/report.pdf", { downloadName: "রিপোর্ট \"1\".pdf" });
  const cd = (await fetch(named)).headers.get("content-disposition")!;
  assert.match(cd, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''%E0/);
  assert.match(await m.storage().getUrl(key, { viaPortal: true }), /^\/api\/files\//);
  // no HEAD per page: what is on R2 is known from the database
  assert.equal(s3.count("HEAD", key), 2);
});

test("replaced on R2: the new version at once from the server, then from R2; the old one is never served", { skip }, async () => {
  await cleaned();
  const key = "projects/p1/v1/model.glb";
  s3.before = (method) => (method === "PUT" ? 503 : null); // R2 refuses new files
  await put(key, "model TWO");
  assert.equal(await text(key), "model TWO");
  assert.match(await m.storage().getUrl(key), /^\/api\/files\//);
  await m.job.runFileJob();
  assert.equal(await text(key), "model TWO");
  s3.before = null;
  ahead += HOUR;
  await m.job.runFileJob();
  assert.equal(s3.objects.get(key)!.body.toString(), "model TWO");
  assert.match(await m.storage().getUrl(key), /^http:/);
  ahead += 26 * HOUR; // copied, checked and removed like the others
  await m.job.runFileJob();
  await m.job.runFileJob();
  assert.equal(onDisk(key), false);
  assert.equal(await text(key), "model TWO");
  await m.storage().delete(key);
  assert.equal(await m.storage().exists(key), false);
  await m.job.runFileJob();
  assert.equal(s3.objects.has(key), false);
  assert.equal(await row(key), null);
});

test("R2 stops working after the change: the server's copies are used, uploads go on", { skip }, async () => {
  await onR2();
  s3.before = () => "drop";
  for (const [k, v] of Object.entries(FILES)) assert.equal(await text(k), v);
  await put("surveys/s1/new.jpg", "during");
  assert.equal(await text("surveys/s1/new.jpg"), "during");
  assert.match(await m.storage().getUrl("projects/p1/v1/model.glb"), /^\/api\/files\//, "no links to a storage that does not answer");
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  for (const k of Object.keys(FILES)) assert.ok(onDisk(k), "nothing removed while R2 fails");
  assert.equal(await stage(), "R2");
  // the day of quiet starts again
  s3.before = null;
  ahead += HOUR;
  await m.job.runFileJob();
  assert.ok(onDisk("projects/p1/v1/model.glb"));
  assert.equal(s3.objects.get("surveys/s1/new.jpg")!.body.toString(), "during");
  ahead += 25 * HOUR;
  await m.job.runFileJob();
  assert.equal(onDisk("projects/p1/v1/model.glb"), false);
});

test("files only on R2: the portal's route serves them (parts too); an outage is a clear 503, never a deletion", { skip }, async () => {
  await cleaned();
  const { GET } = await import("@/app/api/files/[...key]/route");
  const { signedQuery } = await import("@/lib/storage/sign");
  const key = "projects/p1/v1/report.pdf";
  const get = (headers: Record<string, string> = {}, k = key) => GET(new Request(`https://portal.example/api/files/${k}?${signedQuery(k, 600)}`, { headers }), { params: Promise.resolve({ key: k.split("/") }) });
  const all = await get();
  assert.equal(all.headers.get("content-type"), "application/pdf");
  assert.equal(await all.text(), "report");
  const part = await get({ range: "bytes=2-3" });
  assert.deepEqual([part.status, part.headers.get("content-range"), await part.text()], [206, "bytes 2-3/6", "po"]);
  assert.equal((await get({ "if-none-match": all.headers.get("etag")! })).status, 304);
  assert.equal((await get({}, "projects/p1/v1/none.pdf")).status, 404);
  for (const [k, v] of Object.entries(FILES)) assert.equal(await text(k), v);

  s3.before = () => "drop";
  const out = await get();
  assert.equal(out.status, 503);
  assert.match((await out.json()).error, /not answering/);
  const { nullIfMissing } = await import("@/lib/storage/errors");
  await assert.rejects(m.storage().get(key).catch(nullIfMissing), /not answering/);
  assert.equal(await m.storage().exists(key), true);
  await m.job.runFileJob();
  s3.before = null;
  assert.equal(s3.objects.size, 5);
  ahead += HOUR;
  await m.job.runFileJob();
  assert.equal(await text(key), "report");
});

test("a file that is not what was checked is never given to the server's own readers", { skip }, async () => {
  await onR2();
  const key = "projects/p1/v1/report.pdf";
  s3.objects.set(key, { ...s3.objects.get(key)!, body: Buffer.from("rep0rt") });
  assert.equal(await text(key), "report", "the server's copy");
  await m.job.runFileJob();
  assert.equal(s3.objects.get(key)!.body.toString(), "report", "and it is sent again");
});

test("an R2 that never answers does not hang a page when the server has the file", { skip }, async () => {
  await onR2();
  s3.before = () => "hang";
  const t = Date.now();
  assert.equal(await text("projects/p1/v1/report.pdf"), "report");
  assert.ok(Date.now() - t < 8_000, `${Date.now() - t} ms`);
});

// ------------------------------------------------------------------ the clean-up

test("the server's copies are removed after a day, one by one, each compared again and noted", { skip }, async () => {
  await onR2();
  ahead = 23 * HOUR;
  await m.job.runFileJob();
  for (const k of Object.keys(FILES)) assert.ok(onDisk(k), "not before 24 hours");
  assert.ok(new Date((await m.connect.filesView(null)).cleanup.due!).getTime() > m.state.clock.now());
  s3.log.length = 0;
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  for (const [k, v] of Object.entries(FILES)) {
    assert.equal(onDisk(k), false);
    assert.equal(onDisk(`${k}.meta.json`), false);
    assert.ok(s3.count("GET", k) >= 1, "read back before it was removed");
    assert.equal(await text(k), v);
    const l = await m.db.storageLog.findFirst({ where: { action: "LOCAL_DELETED", key: k } });
    assert.equal(l!.sha256, createHash("sha256").update(v).digest("hex"));
  }
});

test("\"Keep\" keeps them, \"Delete now\" does not wait for the day", { skip }, async () => {
  await onR2();
  await m.connect.fileAction("keepCopies", "x");
  ahead = 50 * HOUR;
  await m.job.runFileJob();
  assert.ok(onDisk("projects/p1/v1/model.glb"));
  ahead = 0;
  await m.connect.fileAction("cleanNow", "x");
  await m.job.runFileJob();
  for (const [k, v] of Object.entries(FILES)) { assert.equal(onDisk(k), false); assert.equal(await text(k), v); }
});

test("a damaged or missing object on R2: the server's file stays, is copied again and only then removed", { skip }, async () => {
  await onR2();
  const a = "projects/p1/v1/model.glb", b = "projects/p1/v1/report.pdf";
  s3.objects.set(a, { ...s3.objects.get(a)!, body: Buffer.from("model 0ne") }); // same size, same note beside it
  s3.objects.delete(b);
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  assert.ok(onDisk(a) && onDisk(b));
  assert.equal(await text(a), "model one");
  assert.equal(await text(b), "report");
  assert.equal(await m.db.storageLog.count({ where: { action: "MISMATCH" } }), 2);
  await m.job.runFileJob();
  assert.equal(s3.objects.get(a)!.body.toString(), "model one");
  assert.equal(s3.objects.get(b)!.body.toString(), "report");
  ahead = 60 * HOUR;
  await m.job.runFileJob();
  assert.ok(!onDisk(a) && !onDisk(b));
  assert.equal(await text(a), "model one");
});

test("unknown files, links, settings and unfinished uploads are never touched", { skip }, async () => {
  const outside = path.join(data, "outside");
  mkdirSync(path.join(outside, "in"), { recursive: true });
  writeFileSync(path.join(outside, "in/secret.txt"), "not ours");
  mkdirSync(path.join(data, "uploads"), { recursive: true });
  writeFileSync(path.join(data, "uploads/half.bin"), "half");
  writeFileSync(path.join(data, "config.json"), "{}");
  await put("projects/p1/x.glb", "x"); // so the folder is there
  writeFileSync(path.join(dir, "notes.txt"), "someone's notes");
  symlinkSync(path.join(outside, "in"), path.join(dir, "projects/link"));
  symlinkSync(path.join(outside, "in/secret.txt"), path.join(dir, "projects/p1/link.txt"));
  await onR2();
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  assert.equal(onDisk("projects/p1/x.glb"), false);
  assert.equal(readFileSync(path.join(dir, "notes.txt"), "utf8"), "someone's notes");
  assert.equal(readFileSync(path.join(outside, "in/secret.txt"), "utf8"), "not ours");
  assert.ok(existsSync(path.join(dir, "projects/link/secret.txt")) && existsSync(path.join(data, "uploads/half.bin")) && existsSync(path.join(data, "config.json")));
  assert.ok(![...s3.objects.keys()].some((k) => /link|notes|secret|half|config/.test(k)));
  const u = (await m.connect.filesView(null)).unknown!;
  assert.deepEqual([u.n, [...u.sample].sort()], [3, ["notes.txt", "projects/link", "projects/p1/link.txt"]]);
});

test("a file replaced in the middle of its own check keeps its newest version", { skip }, async () => {
  await onR2();
  const key = "projects/p1/v1/model.glb";
  ahead = 25 * HOUR;
  let done = false;
  s3.before = async (method, k) => { if (method === "GET" && k === key && !done) { done = true; await put(key, "model NEW"); } };
  await m.job.runFileJob();
  s3.before = null;
  assert.ok(done && onDisk(key));
  assert.equal(await text(key), "model NEW");
  // …also when another program writes it without a word
  const other = "library/বাংলা.glb";
  await put(other, "v2");
  await m.job.runFileJob();
  await fs.writeFile(path.join(dir, other), "written aside");
  ahead = 60 * HOUR;
  await m.job.runFileJob();
  assert.equal(await text(other), "written aside");
  assert.equal(await text(key), "model NEW");
  assert.equal(s3.objects.get(key)!.body.toString(), "model NEW");
});

test("the clean-up stops at the first R2 error; a server stopped in the middle of a removal loses nothing", { skip }, async () => {
  await onR2();
  ahead = 25 * HOUR;
  let gets = 0;
  s3.before = (method, k) => { if (method === "GET" && k in FILES && ++gets > 2) return 500; };
  await m.job.runFileJob();
  const left = Object.keys(FILES).filter(onDisk);
  assert.equal(left.length, 3);
  s3.before = null;
  for (const [k, v] of Object.entries(FILES)) assert.equal(await text(k), v);
  // stopped between moving the file aside and removing it
  await fs.rename(path.join(dir, left[0]), path.join(dir, `${left[0]}.removing`));
  forgetProcess();
  assert.equal(await text(left[0]), FILES[left[0]]);
  ahead += 25 * HOUR;
  await m.job.runFileJob();
  await m.job.runFileJob();
  ahead += 25 * HOUR;
  await m.job.runFileJob();
  assert.deepEqual(Object.keys(FILES).filter(onDisk), []);
  assert.equal(onDisk(`${left[0]}.removing`), false);
  for (const [k, v] of Object.entries(FILES)) assert.equal(await text(k), v);
});

// ------------------------------------------------------------------ back

test("back while copying is at once; new files written meanwhile are there, and a later Connect copies the changes", { skip }, async () => {
  await seed();
  await connect();
  s3.before = (method, key) => (method === "PUT" && key.endsWith("report.pdf") ? 500 : null);
  await m.job.runFileJob();
  assert.ok((await m.connect.fileAction("back", "x")).ok);
  assert.equal(await stage(), "LOCAL");
  s3.before = null;
  await put("projects/p1/v1/model.glb", "model changed");
  await m.storage().delete("surveys/s1/photo one.jpg");
  assert.equal(await text("projects/p1/v1/model.glb"), "model changed");
  await connect();
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  assert.equal(await text("projects/p1/v1/model.glb"), "model changed");
  assert.equal(s3.objects.has("surveys/s1/photo one.jpg"), false);
});

test("back after the clean-up: everything is copied back and checked first, only then the portal changes over", { skip }, async (t) => {
  await cleaned();
  await put("projects/p3/late.glb", "written on R2 time");
  // not enough room: refused, nothing changes
  const full = t.mock.method(fs, "statfs", async () => ({ bavail: 10, bsize: 1 }) as never);
  const no = await m.connect.fileAction("back", "x");
  assert.ok(!no.ok && /not enough free space/.test(no.error));
  assert.equal(await stage(), "R2");
  full.mock.restore();
  assert.ok((await m.connect.fileAction("back", "x")).ok);
  assert.equal(await stage(), "RETURNING");
  assert.equal(await text("projects/p1/v1/model.glb"), "model one", "readable all the time");
  // a damaged object does not come back as if it were right
  const good = s3.objects.get("projects/p1/v1/model.glb")!;
  s3.objects.set("projects/p1/v1/model.glb", { ...good, body: Buffer.from("model 0ne") });
  await m.job.runFileJob();
  assert.equal(await stage(), "RETURNING");
  assert.equal(onDisk("projects/p1/v1/model.glb"), false);
  s3.objects.set("projects/p1/v1/model.glb", good);
  ahead += HOUR;
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL");
  s3.before = () => "drop";
  for (const [k, v] of [...Object.entries(FILES), ["projects/p3/late.glb", "written on R2 time"]]) { assert.ok(onDisk(k)); assert.equal(await text(k), v); }
  const { diskStorage } = await import("@/lib/storage");
  assert.equal(await diskStorage().contentType("projects/p1/v1/report.pdf"), "application/pdf");
  assert.equal(readdirSync(path.join(dir, "projects/p1/v1")).filter((n) => /part|old|removing/.test(n)).length, 0);
});

test("the wrong keys after the change: files stay, and the page can take the right ones again", { skip }, async () => {
  await cleaned();
  await m.db.appSetting.deleteMany();
  m.state.forgetClient();
  await assert.rejects(m.storage().get("projects/p1/v1/report.pdf"), { code: "STORAGE_UNAVAILABLE" });
  assert.equal((await m.connect.filesView(null)).wrongBucket, BUCKET);
  const other = await m.connect.connect(fields({ bucket: "other-files" }), "x");
  assert.ok(!other.ok && /another bucket/.test(other.error));
  assert.ok((await connect()).ok);
  assert.equal(await text("projects/p1/v1/report.pdf"), "report");
});

test("\"Keep\" pressed, or an R2 error, while a file is compared: that file is not removed any more", { skip }, async () => {
  for (const what of ["keep", "error"]) {
    if (what === "keep") await onR2(); else await m.connect.fileAction("keepCopies", "x"); // (wanted again)
    ahead += 25 * HOUR;
    let done = false;
    s3.before = async (method, key) => {
      if (method !== "GET" || key.startsWith("evg-connection-test/") || done) return;
      done = true;
      if (what === "keep") await m.connect.fileAction("keepCopies", "x"); else await m.state.r2Failed("a page got no answer");
    };
    await m.job.runFileJob();
    s3.before = null;
    assert.ok(done, what);
    for (const k of Object.keys(FILES)) assert.ok(onDisk(k), `${what}: ${k}`);
  }
});

test("a new file does not wait for the end of a long clean-up", { skip }, async () => {
  await onR2();
  m.state.shared().kick = (key) => { if (key) (globalThis as unknown as { __evgFileJob: { fresh: Set<string> } }).__evgFileJob.fresh.add(key); };
  ahead = 25 * HOUR;
  let left = -1;
  s3.before = async (method, key) => {
    if (method === "GET" && !key.startsWith("evg-connection-test/") && left === -1) { left = -2; await put("projects/p9/urgent.glb", "urgent"); }
    if (method === "PUT" && key === "projects/p9/urgent.glb") left = Object.keys(FILES).filter(onDisk).length;
  };
  await m.job.runFileJob();
  assert.ok(left >= 3, `copied while ${left} files were still to be cleaned`);
});

test("two admins at once: what is saved is what was tested, and Back is not undone by an open test", { skip }, async () => {
  await seed();
  const [a, b] = await Promise.all([m.connect.connect(fields(), "A"), m.connect.connect(fields({ bucket: "other-files" }), "B")]);
  assert.ok(a.ok && a.test && b.ok && !b.passed);
  // A's test passed, but B's values (which do not work) are the saved ones now: A's answer starts nothing
  assert.ok(!(await m.connect.finishConnect(a.test!.id, { read: true }, "A", null)).ok);
  assert.equal(await stage(), "LOCAL");
  assert.equal(s3.objects.size, 0, "no test file is left behind");
  await connect();
  await m.job.runFileJob();
  const c = await m.connect.connect(fields(), "A");
  assert.ok(c.ok && c.test);
  assert.ok((await m.connect.fileAction("back", "B")).ok);
  assert.ok(!(await m.connect.finishConnect(c.test!.id, { read: true }, "A", null)).ok);
  await m.job.runFileJob();
  assert.equal(await stage(), "LOCAL");
});

test("back: a file only found on R2 while the others come back comes back too", { skip }, async () => {
  await cleaned();
  const key = "projects/p1/v1/report.pdf";
  await m.db.storageObject.deleteMany({ where: { key } }); // a row the database lost
  await m.connect.fileAction("back", "x");
  let asked = false;
  s3.before = async (method, k) => { if (method === "GET" && !asked && k !== key) { asked = true; assert.equal(await text(key), "report"); } };
  for (let i = 0; i < 3; i++) await m.job.runFileJob();
  assert.ok(asked);
  assert.equal(await stage(), "LOCAL");
  for (const [k, v] of Object.entries(FILES)) { assert.ok(onDisk(k), k); assert.equal(await text(k), v); }
});

test("a database put back from before the change: said to the admin, and Connect finds every file again", { skip }, async () => {
  await seed();
  await connect();
  await m.job.runFileJob();
  ahead = 25 * HOUR;
  await m.job.runFileJob();
  assert.equal(onDisk("projects/p1/v1/report.pdf"), false);
  // the backup knew some files, but not the change to R2
  await m.db.storageObject.deleteMany(); await m.db.storageState.deleteMany(); await m.db.storageLog.deleteMany();
  await m.db.storageObject.create({ data: { id: m.state.idOf("projects/p1/v1/report.pdf"), key: "projects/p1/v1/report.pdf", state: "PENDING", gen: 1, size: 6, localTag: "6-1" } });
  forgetProcess();
  await m.job.runFileJob();
  assert.match((await m.connect.filesView(null)).problem!.text, /Press Connect/);
  await connect();
  await m.job.runFileJob();
  assert.equal(await stage(), "R2");
  for (const [k, v] of Object.entries(FILES)) assert.equal(await text(k), v);
});

test("a full disk: the upload fails, the version before stays, nothing half-written is left", { skip }, async (t) => {
  await onR2();
  const key = "projects/p1/v1/model.glb";
  const w = t.mock.method(fs, "writeFile", async (f: string) => { writeFileSync(f, "ha"); throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); });
  await assert.rejects(put(key, "model two"), { code: "ENOSPC" });
  w.mock.restore();
  assert.equal(await text(key), "model one");
  assert.equal(readdirSync(path.join(dir, "projects/p1/v1")).filter((n) => /part/.test(n)).length, 0);
  ahead = 25 * HOUR;
  await m.db.storageObject.updateMany({ data: { updatedAt: new Date(Date.now() - 10 * 60_000) } });
  await m.job.runFileJob();
  await m.job.runFileJob();
  assert.equal(await text(key), "model one");
});

test("R2 stops answering: links go to the portal at once and until it is back, not only for half a minute", { skip }, async () => {
  await onR2();
  const key = "projects/p1/v1/report.pdf";
  const far = async (o = {}) => /^http/.test(await m.storage().getUrl(key, o));
  assert.ok(await far() && await far({ sure: true }));
  s3.before = () => "drop";
  assert.equal(await far({ sure: true }), false, "asked first: no dead link");
  assert.equal(await far(), false, "from then on for every link");
  await m.job.pulse();
  await m.job.pulse();
  const h = m.state.shared().health;
  h.openUntil = 0; // the short rest is over, R2 is still down
  assert.equal(await far(), false);
  assert.ok((await m.state.fileState(true)).data.lastErrorAt, "the clean-up waits a full day again");
  s3.before = null;
  await m.job.pulse();
  assert.ok(await far());
  // a file that is not right there does not switch the others to the portal
  s3.objects.delete(key);
  assert.equal(await text(key), "report");
  assert.match(await m.storage().getUrl("projects/p1/v1/model.glb"), /^http/);
});
