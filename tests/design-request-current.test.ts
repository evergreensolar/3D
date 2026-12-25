// One survey, many design requests (the original and re-applies with "replaces"): every answer and webhook names
// the request that counts ("current") and says whether this one was replaced ("superseded"). Like the real case:
// the original (design v2 with the customer) replaced, three quick re-applies, the newest approved by the customer.
// No approval is ever put on the older requests. Invented customers, ids and keys only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { acceptDesignRequest, designRequestSchema } from "@/lib/erp/live";
import { progressBody, reopenDesign, resendCurrentStatus, statusChanged, syncSurveys, webhookBody } from "@/lib/erp/service";
import { chainFieldsFor } from "@/lib/erp/lookup";
import { hashKey } from "@/lib/erp/sign";
import { sealToken } from "@/lib/erp/pverp";
import { GET as trackRoute } from "@/app/api/erp/v1/design-requests/[designId]/route";
import { POST as cancelRoute } from "@/app/api/erp/v1/design-requests/[designId]/cancel/route";
import { GET as listRoute } from "@/app/api/erp/v1/surveys/route";

const TAG = `cu${Date.now().toString(36)}`;
const KEY = `evg_test_${TAG}_invented_key_0000000000`;
const SURVEY = `${TAG}-real`;
const noAi = async () => ({ ok: false, why: "off in tests" });
const ids: { users: string[]; projects: string[]; clients: string[] } = { users: [], projects: [], clients: [] };
let client: Awaited<ReturnType<typeof db.erpClient.create>>;
let designer: { id: string }, head: { id: string }, admin: { id: string };
const chain: string[] = []; // design ids, oldest first

const request = (o: Record<string, unknown> = {}) => designRequestSchema.parse({
  erpSurveyId: SURVEY,
  customer: { name: "Invented Customer", mobile: "9800000031", address: "9 Sample Road, Exampletown 700100", lat: 22.57, lng: 88.43 },
  system: { type: "ON_GRID", capacityKw: 3.3 },
  roof: { type: "RCC", floors: 2 },
  note: "Invented note.",
  ...o,
});
const accept = (r: ReturnType<typeof request>) => acceptDesignRequest(client, r, noAi, (id) => statusChanged(id));
const row = (code: string) => db.surveyRequest.findUniqueOrThrow({ where: { code } });
const call = (url: string, method = "GET", body?: unknown) =>
  new Request(`http://portal.test/api/erp/v1${url}`, { method, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const get = async (id: string) => {
  const r = await trackRoute(call(`/design-requests/${id}`), { params: Promise.resolve({ designId: id }) });
  assert.equal(r.status, 200);
  return r.json() as Promise<Record<string, unknown> & { current: { designId: string; status: string; customerStatus: string; designVersion: number | null }; superseded: boolean }>;
};
const deliveries = (code: string) => db.erpDelivery.findMany({ where: { survey: { code } }, orderBy: { createdAt: "asc" } });

/** A project linked to the request, with design versions 1..n (READY), the last one sent / approved (invented). */
async function project(surveyId: string, status: "SENT_TO_CUSTOMER" | "APPROVED", versions: number) {
  const n = ids.projects.length + 1;
  const p = await db.project.create({ data: { code: `EGS-${TAG}-${n}`, status, customerName: "Invented Customer", customerMobile: "+919800000031", address: "9 Sample Road", latitude: 22.57, longitude: 88.43, shareToken: `share-${TAG}-${n}`, sentToCustomerAt: new Date(), designerId: designer.id, createdById: admin.id } });
  ids.projects.push(p.id);
  for (let v = 1; v <= versions; v++) {
    const dv = await db.designVersion.create({ data: { projectId: p.id, number: v, status: "READY", originalKey: `x/${TAG}-${n}-${v}.glb`, originalFormat: "GLB", originalFilename: "invented.glb", originalBytes: 10, uploadedById: admin.id, lockedAt: status === "APPROVED" && v === versions ? new Date() : null } });
    if (status === "APPROVED" && v === versions) {
      const otp = await db.otpChallenge.create({ data: { projectId: p.id, mobile: "+919800000031", purpose: "APPROVAL", codeHash: "h", expiresAt: new Date(), consumedAt: new Date() } });
      await db.approval.create({ data: { projectId: p.id, versionId: dv.id, versionNumber: v, customerName: "Invented Customer", customerMobile: "+919800000031", consentText: "I approve (invented)", videoKey: `x/${TAG}.webm`, videoMime: "video/webm", videoBytes: 1, videoSha256: "a".repeat(64), recordHash: "b".repeat(64), otpChallengeId: otp.id } });
    }
  }
  await db.surveyRequest.update({ where: { id: surveyId }, data: { projectId: p.id, assigneeId: designer.id } });
  await syncSurveys(p.id);
  return p;
}

before(async () => {
  const mk = async (name: string, role: "DESIGNER" | "DESIGN_HEAD" | "ADMIN") => {
    const u = await db.user.create({ data: { name, email: `${name.toLowerCase().replace(/\s/g, ".")}.${TAG}@test.local`, role, inRotation: false, passwordHash: "x" }, select: { id: true } });
    ids.users.push(u.id);
    return u;
  };
  designer = await mk("Dev Current", "DESIGNER");
  head = await mk("Head Current", "DESIGN_HEAD");
  admin = await mk("Admin Current", "ADMIN");
  client = await db.erpClient.create({ data: { name: `PVERP ${TAG}`, apiKeyHash: hashKey(KEY), apiKeyPrefix: "evg_test", signingSecret: "s".repeat(64), testOpenUntil: new Date(Date.now() + 3600_000), baseUrl: "https://pverp.invalid", ...sealToken("pverp_evg_invented_token_for_tests") } });
  ids.clients.push(client.id);

  // the original: design version 2 is with the customer, then PVERP re-applies (replaces) it
  const first = await accept(request());
  assert.equal(first.status, 202);
  chain.push(String(first.body.designId));
  await project((await row(chain[0])).id, "SENT_TO_CUSTOMER", 2);
  assert.equal((await row(chain[0])).status, "SENT_TO_CUSTOMER");
  // four re-applies, one after the other, each replacing the newest
  for (let i = 1; i <= 4; i++) {
    const r = await accept(request({ replaces: chain[i - 1], note: `Re-apply ${i} (invented)` }));
    assert.equal(r.status, 202);
    assert.equal(r.body.superseded, false); // when made, the new one is the current one
    assert.equal((r.body.current as { designId: string }).designId, r.body.designId);
    chain.push(String(r.body.designId));
  }
  // the newest: the customer approves its version 1
  await project((await row(chain[4])).id, "APPROVED", 1);
});

after(async () => {
  const rows = await db.surveyRequest.findMany({ where: { erpSurveyId: { startsWith: TAG } }, select: { id: true } });
  for (const r of rows) await db.job.deleteMany({ where: { type: "erp_final", payload: { path: "$.surveyId", equals: r.id } } });
  await db.surveyRequest.updateMany({ where: { erpSurveyId: { startsWith: TAG } }, data: { replacesId: null } });
  await db.surveyRequest.deleteMany({ where: { erpSurveyId: { startsWith: TAG } } });
  await db.approval.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.apiLog.deleteMany({ where: { erpClientId: { in: ids.clients } } });
  await db.erpClient.deleteMany({ where: { id: { in: ids.clients } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
  await db.$disconnect();
});

test("the chain is as in the real case: four closed as replaced, the newest approved; no approval faked", async () => {
  const rows = await Promise.all(chain.map(row));
  assert.deepEqual(rows.map((r) => r.surveySeq), [0, 1, 2, 3, 4]);
  assert.deepEqual(rows.map((r) => r.status), ["CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED", "APPROVED"]);
  for (let i = 0; i < 4; i++) assert.equal(rows[i].cancelledReason, `Replaced by ${chain[i + 1]}`);
  // the original's project and its version 2 are left as they were (not approved)
  const p0 = await db.project.findUniqueOrThrow({ where: { id: rows[0].projectId! }, include: { approvals: true } });
  assert.equal(p0.status, "SENT_TO_CUSTOMER");
  assert.equal(p0.approvals.length, 0);
});

test("GET on each older id: superseded, and current is the approved request", async () => {
  for (let i = 0; i < 4; i++) {
    const b = await get(chain[i]);
    assert.equal(b.designId, chain[i]);
    assert.equal(b.status, "CANCELLED"); // its own status is unchanged
    assert.equal(b.replacedBy, chain[i + 1]);
    assert.equal(b.superseded, true);
    assert.deepEqual(b.current, { designId: chain[4], status: "APPROVED", customerStatus: "APPROVED", designVersion: 1 });
  }
  // the original's own design version stays its own
  assert.equal((await get(chain[0])).designVersion, 2);
  // the approved one: not superseded, current is itself
  const a = await get(chain[4]);
  assert.equal(a.superseded, false);
  assert.equal(a.status, "APPROVED");
  assert.equal(a.replaces, chain[3]);
  assert.deepEqual(a.current, { designId: chain[4], status: "APPROVED", customerStatus: "APPROVED", designVersion: 1 });
  // by the survey id: the current one
  const s = await get(SURVEY);
  assert.equal(s.designId, chain[4]);
  assert.equal(s.superseded, false);
});

test("the list (GET /surveys, /design-requests): every request with current and superseded", async () => {
  const r = await listRoute(call(`/surveys?updatedSince=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}&limit=200`));
  assert.equal(r.status, 200);
  const items = ((await r.json()) as { items: { designId: string; superseded: boolean; current: { designId: string; status: string } }[] }).items.filter((i) => chain.includes(i.designId));
  assert.equal(items.length, 5);
  for (const it of items) {
    assert.equal(it.current.designId, chain[4]);
    assert.equal(it.current.status, "APPROVED");
    assert.equal(it.superseded, it.designId !== chain[4]);
  }
  // one lookup for many: the same answer
  const rows = await Promise.all(chain.map(row));
  const m = await chainFieldsFor(rows);
  assert.deepEqual(rows.map((x) => m.get(x.id)!.superseded), [true, true, true, true, false]);
});

test("POST answers: a retried replace, cancel and reopen on an old id name the current request", async () => {
  // the first re-apply sent again (a retry): its own request, now superseded, current = the approved one
  const again = await accept(request({ replaces: chain[0], note: "Re-apply 1 (invented)" }));
  assert.equal(again.status, 200);
  assert.equal(again.body.designId, chain[1]);
  assert.equal(again.body.superseded, true);
  assert.deepEqual(again.body.current, { designId: chain[4], status: "APPROVED", customerStatus: "APPROVED", designVersion: 1 });
  // the same replace with other details: refused, and the answer names the current request
  const other = await accept(request({ replaces: chain[0], note: "Something else (invented)" }));
  assert.equal(other.status, 409);
  assert.equal((other.body.current as { designId: string }).designId, chain[4]);
  assert.equal(other.body.superseded, true); // about the request it names (designId: the one that replaced it), itself replaced since
  // cancel on an old (replaced) id: closed already; the answer says it is superseded
  const c = await cancelRoute(call(`/design-requests/${chain[2]}/cancel`, "POST", { reason: "Invented" }), { params: Promise.resolve({ designId: chain[2] }) });
  assert.equal(c.status, 200);
  const cb = await c.json() as { superseded: boolean; current: { designId: string } };
  assert.equal(cb.superseded, true);
  assert.equal(cb.current.designId, chain[4]);
  // reopen on an old id: refused (409), pointing at the current request
  const ro = await reopenDesign(client.id, chain[3], "PVERP", { reason: "Invented" });
  assert.equal(ro.status, 409);
  assert.equal((ro.body.current as { designId: string; status: string }).designId, chain[4]);
  assert.equal(ro.body.superseded, true);
  // a plain request for the survey: as before (the newest is approved), with nothing changed on the old ones
  const plain = await accept(request());
  assert.equal(plain.status, 409);
  assert.equal(plain.body.designId, chain[4]);
  assert.equal(plain.body.superseded, false);
  assert.equal((plain.body.current as { designId: string }).designId, chain[4]);
  assert.equal((await row(chain[0])).status, "CANCELLED");
  // final files asked for on an old id: 409 (not approved), and the answer points at the current request
  const { GET: filesRoute } = await import("@/app/api/erp/v1/design-requests/[designId]/deliverables/route");
  const f = await filesRoute(call(`/design-requests/${chain[0]}/deliverables`), { params: Promise.resolve({ designId: chain[0] }) });
  assert.equal(f.status, 409);
  const fb = await f.json() as { superseded: boolean; current: { designId: string } };
  assert.deepEqual([fb.superseded, fb.current.designId], [true, chain[4]]);
});

test("another connection's requests under the same survey id never count for this one", async () => {
  const other = await db.erpClient.create({ data: { name: `PVERP ${TAG} other`, apiKeyHash: hashKey(`${KEY}_other`), apiKeyPrefix: "evg_test", signingSecret: "t".repeat(64) } });
  ids.clients.push(other.id);
  const o = await db.surveyRequest.create({ data: { code: `ZZ-${TAG.toUpperCase()}-O`, erpClientId: other.id, erpSurveyId: SURVEY, surveySeq: 9, payloadHash: "x", liveDetails: true, status: "RECEIVED", route: "HUMAN", routeReason: "RCC_SIMPLE", routeNote: "invented", customerName: "Invented Other", customerMobile: "9800000032", address: "1 Other Road", latitude: 22, longitude: 88, roofType: "RCC", capacityKw: 2 } });
  try {
    for (const id of [chain[0], chain[4]]) assert.equal((await get(id)).current.designId, chain[4]);
    const m = await chainFieldsFor([...(await Promise.all(chain.map(row))), o]);
    assert.deepEqual([m.get(o.id)!.current.designId, m.get(o.id)!.superseded], [o.code, false]);
    assert.equal(m.get((await row(chain[0])).id)!.current.designId, chain[4]);
  } finally {
    await db.surveyRequest.delete({ where: { id: o.id } });
  }
});

test("webhooks: built when sent, they carry current and superseded; no extra events for the older ones", async () => {
  for (let i = 0; i < 4; i++) {
    const ds = await deliveries(chain[i]);
    const cancelled = ds.filter((d) => d.event === "design.cancelled");
    assert.equal(cancelled.length, 1); // one design.cancelled each, from the replace; none when the newest was approved
    const b = JSON.parse((await progressBody(cancelled[0])).body);
    assert.equal(b.designId, chain[i]);
    assert.equal(b.replacedBy, chain[i + 1]);
    assert.equal(b.superseded, true);
    assert.deepEqual(b.current, { designId: chain[4], status: "APPROVED", customerStatus: "APPROVED", designVersion: 1 });
    assert.ok(!ds.some((d) => d.event === "design.customer_approved"));
  }
  const approved = (await deliveries(chain[4])).filter((d) => d.event === "design.customer_approved");
  assert.equal(approved.length, 1);
  const a = JSON.parse((await progressBody(approved[0])).body);
  assert.deepEqual([a.event, a.status, a.replaces, a.superseded, a.current.designId], ["design.customer_approved", "APPROVED", chain[3], false, chain[4]]);
  // the ERP's own webhook URL (survey.status_changed, design.final_ready): the same two fields
  const s0 = await row(chain[0]);
  const st = JSON.parse(await webhookBody({ eventId: "evt_invented_1", event: "survey.status_changed", surveyId: s0.id, payload: { designId: chain[0] } }));
  assert.deepEqual([st.superseded, st.current.designId], [true, chain[4]]);
  const s4 = await row(chain[4]);
  await db.surveyRequest.update({ where: { id: s4.id }, data: { deliverables: { version: 1, approvedAt: "2026-12-20T10:00:00+05:30", recordHash: `sha256:${"b".repeat(64)}`, summary: {}, files: [] } } });
  const fin = JSON.parse(await webhookBody({ eventId: "evt_invented_2", event: "design.final_ready", surveyId: s4.id, payload: {} }));
  assert.deepEqual([fin.designId, fin.superseded, fin.current.status], [chain[4], false, "APPROVED"]);
  await db.surveyRequest.update({ where: { id: s4.id }, data: { deliverables: Prisma.DbNull } });
});

test("resend the current status: admins only; from an old id it sends the approved request's event again", async () => {
  const s0 = await row(chain[0]);
  const before = await db.erpDelivery.count({ where: { survey: { erpSurveyId: SURVEY } } });
  for (const who of [{ id: designer.id, role: "DESIGNER" as const }, { id: head.id, role: "DESIGN_HEAD" as const }, { id: admin.id, role: "SALES" as const }]) {
    const r = await resendCurrentStatus(s0.id, who);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.status, 403);
  }
  assert.equal(await db.erpDelivery.count({ where: { survey: { erpSurveyId: SURVEY } } }), before);
  const firstEvent = (await deliveries(chain[4])).filter((d) => d.event === "design.customer_approved")[0];
  const r = await resendCurrentStatus(s0.id, { id: admin.id, role: "ADMIN" });
  assert.ok(r.ok);
  assert.deepEqual([r.designId, r.status, r.events], [chain[4], "APPROVED", ["design.customer_approved"]]);
  // one new delivery, on the approved request only, with a new event id and the same payload shape
  assert.equal(await db.erpDelivery.count({ where: { survey: { erpSurveyId: SURVEY } } }), before + 1);
  const all = (await deliveries(chain[4])).filter((d) => d.event === "design.customer_approved");
  assert.equal(all.length, 2);
  const again = all[1];
  assert.notEqual(again.eventId, firstEvent.eventId);
  assert.equal(again.status, "PENDING");
  const b = JSON.parse((await progressBody(again)).body);
  assert.deepEqual([b.designId, b.status, b.customerStatus, b.designVersion, b.replaces, b.resent, b.superseded, b.current.designId], [chain[4], "APPROVED", "APPROVED", 1, chain[3], true, false, chain[4]]);
  // logged on both requests, by the admin
  const note = (await db.surveyEvent.findMany({ where: { survey: { code: { in: [chain[0], chain[4]] } }, by: `user:${admin.id}` } })).map((e) => e.note);
  assert.equal(note.length, 2);
  assert.match(note[0]!, new RegExp(`sent to the ERP again \\(from ${chain[0]}\\): ${chain[4]} APPROVED · design.customer_approved`));
  // nothing changed on the older requests
  assert.equal((await row(chain[0])).status, "CANCELLED");
});
