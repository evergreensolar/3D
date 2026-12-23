// Design requests go to the designers in turn (round robin), each to one designer by name.
//  • In the turn: active users with the DESIGNER role who are "in rotation" (the design head or an admin can pause
//    someone). A designer on leave today (Calendar → time off) is skipped; if everyone is on leave, it goes on anyway.
//  • Every request that is still open, has no project yet and is not with an active designer is assigned, oldest
//    first: new ones as they arrive, older unassigned ones, and those of a designer who left (made inactive) or
//    moved out of the design team.
//  • The design head / an admin can move one to anybody in the design team; if a project was already made for the
//    old designer, the project moves with it.
import type { Prisma, SurveyStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { nextInTurn } from "@/lib/erp/sales";

const POINTER = "designRotation";
/** Still being worked on: assigned and visible in the designer's queue. */
export const OPEN_STATUSES: SurveyStatus[] = ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFTING", "AI_DRAFT_READY", "WAITING_ENGINEER", "DESIGN_IN_PROGRESS", "DESIGN_HEAD_REVIEW", "REVISION", "SENT_TO_CUSTOMER"];
/** Who a request can be moved to by hand. */
export const DESIGN_ROLES = ["DESIGNER", "DESIGN_HEAD"] as const;

/** Designers in the turn, in a fixed order. */
export function designRotation() {
  return db.user.findMany({ where: { role: "DESIGNER", active: true, inRotation: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true } });
}

/** Of these people, who is on leave right now. */
async function onLeave(ids: string[], now: Date): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const off = await db.timeOff.findMany({ where: { userId: { in: ids }, startsAt: { lte: now }, endsAt: { gt: now } }, select: { userId: true } });
  return new Set(off.map((o) => o.userId));
}

/**
 * Assigns every open request that has nobody (or a designer who left). Returns how many were assigned.
 * `only`: just this request, also when it already has a project (a request reopened by the ERP); its project moves
 * with it when the project was the old designer's.
 */
export async function assignWaiting(now = new Date(), only?: string): Promise<number> {
  // requests taken into design before assignments existed: they belong to the project's designer
  const old = await db.surveyRequest.findMany({ where: { assigneeId: null, project: { designerId: { not: null } } }, take: 500, select: { id: true, project: { select: { designerId: true } } } });
  for (const o of old) await db.surveyRequest.updateMany({ where: { id: o.id, assigneeId: null }, data: { assigneeId: o.project!.designerId, assignedHow: "MANUAL" } });
  const gone: Prisma.SurveyRequestWhereInput[] = [{ assigneeId: null }, { assignee: { active: false } }, { assignee: { role: { notIn: [...DESIGN_ROLES] } } }];
  const waiting = await db.surveyRequest.findMany({
    where: only ? { id: only, status: { in: OPEN_STATUSES }, OR: gone } : { status: { in: OPEN_STATUSES }, projectId: null, OR: gone },
    orderBy: { createdAt: "asc" }, take: 500, select: { id: true, status: true, assigneeId: true, project: { select: { id: true, designerId: true } } },
  });
  if (!waiting.length) return 0;
  const all = await designRotation();
  if (!all.length) return 0; // nobody in the turn: they wait, the design head sees them as "Not assigned"
  const leave = await onLeave(all.map((u) => u.id), now);
  const list = all.filter((u) => !leave.has(u.id)).length ? all.filter((u) => !leave.has(u.id)) : all;
  const row = await db.appSetting.findUnique({ where: { key: POINTER } });
  let last = (row?.value as { lastUserId?: string } | null)?.lastUserId ?? null;
  let n = 0;
  for (const s of waiting) {
    // the pointer may name someone on leave: find them in the full order, then the next one available
    const at = last ? all.findIndex((u) => u.id === last) : -1;
    const after = at < 0 ? list : [...all.slice(at + 1), ...all.slice(0, at + 1)].filter((u) => list.some((x) => x.id === u.id));
    const pick = after[0] ?? nextInTurn(list, null);
    if (!pick) break;
    const done = await db.surveyRequest.updateMany({
      where: { id: s.id, assigneeId: s.assigneeId, ...(only ? {} : { projectId: null }) },
      data: { assigneeId: pick.id, assignedAt: now, assignedHow: "ROUND_ROBIN" },
    });
    if (!done.count) continue; // someone else got there first
    if (s.project && (!s.project.designerId || s.project.designerId === s.assigneeId)) await db.project.update({ where: { id: s.project.id }, data: { designerId: pick.id } });
    await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: "system", note: `Assigned to ${pick.name} (round robin)` } });
    last = pick.id;
    n++;
  }
  if (n) {
    const value = { lastUserId: last, at: now.toISOString() } as Prisma.InputJsonValue;
    await db.appSetting.upsert({ where: { key: POINTER }, create: { key: POINTER, value }, update: { value } });
  }
  return n;
}

/** Safe to call anywhere: never throws (a request is never lost because the assignment failed). */
export async function assignWaitingQuietly(only?: string) {
  try { return await assignWaiting(new Date(), only); } catch (e) { console.error("[assign] design requests:", e instanceof Error ? e.message : e); return 0; }
}

/** Moves one request to another designer (design head / admin). The project, if any, moves with it. */
export async function moveRequest(surveyId: string, toId: string, by: { id: string; name: string }): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const to = await db.user.findFirst({ where: { id: toId, active: true, role: { in: [...DESIGN_ROLES] } }, select: { id: true, name: true } });
  if (!to) return { ok: false, error: "Choose an active designer", status: 400 };
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { id: true, status: true, assigneeId: true, assignee: { select: { name: true } }, project: { select: { id: true, designerId: true } } } });
  if (!s) return { ok: false, error: "Design request not found", status: 404 };
  if (s.status === "CANCELLED" || s.status === "APPROVED" || s.status === "FINAL_READY") return { ok: false, error: "This request is closed", status: 409 };
  if (s.assigneeId === to.id) return { ok: true };
  await db.surveyRequest.update({ where: { id: s.id }, data: { assigneeId: to.id, assignedAt: new Date(), assignedHow: "MANUAL" } });
  if (s.project && (!s.project.designerId || s.project.designerId === s.assigneeId)) {
    await db.project.update({ where: { id: s.project.id }, data: { designerId: to.id } });
  }
  await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: `user:${by.id}`, note: `Moved ${s.assignee ? `from ${s.assignee.name} ` : ""}to ${to.name} by ${by.name}` } });
  return { ok: true };
}

/** The requests this person sees: a designer only their own; everyone else all of them. */
export function designRequestScopeFor(u: { id: string; role: string }): Prisma.SurveyRequestWhereInput {
  return u.role === "DESIGNER" ? designerRequestScope(u.id) : {};
}

/** What a designer may see: requests assigned to them, or whose project is theirs. */
export function designerRequestScope(userId: string): Prisma.SurveyRequestWhereInput {
  return { OR: [{ assigneeId: userId }, { project: { designerId: userId } }] };
}

/** Per designer: how many are waiting (not started), in design and with the customer. For the design head. */
export async function designWorkload() {
  const people = await db.user.findMany({
    where: { OR: [{ role: "DESIGNER", active: true }, { surveysAssigned: { some: { status: { in: OPEN_STATUSES } } } }] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, role: true, active: true, inRotation: true },
  });
  const rows = await db.surveyRequest.groupBy({ by: ["assigneeId", "status"], where: { status: { in: OPEN_STATUSES } }, _count: { _all: true } });
  const now = new Date();
  const leave = await onLeave(people.map((p) => p.id), now);
  const WAIT: SurveyStatus[] = ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFTING", "AI_DRAFT_READY"];
  const sum = (id: string | null, f: (s: SurveyStatus) => boolean) => rows.filter((r) => r.assigneeId === id && f(r.status)).reduce((a, r) => a + r._count._all, 0);
  const of = (id: string | null) => ({ waiting: sum(id, (s) => WAIT.includes(s)), inDesign: sum(id, (s) => !WAIT.includes(s) && s !== "SENT_TO_CUSTOMER"), withCustomer: sum(id, (s) => s === "SENT_TO_CUSTOMER") });
  const rr = await designRotation();
  const pointer = (await db.appSetting.findUnique({ where: { key: POINTER } }))?.value as { lastUserId?: string } | null;
  const next = nextInTurn(rr.filter((u) => !leave.has(u.id)).length ? rr.filter((u) => !leave.has(u.id)) : rr, pointer?.lastUserId ?? null);
  return {
    people: people.map((p) => ({ ...p, inTurn: p.role === "DESIGNER" && p.active && p.inRotation, onLeave: leave.has(p.id), ...of(p.id) })),
    unassigned: of(null),
    nextId: next?.id ?? null,
  };
}

/** Someone other than the assigned designer made a design version (e.g. the design head): tag it on the request. */
export async function tagWorker(projectId: string, userId: string) {
  try {
    await db.surveyRequest.updateMany({ where: { projectId, assigneeId: { not: userId } }, data: { workedById: userId } });
  } catch { /* only a tag */ }
}
