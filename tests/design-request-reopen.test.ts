// A second design request for a survey that already has one: reopen (same design id), "replaces" (a new design id
// for the same survey) and Idempotency-Key. Invented customers, ids and keys only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { acceptDesignRequest, designRequestSchema, requestHash, surveyAddress } from "@/lib/erp/live";
import { buildFinal, listForClient, reopenDesign, setSurveyStatus, statusChanged, statusView, surveyForClient, syncSurveys } from "@/lib/erp/service";
import { callHash, pruneIdempotency, RUNNING_MS, withIdempotency } from "@/lib/erp/idempotency";
import { hashKey } from "@/lib/erp/sign";
import { sealToken } from "@/lib/erp/pverp";
import { latestForSurvey } from "@/lib/erp/lookup";
import { POST as createRoute } from "@/app/api/erp/v1/design-requests/route";
import { GET as trackRoute } from "@/app/api/erp/v1/design-requests/[designId]/route";
import { POST as reopenRoute } from "@/app/api/erp/v1/design-requests/[designId]/reopen/route";
import { POST as cancelRoute } from "@/app/api/erp/v1/design-requests/[designId]/cancel/route";
import { GET as listRoute } from "@/app/api/erp/v1/surveys/route";

const TAG = `ro${Date.now().toString(36)}`;
const KEY = `evg_test_${TAG}_invented_key_0000000000`;
const OTHER_KEY = `evg_test_${TAG}_other_key_00000000000`;
const noAi = async () => ({ ok: false, why: "off in tests" });
const ids: { users: string[]; projects: string[]; clients: string[] } = { users: [], projects: [], clients: [] };
let client: Awaited<ReturnType<typeof db.erpClient.create>>;
let other: Awaited<ReturnType<typeof db.erpClient.create>>;
let designerA: { id: string; name: string };
let admin: { id: string };

const request = (n: string, o: Record<string, unknown> = {}) => designRequestSchema.parse({
  erpSurveyId: `${TAG}-${n}`,
  customer: { name: "Invented Customer", mobile: "9800000021", address: "7 Example Lane, Sampleville 700091", lat: 22.58, lng: 88.42 },
  system: { type: "ON_GRID", capacityKw: 4.4 },
  roof: { type: "RCC", floors: 1 },
  note: "Invented note for the designer.",
  ...o,
});
const accept = (r: ReturnType<typeof request>, c = client) => acceptDesignRequest(c, r, noAi, (id) => statusChanged(id));
const row = (code: string) => db.surveyRequest.findUniqueOrThrow({ where: { code } });
const progress = (surveyId: string) => db.erpDelivery.findMany({ where: { surveyId, event: { startsWith: "design." } }, orderBy: { createdAt: "asc" } });

const call = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}, key = KEY) =>
  new Request(`http://portal.test/api/erp/v1${url}`, {
    method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

/** A project with an approved, locked version 1 and its approval record (invented), linked to the request. */
async function approvedProject(surveyId: string, projectStatus: "APPROVED" | "SENT_TO_CUSTOMER") {
  const p = await db.project.create({ data: { code: `EGS-${TAG}-${ids.projects.length + 1}`, status: projectStatus, customerName: "Invented Customer", customerMobile: "+919800000021", address: "7 Example Lane", latitude: 22.58, longitude: 88.42, shareToken: `share-${TAG}-${ids.projects.length}`, sentToCustomerAt: new Date(), designerId: designerA.id, createdById: admin.id } });
  ids.projects.push(p.id);
  const lockedAt = projectStatus === "APPROVED" ? new Date(Date.now() - 3600_000) : null;
  const v = await db.designVersion.create({ data: { projectId: p.id, number: 1, status: "READY", originalKey: `x/${TAG}.glb`, originalFormat: "GLB", originalFilename: "invented.glb", originalBytes: 10, uploadedById: admin.id, lockedAt } });
  let approval = null;
  if (projectStatus === "APPROVED") {
    const otp = await db.otpChallenge.create({ data: { projectId: p.id, mobile: "+919800000021", purpose: "APPROVAL", codeHash: "h", expiresAt: new Date(), consumedAt: new Date() } });
    approval = await db.approval.create({ data: { projectId: p.id, versionId: v.id, versionNumber: 1, customerName: "Invented Customer", customerMobile: "+919800000021", consentText: "I approve (invented)", videoKey: `x/${TAG}.webm`, videoMime: "video/webm", videoBytes: 1, videoSha256: "a".repeat(64), recordHash: "b".repeat(64), otpChallengeId: otp.id } });
  }
  await db.surveyRequest.update({ where: { id: surveyId }, data: { projectId: p.id, assigneeId: designerA.id } });
  return { project: p, version: v, approval };
}

before(async () => {
  const mk = async (name: string, role: "DESIGNER" | "ADMIN", inRotation = false) => {
    const u = await db.user.create({ data: { name, email: `${name.toLowerCase().replace(/\s/g, ".")}.${TAG}@test.local`, role, inRotation, passwordHash: "x" }, select: { id: true, name: true } });
    ids.users.push(u.id);
    return u;
  };
  designerA = await mk("Asha Reopen", "DESIGNER");
  admin = await mk("Admin Reopen", "ADMIN");
  const soon = new Date(Date.now() + 3600_000); // test mode: the API key is enough, no signature
  client = await db.erpClient.create({ data: { name: `PVERP ${TAG}`, apiKeyHash: hashKey(KEY), apiKeyPrefix: "evg_test", signingSecret: "s".repeat(64), testOpenUntil: soon, baseUrl: "https://pverp.invalid", ...sealToken("pverp_evg_invented_token_for_tests") } });
  other = await db.erpClient.create({ data: { name: `Other ERP ${TAG}`, apiKeyHash: hashKey(OTHER_KEY), apiKeyPrefix: "evg_test", signingSecret: "t".repeat(64), testOpenUntil: soon } });
  ids.clients.push(client.id, other.id);
});

after(async () => {
  // replaced ones first (replacesId points at the earlier one)
  await db.surveyRequest.updateMany({ where: { erpSurveyId: { startsWith: TAG } }, data: { replacesId: null } });
  await db.surveyRequest.deleteMany({ where: { erpSurveyId: { startsWith: TAG } } });
  await db.approval.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.apiLog.deleteMany({ where: { erpClientId: { in: ids.clients } } });
  await db.erpClient.deleteMany({ where: { id: { in: ids.clients } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
  await db.$disconnect();
});

test("a plain re-send is still idempotent: same design id, nothing changed, no second request", async () => {
  const r = request("plain");
  const first = await accept(r);
  assert.equal(first.status, 202);
  const s = await row(String(first.body.designId));
  assert.equal(s.surveySeq, 0);
  assert.equal(s.payloadHash, requestHash(r));
  assert.equal(first.body.replaces, undefined); // the answer is as before for a plain request
  const again = await accept(request("plain"));
  assert.equal(again.status, 200);
  assert.equal(again.body.designId, s.code);
  assert.equal((await row(s.code)).updatedAt.getTime(), s.updatedAt.getTime());
  // the same create twice at once: one request
  const [x, y] = await Promise.all([accept(request("twice")), accept(request("twice"))]);
  assert.deepEqual([x.status, y.status].sort(), [200, 202]);
  assert.equal(x.body.designId, y.body.designId);
  assert.equal(await db.surveyRequest.count({ where: { erpSurveyId: `${TAG}-twice` } }), 1);
});

test("replaces: a new design id for the same survey; the old one is closed, both linked, PVERP told", async () => {
  const old = await accept(request("site"));
  const oldCode = String(old.body.designId);
  const r = request("site", { replaces: oldCode, note: "A fresh design: the customer wants a bigger system." });
  const res = await accept(r);
  assert.equal(res.status, 202);
  const newCode = String(res.body.designId);
  assert.notEqual(newCode, oldCode);
  assert.equal(res.body.replaces, oldCode);
  assert.equal(res.body.erpSurveyId, `${TAG}-site`);
  const o = await row(oldCode), n = await row(newCode);
  assert.equal(o.status, "CANCELLED");
  assert.equal(o.cancelledReason, `Replaced by ${newCode}`);
  assert.equal(n.replacesId, o.id);
  assert.equal(n.surveySeq, 1);
  assert.equal(n.erpSurveyId, o.erpSurveyId);
  // GET shows the links both ways
  assert.equal(statusView((await surveyForClient(client.id, oldCode))!).replacedBy, newCode);
  assert.equal(statusView((await surveyForClient(client.id, newCode))!).replaces, oldCode);
  // the survey id now finds the new one; the old one is still found by its own design id
  assert.equal((await surveyForClient(client.id, `${TAG}-site`))!.code, newCode);
  assert.equal((await surveyForClient(client.id, oldCode.toLowerCase()))!.code, oldCode);
  assert.equal((await latestForSurvey(`${TAG}-site`))!.code, newCode);
  // PVERP's progress webhook: the old one cancelled (reason, replacedBy), the new one received (replaces)
  const was = (await progress(o.id)).at(-1)!;
  assert.equal(was.event, "design.cancelled");
  assert.deepEqual([(was.payload as { reason: string }).reason, (was.payload as { replacedBy: string }).replacedBy], [`Replaced by ${newCode}`, newCode]);
  const got = (await progress(n.id)).at(-1)!;
  assert.equal(got.event, "design.received");
  assert.equal((got.payload as { replaces: string }).replaces, oldCode);
  // a plain re-send (without replaces) now goes to the new one, as before: same id, no new request
  const plain = await accept(request("site", { note: "A fresh design: the customer wants a bigger system." }));
  assert.equal(plain.status, 200);
  assert.equal(plain.body.designId, newCode);
  assert.equal(await db.surveyRequest.count({ where: { erpSurveyId: `${TAG}-site` } }), 2);
});

test("replaces retried: the request already made, never a duplicate", async () => {
  const old = await accept(request("retry"));
  const r = request("retry", { replaces: old.body.designId, note: "Second design" });
  const a = await accept(r);
  assert.equal(a.status, 202);
  const b = await accept(request("retry", { replaces: old.body.designId, note: "Second design" }));
  assert.equal(b.status, 200);
  assert.equal(b.body.designId, a.body.designId);
  assert.equal(b.body.replaces, old.body.designId);
  // another body with the same "replaces": refused, and it names the request that replaced it
  const c = await accept(request("retry", { replaces: old.body.designId, note: "Changed my mind" }));
  assert.equal(c.status, 409);
  assert.equal(c.body.replacedBy, a.body.designId);
  // the same replace sent twice at the same moment: one new request
  const [x, y] = await Promise.all([accept(request("retry", { replaces: a.body.designId })), accept(request("retry", { replaces: a.body.designId }))]);
  assert.deepEqual([x.status, y.status].sort(), [200, 202]);
  assert.equal(x.body.designId, y.body.designId);
  assert.equal(await db.surveyRequest.count({ where: { erpSurveyId: `${TAG}-retry` } }), 3);
});

test("replaces refused: another survey, another connection's request, an unknown id", async () => {
  const a = await accept(request("one"));
  await accept(request("two"));
  const wrong = await accept(request("two", { replaces: a.body.designId }));
  assert.equal(wrong.status, 422);
  assert.match(String(wrong.body.error), /is for survey .*-one, not .*-two/);
  const theirs = await accept(request("theirs"), other);
  assert.equal(theirs.status, 202);
  const cross = await accept(request("theirs", { replaces: theirs.body.designId }));
  assert.equal(cross.status, 422); // answered like an unknown id: nothing about the other connection
  assert.match(String(cross.body.error), /no design request .* on this connection/);
  assert.equal((await row(String(theirs.body.designId))).status, "ROUTED_TO_HUMAN");
  const unknown = await accept(request("one", { replaces: "DR-1999-999999" }));
  assert.equal(unknown.status, 422);
  assert.equal(await db.surveyRequest.count({ where: { erpSurveyId: { in: [`${TAG}-one`, `${TAG}-two`] } } }), 2);
});

test("reopen a cancelled request: same id, same designer, PVERP told it is open again", async () => {
  const res = await accept(request("cancelled"));
  const code = String(res.body.designId);
  const s = await row(code);
  await db.surveyRequest.update({ where: { id: s.id }, data: { assigneeId: designerA.id } });
  await setSurveyStatus(s.id, "CANCELLED", "erp", "Customer away", { cancelledReason: "Customer away" });
  const r = await reopenDesign(client.id, code, "PVERP", { reason: "Customer is back", note: "Same roof" });
  assert.equal(r.status, 200);
  assert.equal(r.body.reopened, true);
  assert.equal(r.body.designId, code);
  assert.equal(r.body.status, "ROUTED_TO_HUMAN");
  const after = await db.surveyRequest.findUniqueOrThrow({ where: { id: s.id }, include: { events: { orderBy: { createdAt: "desc" }, take: 1 } } });
  assert.equal(after.cancelledReason, null);
  assert.equal(after.assigneeId, designerA.id);
  assert.equal(after.events[0].note, "Reopened by PVERP: Customer is back — Same roof");
  const ev = (await progress(s.id)).at(-1)!;
  assert.equal(ev.event, "design.received");
  assert.deepEqual([(ev.payload as { reopened: boolean }).reopened, (ev.payload as { reason: string }).reason], [true, "Customer is back"]);
  // open already: answered unchanged
  const before = await row(code);
  const again = await reopenDesign(client.id, code, "PVERP", { reason: "Again" });
  assert.equal(again.status, 200);
  assert.equal(again.body.reopened, false);
  assert.equal((await row(code)).updatedAt.getTime(), before.updatedAt.getTime());
  // cancelled again, then two reopens at the same moment: reopened once, one event, one webhook
  await setSurveyStatus((await row(code)).id, "CANCELLED", "erp", "Paused");
  const both = await Promise.all([1, 2].map(() => reopenDesign(client.id, code, "PVERP", { reason: "Twice at once" })));
  assert.deepEqual(both.map((x) => x.body.reopened).sort(), [false, true]);
  assert.equal(await db.surveyEvent.count({ where: { survey: { code }, note: { startsWith: "Reopened by PVERP: Twice at once" } } }), 1);
});

test("reopen an approved design: REVISION, approved version and approval untouched, final files kept, PVERP told", async () => {
  const res = await accept(request("approved"));
  const code = String(res.body.designId);
  const s = await row(code);
  const { project, version, approval } = await approvedProject(s.id, "APPROVED");
  const deliverables = { version: 1, approvedAt: "2026-12-20T10:00:00+05:30", recordHash: `sha256:${"b".repeat(64)}`, summary: {}, files: [] };
  await db.surveyRequest.update({ where: { id: s.id }, data: { status: "FINAL_READY", deliverables } });
  await statusChanged(s.id); // its last step for PVERP
  const r = await reopenDesign(client.id, code, "PVERP", { reason: "Customer wants two more panels" });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "REVISION");
  assert.equal((await db.project.findUniqueOrThrow({ where: { id: project.id } })).status, "COMMENTS_PENDING"); // new versions can be made
  const v = await db.designVersion.findUniqueOrThrow({ where: { id: version.id } });
  assert.equal(v.lockedAt?.getTime(), version.lockedAt?.getTime()); // still locked
  assert.deepEqual(await db.approval.findUniqueOrThrow({ where: { id: approval!.id } }), approval);
  assert.deepEqual((await row(code)).deliverables, deliverables);
  const ev = (await progress(s.id)).at(-1)!;
  assert.equal(ev.event, "design.customer_rejected");
  assert.deepEqual([(ev.payload as { reopened: boolean }).reopened, (ev.payload as { reason: string }).reason], [true, "Customer wants two more panels"]);
  assert.ok(await db.projectEvent.findFirst({ where: { projectId: project.id, type: "design.reopened" } }));
  // following the project keeps it in REVISION, and the earlier approval's final job does not run again
  await syncSurveys(project.id);
  await buildFinal(s.id);
  assert.equal((await row(code)).status, "REVISION");
  assert.deepEqual((await row(code)).deliverables, deliverables);
});

test("reopen a design with the customer: REVISION; a replaced request cannot be reopened", async () => {
  const res = await accept(request("sent"));
  const code = String(res.body.designId);
  const s = await row(code);
  const { project } = await approvedProject(s.id, "SENT_TO_CUSTOMER");
  await syncSurveys(project.id);
  assert.equal((await row(code)).status, "SENT_TO_CUSTOMER");
  const r = await reopenDesign(client.id, code, "PVERP", { reason: "Site changed" });
  assert.equal(r.body.status, "REVISION");
  assert.equal((await db.project.findUniqueOrThrow({ where: { id: project.id } })).status, "COMMENTS_PENDING");

  const n = await accept(request("sent", { replaces: code }));
  assert.equal(n.status, 202);
  const refused = await reopenDesign(client.id, code, "PVERP", { reason: "Try" });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.replacedBy, n.body.designId);
  assert.equal((await reopenDesign(other.id, String(n.body.designId), "Other", { reason: "Not theirs" })).status, 404);
});

test("reopen when its designer has left: the next designer in turn", async () => {
  const res = await accept(request("left"));
  const code = String(res.body.designId);
  const s = await row(code);
  const gone = await db.user.create({ data: { name: "Gone Designer", email: `gone.${TAG}@test.local`, role: "DESIGNER", inRotation: false, active: false, passwordHash: "x" } });
  const next = await db.user.create({ data: { name: "Next Designer", email: `next.${TAG}@test.local`, role: "DESIGNER", inRotation: false, passwordHash: "x" } });
  ids.users.push(gone.id, next.id);
  await db.surveyRequest.update({ where: { id: s.id }, data: { assigneeId: gone.id, status: "CANCELLED" } });
  await db.user.update({ where: { id: next.id }, data: { inRotation: true } }); // in the turn only for this step
  try {
    await reopenDesign(client.id, code, "PVERP", { reason: "Back on" });
  } finally {
    await db.user.update({ where: { id: next.id }, data: { inRotation: false } });
  }
  const a = (await row(code)).assigneeId;
  assert.notEqual(a, gone.id);
  const u = await db.user.findUniqueOrThrow({ where: { id: a! } });
  assert.ok(u.active && u.role === "DESIGNER");
});

test("Idempotency-Key: same key and body → the first answer, once; another body → 422; 5xx not kept; 24 h", async () => {
  let runs = 0;
  const req = (body: string, key = `idem-${TAG}-1`, path = "/design-requests") => new Request(`http://portal.test/api/erp/v1${path}`, { method: "POST", headers: { "idempotency-key": key }, body });
  const run = (status = 202) => async () => { runs++; return Response.json({ designId: `DR-T-${runs}` }, { status }); };
  const raw = (s: string) => Buffer.from(s);
  const a = await withIdempotency(req('{"a":1,"b":2}'), client, raw('{"a":1,"b":2}'), run());
  assert.equal(a.status, 202);
  // same body (keys in another order, other spacing): the stored answer, nothing done again
  const b = await withIdempotency(req('{ "b": 2, "a": 1 }'), client, raw('{ "b": 2, "a": 1 }'), run());
  assert.equal(b.status, 202);
  assert.deepEqual(await b.json(), { designId: "DR-T-1" });
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  assert.equal(runs, 1);
  const c = await withIdempotency(req('{"a":1,"b":3}'), client, raw('{"a":1,"b":3}'), run());
  assert.equal(c.status, 422);
  assert.equal((await c.json() as { error: string }).error, "Idempotency-Key reused with a different body");
  // another path with the same key is another call
  assert.equal((await withIdempotency(req('{"a":1,"b":2}', `idem-${TAG}-1`, "/design-requests/DR-T-1/cancel"), client, raw('{"a":1,"b":2}'), run())).status, 422);
  // each connection has its own keys
  assert.equal((await withIdempotency(req('{"a":1,"b":2}'), other, raw('{"a":1,"b":2}'), run())).status, 202);
  assert.equal(runs, 2);
  // no key: as before, every call runs
  await withIdempotency(new Request("http://portal.test/x", { method: "POST", body: "{}" }), client, raw("{}"), run());
  assert.equal(runs, 3);
  // a 5xx is not kept: the retry with the same key runs
  await withIdempotency(req("{}", `idem-${TAG}-5xx`), client, raw("{}"), run(500));
  const ok = await withIdempotency(req("{}", `idem-${TAG}-5xx`), client, raw("{}"), run());
  assert.equal(ok.status, 202);
  assert.equal(runs, 5);
  // after 24 hours the key is new again, and the clean-up deletes old keys
  await db.erpIdempotency.updateMany({ where: { erpClientId: client.id, key: `idem-${TAG}-1` }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
  assert.equal((await withIdempotency(req('{"a":1,"b":3}'), client, raw('{"a":1,"b":3}'), run())).status, 202);
  assert.equal(runs, 6);
  await db.erpIdempotency.updateMany({ where: { erpClientId: client.id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
  await pruneIdempotency();
  assert.equal(await db.erpIdempotency.count({ where: { erpClientId: client.id } }), 0);
  assert.equal((await withIdempotency(req("{}", "bad key with spaces"), client, raw("{}"), run())).status, 400);
  // a call cut off mid-way (server restart) leaves its key "running": after RUNNING_MS it is free again
  await db.erpIdempotency.create({ data: { erpClientId: client.id, key: `idem-${TAG}-cut`, requestHash: "0".repeat(64), path: "/x" } });
  assert.equal((await withIdempotency(req("{}", `idem-${TAG}-cut`), client, raw("{}"), run())).status, 422); // just started, other body
  await db.erpIdempotency.updateMany({ where: { erpClientId: client.id, key: `idem-${TAG}-cut` }, data: { createdAt: new Date(Date.now() - RUNNING_MS - 1000) } });
  assert.equal((await withIdempotency(req("{}", `idem-${TAG}-cut`), client, raw("{}"), run())).status, 202);
  assert.equal(callHash("POST", "/x", raw('{"b":1,"a":2}')), callHash("post", "/x", raw('{"a":2, "b":1}')));
});

test("routes: Idempotency-Key on create, reopen and cancel; GET by design id and the list still work", async () => {
  const base = await accept(request("route"));
  const code = String(base.body.designId);
  // create: a refused "replaces" with a key, sent twice: the same 422, the second from the store
  const bad = { ...request("route-x"), replaces: code };
  const k = { "idempotency-key": `k-${TAG}-create` };
  const r1 = await createRoute(call("/design-requests", "POST", bad, k));
  const r2 = await createRoute(call("/design-requests", "POST", bad, k));
  assert.equal(r1.status, 422);
  assert.equal(r2.status, 422);
  assert.deepEqual(await r2.json(), await r1.json());
  assert.equal(r2.headers.get("idempotent-replayed"), "true");
  const r3 = await createRoute(call("/design-requests", "POST", { ...bad, note: "other" }, k));
  assert.equal(r3.status, 422);
  assert.equal(((await r3.json()) as { error: string }).error, "Idempotency-Key reused with a different body");
  // reopen: the reason is required
  const params = { params: Promise.resolve({ designId: code }) };
  const nr = await reopenRoute(call(`/design-requests/${code}/reopen`, "POST", {}), params);
  assert.equal(nr.status, 400);
  // cancel with a key, twice: cancelled once (one event), the same answer
  const ck = { "idempotency-key": `k-${TAG}-cancel` };
  const c1 = await cancelRoute(call(`/design-requests/${code}/cancel`, "POST", { reason: "Invented reason" }, ck), { params: Promise.resolve({ designId: code }) });
  const c2 = await cancelRoute(call(`/design-requests/${code}/cancel`, "POST", { reason: "Invented reason" }, ck), { params: Promise.resolve({ designId: code }) });
  assert.equal(c1.status, 200);
  assert.deepEqual(await c2.json(), await c1.json());
  assert.equal(await db.surveyEvent.count({ where: { survey: { code }, status: "CANCELLED" } }), 1);
  // GET by design id and by survey id
  const g = await trackRoute(call(`/design-requests/${code}?include=history`, "GET"), params);
  assert.equal(g.status, 200);
  const body = await g.json() as { designId: string; status: string; replaces: null; replacedBy: null; history: unknown[] };
  assert.deepEqual([body.designId, body.status, body.replaces, body.replacedBy], [code, "CANCELLED", null, null]);
  assert.ok(body.history.length >= 2);
  const bySurvey = await trackRoute(call(`/design-requests/${TAG}-route`, "GET"), { params: Promise.resolve({ designId: `${TAG}-route` }) });
  assert.equal(((await bySurvey.json()) as { designId: string }).designId, code);
  // the list (GET /surveys and GET /design-requests): every request, old and new, each once under its own id
  const l = await listRoute(call(`/surveys?updatedSince=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}&limit=200`, "GET"));
  assert.equal(l.status, 200);
  const items = ((await l.json()) as { items: { designId: string }[] }).items.map((i) => i.designId);
  const mine = await listForClient(client.id, {}, 500);
  assert.equal(new Set(items).size, items.length);
  assert.ok(items.includes(code));
  assert.ok(mine.some((m) => m.replacedBy) && mine.some((m) => m.replaces));
  // another connection's key cannot see it
  assert.equal((await trackRoute(call(`/design-requests/${code}`, "GET", undefined, {}, OTHER_KEY), params)).status, 404);
});

test("the survey is still read from PVERP for the new design id (the site-survey URL names it)", async () => {
  const old = await accept(request("live"));
  const n = await accept(request("live", { replaces: old.body.designId }));
  const s = await row(String(n.body.designId));
  const c = { ...client, surveyUrl: null };
  assert.equal(surveyAddress(c, s), `https://pverp.invalid/api/external/evergreen-design/requests/${s.code}`);
  // a Site-survey URL with {erpSurveyId}: the same survey, whichever request
  const t = { ...client, surveyUrl: "/api/surveys/{erpSurveyId}" };
  assert.equal(surveyAddress(t, s), `https://pverp.invalid/api/surveys/${TAG}-live`);
  assert.equal(surveyAddress(t, await row(String(old.body.designId))), `https://pverp.invalid/api/surveys/${TAG}-live`);
});
