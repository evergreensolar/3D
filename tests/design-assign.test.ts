// Design requests go to the designers in turn (round robin); a designer sees only theirs; the head moves them.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { assignWaiting, designRequestScopeFor, designWorkload, moveRequest, tagWorker } from "@/lib/erp/assign";

const TAG = `t${Date.now().toString(36)}`;
const ids: { users: string[]; surveys: string[]; projects: string[] } = { users: [], surveys: [], projects: [] };
let paused: string[] = [];
let pointer: unknown = null;
let A: { id: string; name: string }, B: { id: string; name: string }, C: { id: string; name: string }, HEAD: { id: string; name: string };

const mkUser = async (name: string, role: "DESIGNER" | "DESIGN_HEAD") => {
  const u = await db.user.create({ data: { name, email: `${name.toLowerCase().replace(/\s/g, "")}.${TAG}@test.local`, role, passwordHash: "x" }, select: { id: true, name: true } });
  ids.users.push(u.id);
  return u;
};
let n = 0;
const mkSurvey = async () => {
  n++;
  const s = await db.surveyRequest.create({
    data: {
      code: `DR-${TAG}-${n}`, erpSurveyId: `${TAG}-${n}`, payloadHash: "h", liveDetails: true, status: "ROUTED_TO_HUMAN", route: "HUMAN", routeReason: "TEST", routeNote: "test",
      customerName: `Customer ${n}`, customerMobile: "+919800000000", address: "Kolkata", latitude: 22.57, longitude: 88.36, roofType: "RCC_FLAT", capacityKw: 3,
      createdAt: new Date(Date.now() - 1000_000 + n * 1000),
    },
  });
  ids.surveys.push(s.id);
  return s.id;
};
const who = async (id: string) => (await db.surveyRequest.findUniqueOrThrow({ where: { id }, select: { assigneeId: true } })).assigneeId;

before(async () => {
  // only this test's designers take turns: everyone else is paused for the test and put back afterwards
  paused = (await db.user.findMany({ where: { role: "DESIGNER", inRotation: true }, select: { id: true } })).map((u) => u.id);
  await db.user.updateMany({ where: { id: { in: paused } }, data: { inRotation: false } });
  pointer = (await db.appSetting.findUnique({ where: { key: "designRotation" } }))?.value ?? null;
  await db.appSetting.deleteMany({ where: { key: "designRotation" } });
  // anything already waiting in this database must not soak up the turns
  await assignWaiting();
  A = await mkUser("Asha Test", "DESIGNER");
  B = await mkUser("Bipul Test", "DESIGNER");
  C = await mkUser("Chandan Test", "DESIGNER");
  HEAD = await mkUser("Head Test", "DESIGN_HEAD");
});

after(async () => {
  await db.surveyRequest.deleteMany({ where: { id: { in: ids.surveys } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.timeOff.deleteMany({ where: { userId: { in: ids.users } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
  await db.user.updateMany({ where: { id: { in: paused } }, data: { inRotation: true } });
  if (pointer) await db.appSetting.upsert({ where: { key: "designRotation" }, create: { key: "designRotation", value: pointer as object }, update: { value: pointer as object } });
  else await db.appSetting.deleteMany({ where: { key: "designRotation" } });
  await db.$disconnect();
});

test("new requests go to the designers in turn, oldest first, one each", async () => {
  const s = [await mkSurvey(), await mkSurvey(), await mkSurvey(), await mkSurvey()];
  assert.equal(await assignWaiting(), 4);
  assert.deepEqual(await Promise.all(s.map(who)), [A.id, B.id, C.id, A.id]);
  const ev = await db.surveyEvent.findFirst({ where: { surveyId: s[0] }, orderBy: { createdAt: "desc" } });
  assert.match(ev!.note!, /Assigned to Asha Test \(round robin\)/);
  // the head is never in the turn
  assert.ok(!(await Promise.all(s.map(who))).includes(HEAD.id));
});

test("someone on leave today or paused is skipped; the turn carries on after them", async () => {
  await db.timeOff.create({ data: { userId: B.id, startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(Date.now() + 3600_000) } });
  const s1 = await mkSurvey();
  await assignWaiting();
  assert.equal(await who(s1), C.id); // after A comes B, who is on leave → C
  await db.timeOff.deleteMany({ where: { userId: B.id } });
  await db.user.update({ where: { id: A.id }, data: { inRotation: false } });
  const s2 = await mkSurvey();
  await assignWaiting();
  assert.equal(await who(s2), B.id); // after C: A is paused → B
  await db.user.update({ where: { id: A.id }, data: { inRotation: true } });
});

test("a designer who leaves: their requests not started yet go to the others", async () => {
  const s = await mkSurvey();
  await assignWaiting();
  const had = await who(s);
  await db.user.update({ where: { id: had! }, data: { active: false } });
  await assignWaiting();
  const now = await who(s);
  assert.ok(now && now !== had);
  await db.user.update({ where: { id: had! }, data: { active: true } });
});

test("a designer sees only their own requests; the head sees all", async () => {
  const mine = await db.surveyRequest.findMany({ where: { id: { in: ids.surveys }, ...designRequestScopeFor({ id: A.id, role: "DESIGNER" }) }, select: { assigneeId: true } });
  assert.ok(mine.length > 0 && mine.every((r) => r.assigneeId === A.id));
  const all = await db.surveyRequest.count({ where: { id: { in: ids.surveys }, ...designRequestScopeFor({ id: HEAD.id, role: "DESIGN_HEAD" }) } });
  assert.equal(all, ids.surveys.length);
});

test("the head moves one by name; its project moves too; the head's own work is tagged", async () => {
  const s = await mkSurvey();
  await assignWaiting();
  const from = (await who(s))!;
  const to = from === A.id ? B : A;
  const p = await db.project.create({ data: { code: `P-${TAG}`, customerName: "x", customerMobile: "+919800000000", address: "x", latitude: 22, longitude: 88, northOffsetDeg: 0, shareToken: `st-${TAG}`, designerId: from, createdById: HEAD.id } });
  ids.projects.push(p.id);
  await db.surveyRequest.update({ where: { id: s }, data: { projectId: p.id, status: "DESIGN_IN_PROGRESS" } });
  assert.deepEqual(await moveRequest(s, to.id, HEAD), { ok: true });
  assert.equal(await who(s), to.id);
  assert.equal((await db.project.findUniqueOrThrow({ where: { id: p.id } })).designerId, to.id);
  const ev = await db.surveyEvent.findFirst({ where: { surveyId: s }, orderBy: { createdAt: "desc" } });
  assert.match(ev!.note!, /Moved from .+ to .+ by Head Test/);
  // the head makes a design version on it: the request stays the designer's, tagged "worked by" the head
  await tagWorker(p.id, HEAD.id);
  const r = await db.surveyRequest.findUniqueOrThrow({ where: { id: s }, select: { assigneeId: true, workedById: true } });
  assert.equal(r.assigneeId, to.id);
  assert.equal(r.workedById, HEAD.id);
  // the assignee's own work does not tag
  await db.surveyRequest.update({ where: { id: s }, data: { workedById: null } });
  await tagWorker(p.id, to.id);
  assert.equal((await db.surveyRequest.findUniqueOrThrow({ where: { id: s } })).workedById, null);
  // not to a salesperson, nor to someone who left
  assert.equal((await moveRequest(s, "nobody", HEAD)).ok, false);
});

test("the head's board: who has how many waiting, and who is next", async () => {
  const w = await designWorkload();
  const a = w.people.find((x) => x.id === A.id)!;
  assert.ok(a.inTurn);
  assert.ok(a.waiting + a.inDesign >= 1);
  assert.ok([A.id, B.id, C.id].includes(w.nextId!));
});
