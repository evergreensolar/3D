// The team's correction of the kind of roof (shade-free area): who may set it, that the design itself stays untouched,
// also an approved one, and what the pages with the viewer get to know. Needs a database; invented people and ids only.
import { cookieJar } from "./helpers/stub-next";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

const TAG = `rt${Date.now().toString(36)}`;
const skip = process.env.DATABASE_URL ? false : "needs DATABASE_URL";
type Db = typeof import("@/lib/db").db;
let db: Db, route: typeof import("@/app/api/team/versions/[id]/roof-types/route"), types: typeof import("@/lib/shade-area-types"), jwt: typeof import("@/lib/auth/jwt");
const who: Record<string, string> = {};
let projectId = "", v1 = "", v2 = "", surveyId = "", clientId = "";

const as = async (name: string | null) => {
  cookieJar.clear();
  if (name) cookieJar.set(jwt.TEAM_COOKIE, await jwt.signJwt({ sub: who[name], role: "DESIGNER", typ: "team", via: "sso" }, 600));
};
const put = async (id: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await route.PUT(new Request("http://portal.test/api/team/versions/x/roof-types", { method: "PUT", headers: { host: "portal.test", "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return [r.status, await r.json()] as const;
};
const events = () => db.projectEvent.findMany({ where: { projectId, type: "roof.types" }, orderBy: { createdAt: "asc" } });
const TIN = { at: [1.2, 6, -3] as [number, number, number], type: "tin" as const }, RCC = { at: [12, 6, 0] as [number, number, number], type: "rcc" as const };

before(async () => {
  if (skip) return;
  ({ db } = await import("@/lib/db"));
  route = await import("@/app/api/team/versions/[id]/roof-types/route");
  types = await import("@/lib/shade-area-types");
  jwt = await import("@/lib/auth/jwt");
  for (const [name, role] of [["designer", "DESIGNER"], ["other", "DESIGNER"], ["sales", "SALES"], ["admin", "ADMIN"]] as const)
    who[name] = (await db.user.create({ data: { name: `${name} ${TAG}`, email: `${name}.${TAG}@test.local`, role, inRotation: false, passwordHash: "x" }, select: { id: true } })).id;
  projectId = (await db.project.create({ data: { code: `EGS-${TAG}`, status: "APPROVED", customerName: "Invented Customer", customerMobile: "+919800000032", address: "9 Sample Road", latitude: 22.57, longitude: 88.43, shareToken: `share-${TAG}`, designerId: who.designer, createdById: who.admin } })).id;
  const version = (number: number, more = {}) => db.designVersion.create({ data: { projectId, number, status: "READY", originalKey: `x/${TAG}-${number}.glb`, originalFormat: "GLB", originalFilename: "invented.glb", originalBytes: 10, uploadedById: who.admin, shadingSummary: { annualPct: 3 }, reportKey: `x/${TAG}.pdf`, ...more } });
  v1 = (await version(1, { lockedAt: new Date() })).id;
  v2 = (await version(2, { status: "PROCESSING" })).id;
});
after(async () => {
  if (skip) return;
  if (surveyId) await db.surveyRequest.delete({ where: { id: surveyId } });
  if (clientId) await db.erpClient.delete({ where: { id: clientId } });
  await db.projectEvent.deleteMany({ where: { projectId } });
  await db.designVersion.deleteMany({ where: { projectId } });
  await db.project.delete({ where: { id: projectId } });
  await db.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await db.$disconnect();
});

test("only those who may edit the design set the kind of roof", { skip }, async () => {
  await as(null);
  assert.equal((await put(v1, { roofs: [TIN] }))[0], 401, "a customer or the public link has no team session");
  await as("sales");
  assert.equal((await put(v1, { roofs: [TIN] }))[0], 403);
  await as("other");
  assert.equal((await put(v1, { roofs: [TIN] }))[0], 404, "a designer of another project");
  await as("designer");
  assert.equal((await put(v1, { roofs: [TIN] }, { origin: "https://elsewhere.test" }))[0], 403, "from another site");
  assert.equal((await put("no-such-version", { roofs: [TIN] }))[0], 404);
  assert.equal((await put(v2, { roofs: [TIN] }))[0], 409, "still being processed");
  for (const bad of ["{", {}, { roofs: [{ at: [1, 2], type: "tin" }] }, { roofs: [{ ...TIN, type: "asbestos" }] }, { roofs: [{ at: [1, 2, 1e9], type: "tin" }] }, { roofs: Array(81).fill(TIN) }]) assert.equal((await put(v1, bad))[0], 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await events()).length, 0);
});

test("a correction is kept beside the approved design, which stays as it is; the newest one counts", { skip }, async () => {
  const design = () => db.designVersion.findUniqueOrThrow({ where: { id: v1 } });
  const before = await design(), project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
  await as("designer");
  assert.deepEqual(await put(v1, { roofs: [TIN], note: "ignored" }), [200, { ok: true, roofs: [TIN] }]);
  assert.deepEqual((await types.shadeAreaView(projectId, v1)).fixes, [TIN]);
  await put(v1, { roofs: [TIN] });
  assert.equal((await events()).length, 1, "the same again is no new entry");
  await as("admin");
  await put(v1, { roofs: [TIN, RCC] });
  assert.deepEqual((await types.shadeAreaView(projectId, v1)).fixes, [TIN, RCC]);
  await put(v1, { roofs: [] });
  assert.deepEqual((await types.shadeAreaView(projectId, v1)).fixes, [], "automatic again");
  assert.deepEqual((await events()).map((e) => [e.actor, e.data]), [
    [`user:${who.designer}`, { version: 1, versionId: v1, roofs: [TIN] }], [`user:${who.admin}`, { version: 1, versionId: v1, roofs: [TIN, RCC] }], [`user:${who.admin}`, { version: 1, versionId: v1, roofs: [] }],
  ]);
  assert.deepEqual((await types.shadeAreaView(projectId, v2)).fixes, [], "another version has its own");
  assert.deepEqual(await design(), before, "version, PDF and lock untouched");
  assert.equal((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status, project.status);
});

test("the pages get the survey's word for the roof and nothing else of the survey", { skip }, async () => {
  assert.deepEqual(await types.shadeAreaView(projectId, v1), { fixes: [], survey: null });
  clientId = (await db.erpClient.create({ data: { name: `PVERP ${TAG}`, apiKeyHash: `hash-${TAG}`, apiKeyPrefix: "evg_test", signingSecret: "s".repeat(64) } })).id;
  surveyId = (await db.surveyRequest.create({ data: { code: `DR-${TAG}`, erpClientId: clientId, erpSurveyId: TAG, payload: {}, payloadHash: TAG, customerName: "Invented Customer", customerMobile: "9800000032", address: "9 Sample Road", roofType: "TIN_SHED", route: "HUMAN", routeReason: "test", routeNote: "", latitude: 22.57, longitude: 88.43, capacityKw: 3.3, projectId } })).id;
  assert.deepEqual(await types.shadeAreaView(projectId, v1), { fixes: [], survey: "tin" });
  await db.surveyRequest.update({ where: { id: surveyId }, data: { roofType: "Rs 5000 to 98000 00031" } });
  assert.deepEqual(await types.shadeAreaView(projectId, v1), { fixes: [], survey: null }, "words that are no kind of roof never reach the page");
});
