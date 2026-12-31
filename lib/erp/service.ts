// Server side of the ERP link: authenticating calls, storing surveys, downloading their files, following
// the linked project's status, building the final files and delivering webhooks (API 3).
import { assignWaitingQuietly } from "@/lib/erp/assign";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ErpClient, Prisma, Role, SurveyRequest, SurveyStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { storage } from "@/lib/storage";
import { isStorageUnavailable } from "@/lib/storage/errors";
import { checkSignature, hashKey, signatureHeaders } from "./sign";
import { expectedSlots, MAX_FILE_BYTES, surveyHash, type SurveyPayload } from "./schema";
import { routeSurvey } from "./routing";
import { aiAvailable } from "@/lib/ai/settings";
import { currentOwner, customerStatus, nextRetry, statusFromProject, TERMINAL } from "./status";
import { safeDownload } from "./fetch";
import { erpFetch, noteCall } from "./apilog";
import { callerIp, inboundBlocked } from "./guard";
import { baseOf, DESIGN_PUSH_PATH, pverpHeaders, resolveUrl, testOpen } from "./pverp";
import { chainFields, chainFieldsFor, latestForSurvey, type ChainFields } from "./lookup";

// ------------------------------------------------------------------ auth

const RATE_PER_MIN = 120;
const g = globalThis as unknown as { __erpRate?: Map<string, number[]> };
const rate = (): Map<string, number[]> => (g.__erpRate ??= new Map<string, number[]>());

export const erpError = (status: number, error: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>) =>
  NextResponse.json({ error, ...extra }, { status, headers });

/** Checks the API key, timestamp and signature of an ERP call. Returns the client, or the error response. */
export async function authenticateErp(req: Request, raw: Buffer): Promise<{ client: ErpClient } | { res: NextResponse }> {
  const auth = req.headers.get("authorization") ?? "";
  const key = auth.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key) { noteCall(req, { blocked: true }); return { res: erpError(401, "Missing Authorization: Bearer <API key>") }; }
  const client = await db.erpClient.findUnique({ where: { apiKeyHash: hashKey(key) } });
  if (!client || !client.active) { noteCall(req, { blocked: true }); return { res: erpError(401, "Unknown or disabled API key") }; }
  noteCall(req, { client });
  // Lock to PVERP: with the address lock on, only PVERP's servers get past this point.
  // (a Cloudflare address on the list keeps working as before)
  const from = callerIp(req);
  let refused = await inboundBlocked(client, from.ip);
  if (refused && from.edge && !(await inboundBlocked(client, from.edge))) refused = null;
  if (refused) { noteCall(req, { blocked: true }); return { res: erpError(403, refused) }; }
  // Test mode (while PVERP is being built, e.g. from Postman): the API key is enough, no signature needed.
  const testing = testOpen(client);
  if (testing) noteCall(req, { test: true });
  const ts = req.headers.get("x-timestamp"), sig = req.headers.get("x-signature");
  let bad = testing ? null : checkSignature(client.signingSecret, ts, sig, raw);
  // just after "New secret": the previous secret still works until prevSecretUntil, so PVERP can switch without downtime
  if (bad && client.prevSigningSecret && client.prevSecretUntil && client.prevSecretUntil > new Date() && !checkSignature(client.prevSigningSecret, ts, sig, raw)) bad = null;
  if (bad) { noteCall(req, { blocked: true }); return { res: erpError(401, bad) }; }
  const now = Date.now();
  const hits = (rate().get(client.id) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= RATE_PER_MIN) {
    const retry = Math.max(1, Math.ceil((hits[0] + 60_000 - now) / 1000));
    return { res: erpError(429, "Too many requests", {}, { "Retry-After": String(retry) }) };
  }
  hits.push(now);
  rate().set(client.id, hits);
  if (!client.lastUsedAt || now - client.lastUsedAt.getTime() > 60_000) await db.erpClient.update({ where: { id: client.id }, data: { lastUsedAt: new Date() } });
  return { client };
}

/** Reads the raw body (needed for the signature) with a size cap. */
export async function rawBody(req: Request, max: number): Promise<Buffer | null> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > max) return null;
  const buf = Buffer.from(await req.arrayBuffer());
  return buf.length > max ? null : buf;
}

// ------------------------------------------------------------------ surveys

async function nextSurveyCode() {
  const prefix = `SV-${new Date().getFullYear()}-`;
  const last = await db.surveyRequest.findFirst({ where: { code: { startsWith: prefix } }, orderBy: { code: "desc" }, select: { code: true } });
  return prefix + String((last ? parseInt(last.code.slice(prefix.length), 10) : 0) + 1).padStart(6, "0");
}

/** The site engineer named in the survey: matched by ERP user id, then mobile; created when new. */
async function engineerFor(e: SurveyPayload["survey"]["engineer"]) {
  const found = (await db.user.findUnique({ where: { erpUserId: e.erpUserId } })) ??
    (await db.user.findFirst({ where: { role: "SITE_ENGINEER", phone: e.mobile } }));
  if (found) {
    if (found.role !== "SITE_ENGINEER") return null; // an id clash with a team member: don't hand them field access
    if (found.erpUserId !== e.erpUserId || found.phone !== e.mobile || found.name !== e.name)
      await db.user.update({ where: { id: found.id }, data: { erpUserId: e.erpUserId, phone: e.mobile, name: e.name } }).catch(() => {});
    return found;
  }
  const slug = e.erpUserId.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
  return db.user.create({
    data: { name: e.name, email: `engineer.${slug}.${randomUUID().slice(0, 6)}@field.invalid`, phone: e.mobile, erpUserId: e.erpUserId, role: "SITE_ENGINEER", passwordHash: "!otp-only" },
  });
}

export type AcceptResult = { status: 202 | 200 | 409; body: Record<string, unknown> };

/** API 1: stores a survey (idempotent on erpSurveyId), routes it, and queues its file downloads. */
export async function acceptSurvey(client: ErpClient, p: SurveyPayload): Promise<AcceptResult> {
  const hash = surveyHash(p);
  const existing = await latestForSurvey(p.erpSurveyId);
  if (existing) {
    if (existing.payloadHash !== hash || existing.erpClientId !== client.id)
      return { status: 409, body: { error: "This erpSurveyId was already received with different content", portalSurveyId: existing.code } };
    return { status: 200, body: acceptBody(existing) };
  }
  const ai = await aiAvailable();
  const r = routeSurvey(p, ai.ok, ai.why);
  const engineer = await engineerFor(p.survey.engineer);
  const status: SurveyStatus = r.route === "AI" ? "AI_DRAFTING" : "ROUTED_TO_HUMAN";
  for (let attempt = 0; ; attempt++) {
    try {
      const s = await db.surveyRequest.create({
        data: {
          code: await nextSurveyCode(), erpClientId: client.id, erpSurveyId: p.erpSurveyId, erpProjectId: p.erpProjectId ?? null,
          payload: p as unknown as Prisma.InputJsonValue, payloadHash: hash, status, route: r.route, routeReason: r.reason, routeNote: r.note,
          aiEligible: r.aiEligible, mandatoryReview: r.mandatoryReview,
          customerName: p.customer.name, customerMobile: p.customer.mobile, address: p.customer.address,
          latitude: p.customer.lat, longitude: p.customer.lng, roofType: p.roof.type, capacityKw: p.system.capacityKw,
          engineerId: engineer?.id ?? null, completedAt: new Date(p.survey.completedAt),
          files: { create: p.files.map((f) => ({ slot: f.slot, type: f.type, sourceUrl: f.url ?? null, mimeType: f.mimeType, sizeBytes: f.sizeBytes, sha256: f.sha256?.toLowerCase() ?? null, status: f.url ? "PENDING" : "AWAITING" })) },
          events: { create: [{ status: "RECEIVED", by: "erp" }, { status, by: "system", note: r.note }] },
        },
      });
      if (p.files.some((f) => f.url)) await db.job.create({ data: { type: "survey_files", payload: { surveyId: s.id }, maxAttempts: 6 } });
      await assignWaitingQuietly(); // to the next designer in turn
      await statusChanged(s.id);
      kick();
      return { status: 202, body: acceptBody(s) };
    } catch (e) {
      const code = (e as { code?: string; meta?: { target?: unknown } }).code;
      if (code === "P2002") {
        const again = await latestForSurvey(p.erpSurveyId);
        if (again) return again.payloadHash === hash ? { status: 200, body: acceptBody(again) } : { status: 409, body: { error: "This erpSurveyId was already received with different content", portalSurveyId: again.code } };
        if (attempt < 3) continue; // survey code race
      }
      throw e;
    }
  }
}

export interface PhoneFile { slot: string; type: string; mimeType: string; bytes: number; storageKey: string | null; sha256: string | null }

/**
 * A survey sent from the site-survey phone app (level 1 of "Two-level sending", docs/mobile-survey/PLAN.md): the
 * customer has confirmed with the code and the photos are in. A survey already assigned to this engineer (same
 * erpSurveyId) is filled in; anything else becomes a new survey in the designers' queue. Videos not yet in are
 * AWAITING and are added as they arrive.
 */
export async function acceptPhoneSurvey(p: SurveyPayload, engineerId: string, submissionId: string, files: PhoneFile[], note: string): Promise<SurveyRequest> {
  const hash = surveyHash(p);
  const fileRows = files.map((f) => ({
    slot: f.slot, type: f.type, mimeType: f.mimeType, sizeBytes: f.bytes, sourceUrl: null,
    status: (f.storageKey ? "STORED" : "AWAITING") as "STORED" | "AWAITING",
    storageKey: f.storageKey, storedSha256: f.sha256, storedBytes: f.storageKey ? f.bytes : null, uploadedBy: `engineer:${engineerId}`,
  }));
  const same = await latestForSurvey(p.erpSurveyId);
  if (same && same.engineerId === engineerId && !["CANCELLED", "APPROVED", "FINAL_READY"].includes(same.status)) {
    const slots = files.map((f) => f.slot);
    await db.$transaction([
      db.surveyFile.deleteMany({ where: { surveyId: same.id, slot: { in: slots } } }),
      db.surveyRequest.update({
        where: { id: same.id },
        data: {
          payload: p as unknown as Prisma.InputJsonValue, payloadHash: hash, liveDetails: false,
          customerName: p.customer.name, customerMobile: p.customer.mobile, address: p.customer.address,
          latitude: p.customer.lat, longitude: p.customer.lng, roofType: p.roof.type, capacityKw: p.system.capacityKw,
          completedAt: new Date(p.survey.completedAt),
          files: { create: fileRows },
          events: { create: { status: same.status, by: `user:${engineerId}`, note } },
        },
      }),
    ]);
    await statusChanged(same.id);
    return db.surveyRequest.findUniqueOrThrow({ where: { id: same.id } });
  }
  const ai = await aiAvailable();
  const r = routeSurvey(p, ai.ok, ai.why);
  const status: SurveyStatus = r.route === "AI" ? "AI_DRAFTING" : "ROUTED_TO_HUMAN";
  // a walk-in survey's own number can clash with another survey: then the phone survey's id is used
  const erpSurveyId = same ? `PH-${submissionId}`.slice(0, 64) : p.erpSurveyId;
  for (let attempt = 0; ; attempt++) {
    try {
      const s = await db.surveyRequest.create({
        data: {
          code: await nextSurveyCode(), erpClientId: null, erpSurveyId, erpProjectId: p.erpProjectId ?? null,
          payload: { ...p, erpSurveyId } as unknown as Prisma.InputJsonValue, payloadHash: hash, status, route: r.route, routeReason: r.reason, routeNote: r.note,
          aiEligible: r.aiEligible, mandatoryReview: r.mandatoryReview,
          customerName: p.customer.name, customerMobile: p.customer.mobile, address: p.customer.address,
          latitude: p.customer.lat, longitude: p.customer.lng, roofType: p.roof.type, capacityKw: p.system.capacityKw,
          engineerId, completedAt: new Date(p.survey.completedAt),
          files: { create: fileRows },
          events: { create: [{ status: "RECEIVED", by: `user:${engineerId}`, note }, { status, by: "system", note: r.note }] },
        },
      });
      await assignWaitingQuietly();
      await statusChanged(s.id);
      kick();
      return s;
    } catch (e) {
      if ((e as { code?: string }).code === "P2002" && attempt < 3) continue; // survey code race
      throw e;
    }
  }
}

const acceptBody = (s: SurveyRequest) => ({ portalSurveyId: s.code, designId: s.code, erpSurveyId: s.erpSurveyId, status: s.status === "AI_DRAFTING" || s.status === "ROUTED_TO_HUMAN" ? "RECEIVED" : s.status, route: s.route, routeReason: s.routeReason, routeNote: s.routeNote });

const withLinks = {
  engineer: { select: { name: true, erpUserId: true } },
  project: { select: { id: true, status: true, sentToCustomerAt: true, code: true, shareToken: true, designer: { select: { name: true } }, versions: { where: { status: "READY" as const }, orderBy: { number: "desc" as const }, take: 1, select: { number: true } } } },
  replaces: { select: { code: true } },
  replacedBy: { select: { code: true } },
} satisfies Prisma.SurveyRequestInclude;
type SurveyWithLinks = Prisma.SurveyRequestGetPayload<{ include: typeof withLinks }>;

/** The link the customer opens to see and approve the design (it asks for an OTP on their mobile), once sent. */
export function customerLink(s: { project: { shareToken: string; sentToCustomerAt: Date | null } | null }) {
  return s.project?.sentToCustomerAt ? `${env.appUrl}/p/${s.project.shareToken}` : null;
}

/** API 2 body. `chain` (chainFieldsFor) adds `current` and `superseded`: every answer to the ERP has them (statusBody). */
export function statusView(s: SurveyWithLinks, history?: { createdAt: Date; status: SurveyStatus; by: string }[], chain?: ChainFields | null) {
  return {
    designId: s.code,
    erpSurveyId: s.erpSurveyId,
    portalSurveyId: s.code,
    status: s.status,
    route: s.route,
    currentOwner: currentOwner(s.status, { engineer: s.engineer, designer: s.project?.designer ?? null }),
    openQuestions: 0,
    customerStatus: customerStatus(s.project),
    designVersion: s.project?.versions[0]?.number ?? null,
    portalProjectCode: s.project?.code ?? null,
    customerLink: customerLink(s),
    // a newer design request for the same survey replaced this one / this one replaced an earlier one
    replaces: s.replaces?.code ?? null,
    replacedBy: s.replacedBy?.code ?? null,
    // the request that counts for this survey (the newest in the chain), and whether this one was replaced by it
    ...(chain ? chain : {}),
    updatedAt: iso(s.updatedAt),
    ...(history ? { history: history.map((h) => ({ at: iso(h.createdAt), status: h.status, by: h.by })) } : {}),
  };
}

/** statusView with `current` / `superseded`: the body of every API answer about one request. */
export async function statusBody(s: SurveyWithLinks, history?: { createdAt: Date; status: SurveyStatus; by: string }[]) {
  return statusView(s, history, await chainFields(s));
}

/** statusBody for a list, with one lookup of the current requests. */
export async function statusBodies(list: SurveyWithLinks[]) {
  const chains = await chainFieldsFor(list);
  return list.map((s) => statusView(s, undefined, chains.get(s.id)));
}

/** `current` / `superseded` of a request, worked out when a webhook is sent (so a retry hours later is still right). */
async function chainNow(surveyId: string): Promise<ChainFields | Record<string, never>> {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { id: true, erpClientId: true, erpSurveyId: true } });
  return (s && (await chainFields(s))) || {};
}

/**
 * One survey or design request of this ERP, by the portal's design id (DR-… / SV-…) or by its erpSurveyId. A survey
 * id gives its newest request (an older one that was replaced is reached by its own design id).
 */
export async function surveyForClient(clientId: string, id: string) {
  return (await db.surveyRequest.findFirst({ where: { erpClientId: clientId, code: id.toUpperCase() }, include: withLinks }))
    ?? latestForSurvey(id, { erpClientId: clientId }, withLinks);
}
export async function listForClient(clientId: string, where: Prisma.SurveyRequestWhereInput, take: number) {
  return db.surveyRequest.findMany({ where: { ...where, erpClientId: clientId }, include: withLinks, orderBy: { updatedAt: "asc" }, take });
}

/** IST time with offset, as the ERP expects (2026-09-15T22:12:00+05:30). */
export function iso(d: Date) {
  const t = new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 19);
  return `${t}+05:30`;
}

/** Moves a survey to a new status, records it, and tells the ERP when it wants status events. */
export async function setSurveyStatus(id: string, status: SurveyStatus, by: string, note?: string, data: Prisma.SurveyRequestUpdateInput = {}) {
  const s = await db.surveyRequest.findUnique({ where: { id }, select: { status: true } });
  if (!s) return;
  if (s.status === status && !Object.keys(data).length) return;
  await db.surveyRequest.update({ where: { id }, data: { ...data, status, events: s.status === status ? undefined : { create: { status, by, note } } } });
  if (s.status !== status) {
    await statusChanged(id);
    if (status === "APPROVED") await db.job.create({ data: { type: "erp_final", payload: { surveyId: id }, maxAttempts: 5 } });
  }
}

/** Brings surveys in line with their projects' status (called after project events and every minute). */
export async function syncSurveys(projectId?: string) {
  const list = await db.surveyRequest.findMany({
    where: { projectId: projectId ?? { not: null }, status: { notIn: TERMINAL } },
    select: { id: true, status: true, project: { select: { status: true } } },
    take: 500,
  });
  for (const s of list) {
    if (!s.project) continue;
    const want = statusFromProject(s.project.status);
    if (want !== s.status) await setSurveyStatus(s.id, want, want === "APPROVED" ? "customer" : "system");
  }
}

// ------------------------------------------------------------------ webhooks (API 3)

/** Extra facts for PVERP's progress event of this step (a reopen and its reason). */
export interface StepNote { reopened?: boolean; reason?: string | null }

export async function statusChanged(surveyId: string, note: StepNote = {}) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { ...withLinks, erpClient: true } });
  if (!s?.erpClient?.active) return;
  if (s.erpClient.webhookUrl && s.erpClient.statusEvents)
    await db.erpDelivery.create({
      data: { eventId: `evt_${randomUUID()}`, event: "survey.status_changed", erpClientId: s.erpClient.id, surveyId: s.id, payload: statusView(s) as unknown as Prisma.InputJsonValue },
    });
  if (s.erpClient.erpTokenEnc && s.erpClient.progressEvents) await queueProgress({ ...s, erpClient: s.erpClient }, note);
}

// ------------------------------------------------------------------ PVERP's progress webhook (their API 2)

/** PVERP's event for each portal status (FINAL_READY is told by the design itself, their API 3). */
export function progressEvent(status: SurveyStatus): string | null {
  switch (status) {
    case "RECEIVED": case "ROUTED_TO_HUMAN": case "WAITING_ENGINEER": return "design.received";
    case "AI_DRAFTING": case "AI_DRAFT_READY": case "DESIGN_IN_PROGRESS": case "DESIGN_HEAD_REVIEW": return "design.in_progress";
    case "SENT_TO_CUSTOMER": return "design.sent_to_customer";
    case "REVISION": return "design.customer_rejected";
    case "APPROVED": return "design.customer_approved";
    case "CANCELLED": return "design.cancelled";
    case "FINAL_READY": return null;
  }
}
export const PROGRESS_EVENTS = ["design.received", "design.in_progress", "design.sent_to_customer", "design.customer_approved", "design.customer_rejected", "design.cancelled"];
export const PROGRESS_PATH = "/api/external/evergreen-design/webhook";

type ForProgress = SurveyWithLinks & { erpClient: ErpClient };
/** Queues PVERP's progress event for the request's current status, once per step (a new design version is a new step). */
async function queueProgress(s: ForProgress, note: StepNote = {}) {
  const event = progressEvent(s.status);
  if (!event) return;
  const version = s.project?.versions[0]?.number ?? null;
  const last = await db.erpDelivery.findFirst({ where: { surveyId: s.id, event: { in: PROGRESS_EVENTS } }, orderBy: { createdAt: "desc" }, select: { event: true, payload: true } });
  const lastVersion = (last?.payload as { designVersion?: number | null } | null)?.designVersion ?? null;
  if (last?.event === event && (event !== "design.sent_to_customer" || lastVersion === version)) return;
  if (!last && event !== "design.received") await queueProgressEvent(s, "design.received", {});
  await queueProgressEvent(s, event, await progressExtra(s, event, note));
}

/** Queues one progress event of this request (its status now, plus `extra`). */
function queueProgressEvent(s: ForProgress, event: string, extra: Record<string, unknown>) {
  const base = { designVersion: s.project?.versions[0]?.number ?? null, status: s.status, customerStatus: customerStatus(s.project) };
  return db.erpDelivery.create({ data: { eventId: `evt_${randomUUID()}`, event, erpClientId: s.erpClient.id, surveyId: s.id, payload: { ...base, ...extra, occurredAt: new Date().toISOString() } as Prisma.InputJsonValue } });
}

/** The extra fields of a progress event: customerLink, reason, reopened, replaces / replacedBy. */
async function progressExtra(s: ForProgress, event: string, note: StepNote) {
  const extra: Record<string, unknown> = {};
  if (event === "design.sent_to_customer") extra.customerLink = customerLink(s);
  if (note.reopened) { extra.reopened = true; extra.reason = note.reason ?? null; } // PVERP asked for more work on it
  else if (event === "design.customer_rejected" && s.project) {
    const asked = await db.comment.findMany({ where: { projectId: s.project.id, authorType: "CUSTOMER", parentId: null, resolvedAt: null }, orderBy: { createdAt: "desc" }, take: 5, select: { body: true } });
    extra.reason = asked.map((c) => c.body.trim()).filter(Boolean).join(" | ").slice(0, 1000) || "The customer asked for changes";
  }
  if (event === "design.cancelled") extra.reason = s.cancelledReason ?? null;
  if (s.replaces) extra.replaces = s.replaces.code;
  if (s.replacedBy) extra.replacedBy = s.replacedBy.code;
  return extra;
}

/**
 * Admin action: the current request of this request's survey (the newest in its chain) sends its status to the ERP
 * again, as new deliveries (new eventIds) built the same way as the first time: PVERP's progress event of its status
 * (FINAL_READY: design.customer_approved, the approval), survey.status_changed when status events are on, and
 * design.final_ready to the webhook URL for a request whose final files are made. For an ERP that missed the event.
 */
export async function resendCurrentStatus(surveyId: string, actor: { id: string; role: Role }): Promise<{ ok: true; designId: string; status: SurveyStatus; events: string[] } | { ok: false; status: 403 | 404 | 409; error: string }> {
  if (actor.role !== "ADMIN") return { ok: false, status: 403, error: "Only admins can send the status to the ERP again" };
  const by = `user:${actor.id}`;
  const asked = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { id: true, code: true, erpClientId: true, erpSurveyId: true } });
  if (!asked) return { ok: false, status: 404, error: "Design request not found" };
  const chain = await chainFields(asked);
  const s = chain && await db.surveyRequest.findFirst({ where: { code: chain.current.designId }, include: { ...withLinks, erpClient: true } });
  if (!s?.erpClient) return { ok: false, status: 409, error: "This request did not come from an ERP" };
  if (!s.erpClient.active) return { ok: false, status: 409, error: `The ERP connection ${s.erpClient.name} is switched off` };
  const c = s.erpClient;
  const events: string[] = [];
  const add = async (event: string, payload: Prisma.InputJsonValue) => {
    await db.erpDelivery.create({ data: { eventId: `evt_${randomUUID()}`, event, erpClientId: c.id, surveyId: s.id, payload } });
    events.push(event);
  };
  if (c.erpTokenEnc && c.progressEvents) {
    const event = progressEvent(s.status) ?? "design.customer_approved"; // FINAL_READY: approved, its files went by A.7
    const extra = { ...(await progressExtra({ ...s, erpClient: c }, event, {})), resent: true };
    await queueProgressEvent({ ...s, erpClient: c }, event, extra);
    events.push(event);
  }
  if (c.webhookUrl && c.statusEvents) await add("survey.status_changed", statusView(s) as unknown as Prisma.InputJsonValue);
  if (c.webhookUrl && s.status === "FINAL_READY" && s.deliverables) await add("design.final_ready", {});
  if (!events.length) return { ok: false, status: 409, error: `${c.name} takes no status events (no PVERP token with "Tell PVERP each step", and no webhook URL with status events)` };
  const note = `Current status sent to the ERP again${s.id !== asked.id ? ` (from ${asked.code})` : ""}: ${s.code} ${s.status} · ${events.join(", ")}`;
  await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by, note } });
  if (s.id !== asked.id) {
    const was = await db.surveyRequest.findUnique({ where: { id: asked.id }, select: { status: true } });
    await db.surveyEvent.create({ data: { surveyId: asked.id, status: was!.status, by, note } });
  }
  return { ok: true, designId: s.code, status: s.status, events };
}

/** The JSON of one progress event, built when it is sent (`current` / `superseded` as they are then). */
export async function progressBody(d: { eventId: string; event: string; surveyId: string; payload: unknown }) {
  const s = await db.surveyRequest.findUnique({ where: { id: d.surveyId }, select: { code: true, erpSurveyId: true } });
  if (!s) throw new Error("The design request is gone");
  return { code: s.code, body: JSON.stringify({ eventId: d.eventId, event: d.event, designId: s.code, erpSurveyId: s.erpSurveyId, ...(d.payload as object), ...(await chainNow(d.surveyId)) }) };
}

/** The JSON of one call to the ERP's webhook URL (survey.status_changed, design.final_ready), built when it is sent. */
export async function webhookBody(d: { eventId: string; event: string; surveyId: string; payload: unknown }) {
  return JSON.stringify(d.event === "design.final_ready"
    ? await finalPayload(d.surveyId, d.eventId, new Date())
    : { event: d.event, eventId: d.eventId, sentAt: iso(new Date()), ...(d.payload as object), ...(await chainNow(d.surveyId)) });
}

/** POSTs one progress event to PVERP: { eventId, event, designId, erpSurveyId, designVersion, status, customerStatus, occurredAt, customerLink?, reason?, current, superseded }. */
async function sendProgress(d: { eventId: string; event: string; surveyId: string; payload: unknown; erpClient: ErpClient }) {
  const { code, body } = await progressBody(d);
  const url = baseOf(d.erpClient) + PROGRESS_PATH;
  return erpFetch(d.erpClient, url, {
    method: "POST", body, timeoutMs: 15_000,
    headers: { "content-type": "application/json", "idempotency-key": d.eventId, "user-agent": "EvergreenDesignPortal/1 (progress)", ...pverpHeaders(d.erpClient, url, body) },
  }, { what: `Progress ${d.event} to PVERP (${code})`, maxBytes: 200_000 });
}

export interface Deliverable { kind: string; fileName: string; mimeType: string; sizeBytes: number; sha256: string; key: string }
export interface Deliverables {
  version: number; approvedAt: string | null; recordHash: string | null;
  summary: {
    capacityKwp: number | null; panelCount: number | null;
    /** Only when the strings do not hold every panel: the kWp in them, which the units and the specific yield are for. */
    capacityInStringsKwp?: number;
    /** Units a year, P50 (expected in an average year): the design's figure for the kWp in strings. */
    annualGenerationKwh: number | null; structure: string | null;
    /** Poor year, 1 in 10 (P90), units a year; performance ratio; specific yield kWh/kWp a year. Absent in older deliverables. */
    annualGenerationP90Kwh?: number | null; performanceRatio?: number | null; specificYield?: number | null;
    /** P75 and P95, units a year, and the performance ratio in a P75, P90 and P95 year. Absent in older deliverables. */
    annualGenerationP75Kwh?: number; annualGenerationP95Kwh?: number; performanceRatioP75?: number; performanceRatioP90?: number; performanceRatioP95?: number;
  };
  files: Deliverable[];
  /** The approved-design package (facts, survey text, public page link) — newer approvals only. */
  pkg?: { facts: import("./final-package").PackageFacts; survey: import("./final-package").SurveySnapshot | null; link: string };
  /** Parts that could not be made. */
  problems?: string[];
}

const PXX_FIELDS = ["annualGenerationP75Kwh", "annualGenerationP95Kwh", "performanceRatioP75", "performanceRatioP90", "performanceRatioP95"] as const;
/** The optional P75 / P95 fields of the summary, with the performance ratio of each. */
export function pxxSummary(rows: { key: string; kwh: number; pr: number | null }[] | undefined): Pick<Deliverables["summary"], (typeof PXX_FIELDS)[number]> {
  const at = (key: string) => rows?.find((r) => r.key === key);
  const p75 = at("P75"), p90 = at("P90"), p95 = at("P95");
  return {
    ...(p75 ? { annualGenerationP75Kwh: p75.kwh } : {}), ...(p95 ? { annualGenerationP95Kwh: p95.kwh } : {}),
    ...(p75?.pr != null ? { performanceRatioP75: p75.pr } : {}), ...(p90?.pr != null ? { performanceRatioP90: p90.pr } : {}), ...(p95?.pr != null ? { performanceRatioP95: p95.pr } : {}),
  };
}

/** Fresh 24-hour download links for the final files. */
export async function deliverableLinks(d: Deliverables) {
  const s = storage();
  return Promise.all(d.files.map(async ({ key, ...f }) => {
    const url = await s.getUrl(key, { expiresInSec: 24 * 3600, downloadName: f.fileName, viaPortal: true });
    return { ...f, downloadUrl: /^https?:\/\//.test(url) ? url : env.appUrl + url };
  }));
}

/** Job erp_final: once the customer approves, store the final files and queue design.final_ready. */
export async function buildFinal(surveyId: string) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { erpClient: true, project: true } });
  // only for an approved design (a request reopened or cancelled meanwhile waits for the next approval)
  if (!s?.project || (s.status !== "APPROVED" && s.status !== "FINAL_READY")) return;
  const p = s.project;
  const approval = await db.approval.findFirst({ where: { projectId: p.id }, orderBy: { approvedAt: "desc" } });
  const v = approval
    ? await db.designVersion.findUnique({ where: { id: approval.versionId } })
    : await db.designVersion.findFirst({ where: { projectId: p.id, status: "READY" }, orderBy: { number: "desc" } });
  if (!v) throw new Error("No processed design version to deliver");
  const st = storage();
  const files: Deliverable[] = [];
  const problems: string[] = [];
  const put = async (kind: string, fileName: string, mimeType: string, make: () => Promise<Buffer> | Buffer) => {
    // one part failing (a missing report, an old engineering save) must not stop the rest from reaching PVERP
    try {
      const buf = await make();
      const key = `surveys/${s.id}/final/v${v.number}/${fileName}`;
      await st.put(key, buf, { contentType: mimeType, downloadName: fileName });
      files.push({ kind, fileName, mimeType, sizeBytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), key });
    } catch (e) {
      if (isStorageUnavailable(e)) throw e; // tried again later, instead of a package without this part
      problems.push(`${kind}: ${e instanceof Error ? e.message : String(e)}`);
      console.error(`[erp] final file ${kind} for ${s.code}`, e);
    }
  };

  const { projectEngineering, savedEngineering } = await import("@/lib/engineering/store");
  const { buildSld, sldSvgString } = await import("@/lib/engineering/sld");
  const { finalEstimate } = await import("@/lib/engineering/yield");
  let eng: ReturnType<typeof savedEngineering> = null;
  try { eng = await projectEngineering(p, v); } catch (e) { if (isStorageUnavailable(e)) throw e; problems.push(`engineering: ${(e as Error).message}`); }
  const { readEstimate } = await import("@/lib/energy/model");
  // one figure: the design's P50 for the kWp in its strings (older estimates are converted to the current model first)
  let estimate: import("@/lib/energy/model").EnergyEstimate | null = null;
  let annual: number | null = null, p90: number | null = null, kwp: number | null = p.systemSizeKw;
  try {
    const f = finalEstimate(p, v, { engineering: eng });
    estimate = f.estimate; kwp = f.kwp; annual = f.annualKwh; p90 = f.p90Kwh;
  } catch (e) {
    problems.push(`generation: ${(e as Error).message}`);
    try { estimate = readEstimate(v.energyEstimate); } catch { /* none */ }
    if (estimate && p.systemSizeKw) annual = Math.round(estimate.annual.clean * p.systemSizeKw);
  }
  const { showsPxx } = await import("@/lib/processing/server");
  const pxx = await showsPxx(v);
  const performanceRatio = estimate && Number.isFinite(estimate.performanceRatio) ? Math.round(estimate.performanceRatio * 1000) / 1000 : null;
  const specificYield = annual != null && kwp ? Math.round(annual / kwp) : null;

  // the package: approval, design, BOM, survey — and the page PVERP opens without a sign-in
  const { packageFacts, packagePdf, surveySnapshot, electricalOf } = await import("./final-package");
  const { consentText } = await import("@/lib/approval");
  const publicToken = s.publicToken ?? randomBytes(24).toString("base64url");
  const link = `${env.appUrl}/d/${publicToken}`;
  const facts = packageFacts({ designId: s.code, project: p, version: v, approval, consent: approval ? consentText(p, v.number) : null, eng, annualKwh: annual,
    annualP90Kwh: p90, performanceRatio, migratedFrom: estimate?.migratedFrom ?? null,
    electrical: (() => { try { return electricalOf({ eng, estimate, kwp, adjusted: annual, p90, pxx }); } catch (e) { problems.push(`electrical: ${(e as Error).message}`); return null; } })() });
  let survey: import("./final-package").SurveySnapshot | null = null;
  if (s.liveDetails && s.erpClient) {
    try {
      const { liveSurvey } = await import("./live");
      const { pverpView } = await import("./pverp-view");
      const live = await liveSurvey({ erpSurveyId: s.erpSurveyId, code: s.code, erpClient: s.erpClient }, true);
      const view = live.ok ? pverpView(live.raw) : null;
      if (view) survey = surveySnapshot(view);
      else problems.push(`survey: ${live.ok ? "not in PVERP's layout" : live.error}`);
    } catch (e) { problems.push(`survey: ${(e as Error).message}`); }
  }
  await put("FINAL_PACKAGE_PDF", `${p.code}-approved-design-v${v.number}.pdf`, "application/pdf", () => packagePdf(facts, survey, link));
  if (v.reportKey) await put("CUSTOMER_REPORT_PDF", `${p.code}-design-v${v.number}.pdf`, "application/pdf", () => st.get(v.reportKey!));
  if (eng) {
    const { design: d, result: r } = eng;
    await put("SLD", `${p.code}-sld-v${v.number}.svg`, "image/svg+xml", () => Buffer.from(sldSvgString(buildSld(d, r, { code: p.code, customer: p.customerName, date: d.savedAt?.slice(0, 10) }))));
    await put("BOM", `${p.code}-bom-v${v.number}.csv`, "text/csv", () => Buffer.from(["Item,Specification,Quantity,Unit", ...r.bom.map((b) => [b.item, b.spec, b.qty, b.unit].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(","))].join("\r\n"), "utf8"));
    const json = { project: p.code, version: v.number, module: d.module, inverter: d.inverter, inverterCount: d.inverterCount, mppts: d.mppts, dcKwp: r.dcKwp, acKw: r.acKw, panels: r.panelsUsed, bom: r.bom };
    await put("ENGINEERING_JSON", `${p.code}-engineering-v${v.number}.json`, "application/json", () => Buffer.from(JSON.stringify(json, null, 2)));
  }
  const layout = v.layout as { structureType?: string } | null;
  const d: Deliverables = {
    version: v.number, approvedAt: approval ? iso(approval.approvedAt) : null, recordHash: approval ? `sha256:${approval.recordHash}` : null,
    summary: {
      capacityKwp: facts.capacityKw ?? p.systemSizeKw, panelCount: facts.panelCount, ...(facts.capacityInStringsKw != null ? { capacityInStringsKwp: facts.capacityInStringsKw } : {}), annualGenerationKwh: annual, structure: layout?.structureType ?? p.structureType ?? null,
      annualGenerationP90Kwh: p90, performanceRatio, specificYield, ...pxxSummary(facts.electrical?.generation?.pxx),
    },
    files, pkg: { facts, survey, link }, problems,
  };
  await db.surveyRequest.update({ where: { id: s.id }, data: { deliverables: d as unknown as Prisma.InputJsonValue, publicToken } });
  // reopened (or cancelled) while the files were being made: they stay on record, but are not sent and the
  // request is not moved to FINAL_READY (the next approval makes them again)
  const now = await db.surveyRequest.findUnique({ where: { id: s.id }, select: { status: true } });
  if (now?.status !== "APPROVED" && now?.status !== "FINAL_READY") return;
  if (s.erpClient?.webhookUrl && s.erpClient.active)
    await db.erpDelivery.create({ data: { eventId: `evt_${randomUUID()}`, event: "design.final_ready", erpClientId: s.erpClient.id, surveyId: s.id, payload: {} } });
  // PVERP (a connection with PVERP's API token): the approved design and its files go to PVERP's design endpoint.
  if (s.erpClient?.erpTokenEnc && s.erpClient.active && s.erpClient.progressEvents)
    await db.erpDelivery.create({ data: { eventId: `evt_${randomUUID()}`, event: DESIGN_PUSH, erpClientId: s.erpClient.id, surveyId: s.id, payload: {} } });
  await setSurveyStatus(s.id, "FINAL_READY", "system", `${files.length} final files ready${problems.length ? ` (left out: ${problems.join("; ").slice(0, 300)})` : ""}`);
}

async function finalPayload(surveyId: string, eventId: string, sentAt: Date) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId } });
  const d = s?.deliverables as unknown as Deliverables | null;
  if (!s || !d) throw new Error("Final files are missing");
  return {
    event: "design.final_ready", eventId, sentAt: iso(sentAt), designId: s.code, erpSurveyId: s.erpSurveyId, portalSurveyId: s.code, designVersion: d.version,
    approval: { approvedAt: d.approvedAt, recordHash: d.recordHash }, summary: d.summary, files: await deliverableLinks(d),
    ...(await chainNow(surveyId)),
  };
}

export const DESIGN_PUSH = "design.push";

/** The URL a design is pushed to: {PVERP address}/api/external/evergreen-design/requests/{designId}/design. */
export function designPushUrl(c: Pick<ErpClient, "baseUrl">, designId: string) {
  return baseOf(c) + DESIGN_PUSH_PATH.replace("{designId}", encodeURIComponent(designId));
}

/** The approved design for PVERP: `data` (eventId, designTitle, designLink, remarks) and the final files as `designFiles`. */
/** The electrical summary PVERP keeps with the design: generation scenarios, every loss, and the caveats. */
export function electricalSummary(el: import("./final-package").Electrical) {
  return {
    generation: el.generation ? {
      cleanedKwhPerYear: el.generation.cleaned, notCleanedKwhPerYear: el.generation.notCleaned, kwhPerKwp: el.generation.perKwp,
      ...(el.generation.p90 != null ? { p90KwhPerYear: el.generation.p90 } : {}),
      ...(el.generation.performanceRatio != null ? { performanceRatio: el.generation.performanceRatio } : {}),
      ...(el.generation.shade ? { shadeLossPctPerYear: el.generation.shade.yearPct, shadeLossWorstMonth: { month: el.generation.shade.worstMonth, pct: el.generation.shade.worstPct } } : {}),
      estimate: el.generation.p90 != null ? "P50 (expected, average year), not guaranteed" : "conservative, not guaranteed",
    } : null,
    losses: el.losses.map((l) => ({ label: l.label, pct: l.pct, inTotal: l.inTotal })),
    totalLossPct: el.totalLossPct,
    electrical: [...el.params, ...el.mppts, ...el.cables, ...el.protection].map((r) => ({ label: r.label, value: r.value })),
    caveats: el.caveats,
  };
}

export async function designPushForm(surveyId: string, eventId: string) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { project: { select: { code: true, systemSizeKw: true } } } });
  const d = s?.deliverables as unknown as Deliverables | null;
  if (!s || !d) throw new Error("Final files are missing");
  const kw = d.summary.capacityKwp ?? s.project?.systemSizeKw ?? null;
  const f = d.pkg?.facts;
  const remarks = [
    d.approvedAt ? `Approved by the customer${f?.approval ? ` (${f.approval.name})` : ""} on ${d.approvedAt.slice(0, 10)}, on video with an OTP` : "Approved by the customer",
    `design version ${d.version}`,
    f?.panelCount ? `${f.panelCount} × ${f.module ?? "panels"}` : d.summary.panelCount ? `${d.summary.panelCount} panels` : null,
    f?.stringsNote ?? null,
    f?.inverter ? `inverter ${f.inverter}` : null,
    ...(f?.structures.length ? f.structures : d.summary.structure ? [`${d.summary.structure} structure`] : []),
    d.summary.annualGenerationKwh ? `about ${d.summary.annualGenerationKwh.toLocaleString("en-IN")} kWh a year${d.summary.annualGenerationP90Kwh != null ? ` expected (P50), at least ${d.summary.annualGenerationP90Kwh.toLocaleString("en-IN")} in a poor year (P90)` : ""}` : null,
    d.recordHash ? `approval record ${d.recordHash}` : null,
  ].filter(Boolean).join(" · ");
  const bom = f?.bom.length ? f.bom.map((b) => ({ name: b.spec ? `${b.item} (${b.spec})` : b.item, quantity: b.qty, unit: b.unit })) : undefined;
  // the approved-design page: 3D design, approval video, survey — opens without a sign-in or OTP
  const page = d.pkg?.link ?? (s.publicToken ? `${env.appUrl}/d/${s.publicToken}` : null);
  const data = {
    eventId,
    designVersion: d.version,
    designTitle: `${kw != null ? `${kw} kW ` : ""}rooftop design${s.project?.code ? ` (${s.project.code} v${d.version})` : ""}`,
    designLink: page ?? `${env.appUrl}/view/${encodeURIComponent(s.code)}`,
    ...(page ? { proposalPdfUrl: `${page.replace("/d/", "/api/d/")}/package`, approvalVideoUrl: `${page}#approval` } : {}),
    summary: {
      capacityKw: kw, panelCount: f?.panelCount ?? d.summary.panelCount, ...(d.summary.capacityInStringsKwp != null ? { capacityInStringsKw: d.summary.capacityInStringsKwp } : {}), module: f?.module ?? null, inverter: f?.inverter ?? null,
      structure: d.summary.structure, structureTables: f?.structures ?? [], annualGenerationKwh: d.summary.annualGenerationKwh,
      ...(d.summary.annualGenerationP90Kwh != null ? { annualGenerationP90Kwh: d.summary.annualGenerationP90Kwh } : {}),
      ...(d.summary.performanceRatio != null ? { performanceRatio: d.summary.performanceRatio } : {}),
      ...(d.summary.specificYield != null ? { specificYield: d.summary.specificYield } : {}),
      ...Object.fromEntries(PXX_FIELDS.flatMap((k) => (d.summary[k] != null ? [[k, d.summary[k]]] : []))),
      approvedAt: d.approvedAt, approvedBy: f?.approval?.name ?? null, approvalRecord: d.recordHash,
      ...(f?.electrical ? electricalSummary(f.electrical) : {}),
    },
    ...(bom ? { bom } : {}),
    remarks: "",
    ...(await chainNow(surveyId)),
  };
  // PVERP takes at most 10 files of 25 MB each, and no HTML / XML / scripts: what does not fit is left out and
  // said so (in remarks, and in the delivery's warning), never dropped silently. Sizes are the stored files' own.
  const st = storage();
  const { refusedFile, planPushFiles } = await import("./design-push");
  // by position, not by name: two final files with the same name must not send one file's bytes twice
  const bufs: (Buffer | null)[] = [];
  for (const f of d.files) bufs.push(refusedFile(f.fileName, f.mimeType) ? null : await st.get(f.key));
  const { send, left } = planPushFiles(d.files.map((f, i) => ({ kind: f.kind, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: bufs[i]?.length ?? f.sizeBytes, index: i })));
  data.remarks = `${remarks}. Final files attached: ${send.map((x) => x.fileName).join(", ") || "none"}.${left.length ? ` Not attached: ${left.map((x) => `${x.fileName} (${x.reason})`).join(", ")}.` : ""}`;
  const form = new FormData();
  form.append("data", JSON.stringify(data));
  for (const f of send) form.append("designFiles", new Blob([new Uint8Array(bufs[f.index!]!)], { type: f.mimeType }), f.fileName);
  return { form, data, sent: send.map(({ kind, fileName, mimeType, sizeBytes }) => ({ kind, fileName, mimeType, sizeBytes })), left };
}

/** POSTs the approved design to PVERP (multipart), their API 3. */
export async function pushDesign(c: ErpClient, surveyId: string, eventId: string) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { code: true } });
  if (!s) throw new Error("The design request is gone");
  const url = designPushUrl(c, s.code);
  const { form, sent, left } = await designPushForm(surveyId, eventId);
  const res = await erpFetch(c, url, {
    method: "POST", body: form, timeoutMs: 120_000, // fetch writes the multipart boundary itself
    // PVERP: a multipart upload is signed over "<X-Timestamp>." (an empty body)
    headers: { "idempotency-key": eventId, "user-agent": "EvergreenDesignPortal/1 (design)", ...pverpHeaders(c, url, "") },
  }, { what: `Approved design to PVERP (${s.code})`, maxBytes: 1_000_000 }).catch((e: unknown) => {
    // no answer (timeout, refused, blocked): the attempt still records which files it tried to send
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { pushFiles: { sent, left } });
  });
  return { ...res, sent, left };
}

/** Sends due webhook calls. Each body is built at send time, so download links are always fresh. `onlyIds`: just these (an admin's "Send now"). */
export async function runDeliveries(o: { onlyIds?: string[] } = {}) {
  const due = await db.erpDelivery.findMany({ where: { status: "PENDING", nextRetryAt: { lte: new Date() }, ...(o.onlyIds ? { id: { in: o.onlyIds } } : {}) }, include: { erpClient: true }, orderBy: { createdAt: "asc" }, take: 20 });
  for (const d of due) {
    // PVERP's steps go in order: an earlier step of the same request still waiting holds the later ones back
    if (PROGRESS_EVENTS.includes(d.event) || d.event === DESIGN_PUSH) {
      const earlier = await db.erpDelivery.count({ where: { surveyId: d.surveyId, status: "PENDING", event: { in: PROGRESS_EVENTS }, createdAt: { lt: d.createdAt } } });
      if (earlier) continue;
    }
    const claimed = await db.erpDelivery.updateMany({ where: { id: d.id, status: "PENDING", attempts: d.attempts }, data: { attempts: { increment: 1 }, nextRetryAt: new Date(Date.now() + 10 * 60_000) } });
    if (!claimed.count) continue;
    const attempts = d.attempts + 1;
    const push = d.event === DESIGN_PUSH;
    let code: number | null = null, text = "";
    let files: { sent: import("./design-push").PushFile[]; left: import("./design-push").LeftOut[] } | null = null;
    try {
      if (push || PROGRESS_EVENTS.includes(d.event)) {
        if (push) {
          const res = await pushDesign(d.erpClient, d.surveyId, d.eventId);
          files = { sent: res.sent, left: res.left };
          code = res.status; text = res.text;
        } else {
          const res = await sendProgress(d);
          code = res.status; text = res.text;
        }
      } else {
        const hook = resolveUrl(d.erpClient, d.erpClient.webhookUrl);
        if (!hook) throw new Error("No webhook URL set for this ERP");
        const body = await webhookBody(d);
        const res = await erpFetch(d.erpClient, hook, {
          method: "POST", body, timeoutMs: 10_000,
          headers: { "content-type": "application/json", "user-agent": "EvergreenDesignPortal/1 (webhook)", ...pverpHeaders(d.erpClient, hook, body) },
        }, { what: `Webhook ${d.event}`, maxBytes: 1_000_000 });
        code = res.status;
        text = res.text;
      }
    } catch (e) {
      text = e instanceof Error ? e.message : String(e);
      const pf = (e as { pushFiles?: typeof files }).pushFiles;
      if (pf) files = pf;
    }
    const ok = code !== null && code >= 200 && code < 300;
    // PVERP: 400 / 404 / 422 mean the call itself is wrong; sending it again unchanged will not help
    const final = (push || PROGRESS_EVENTS.includes(d.event)) && (code === 400 || code === 404 || code === 422);
    const retry = ok || final ? null : nextRetry(attempts);
    // the design push keeps PVERP's whole answer (its filesFailed list), the API log has it too
    const { PUSH_ANSWER_CHARS, addAttempt, pushWarning, readPushAnswer } = await import("./design-push");
    const kept = text.slice(0, push ? PUSH_ANSWER_CHARS : 1000);
    let warning = push ? pushWarning({ code, answer: ok ? readPushAnswer(text) : null, left: files?.left ?? [] }) : null;
    const gaveUp = push && !ok && !retry;
    if (gaveUp && code !== 422) warning = [`PVERP did not take the design after ${attempts} ${attempts === 1 ? "try" : "tries"} (last: ${code ? `HTTP ${code}` : "no answer"}${text ? `, ${text.slice(0, 300)}` : ""})`, warning].filter(Boolean).join(". ");
    const pushData: Prisma.ErpDeliveryUpdateInput = push ? {
      warning,
      ...(files ? { sentFiles: addAttempt(d.sentFiles, { at: iso(new Date()), attempt: attempts, httpStatus: code, files: files.sent, left: files.left }) as unknown as Prisma.InputJsonValue } : {}),
    } : {};
    await db.erpDelivery.update({
      where: { id: d.id },
      data: ok
        ? { status: "DELIVERED", deliveredAt: new Date(), lastStatus: code, lastResponse: kept, nextRetryAt: null, ...pushData }
        : { status: retry ? "PENDING" : "FAILED", lastStatus: code, lastResponse: kept, nextRetryAt: retry, ...pushData },
    });
    // PVERP has the design but not all of it (or stored nothing): the team is told on the request, the project and the bell
    if (push && warning && (ok || gaveUp)) await pushAlert(d.surveyId, d.eventId, ok ? "stored_part" : code === 422 ? "rejected" : "not_delivered", code, warning).catch((e) => console.error("[erp] push alert", e));
  }
}

/** A design push that needs an admin: a SurveyEvent and a ProjectEvent (the team's bell shows project events). */
async function pushAlert(surveyId: string, eventId: string, kind: "stored_part" | "rejected" | "not_delivered", code: number | null, warning: string) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { status: true, projectId: true, code: true } });
  if (!s) return;
  await db.surveyEvent.create({ data: { surveyId, status: s.status, by: "system", note: `Approved design to PVERP (HTTP ${code ?? "—"}, ${eventId}): ${warning}`.slice(0, 1000) } });
  if (s.projectId) await db.projectEvent.create({ data: { projectId: s.projectId, type: kind === "stored_part" ? "erp.design_files_failed" : kind === "rejected" ? "erp.design_rejected" : "erp.design_not_delivered", actor: "system", data: { designId: s.code, eventId, httpStatus: code, warning } } });
}

/** A design push delivery as the admin sees it after "Send now" / "Send the final design again". */
export async function deliveryResult(id: string) {
  const d = await db.erpDelivery.findUniqueOrThrow({ where: { id } });
  const { lastAttempt } = await import("./design-push");
  const a = lastAttempt(d.sentFiles);
  return {
    id: d.id, eventId: d.eventId, event: d.event, status: d.status, attempts: d.attempts, lastStatus: d.lastStatus, lastResponse: d.lastResponse,
    warning: d.warning, nextRetryAt: d.nextRetryAt && d.status === "PENDING" ? iso(d.nextRetryAt) : null,
    filesSent: a?.files ?? null, filesLeftOut: a?.left ?? null,
  };
}

/** Admin's "Send now": a delivery that was not delivered goes again at once with its SAME eventId. */
export async function sendDeliveryNow(id: string): Promise<{ ok: true; result: Awaited<ReturnType<typeof deliveryResult>> & { held: boolean } } | { ok: false; status: 400 | 409; error: string }> {
  const d = await db.erpDelivery.findUnique({ where: { id }, include: { survey: { select: { status: true } } } });
  if (!d || d.status === "DELIVERED") return { ok: false, status: 400, error: "Nothing to resend" };
  // an approved design is only sent while the request is still approved (a reopened one waits for the next approval)
  if (d.event === DESIGN_PUSH && d.survey.status !== "FINAL_READY" && d.survey.status !== "APPROVED") return { ok: false, status: 409, error: "This request is no longer approved: its earlier design is not sent" };
  await db.erpDelivery.update({ where: { id: d.id }, data: { status: "PENDING", attempts: 0, nextRetryAt: new Date() } });
  await runDeliveries({ onlyIds: [d.id] });
  const r = await deliveryResult(d.id);
  // still waiting with no try: an earlier step of the same request goes first
  return { ok: true, result: { ...r, held: r.status === "PENDING" && r.attempts === 0 } };
}

/**
 * Admin: send a FINAL_READY request's approved design to PVERP again, now. A design push that was never delivered
 * (failed or still waiting) is sent again with its SAME eventId: PVERP never completed it. If the last one was
 * delivered, a NEW delivery with a new eventId and all the files is made: a correction that replaces the earlier one.
 */
export async function resendFinalDesign(surveyId: string, actor: { id: string; role: Role }): Promise<{ ok: true; mode: "same" | "correction" | "first"; result: Awaited<ReturnType<typeof deliveryResult>> } | { ok: false; status: 403 | 404 | 409; error: string }> {
  if (actor.role !== "ADMIN") return { ok: false, status: 403, error: "Admins only" };
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { erpClient: true } });
  if (!s) return { ok: false, status: 404, error: "Design request not found" };
  if (s.status !== "FINAL_READY") return { ok: false, status: 409, error: "Only a request whose final design is ready (FINAL_READY) can be sent again" };
  if (!s.deliverables) return { ok: false, status: 409, error: "The final files are not made yet: press “Make final package and send to PVERP”" };
  const c = s.erpClient;
  if (!c?.erpTokenEnc || !c.active || !c.progressEvents) return { ok: false, status: 409, error: "This request's ERP connection has no PVERP API token, is switched off, or does not tell PVERP each step" };
  const plan = await designResendPlan(s.id);
  let id: string;
  if (plan.mode === "same") {
    id = plan.deliveryId!;
    await db.erpDelivery.update({ where: { id }, data: { status: "PENDING", attempts: 0, nextRetryAt: new Date() } });
  } else {
    id = (await db.erpDelivery.create({ data: { eventId: `evt_${randomUUID()}`, event: DESIGN_PUSH, erpClientId: c.id, surveyId: s.id, payload: {} } })).id;
  }
  const d = await db.erpDelivery.findUniqueOrThrow({ where: { id }, select: { eventId: true } });
  await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: `user:${actor.id}`, note: plan.mode === "same" ? `Final design sent to PVERP again (same event ${d.eventId}: never delivered)` : plan.mode === "correction" ? `Final design sent to PVERP again as a correction (new event ${d.eventId}, all files; replaces the delivered one)` : `Final design sent to PVERP (event ${d.eventId})` } });
  await runDeliveries({ onlyIds: [id] });
  return { ok: true, mode: plan.mode, result: await deliveryResult(id) };
}

/** What "Send the final design again" would do: reuse the newest design push if never delivered, else a new one. */
export async function designResendPlan(surveyId: string): Promise<{ mode: "same" | "correction" | "first"; deliveryId: string | null; eventId: string | null }> {
  const last = await db.erpDelivery.findFirst({ where: { surveyId, event: DESIGN_PUSH }, orderBy: { createdAt: "desc" }, select: { id: true, eventId: true, status: true } });
  if (!last) return { mode: "first", deliveryId: null, eventId: null };
  return last.status === "DELIVERED" ? { mode: "correction", deliveryId: last.id, eventId: last.eventId } : { mode: "same", deliveryId: last.id, eventId: last.eventId };
}

// ------------------------------------------------------------------ file downloads

const MAX_FILE_ATTEMPTS = 4;

/** Job survey_files: downloads every pending file of a survey into the portal's storage. */
export async function downloadSurveyFiles(surveyId: string) {
  const files = await db.surveyFile.findMany({ where: { surveyId, status: "PENDING" } });
  const owner = await db.surveyRequest.findUnique({ where: { id: surveyId }, select: { code: true, erpClient: { select: { id: true, name: true, allowedDomain: true, fileHosts: true } } } });
  let left = 0;
  for (const f of files) {
    try {
      const via = owner?.erpClient ? { client: owner.erpClient, what: `Survey file ${f.slot} (${owner.code})` } : undefined;
      const { buf, contentType } = await safeDownload(f.sourceUrl!, MAX_FILE_BYTES[f.type as keyof typeof MAX_FILE_BYTES] ?? MAX_FILE_BYTES.PHOTO, 120_000, via);
      await storeSurveyFile(f.id, buf, f.mimeType || contentType || "application/octet-stream", "erp");
    } catch (e) {
      const attempts = f.attempts + 1;
      const final = attempts >= MAX_FILE_ATTEMPTS || /sha256|private network|must be https|talks to PVERP/i.test(String(e));
      if (!final) left++;
      await db.surveyFile.update({ where: { id: f.id }, data: { attempts, error: (e instanceof Error ? e.message : String(e)).slice(0, 500), status: final ? "FAILED" : "PENDING" } });
    }
  }
  if (left) throw new Error(`${left} file(s) could not be downloaded yet — will retry`);
  if (await db.surveyFile.count({ where: { surveyId, status: "FAILED" } })) await notifyEngineer(surveyId).catch(() => {});
}

/** Required slots with no stored (or downloading) file. */
export async function missingSlots(surveyId: string) {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { files: true } });
  if (!s?.payload) return []; // a design request: its files are in the ERP
  return expectedSlots(s.payload as unknown as SurveyPayload, s.files.map((f) => f.slot))
    .filter((e) => e.required && !s.files.some((f) => f.slot === e.slot && (f.status === "STORED" || f.status === "PENDING")))
    .map((e) => e.slot);
}

/** SMS to the survey's engineer with a link to the slots still needed. */
export async function notifyEngineer(surveyId: string): Promise<{ ok: boolean; error?: string }> {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId }, include: { engineer: true } });
  if (!s?.engineer?.phone || !s.engineer.active) return { ok: false, error: "No active engineer with a mobile number on this survey" };
  const missing = (await missingSlots(surveyId)).length;
  if (!missing) return { ok: false, error: "Nothing is missing" };
  const { dispatch } = await import("@/lib/notify");
  const { staffTemplates } = await import("@/lib/notify/templates");
  const [r] = await dispatch({
    template: "survey_files_needed", channels: ["WHATSAPP"], to: { mobile: s.engineer.phone },
    rendered: staffTemplates.surveyAssigned({ name: s.engineer.name, code: s.code, customer: s.customerName, missing, link: `${env.appUrl}/field/surveys/${s.id}` }),
  });
  if (r && !r.ok) return { ok: false, error: r.error };
  await db.surveyEvent.create({ data: { surveyId, status: s.status, by: "system", note: `Engineer asked for ${missing} missing file(s)` } });
  return { ok: true };
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "video/mp4": "mp4", "video/quicktime": "mov", "application/pdf": "pdf" };

/** Saves the bytes of one survey file (download, ERP multipart upload or the engineer's phone). */
export async function storeSurveyFile(fileId: string, buf: Buffer, mimeType: string, by: string) {
  const f = await db.surveyFile.findUniqueOrThrow({ where: { id: fileId } });
  const sha = createHash("sha256").update(buf).digest("hex");
  if (f.sha256 && by === "erp" && f.sha256 !== sha) throw new Error("sha256 of the downloaded file does not match the one sent");
  const key = `surveys/${f.surveyId}/files/${f.slot}-${sha.slice(0, 10)}.${EXT[mimeType] ?? "bin"}`;
  await storage().put(key, buf, { contentType: mimeType });
  if (f.storageKey && f.storageKey !== key) await storage().delete(f.storageKey).catch(() => {});
  await db.surveyFile.update({ where: { id: f.id }, data: { status: "STORED", storageKey: key, storedSha256: sha, storedBytes: buf.length, mimeType, error: null, uploadedBy: by } });
  await db.surveyRequest.update({ where: { id: f.surveyId }, data: { updatedAt: new Date() } });
}

/** Runs the scheduler's ERP work now instead of waiting for its next minute. */
export function kick() {
  setTimeout(() => { import("@/lib/scheduler").then((m) => m.runDueJobs()).catch(() => {}); }, 200);
}

/** POST /design-requests: a design asked for against one of the ERP's site surveys (details stay in the ERP). */
export async function acceptDesign(client: ErpClient, r: import("./live").DesignRequest) {
  const { acceptDesignRequest } = await import("./live");
  const res = await acceptDesignRequest(client, r, aiAvailable, statusChanged);
  if (res.status === 200 || res.status === 202) kick();
  return res;
}

// ------------------------------------------------------------------ reopen (POST /design-requests/{designId}/reopen)

/** Body of POST /design-requests/{designId}/reopen. */
export const reopenSchema = z.object({
  reason: z.string({ message: "reason is required" }).trim().min(1, "reason is required").max(500),
  note: z.string().trim().max(2000).nullish(),
});

/** Statuses a reopen moves on; any other status is open already (answered unchanged). */
const REOPENS: SurveyStatus[] = ["CANCELLED", "SENT_TO_CUSTOMER", "APPROVED", "FINAL_READY"];

/**
 * PVERP asks for more design work on the same design id. Cancelled: open again where it stood (its project's step,
 * else the designer queue). With the customer or approved: REVISION, the project back to "comments pending" so a new
 * design version can be made; the approved version stays locked and its approval record is not touched. The
 * designer who had it keeps it while still active, else the next in turn. Open already: answered unchanged.
 */
export async function reopenDesign(clientId: string, id: string, by: string, r: z.infer<typeof reopenSchema>): Promise<{ status: 200 | 404 | 409; body: Record<string, unknown> }> {
  const s = await surveyForClient(clientId, id);
  if (!s) return { status: 404, body: { error: "No design request or survey with this id" } };
  if (s.replacedBy) return { status: 409, body: { error: `${s.code} was replaced by ${s.replacedBy.code}; reopen that one`, designId: s.code, replacedBy: s.replacedBy.code, ...(await chainFields(s)) } };
  if (!REOPENS.includes(s.status)) return { status: 200, body: { ...(await statusBody(s)), reopened: false } };
  const project = s.project;
  const approved = s.status === "APPROVED" || s.status === "FINAL_READY" || project?.status === "APPROVED";
  // where it goes: REVISION for a design the customer has seen or approved; a cancelled one goes back to its step
  const to: SurveyStatus = !project ? (s.route === "AI" ? "AI_DRAFTING" : "ROUTED_TO_HUMAN")
    : s.status !== "CANCELLED" || approved ? "REVISION" : statusFromProject(project.status);
  const note = `Reopened by ${by}: ${r.reason}${r.note ? ` — ${r.note}` : ""}`.slice(0, 3000);
  // claimed on the status it was read with (two reopens sent at the same moment reopen it once), together with the
  // project's step, so the minute sync never sees one moved without the other
  const claimed = await db.$transaction(async (tx) => {
    const c = await tx.surveyRequest.updateMany({ where: { id: s.id, status: s.status }, data: { status: to, cancelledReason: null } });
    if (!c.count) return false;
    // the project's step that maps to REVISION; new versions can be made again (an approved one stays locked)
    if (project && to === "REVISION" && project.status !== "COMMENTS_PENDING") await tx.project.update({ where: { id: project.id }, data: { status: "COMMENTS_PENDING" } });
    if (project) await tx.projectEvent.create({ data: { projectId: project.id, type: "design.reopened", actor: "erp", data: { designId: s.code, reason: r.reason, note: r.note ?? null, from: s.status } } });
    await tx.surveyEvent.create({ data: { surveyId: s.id, status: to, by: "erp", note } });
    return true;
  });
  if (!claimed) return { status: 200, body: { ...(await statusBody((await surveyForClient(clientId, s.code))!)), reopened: false } };
  // the earlier approval's final files are not sent any more if still waiting (they stay on record)
  if (approved) await db.erpDelivery.updateMany({ where: { surveyId: s.id, status: "PENDING", event: { in: ["design.final_ready", DESIGN_PUSH] } }, data: { status: "FAILED", lastResponse: "Reopened for more design work" } });
  await assignWaitingQuietly(s.id); // the same designer while still active, else the next in turn
  await statusChanged(s.id, { reopened: true, reason: r.reason }); // the route then kicks the scheduler to send it
  return { status: 200, body: { ...(await statusBody((await surveyForClient(clientId, s.code))!)), reopened: true } };
}
