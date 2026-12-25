// The approved design sent to PVERP (API 3): files and content types, PVERP's answer ("status", "filesFailed"),
// 422 / 503, "Send now" with the same eventId and a correction with a new one. PVERP is a fetch stub; every
// customer, id, token and file here is invented.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { sealToken } from "@/lib/erp/pverp";
import { hashKey } from "@/lib/erp/sign";
import { DESIGN_PUSH, designResendPlan, resendFinalDesign, runDeliveries, sendDeliveryNow } from "@/lib/erp/service";
import { lastAttempt, MAX_PUSH_BYTES, planPushFiles, pushContentType, pushWarning, readPushAnswer, type PushAttempt } from "@/lib/erp/design-push";

const TAG = `dp${Date.now().toString(36)}`;
const dir = mkdtempSync(path.join(tmpdir(), "evg-push-"));
process.env.STORAGE_LOCAL_DIR = dir; // before storage() is first used
const ids: { users: string[]; projects: string[]; clients: string[]; surveys: string[] } = { users: [], projects: [], clients: [], surveys: [] };
let client: Awaited<ReturnType<typeof db.erpClient.create>>;
let admin: { id: string };

// ------------------------------------------------------------------ PVERP stub
interface Sent { url: string; eventId: string | null; data: Record<string, unknown>; files: { name: string; type: string; size: number }[] }
let sent: Sent[] = [];
let answers: { status: number; body: unknown }[] = [];
const realFetch = globalThis.fetch;
function stubFetch() {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://pverp-push.invalid/")) throw new Error(`unexpected call in the test: ${url}`);
    const form = init?.body as FormData;
    const files = form.getAll("designFiles").map((f) => ({ name: (f as File).name, type: (f as File).type, size: (f as File).size }));
    const h = new Headers(init?.headers);
    sent.push({ url, eventId: h.get("idempotency-key"), data: JSON.parse(String(form.get("data"))), files });
    const a = answers.shift() ?? { status: 200, body: { status: "COMPLETED", filesFailed: [] } };
    return new Response(typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

/** An approved, FINAL_READY request with its final files in storage (invented), and its project. */
async function finalRequest(n: string, files: { kind: string; fileName: string; mimeType: string; bytes?: number }[]) {
  const code = `DR-${TAG}-${n}`;
  const p = await db.project.create({ data: { code: `EGS-${TAG}-${n}`, status: "APPROVED", customerName: "Invented Customer", customerMobile: "+919800000031", address: "9 Example Road, Sampletown 700099", latitude: 22.5, longitude: 88.3, shareToken: `share-${TAG}-${n}`, designerId: admin.id, createdById: admin.id } });
  ids.projects.push(p.id);
  const st = storage();
  const stored = [];
  for (const f of files) {
    const key = `surveys/${TAG}-${n}/final/v1/${f.fileName}`;
    const buf = Buffer.from(f.mimeType === "image/svg+xml" ? `<svg xmlns="http://www.w3.org/2000/svg"><text>${f.fileName}</text></svg>` : `invented ${f.fileName} `.repeat(Math.max(1, (f.bytes ?? 40) / 20)));
    await st.put(key, buf, { contentType: f.mimeType });
    stored.push({ kind: f.kind, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: buf.length, sha256: "c".repeat(64), key });
  }
  const s = await db.surveyRequest.create({
    data: {
      code, erpSurveyId: `${TAG}-${n}`, payloadHash: "h", liveDetails: true, status: "FINAL_READY", route: "HUMAN", routeReason: "RCC_SIMPLE", routeNote: "Invented",
      customerName: "Invented Customer", customerMobile: "+919800000031", address: "9 Example Road, Sampletown 700099", latitude: 22.5, longitude: 88.3, roofType: "RCC", capacityKw: 3.3,
      payload: {}, erpClientId: client.id, projectId: p.id,
      deliverables: { version: 1, approvedAt: "2026-12-25T10:00:00.000Z", recordHash: `sha256:${"b".repeat(64)}`, summary: { capacityKwp: 3.3, panelCount: 6, annualGenerationKwh: 4300, structure: "Elevated" }, files: stored, problems: [] },
    },
  });
  ids.surveys.push(s.id);
  return { s, p };
}
const STD = (code: string) => [
  { kind: "FINAL_PACKAGE_PDF", fileName: `${code}-approved-design-v1.pdf`, mimeType: "application/pdf" },
  { kind: "SLD", fileName: `${code}-sld-v1.svg`, mimeType: "image/svg+xml" },
  { kind: "BOM", fileName: `${code}-bom-v1.csv`, mimeType: "text/csv" },
];
const push = (surveyId: string, eventId = `evt_${TAG}_${Math.random().toString(36).slice(2)}`) =>
  db.erpDelivery.create({ data: { eventId, event: DESIGN_PUSH, erpClientId: client.id, surveyId, payload: {} } });
const reload = (id: string) => db.erpDelivery.findUniqueOrThrow({ where: { id } });

before(async () => {
  admin = await db.user.create({ data: { name: "Admin Push", email: `admin.push.${TAG}@test.local`, role: "ADMIN", passwordHash: "x" }, select: { id: true } });
  ids.users.push(admin.id);
  client = await db.erpClient.create({ data: { name: `PVERP ${TAG}`, apiKeyHash: hashKey(`evg_test_${TAG}_invented_key_000000000`), apiKeyPrefix: "evg_test", signingSecret: "s".repeat(64), baseUrl: "https://pverp-push.invalid", progressEvents: true, ...sealToken("pverp_evg_invented_token_for_push_tests") } });
  ids.clients.push(client.id);
  stubFetch();
});
beforeEach(() => { sent = []; answers = []; });

after(async () => {
  globalThis.fetch = realFetch;
  await db.erpDelivery.deleteMany({ where: { surveyId: { in: ids.surveys } } });
  await db.surveyRequest.deleteMany({ where: { id: { in: ids.surveys } } });
  await db.projectEvent.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.apiLog.deleteMany({ where: { erpClientId: { in: ids.clients } } });
  await db.erpClient.deleteMany({ where: { id: { in: ids.clients } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------------ the rules alone

test("content types by file name: SVG is image/svg+xml; HTML / XML / scripts are never sent", () => {
  assert.equal(pushContentType("EGS-0001-sld-v1.svg", "application/octet-stream"), "image/svg+xml");
  assert.equal(pushContentType("a.PDF"), "application/pdf");
  assert.equal(pushContentType("a.png"), "image/png");
  assert.equal(pushContentType("a.jpeg"), "image/jpeg");
  assert.equal(pushContentType("a.jpg"), "image/jpeg");
  const { send, left } = planPushFiles([
    { fileName: "a.svg", mimeType: "image/svg+xml", sizeBytes: 10 },
    { fileName: "page.html", mimeType: "text/html", sizeBytes: 10 },
    { fileName: "data.xml", mimeType: "application/xml", sizeBytes: 10 },
    { fileName: "run.js", mimeType: "text/javascript", sizeBytes: 10 },
    { fileName: "odd.bin", mimeType: "text/html", sizeBytes: 10 },
    { fileName: "big.pdf", mimeType: "application/pdf", sizeBytes: MAX_PUSH_BYTES + 1 },
  ]);
  assert.deepEqual(send.map((f) => [f.fileName, f.mimeType]), [["a.svg", "image/svg+xml"]]);
  assert.deepEqual(left.map((f) => f.fileName), ["page.html", "data.xml", "run.js", "odd.bin", "big.pdf"]);
  assert.match(left.find((f) => f.fileName === "big.pdf")!.reason, /25 MB/);
});

test("more than 10 files: the first 10 go, the rest are listed as left out", () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ fileName: `f${i + 1}.pdf`, mimeType: "application/pdf", sizeBytes: 100 }));
  const { send, left } = planPushFiles(files);
  assert.equal(send.length, 10);
  assert.deepEqual(left.map((f) => f.fileName), ["f11.pdf", "f12.pdf"]);
  assert.match(left[0].reason, /10 files/);
});

test("PVERP's answer: filesFailed as names or objects, wrapped or not; warnings", () => {
  assert.deepEqual(readPushAnswer(JSON.stringify({ status: "COMPLETED", filesFailed: [] })), { status: "COMPLETED", filesFailed: [] });
  assert.deepEqual(readPushAnswer(JSON.stringify({ data: { status: "COMPLETED", filesFailed: ["x.svg"] } })).filesFailed, [{ fileName: "x.svg", reason: "" }]);
  assert.deepEqual(readPushAnswer(JSON.stringify({ status: "COMPLETED", filesFailed: [{ fileName: "x.svg", reason: "type not allowed" }] })).filesFailed, [{ fileName: "x.svg", reason: "type not allowed" }]);
  assert.equal(readPushAnswer("not json").status, null);
  assert.equal(pushWarning({ code: 200, answer: { status: "COMPLETED", filesFailed: [] }, left: [] }), null);
  assert.match(pushWarning({ code: 200, answer: { status: "COMPLETED", filesFailed: [{ fileName: "a.svg", reason: "bad" }] }, left: [] })!, /PVERP did not store: a\.svg \(bad\)/);
  assert.match(pushWarning({ code: 200, answer: { status: "PARTIAL", filesFailed: [] }, left: [] })!, /not COMPLETED/);
  assert.match(pushWarning({ code: 422, answer: null, left: [] })!, /stored nothing/);
});

// ------------------------------------------------------------------ deliveries against the stub

test("200 COMPLETED with no filesFailed: delivered, no warning; files sent with their types are recorded", async () => {
  const { s } = await finalRequest("ok", STD("EGS-OK"));
  const d = await push(s.id);
  answers.push({ status: 200, body: { success: true, status: "COMPLETED", filesFailed: [] } });
  await runDeliveries({ onlyIds: [d.id] });
  const r = await reload(d.id);
  assert.equal(r.status, "DELIVERED");
  assert.equal(r.lastStatus, 200);
  assert.equal(r.warning, null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `https://pverp-push.invalid/api/external/evergreen-design/requests/${encodeURIComponent(s.code)}/design`);
  assert.equal(sent[0].eventId, d.eventId);
  assert.equal(sent[0].data.eventId, d.eventId);
  const svg = sent[0].files.find((f) => f.name.endsWith(".svg"))!;
  assert.equal(svg.name, "EGS-OK-sld-v1.svg");
  assert.equal(svg.type, "image/svg+xml");
  assert.equal(sent[0].files.find((f) => f.name.endsWith(".pdf"))!.type, "application/pdf");
  const a = lastAttempt(r.sentFiles) as PushAttempt;
  assert.deepEqual(a.files.map((f) => f.fileName), sent[0].files.map((f) => f.name));
  assert.deepEqual(a.files.map((f) => f.sizeBytes), sent[0].files.map((f) => f.size));
  assert.equal(a.httpStatus, 200);
  assert.equal(await db.projectEvent.count({ where: { projectId: s.projectId!, type: { startsWith: "erp.design" } } }), 0);
});

test("200 with filesFailed: delivered, with a warning, a request event and a project event for the bell", async () => {
  const { s } = await finalRequest("part", STD("EGS-PART"));
  const d = await push(s.id);
  const body = { status: "COMPLETED", filesFailed: [{ fileName: "EGS-PART-bom-v1.csv", reason: "This file type is not allowed" }], storedFiles: 2 };
  answers.push({ status: 200, body });
  await runDeliveries({ onlyIds: [d.id] });
  const r = await reload(d.id);
  assert.equal(r.status, "DELIVERED");
  assert.match(r.warning!, /PVERP did not store: EGS-PART-bom-v1\.csv \(This file type is not allowed\)/);
  assert.equal(r.lastResponse, JSON.stringify(body)); // the whole answer is kept
  const ev = await db.surveyEvent.findFirst({ where: { surveyId: s.id, note: { contains: "did not store" } } });
  assert.ok(ev, "an event on the request");
  const pe = await db.projectEvent.findFirst({ where: { projectId: s.projectId!, type: "erp.design_files_failed" } });
  assert.ok(pe, "a project event (shown in the team's bell)");
  assert.equal((pe!.data as { eventId: string }).eventId, d.eventId);
  // the admins' bell query finds it
  const bell = await db.erpDelivery.findMany({ where: { event: DESIGN_PUSH, warning: { not: null }, status: { in: ["DELIVERED", "FAILED"] }, surveyId: s.id } });
  assert.equal(bell.length, 1);
});

test("422: failed at once, not retried, the team is told", async () => {
  const { s } = await finalRequest("rej", STD("EGS-REJ"));
  const d = await push(s.id);
  answers.push({ status: 422, body: { success: false, error: "No file could be stored" } });
  await runDeliveries({ onlyIds: [d.id] });
  const r = await reload(d.id);
  assert.equal(r.status, "FAILED");
  assert.equal(r.attempts, 1);
  assert.equal(r.nextRetryAt, null);
  assert.match(r.warning!, /stored nothing/);
  assert.ok(await db.projectEvent.findFirst({ where: { projectId: s.projectId!, type: "erp.design_rejected" } }));
  await runDeliveries({ onlyIds: [d.id] });
  assert.equal(sent.length, 1, "not sent again by the scheduler");
});

test("503: retried with the same eventId until the tries run out, then failed and the team is told", async () => {
  const { s } = await finalRequest("busy", STD("EGS-BUSY"));
  const d = await push(s.id);
  for (let i = 0; i < 10; i++) answers.push({ status: 503, body: { success: false, error: "Upload failed: storage unavailable" } });
  await runDeliveries({ onlyIds: [d.id] });
  let r = await reload(d.id);
  assert.equal(r.status, "PENDING");
  assert.ok(r.nextRetryAt && r.nextRetryAt.getTime() > Date.now());
  for (let i = 0; i < 8 && r.status === "PENDING"; i++) {
    await db.erpDelivery.update({ where: { id: d.id }, data: { nextRetryAt: new Date() } });
    await runDeliveries({ onlyIds: [d.id] });
    r = await reload(d.id);
  }
  assert.equal(r.status, "FAILED");
  assert.equal(r.attempts, 7); // the first try and 6 retries
  assert.ok(sent.every((x) => x.eventId === d.eventId));
  assert.match(r.warning!, /did not take the design after 7 tries \(last: HTTP 503/);
  assert.equal((r.sentFiles as unknown as PushAttempt[]).length, 7);
  assert.ok(await db.projectEvent.findFirst({ where: { projectId: s.projectId!, type: "erp.design_not_delivered" } }));
});

test("Send now and “Send the final design again” reuse the same eventId while it was never delivered", async () => {
  const { s } = await finalRequest("again", STD("EGS-AGAIN"));
  const d = await push(s.id, `evt_${TAG}_earlier`);
  await db.erpDelivery.update({ where: { id: d.id }, data: { status: "FAILED", attempts: 5, lastStatus: 503, lastResponse: "Upload failed: This file type is not allowed: EGS-AGAIN-sld-v1.svg" } });
  answers.push({ status: 503, body: { error: "still down" } });
  const now = await sendDeliveryNow(d.id);
  assert.ok(now.ok);
  if (!now.ok) return;
  assert.equal(now.result.eventId, `evt_${TAG}_earlier`);
  assert.equal(now.result.lastStatus, 503);
  assert.equal(now.result.lastResponse, JSON.stringify({ error: "still down" }));
  assert.ok(now.result.filesSent?.some((f) => f.fileName === "EGS-AGAIN-sld-v1.svg" && f.mimeType === "image/svg+xml"));
  assert.equal(sent.at(-1)!.eventId, `evt_${TAG}_earlier`);

  assert.deepEqual(await designResendPlan(s.id), { mode: "same", deliveryId: d.id, eventId: `evt_${TAG}_earlier` });
  answers.push({ status: 200, body: { status: "COMPLETED", filesFailed: [] } });
  const again = await resendFinalDesign(s.id, { id: admin.id, role: "ADMIN" });
  assert.ok(again.ok);
  if (!again.ok) return;
  assert.equal(again.mode, "same");
  assert.equal(again.result.eventId, `evt_${TAG}_earlier`);
  assert.equal(again.result.status, "DELIVERED");
  assert.equal(await db.erpDelivery.count({ where: { surveyId: s.id, event: DESIGN_PUSH } }), 1, "no new delivery");
  assert.equal(sent.at(-1)!.eventId, `evt_${TAG}_earlier`);
  // a delivered one has nothing to send now
  const none = await sendDeliveryNow(d.id);
  assert.equal(none.ok, false);
  // not for a designer
  assert.equal((await resendFinalDesign(s.id, { id: admin.id, role: "DESIGN_HEAD" })).ok, false);
});

test("a correction after a delivered design: a NEW eventId with all the files", async () => {
  const { s } = await finalRequest("fix", STD("EGS-FIX"));
  const d = await push(s.id);
  answers.push({ status: 200, body: { status: "COMPLETED", filesFailed: [] } });
  await runDeliveries({ onlyIds: [d.id] });
  assert.equal((await reload(d.id)).status, "DELIVERED");
  assert.equal((await designResendPlan(s.id)).mode, "correction");
  answers.push({ status: 200, body: { status: "COMPLETED", filesFailed: [] } });
  const r = await resendFinalDesign(s.id, { id: admin.id, role: "ADMIN" });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.mode, "correction");
  assert.notEqual(r.result.eventId, d.eventId);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].eventId, r.result.eventId);
  assert.deepEqual(sent[1].files.map((f) => f.name), sent[0].files.map((f) => f.name), "all the files again");
  assert.equal(await db.erpDelivery.count({ where: { surveyId: s.id, event: DESIGN_PUSH } }), 2);
  assert.equal((await db.surveyRequest.findUniqueOrThrow({ where: { id: s.id } })).code, s.code, "same design id");
});

test("more than 10 final files: 10 sent, the rest named in the warning and in remarks", async () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ kind: `EXTRA_${i + 1}`, fileName: `EGS-MANY-part${String(i + 1).padStart(2, "0")}.pdf`, mimeType: "application/pdf" }));
  const { s } = await finalRequest("many", [...files, { kind: "PAGE", fileName: "EGS-MANY-page.html", mimeType: "text/html" }]);
  const d = await push(s.id);
  answers.push({ status: 200, body: { status: "COMPLETED", filesFailed: [] } });
  await runDeliveries({ onlyIds: [d.id] });
  const r = await reload(d.id);
  assert.equal(r.status, "DELIVERED");
  assert.equal(sent[0].files.length, 10);
  assert.ok(!sent[0].files.some((f) => f.name.endsWith(".html")), "no HTML sent");
  const a = lastAttempt(r.sentFiles)!;
  assert.deepEqual(a.left.map((f) => f.fileName).sort(), ["EGS-MANY-page.html", "EGS-MANY-part11.pdf", "EGS-MANY-part12.pdf"]);
  assert.match(r.warning!, /Left out by the portal: .*EGS-MANY-part11\.pdf/);
  assert.match(String(sent[0].data.remarks), /Not attached: .*EGS-MANY-part12\.pdf \(over PVERP's limit of 10 files\)/);
});
