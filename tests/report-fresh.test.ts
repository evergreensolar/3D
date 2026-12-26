// A stored design PDF made by an older report layout is rebuilt when it is opened, downloaded or sent
// (lib/processing/server.ts freshReport): only the project's newest processed version, never a customer-approved one.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { freshReport, rebuildReport, reportRevKey, storedReportRev } from "@/lib/processing/server";
import { REPORT_REV } from "@/lib/processing/version";

const TAG = `rf${Date.now().toString(36)}`;
const ids = { users: [] as string[], projects: [] as string[], keys: [] as string[] };

async function mkProject(n: number) {
  if (!ids.users.length) {
    const u = await db.user.create({ data: { name: "Report Tester", email: `report.${TAG}@test.local`, role: "DESIGNER", passwordHash: "x" }, select: { id: true } });
    ids.users.push(u.id);
  }
  const p = await db.project.create({ data: { code: `P-${TAG}-${n}`, customerName: "Test Customer", customerMobile: "+919800000001", address: "1 Sample Road, Testpur", latitude: 22.5, longitude: 88.3, northOffsetDeg: 0, shareToken: `st-${TAG}-${n}`, createdById: ids.users[0] } });
  ids.projects.push(p.id);
  return p.id;
}
async function mkVersion(projectId: string, number: number, o: { locked?: boolean; status?: "READY" | "QUEUED"; rev?: number | null; design?: boolean } = {}) {
  const reportKey = `tests/${TAG}/${projectId}/v${number}/report.pdf`;
  await storage().put(reportKey, Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
  ids.keys.push(reportKey, reportRevKey(reportKey));
  if (o.rev != null) await storage().put(reportRevKey(reportKey), Buffer.from(String(o.rev)), { contentType: "text/plain" });
  const v = await db.designVersion.create({ data: {
    projectId, number, status: o.status ?? "READY", originalKey: `tests/${TAG}/${projectId}/v${number}/original.glb`, originalFormat: "GLB", originalFilename: "test.glb", originalBytes: 10,
    reportKey, lockedAt: o.locked ? new Date() : null, uploadedById: ids.users[0], ...(o.design ? { engineering: {} } : {}),
  } });
  return { id: v.id, reportKey };
}
const one = async (n: number, o?: Parameters<typeof mkVersion>[2]) => mkVersion(await mkProject(n), 1, o);
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };

after(async () => {
  for (const k of ids.keys) await storage().delete(k).catch(() => {});
  await db.designVersion.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
});

test("an old PDF of the newest version is rebuilt once, even when two requests come at the same time", async () => {
  const old = await one(1, { rev: null });
  assert.equal(await storedReportRev(old.reportKey), 0);
  let calls = 0;
  const gate = deferred();
  const rebuild = async () => { calls++; await gate.promise; };
  const a = freshReport(old.id, rebuild), b = freshReport(old.id, rebuild);
  while (calls === 0) await new Promise((r) => setTimeout(r, 5));
  gate.resolve();
  assert.deepEqual(await Promise.all([a, b]), ["rebuilt", "rebuilt"]);
  assert.equal(calls, 1);

  const older = await one(2, { rev: REPORT_REV - 1 });
  assert.equal(await freshReport(older.id, async () => { calls++; }), "rebuilt");
  assert.equal(calls, 2);
});

test("left alone: current layout, an approved version, an older version, an unprocessed one", async () => {
  let calls = 0;
  const rebuild = async () => { calls++; };
  const cur = await one(3, { rev: REPORT_REV });
  assert.equal(await storedReportRev(cur.reportKey), REPORT_REV);
  assert.equal(await freshReport(cur.id, rebuild), "fresh");
  assert.equal(await freshReport((await one(4, { locked: true, rev: null })).id, rebuild), "locked");
  // v1 of a project that has a newer processed v2 keeps its PDF (it would pick up v2's size and savings inputs)
  const pid = await mkProject(5);
  const v1 = await mkVersion(pid, 1, { rev: null });
  await mkVersion(pid, 2, { rev: REPORT_REV });
  assert.equal(await freshReport(v1.id, rebuild), "older");
  // ... unless it is the one the customer sees: the newest with an electrical design
  const pid2 = await mkProject(11);
  const seen = await mkVersion(pid2, 1, { rev: null, design: true });
  await mkVersion(pid2, 2, { rev: REPORT_REV });
  let seenCalls = 0;
  assert.equal(await freshReport(seen.id, async () => { seenCalls++; }), "rebuilt");
  assert.equal(seenCalls, 1);
  assert.equal(await freshReport((await one(6, { status: "QUEUED", rev: null })).id, rebuild), "none");
  assert.equal(calls, 0);
});

test("never throws: a failed rebuild serves the old PDF and is not retried at once; a slow one does not hold the download", async () => {
  const failing = await one(7, { rev: null });
  assert.equal(await freshReport(failing.id, async () => { throw new Error("boom"); }), "failed");
  let calls = 0;
  assert.equal(await freshReport(failing.id, async () => { calls++; }), "failed", "tried again only after a pause");
  assert.equal(calls, 0);

  const slow = await one(8, { rev: null });
  const gate = deferred();
  assert.equal(await freshReport(slow.id, () => gate.promise, 30), "waiting");
  gate.resolve();
});

test("a revision file that cannot be read is not taken as an old layout", async () => {
  const v = await one(9, { rev: null });
  // the revision "file" is a folder: reading it fails with an error other than "not found"
  if (storage().name !== "local") return;
  const dir = (storage() as unknown as { file(k: string): string }).file?.(reportRevKey(v.reportKey));
  if (!dir) return;
  await mkdir(path.resolve(dir), { recursive: true });
  await assert.rejects(storedReportRev(v.reportKey));
  let calls = 0;
  assert.equal(await freshReport(v.id, async () => { calls++; }), "failed");
  assert.equal(calls, 0);
  await import("node:fs/promises").then((fs) => fs.rm(path.resolve(dir), { recursive: true, force: true }));
});

test("rebuildReport runs one rebuild of a version after another", async () => {
  // a version that cannot be rebuilt (not processed): every queued call still settles, in order
  const v = await one(10, { status: "QUEUED", rev: null });
  const order: number[] = [];
  await Promise.all([1, 2, 3].map((i) => rebuildReport(v.id).catch(() => { order.push(i); })));
  assert.deepEqual(order, [1, 2, 3]);
});
