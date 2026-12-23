// Who asked for a design in PVERP: kept in requestNote on accept, read back (or from the API log for older
// requests), and matched to the synced sales team. Invented names and ids only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { acceptDesignRequest, designRequestSchema } from "@/lib/erp/live";
import { canonical } from "@/lib/erp/schema";
import { readFileSync } from "node:fs";
import { requesterFromLogRow, requesterFromNote, requesterFromSurvey, requesterLabel, requesterLine, requesterOf, salesPersonFor, salesPersonOf, usersByErpId, withSurveyRequester } from "@/lib/erp/requester";
import { withTeamNames } from "@/lib/erp/survey-report";

const TAG = `rq${Date.now().toString(36)}`;
const ids: { users: string[]; surveys: string[]; logs: string[]; client: string | null } = { users: [], surveys: [], logs: [], client: null };
let pointer: unknown = null;
let client: Awaited<ReturnType<typeof db.erpClient.create>>;
const SELLER = `${TAG}-u-seller`, PARTNER = `${TAG}-u-partner`, NOBODY = `${TAG}-u-nobody`;
const noAi = async () => ({ ok: false, why: "off in tests" });
const noop = async () => {};

const request = (n: string, by?: Record<string, unknown>) => designRequestSchema.parse({
  erpSurveyId: `${TAG}-${n}`,
  customer: { name: "Invented Customer", mobile: "9800000011", address: "1 Sample Road, Testpur 700001", lat: 22.5, lng: 88.3 },
  system: { type: "ON_GRID", capacityKw: 3.72 },
  roof: { type: "RCC", floors: 2 },
  note: "Customer wants it this week.",
  ...(by ? { requestedBy: by } : {}),
});

before(async () => {
  pointer = (await db.appSetting.findUnique({ where: { key: "designRotation" } }))?.value ?? null;
  client = await db.erpClient.create({ data: { name: `Test ERP ${TAG}`, apiKeyHash: `hash-${TAG}`, apiKeyPrefix: "test", signingSecret: "s" } });
  ids.client = client.id;
  const mk = async (name: string, erpUserId: string, o: { channelPartner?: boolean; active?: boolean; phone?: string } = {}) =>
    ids.users.push((await db.user.create({ data: { name, email: `${erpUserId}@test.local`, phone: o.phone ?? null, role: "SALES", channelPartner: !!o.channelPartner, active: o.active ?? true, erpUserId, passwordHash: "x" } })).id);
  await mk("Test Seller", SELLER, { phone: "+919800000012" });
  await mk("Test Partner", PARTNER, { channelPartner: true, active: false });
});

after(async () => {
  await db.surveyRequest.deleteMany({ where: { OR: [{ id: { in: ids.surveys } }, { erpSurveyId: { startsWith: TAG } }] } });
  await db.apiLog.deleteMany({ where: { id: { in: ids.logs } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
  if (ids.client) await db.erpClient.deleteMany({ where: { id: ids.client } });
  if (pointer) await db.appSetting.upsert({ where: { key: "designRotation" }, create: { key: "designRotation", value: pointer as object }, update: { value: pointer as object } });
  else await db.appSetting.deleteMany({ where: { key: "designRotation" } });
  await db.$disconnect();
});

test("note line: name and id, id only, name only, nothing", () => {
  assert.equal(requesterLine("u-1", "Sample Seller"), "Requested by Sample Seller (PVERP user u-1)");
  assert.equal(requesterLine("u-1", null), "Requested by PVERP user u-1");
  assert.equal(requesterLine("  ", "Sample Seller"), "Requested by Sample Seller");
  assert.equal(requesterLine(null, undefined), null);
  // a name with line breaks stays on one line, so the note reads back the same
  assert.equal(requesterLine("u-1", "Sample\nSeller"), "Requested by Sample Seller (PVERP user u-1)");
  assert.deepEqual(requesterFromNote(`x\n${requesterLine("u-1", "Sample\r\n  Seller")}`), { erpUserId: "u-1", name: "Sample Seller" });
});

test("the id and name are read back from requestNote, including the older format", () => {
  assert.deepEqual(requesterFromNote("Requested by PVERP user 0f0e0d0c-1111-2222-3333-444455556666"), { erpUserId: "0f0e0d0c-1111-2222-3333-444455556666", name: null });
  assert.deepEqual(requesterFromNote("Customer wants it soon.\nBackup: Power cuts a day 2\nRequested by Sample Seller (PVERP user u-9)"), { erpUserId: "u-9", name: "Sample Seller" });
  assert.deepEqual(requesterFromNote("Requested by Sample Seller (U-102)"), { erpUserId: "U-102", name: "Sample Seller" }); // before the change
  assert.deepEqual(requesterFromNote("Requested by Sample Seller"), { erpUserId: null, name: "Sample Seller" });
  // a name with a place in brackets is not an old-format id
  assert.deepEqual(requesterFromNote("Requested by Sample Seller (Testpur)"), { erpUserId: null, name: "Sample Seller (Testpur)" });
  assert.deepEqual(requesterFromNote("Requested by Sample Seller (Testpur) (PVERP user u-3)"), { erpUserId: "u-3", name: "Sample Seller (Testpur)" });
  assert.equal(requesterFromNote("Just a note"), null);
  assert.equal(requesterFromNote(null), null);
  const users = new Map([["u-9", { erpUserId: "u-9", name: "Synced Name", phone: null, email: null, kind: "SALES" as const, role: "SALES" as const, active: true }]]);
  assert.equal(requesterLabel("Requested by PVERP user u-9", users), "Synced Name");
  assert.equal(requesterLabel("Requested by PVERP user 0f0e0d0c-1111-2222-3333-444455556666", users), "PVERP user 0f0e0d0c…");
  assert.equal(requesterLabel("Requested by Sample Seller (PVERP user u-8)", users), "Sample Seller");
});

test("on accept the id is kept (named from the sales team); an identical re-send changes nothing", async () => {
  const r = request("a", { erpUserId: SELLER });
  const first = await acceptDesignRequest(client, r, noAi, noop);
  assert.equal(first.status, 202);
  const s = await db.surveyRequest.findFirstOrThrow({ where: { erpSurveyId: r.erpSurveyId }, orderBy: { surveySeq: "desc" } });
  ids.surveys.push(s.id);
  assert.equal(s.requestNote, `Customer wants it this week.\nRequested by Test Seller (PVERP user ${SELLER})`);
  // the idempotency hash is still the hash of what PVERP sent
  assert.equal(s.payloadHash, createHash("sha256").update(canonical(r)).digest("hex"));

  const again = await acceptDesignRequest(client, request("a", { erpUserId: SELLER }), noAi, noop);
  assert.equal(again.status, 200);
  assert.equal(again.body.designId, s.code);
  const s2 = await db.surveyRequest.findUniqueOrThrow({ where: { id: s.id } });
  assert.equal(s2.updatedAt.getTime(), s.updatedAt.getTime());
  assert.equal(s2.requestNote, s.requestNote);
  assert.equal(s2.payloadHash, s.payloadHash);

  // a changed request (another sales person, PVERP's own name) rewrites the line
  const changed = await acceptDesignRequest(client, request("a", { erpUserId: PARTNER, name: "Name From PVERP" }), noAi, noop);
  assert.equal(changed.status, 200);
  assert.match((await db.surveyRequest.findUniqueOrThrow({ where: { id: s.id } })).requestNote!, new RegExp(`\\nRequested by Name From PVERP \\(PVERP user ${PARTNER}\\)$`));

  // an id the portal does not know yet: only the id
  await acceptDesignRequest(client, request("b", { erpUserId: NOBODY }), noAi, noop);
  const b = await db.surveyRequest.findFirstOrThrow({ where: { erpSurveyId: `${TAG}-b` }, orderBy: { surveySeq: "desc" } });
  ids.surveys.push(b.id);
  assert.equal(b.requestNote, `Customer wants it this week.\nRequested by PVERP user ${NOBODY}`);
});

test("resolved: name, mobile, kind and active from the synced user; unresolved keeps the id", async () => {
  const s = await db.surveyRequest.findFirstOrThrow({ where: { erpSurveyId: `${TAG}-b` }, orderBy: { surveySeq: "desc" } });
  const p = await salesPersonFor(s);
  assert.deepEqual(p, { unresolved: true, erpUserId: NOBODY, name: null, source: "note" });

  const users = await usersByErpId([SELLER, PARTNER, NOBODY, null, SELLER]);
  assert.deepEqual([...users.keys()].sort(), [PARTNER, SELLER].sort());
  const seller = salesPersonOf({ erpUserId: SELLER, name: null, source: "note" }, users);
  assert.ok(seller && !seller.unresolved);
  assert.equal(seller.name, "Test Seller");
  assert.equal(seller.phone, "+919800000012");
  assert.equal(seller.email, `${SELLER}@test.local`);
  assert.equal(seller.kind, "SALES");
  assert.equal(seller.active, true);
  const partner = salesPersonOf({ erpUserId: PARTNER, name: "Name From PVERP", source: "log" }, users);
  assert.ok(partner && !partner.unresolved);
  assert.equal(partner.kind, "CHANNEL_PARTNER");
  assert.equal(partner.active, false);
  assert.equal(partner.name, "Test Partner"); // the portal's name for the account wins on the page
});

test("one logged request: matched by survey id or by design id, redacted and broken bodies ignored", () => {
  const s = { erpSurveyId: "SV-1", code: "DR-2026-000123" };
  const body = (o: unknown) => JSON.stringify(o, null, 2);
  assert.deepEqual(requesterFromLogRow({ reqBody: body({ erpSurveyId: "SV-1", requestedBy: { erpUserId: "u-1" } }), resBody: null }, s), { erpUserId: "u-1", name: null });
  // the log hides long ids: the survey id is gone, the answer's design id still matches
  assert.deepEqual(requesterFromLogRow({ reqBody: body({ erpSurveyId: "…hidden…", requestedBy: { erpUserId: "u-2", name: "Sample Seller" } }), resBody: body({ designId: "DR-2026-000123" }) }, s), { erpUserId: "u-2", name: "Sample Seller" });
  assert.equal(requesterFromLogRow({ reqBody: body({ erpSurveyId: "…hidden…", requestedBy: { erpUserId: "…hidden…" } }), resBody: body({ designId: "DR-2026-000123" }) }, s), null);
  assert.equal(requesterFromLogRow({ reqBody: body({ erpSurveyId: "SV-2", requestedBy: { erpUserId: "u-1" } }), resBody: null }, s), null);
  assert.equal(requesterFromLogRow({ reqBody: '{"erpSurveyId": "SV-1", "requestedBy": {\n… (cut: 99999 characters in all)', resBody: null }, s), null);
  assert.equal(requesterFromLogRow({ reqBody: "(120 bytes, application/x-www-form-urlencoded)", resBody: null }, s), null);
  assert.equal(requesterFromLogRow({ reqBody: body({ erpSurveyId: "SV-1" }), resBody: null }, s), null);
});

test("older requests: the newest logged design request for the survey names the sales person", async () => {
  const s = await db.surveyRequest.create({
    data: {
      code: `DR-${TAG}-9`, erpClientId: client.id, erpSurveyId: `${TAG}-old`, liveDetails: true, payloadHash: "h", status: "CANCELLED", route: "HUMAN", routeReason: "TEST", routeNote: "test",
      customerName: "Invented Customer", customerMobile: "+919800000011", address: "Testpur", latitude: 22.5, longitude: 88.3, roofType: "RCC", capacityKw: 3, requestNote: "Customer wants it this week.",
      createdAt: new Date(Date.now() - 3600_000),
    },
  });
  ids.surveys.push(s.id);
  const log = async (at: number, reqBody: string | null, resBody: string | null, o: { ok?: boolean; erpClientId?: string; url?: string } = {}) =>
    ids.logs.push((await db.apiLog.create({ data: { at: new Date(Date.now() - at), direction: "IN", erpClientId: o.erpClientId ?? client.id, what: "Ask for a design", method: "POST", url: o.url ?? "/api/erp/v1/design-requests", status: o.ok === false ? 400 : 202, ok: o.ok ?? true, ms: 5, reqBody, resBody } })).id);
  const body = (o: unknown) => JSON.stringify(o, null, 2);
  await log(3000_000, body({ erpSurveyId: s.erpSurveyId, requestedBy: { erpUserId: PARTNER } }), body({ designId: s.code }));
  await log(2000_000, body({ erpSurveyId: "…hidden…", requestedBy: { erpUserId: SELLER } }), body({ designId: s.code })); // newest good one
  await log(1000_000, body({ erpSurveyId: s.erpSurveyId, requestedBy: { erpUserId: NOBODY } }), body({ error: "Validation failed" }), { ok: false }); // refused: not used
  await log(900_000, "{ not json", body({ designId: s.code })); // broken body: ignored
  await log(800_000, body({ erpSurveyId: s.erpSurveyId, requestedBy: { erpUserId: NOBODY } }), null, { erpClientId: "another-erp" }); // another ERP
  await log(700_000, body({ erpSurveyId: s.erpSurveyId, requestedBy: { erpUserId: NOBODY } }), null, { url: `/api/erp/v1/design-requests/${s.code}/cancel` }); // not a request
  await log(-20 * 60_000, body({ erpSurveyId: s.erpSurveyId, requestedBy: { erpUserId: NOBODY } }), body({ designId: s.code })); // after its last change: an identical re-send at most

  assert.deepEqual(await requesterOf(s), { erpUserId: SELLER, name: null, source: "log" });
  const p = await salesPersonFor(s);
  assert.ok(p && !p.unresolved);
  assert.equal(p.name, "Test Seller");
  assert.equal(p.source, "log");

  // a request that came before any of those log rows: none of them count
  const later = await db.surveyRequest.update({ where: { id: s.id }, data: { createdAt: new Date() } });
  assert.equal(await requesterOf(later), null);
  // the note wins over the log; a request without an ERP has no sales person
  assert.deepEqual(await requesterOf({ ...s, requestNote: `x\nRequested by PVERP user ${PARTNER}` }), { erpUserId: PARTNER, name: null, source: "note" });
  assert.equal(await requesterOf({ ...s, erpClientId: null }), null);
});

test("survey report people sent with only an id are named from the team map", () => {
  const team = new Map([["u-5", { name: "Team Name", phone: "+919800000013" }]]);
  const people = [
    { name: null, mobile: null, email: null, erpUserId: "u-5", roles: ["Sales person"] },
    { name: "Named By PVERP", mobile: "9800000014", email: null, erpUserId: "u-5", roles: [] },
    { name: null, mobile: null, email: null, erpUserId: "u-6", roles: [] },
  ];
  const out = withTeamNames(people, team);
  assert.deepEqual(out[0], { name: "Team Name", mobile: "+919800000013", email: null, erpUserId: "u-5", roles: ["Sales person"], fromTeam: true });
  assert.equal(out[1], people[1]);
  assert.equal(out[2], people[2]);
  assert.equal(people[0].name, null); // the input is not changed
});

// PVERP's live survey (anonymised copy of the real shape): request.requestedBy is the sales person's name and
// request.requested.requestedBy.erpUserId their PVERP id.
const shape = () => JSON.parse(readFileSync(new URL("./fixtures/pverp-survey-shape.json", import.meta.url), "utf8")) as { request: { requestedBy: unknown; requested: { requestedBy: Record<string, unknown> } } };

test("live survey: the sales person's name and PVERP id are read from request", () => {
  assert.deepEqual(requesterFromSurvey(shape()), { erpUserId: "s0000000-0000-4000-8000-000000000077", name: "Sunil Sales" });
  assert.deepEqual(requesterFromSurvey({ data: shape() }), { erpUserId: "s0000000-0000-4000-8000-000000000077", name: "Sunil Sales" });
  const objectForm = shape();
  objectForm.request.requestedBy = { erpUserId: "u-9", name: "Object Name" };
  assert.deepEqual(requesterFromSurvey(objectForm), { erpUserId: "u-9", name: "Object Name" });
  const noId = shape();
  noId.request.requested.requestedBy = { erpUserId: "…hidden…" };
  assert.deepEqual(requesterFromSurvey(noId), { erpUserId: null, name: "Sunil Sales" });
  assert.equal(requesterFromSurvey({ customer: { name: "X" } }), null);
  assert.equal(requesterFromSurvey(null), null);
});

test("older requests (note and log say nothing): the live survey names the sales person, resolved from the synced team", async () => {
  const raw = shape();
  raw.request.requested.requestedBy.erpUserId = SELLER;
  // nothing from the note or the log
  const ref = withSurveyRequester(null, raw);
  assert.deepEqual(ref, { erpUserId: SELLER, name: "Sunil Sales", source: "survey" });
  const p = salesPersonOf(ref, await usersByErpId([ref?.erpUserId]));
  assert.ok(p && !p.unresolved);
  assert.deepEqual([p.name, p.phone, p.kind, p.source], ["Test Seller", "+919800000012", "SALES", "survey"]);
  // an id that is not in the synced team: PVERP's name and id are shown as sent
  const other = withSurveyRequester(null, shape());
  assert.deepEqual(salesPersonOf(other, await usersByErpId([other?.erpUserId])), { unresolved: true, erpUserId: "s0000000-0000-4000-8000-000000000077", name: "Sunil Sales", source: "survey" });
  // a note with a name but no id: the survey's id, the note's name
  assert.deepEqual(withSurveyRequester({ erpUserId: null, name: "Note Name", source: "note" }, raw), { erpUserId: SELLER, name: "Note Name", source: "survey" });
  // the note / log id wins; no survey read: unchanged
  const fromNote = { erpUserId: PARTNER, name: null, source: "note" as const };
  assert.equal(withSurveyRequester(fromNote, raw), fromNote);
  assert.equal(withSurveyRequester(null, null), null);
  // a survey with a name only, and nothing else: the name
  const nameOnly = shape();
  nameOnly.request.requested.requestedBy = {};
  assert.deepEqual(withSurveyRequester(null, nameOnly), { erpUserId: null, name: "Sunil Sales", source: "survey" });
  // ... but a note that already has a name keeps it
  assert.deepEqual(withSurveyRequester({ erpUserId: null, name: "Note Name", source: "note" }, nameOnly), { erpUserId: null, name: "Note Name", source: "note" });
});
