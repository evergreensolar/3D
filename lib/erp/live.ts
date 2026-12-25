// Design requests (docs/pverp/DESIGN-REQUEST-API.md). The ERP asks for a design against one of its site surveys and
// gets a design id to track it by. The portal keeps only what its lists and workflow need (customer, place, roof, kW,
// status); the survey itself (measurements, obstacles, photos, videos, everything in the ERP's JSON) stays in the ERP
// and is read from ErpClient.surveyUrl whenever someone opens the request. Nothing from it is written to the database
// or to storage: a short in-memory cache only saves repeat calls while a designer is looking at it.
import { assignWaitingQuietly } from "@/lib/erp/assign";
import { createHash } from "node:crypto";
import type { ErpClient, SurveyRequest, SurveyStatus } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { normaliseMobile } from "@/lib/validation";
import { backupRows, backupSchema, canonical, crossCheck, expectedSlots, ROOF_TYPES, slotLabel, slotType, SYSTEM_TYPES, surveySchema, zodErrors, type FieldError, type SurveyPayload } from "./schema";
import { routeSurvey } from "./routing";
import { signatureHeaders } from "./sign";
import { erpFetch } from "./apilog";
import { requesterNoteLine } from "./requester";
import { urlBlocked } from "./guard";
import type { SlotView } from "./view";
import { DEFAULT_SURVEY_PATH, fillIds, pverpHeaders, resolveUrl } from "./pverp";
import { chainFields, latestForSurvey } from "./lookup";

const mobile = z.string().transform((v, ctx) => {
  const n = normaliseMobile(v);
  if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit mobile number" });
  return n ?? "";
});
const text = (max: number, what: string) => z.string({ message: `${what} is required` }).trim().min(1, `${what} is required`).max(max);

/** POST /design-requests: what the portal keeps for its lists. The survey itself is read from the ERP. */
export const designRequestSchema = z.object({
  erpSurveyId: z.string().trim().min(1).max(64).regex(/^[\w.\-:]+$/, "Letters, digits, . - _ : only"),
  erpProjectId: z.string().trim().max(64).nullish(),
  customer: z.object({
    name: text(120, "Customer name"),
    mobile,
    email: z.string().trim().email().max(200).nullish(),
    address: text(500, "Address"),
    lat: z.number().min(-90).max(90).refine((v) => v !== 0, "Latitude is required"),
    lng: z.number().min(-180).max(180).refine((v) => v !== 0, "Longitude is required"),
  }),
  system: z.object({
    type: z.enum(SYSTEM_TYPES).nullish(),
    capacityKw: z.number().positive("Capacity must be more than 0").max(10000),
  }),
  roof: z.object({
    type: z.enum(ROOF_TYPES),
    floors: z.number().int().min(1).max(60).nullish(),
    multiLevel: z.boolean().nullish(),
    /** A neighbouring building or a tree shades the roof (makes an RCC roof "complex"). */
    shadeFromNeighbourOrTree: z.boolean().nullish(),
  }),
  /** Optional: power cuts and backup needs, when PVERP's inquiry has them (same fields as the survey's `backup`). */
  backup: backupSchema.nullish(),
  /** Anything the requester wants the designer to know. */
  note: z.string().trim().max(2000).nullish(),
  requestedBy: z.object({ erpUserId: z.string().trim().max(64).nullish(), name: z.string().trim().max(120).nullish() }).nullish(),
  /**
   * A NEW design request for the same survey, in place of this earlier one (its design id): the earlier one is closed
   * ("Replaced by …") and the answer carries a new design id. Without it, sending again is idempotent (A.2).
   */
  replaces: z.string().trim().min(1).max(64).regex(/^[\w.\-:]+$/, "A design id such as DR-2026-000123").nullish(),
});
export type DesignRequest = z.infer<typeof designRequestSchema>;

/** The hash of what PVERP sent, used to tell a repeat from a change. "replaces" is left out: it says where, not what. */
export function requestHash(r: DesignRequest): string {
  const what: Partial<DesignRequest> = { ...r };
  delete what.replaces;
  return createHash("sha256").update(canonical(what)).digest("hex");
}

const CLOSED: SurveyStatus[] = ["APPROVED", "FINAL_READY"];

async function nextDesignCode() {
  const prefix = `DR-${new Date().getFullYear()}-`;
  const last = await db.surveyRequest.findFirst({ where: { code: { startsWith: prefix } }, orderBy: { code: "desc" }, select: { code: true } });
  return prefix + String((last ? parseInt(last.code.slice(prefix.length), 10) : 0) + 1).padStart(6, "0");
}

/** A status as POST /design-requests answers it: still waiting for a designer or the AI reads RECEIVED. */
const postStatus = (st: SurveyStatus) => (st === "AI_DRAFTING" || st === "ROUTED_TO_HUMAN" ? "RECEIVED" : st);

/**
 * The answer to POST /design-requests. `replaces` is there only for a request that replaced an earlier one.
 * `current` / `superseded`: the request that counts for this survey (the newest in the chain) and whether this one
 * was replaced; current.status in the same words as `status` here.
 */
export async function designBody(s: SurveyRequest & { replaces?: { code: string } | null }) {
  return {
    designId: s.code, erpSurveyId: s.erpSurveyId,
    status: postStatus(s.status),
    route: s.route, routeReason: s.routeReason, routeNote: s.routeNote,
    ...(s.replaces ? { replaces: s.replaces.code } : {}),
    ...(await postChain(s)),
  };
}
/** `current` / `superseded` of a request as POST /design-requests answers them (current.status as `status` there). */
async function postChain(s: Pick<SurveyRequest, "id" | "erpClientId" | "erpSurveyId">) {
  const chain = await chainFields(s);
  return chain ? { current: { ...chain.current, status: postStatus(chain.current.status) }, superseded: chain.superseded } : {};
}
const withReplaces = { replaces: { select: { code: true } } } as const;

/** One line for the designer's list: "Backup: Power cuts a day 2 · Backup wanted 4 h · …" (null when not given). */
export function backupNote(b: DesignRequest["backup"]): string | null {
  const rows = backupRows(b);
  return rows.length ? `Backup: ${rows.map(([k, v]) => `${k} ${v}`).join(" · ")}`.slice(0, 1000) : null;
}

/** The list fields of a request. `by`: its "Requested by …" line (requesterNoteLine), kept last in requestNote. */
function listFields(r: DesignRequest, by: string | null) {
  return {
    erpProjectId: r.erpProjectId ?? null, customerName: r.customer.name, customerMobile: r.customer.mobile, address: r.customer.address,
    latitude: r.customer.lat, longitude: r.customer.lng, roofType: r.roof.type, capacityKw: r.system.capacityKw,
    requestNote: [r.note, backupNote(r.backup), by].filter(Boolean).join("\n") || null,
  };
}

export type DesignResult = { status: 202 | 200 | 409 | 422; body: Record<string, unknown> };

type Route = ReturnType<typeof routeSurvey>;
async function routeFor(r: DesignRequest, aiNow: () => Promise<{ ok: boolean; why?: string }>): Promise<{ route: Route; fresh: SurveyStatus }> {
  const ai = await aiNow();
  const route = routeSurvey(
    { roof: { type: r.roof.type, multiLevel: !!r.roof.multiLevel } as SurveyPayload["roof"], obstacles: r.roof.shadeFromNeighbourOrTree ? [{ kind: "NEIGHBOUR" } as SurveyPayload["obstacles"][number]] : [] },
    ai.ok, ai.why,
  );
  return { route, fresh: route.route === "AI" ? "AI_DRAFTING" : "ROUTED_TO_HUMAN" };
}

/**
 * A design request, idempotent on erpSurveyId: sending it again updates the list fields of an open request
 * (200, same design id), asks again for a cancelled one, and is refused once the customer has approved.
 * With "replaces": a new design request for the same survey (replaceDesignRequest).
 */
export async function acceptDesignRequest(client: ErpClient, r: DesignRequest, aiNow: () => Promise<{ ok: boolean; why?: string }>, onChange: (id: string) => Promise<void>): Promise<DesignResult> {
  const hash = requestHash(r);
  if (r.replaces) return replaceDesignRequest(client, r, hash, aiNow, onChange);
  const { route, fresh } = await routeFor(r, aiNow);
  // the newest request for this survey: an older one that was replaced is closed and keeps its own design id
  const existing = await latestForSurvey(r.erpSurveyId, {}, withReplaces);
  if (existing) {
    if (existing.erpClientId !== client.id || !existing.liveDetails)
      return { status: 409, body: { error: "This erpSurveyId was already sent as a full survey", designId: existing.code } };
    if (CLOSED.includes(existing.status)) return { status: 409, body: { error: "The customer has already approved this design", designId: existing.code, status: existing.status, next: `For more work on it: POST /design-requests/${existing.code}/reopen. For a new design request: send this again with "replaces": "${existing.code}"`, ...(await postChain(existing)) } };
    if (existing.payloadHash === hash && existing.status !== "CANCELLED") return { status: 200, body: await designBody(existing) };
    const reopen = existing.status === "CANCELLED";
    const by = await requesterNoteLine(r.requestedBy);
    const status: SurveyStatus = reopen ? (existing.projectId ? "DESIGN_IN_PROGRESS" : fresh) : existing.status;
    const s = await db.surveyRequest.update({
      where: { id: existing.id },
      include: withReplaces,
      data: {
        ...listFields(r, by), payloadHash: hash, status, cancelledReason: reopen ? null : existing.cancelledReason,
        // the route follows the new roof details until a designer has taken it (an AI draft already running is kept)
        ...(existing.projectId || (!reopen && existing.status !== "ROUTED_TO_HUMAN") ? {} : { route: route.route, routeReason: route.reason, routeNote: route.note, aiEligible: route.aiEligible, mandatoryReview: route.mandatoryReview }),
        events: { create: { status, by: "erp", note: reopen ? "Requested again" : "Request details updated" } },
      },
    });
    if (reopen) await assignWaitingQuietly(); // its designer may have left meanwhile
    if (reopen || status !== existing.status) await onChange(s.id);
    return { status: 200, body: await designBody(s) };
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const s = await createRequest(client, r, hash, route, fresh);
      await assignWaitingQuietly(); // to the next designer in turn
      await onChange(s.id);
      return { status: 202, body: await designBody(s) };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        const again = await latestForSurvey(r.erpSurveyId, {}, withReplaces); // the same request, sent twice at once
        if (again) return { status: 200, body: await designBody(again) };
        if (attempt < 3) continue; // design code race
      }
      throw e;
    }
  }
}

async function createRequest(client: ErpClient, r: DesignRequest, hash: string, route: Route, status: SurveyStatus, replaces?: { id: string; code: string; surveySeq: number }) {
  const by = await requesterNoteLine(r.requestedBy);
  return db.surveyRequest.create({
    include: withReplaces,
    data: {
      code: await nextDesignCode(), erpClientId: client.id, erpSurveyId: r.erpSurveyId, liveDetails: true, payloadHash: hash,
      // one request per step of the survey: (erpSurveyId, surveySeq) is unique, so a create sent twice makes one
      surveySeq: replaces ? replaces.surveySeq + 1 : 0, replacesId: replaces?.id ?? null,
      status, route: route.route, routeReason: route.reason, routeNote: route.note, aiEligible: route.aiEligible, mandatoryReview: route.mandatoryReview,
      ...listFields(r, by),
      events: { create: [{ status: "RECEIVED", by: "erp", note: replaces ? `Design request, replaces ${replaces.code}` : "Design request" }, { status, by: "system", note: route.note }] },
    },
  });
}

const refuse = (status: 409 | 422, error: string, extra: Record<string, unknown> = {}): DesignResult => ({ status, body: { error, ...extra } });

/**
 * "replaces": a new design request (new design id) for the same survey. The earlier one must be this connection's
 * and for the same erpSurveyId; it is closed as CANCELLED "Replaced by …" (an approved one keeps its status: its
 * approval stays on record) and both are linked. Sent again (a retry), it answers the request already made.
 */
async function replaceDesignRequest(client: ErpClient, r: DesignRequest, hash: string, aiNow: () => Promise<{ ok: boolean; why?: string }>, onChange: (id: string) => Promise<void>): Promise<DesignResult> {
  const code = r.replaces!.toUpperCase();
  const find = () => db.surveyRequest.findFirst({ where: { code, erpClientId: client.id }, include: { replacedBy: { include: withReplaces } } });
  const old = await find();
  const field = (message: string) => ({ errors: [{ field: "replaces", message }] });
  // another connection's request is answered the same as an unknown one
  if (!old) return refuse(422, `"replaces": there is no design request ${code} on this connection`, field("Unknown design id"));
  if (old.erpSurveyId !== r.erpSurveyId) return refuse(422, `"replaces": ${old.code} is for survey ${old.erpSurveyId}, not ${r.erpSurveyId}`, { designId: old.code, ...field("A design request of another survey") });
  if (!old.liveDetails) return refuse(409, "This erpSurveyId was sent as a full survey; it cannot be replaced by a design request", { designId: old.code });
  const already = async (o: NonNullable<Awaited<ReturnType<typeof find>>>): Promise<DesignResult | null> => {
    const n = o.replacedBy;
    if (!n) return null;
    if (n.payloadHash === hash) return { status: 200, body: await designBody(n) }; // a retry of the same replace
    return refuse(409, `${o.code} was already replaced by ${n.code}. To change ${n.code}, send the request without "replaces"; for another new design request, send "replaces": "${n.code}"`, { designId: n.code, replacedBy: n.code, ...(await postChain(n)) });
  };
  const done = await already(old);
  if (done) return done;
  const { route, fresh } = await routeFor(r, aiNow);
  let s: Awaited<ReturnType<typeof createRequest>>;
  for (let attempt = 0; ; attempt++) {
    try {
      s = await createRequest(client, r, hash, route, fresh, old);
      break;
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        // the same replace sent twice at once: replacesId (and erpSurveyId + surveySeq) are unique, so one is made
        const now = await find();
        const res = now && await already(now);
        if (res) return res;
        if (attempt < 3) continue; // design code race
      }
      throw e;
    }
  }
  const why = `Replaced by ${s.code}`;
  if (CLOSED.includes(old.status)) {
    // the approved design and its approval stay as they are; the request is only linked to the new one
    await db.surveyEvent.create({ data: { surveyId: old.id, status: old.status, by: "erp", note: why } });
  } else if (old.status === "CANCELLED") {
    await db.surveyRequest.update({ where: { id: old.id }, data: { cancelledReason: old.cancelledReason ? `${why} (cancelled earlier: ${old.cancelledReason})`.slice(0, 1000) : why, events: { create: { status: "CANCELLED", by: "erp", note: why } } } });
  } else if (!(await db.surveyRequest.updateMany({ where: { id: old.id, status: old.status }, data: { status: "CANCELLED", cancelledReason: why } })).count) {
    // its status moved meanwhile (e.g. the customer approved it just now): left as it is, only linked
    const now = await db.surveyRequest.findUnique({ where: { id: old.id }, select: { status: true } });
    await db.surveyEvent.create({ data: { surveyId: old.id, status: now?.status ?? old.status, by: "erp", note: why } });
  } else {
    await db.surveyEvent.create({ data: { surveyId: old.id, status: "CANCELLED", by: "erp", note: why } });
    await db.erpDelivery.updateMany({ where: { surveyId: old.id, status: "PENDING", event: "design.final_ready" }, data: { status: "FAILED", lastResponse: why } });
    await onChange(old.id); // design.cancelled to PVERP, with the reason and replacedBy
  }
  await assignWaitingQuietly(); // to the next designer in turn
  await onChange(s.id);
  return { status: 202, body: await designBody(s) };
}

// ------------------------------------------------------------------ reading the survey from the ERP

/** The ERP's survey address for one survey: {erpSurveyId} replaced, or the id added as a path segment. */
export function surveyUrlFor(template: string, erpSurveyId: string, designId = erpSurveyId): string {
  return fillIds(template, { erpSurveyId, designId });
}

type LiveClient = Pick<ErpClient, "id" | "name" | "surveyUrl" | "baseUrl" | "erpTokenEnc" | "signToPverp" | "testOpenUntil" | "signingSecret" | "allowedDomain" | "fileHosts">;

/** The address one design request's survey is read from: the Site-survey URL, or PVERP's base + the standard path. */
export function surveyAddress(c: LiveClient, s: { erpSurveyId: string; code: string }): string | null {
  const t = resolveUrl(c, c.surveyUrl, DEFAULT_SURVEY_PATH);
  return t ? surveyUrlFor(t, s.erpSurveyId, s.code) : null;
}

export interface LiveFile { slot: string; type: string; url: string | null; mimeType: string | null; blocked?: string }
export type LiveDetails =
  | { ok: true; raw: unknown; parsed: SurveyPayload | null; issues: FieldError[]; files: LiveFile[]; fetchedAt: Date }
  | { ok: false; error: string };

const CACHE_MS = 2 * 60_000;
const MAX_JSON = 2 * 1024 * 1024;
const g = globalThis as unknown as { __liveSurvey?: Map<string, { at: number; v: LiveDetails }> };
const cache = () => (g.__liveSurvey ??= new Map());

/** Files as the ERP listed them, even when the rest of its JSON does not match the format. */
function looseFiles(raw: unknown): LiveFile[] {
  const list = (raw as { files?: unknown })?.files;
  if (!Array.isArray(list)) return [];
  return list.flatMap((f) => {
    const o = f as Record<string, unknown>;
    const slot = typeof o?.slot === "string" ? o.slot.slice(0, 60) : null;
    if (!slot) return [];
    const url = typeof o.url === "string" && /^https?:\/\//i.test(o.url) ? o.url : null;
    return [{ slot, type: typeof o.type === "string" ? o.type : slotType(slot), url, mimeType: typeof o.mimeType === "string" ? o.mimeType : null }];
  });
}

const URL_KEYS = ["url", "fileUrl", "file_url", "downloadUrl", "download_url", "link", "href", "src", "path"];
const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);
const kindOf = (url: string, mime: string | null): { type: string; mimeType: string | null } => {
  const ext = url.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  const m = mime ?? (["jpg", "jpeg"].includes(ext) ? "image/jpeg" : ["png", "webp", "gif", "heic"].includes(ext) ? `image/${ext}` : ["mp4", "mov", "webm"].includes(ext) ? `video/${ext === "mov" ? "quicktime" : ext}` : ext === "pdf" ? "application/pdf" : null);
  return { type: m?.startsWith("video/") ? "VIDEO" : m === "application/pdf" ? "DOCUMENT" : m?.startsWith("image/") || !m ? "PHOTO" : "DOCUMENT", mimeType: m };
};
const slotName = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase().slice(0, 60) || "FILE";

/** Every file link anywhere in the ERP's JSON, whatever its layout: objects with a url, or a link as a value. */
export function filesAnywhere(raw: unknown): LiveFile[] {
  const out: LiveFile[] = [];
  const used = new Map<string, number>();
  const add = (name: string, url: string, mime: string | null) => {
    if (out.length >= 200 || out.some((f) => f.url === url)) return;
    const base = slotName(name);
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    out.push({ slot: n > 1 ? `${base}_${n}` : base, ...kindOf(url, mime), url });
  };
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 8 || out.length >= 200) return;
    if (isLink(v)) { if (!/^(website|homepage|profile|callback|webhook)/i.test(key)) add(key, v, null); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${key}_${i + 1}`, depth + 1)); return; }
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const k = URL_KEYS.find((x) => isLink(o[x]));
    if (k) {
      const label = [o.slot, o.label, o.name, o.title, o.type].find((x) => typeof x === "string" && x.trim()) as string | undefined;
      const cat = String(o.category ?? o.kind ?? "").toLowerCase();
      const mime = typeof o.mimeType === "string" ? o.mimeType : typeof o.mime === "string" ? o.mime : cat.includes("video") ? "video/mp4" : cat.includes("image") || cat.includes("photo") ? "image/jpeg" : null;
      add(label ?? key, o[k] as string, mime);
      return;
    }
    for (const [kk, x] of Object.entries(o)) walk(x, kk, depth + 1);
  };
  walk(raw, "file", 0);
  return out;
}

/** The survey inside the ERP's answer: the answer itself, or under data / survey / siteSurvey. */
function surveyPart(raw: unknown): unknown[] {
  const o = raw as Record<string, Record<string, unknown> | undefined> | null;
  return [raw, o?.data, o?.survey, o?.siteSurvey, o?.site_survey, o?.data?.survey, o?.data?.siteSurvey, o?.data?.site_survey].filter((x) => x && typeof x === "object");
}

/** Reads one survey from the ERP (signed GET). `fresh` skips the 2-minute cache. Never stored. */
export async function liveSurvey(s: Pick<SurveyRequest, "erpSurveyId" | "code"> & { erpClient: LiveClient | null }, fresh = false): Promise<LiveDetails> {
  const url = s.erpClient ? surveyAddress(s.erpClient, s) : null;
  if (!s.erpClient || !url) return { ok: false, error: "PVERP's base URL (or a site-survey URL) is not set for this ERP (Design requests → ERP connection)" };
  const hit = cache().get(url);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.v;
  let v: LiveDetails;
  try {
    // Logged without its contents: the survey's details stay in PVERP.
    const res = await erpFetch(s.erpClient, url, { headers: { accept: "application/json", "user-agent": "EvergreenDesignPortal/1 (site survey)", ...pverpHeaders(s.erpClient, url) } }, { what: `Site survey ${s.code}`, keepBody: false, maxBytes: MAX_JSON });
    if (!res.ok) {
      let said = "";
      try { const e = (JSON.parse(res.text) as { error?: unknown; message?: unknown }); said = String(e.error ?? e.message ?? "").slice(0, 200); } catch { /* not JSON */ }
      const theirs = said ? ` — PVERP says: "${said}"` : "";
      throw new Error(res.status === 404 ? `PVERP does not know this design request (HTTP 404)${theirs}`
        : res.status === 401 || res.status === 403 ? `PVERP refused the portal's call (HTTP ${res.status})${theirs}. Check PVERP's API token, and that PVERP checks signatures with this connection's signing secret (Design requests → ERP connection)`
        : `PVERP answered HTTP ${res.status}${theirs}`);
    }
    const body = res.text;
    if (/^\s*</.test(body)) {
      const ngrok = body.match(/ERR_NGROK_\d+/)?.[0];
      throw new Error(ngrok === "ERR_NGROK_8012" || ngrok === "ERR_NGROK_3200"
        ? `PVERP's ngrok tunnel is up but PVERP itself is not answering behind it (${ngrok}) — start PVERP's server, then Read again`
        : `PVERP answered with a web page instead of JSON${ngrok ? ` (${ngrok})` : ""} — check PVERP's base URL`);
    }
    const raw = JSON.parse(body) as unknown;
    // The agreed format, at the top or under data / survey; anything else is shown as PVERP sent it.
    const parts = surveyPart(raw);
    const tries = parts.map((x) => surveySchema.safeParse(x));
    const p = tries.find((t) => t.success) ?? tries[0] ?? surveySchema.safeParse(raw);
    const issues = p.success ? crossCheck(p.data).errors : zodErrors(p.error);
    const listed = p.success ? p.data.files.map((f) => ({ slot: f.slot, type: f.type, url: f.url ?? null, mimeType: f.mimeType })) : parts.map(looseFiles).find((l) => l.length) ?? [];
    const files = listed.length ? listed : p.success ? [] : filesAnywhere(raw);
    // Lock to PVERP: a link to any other site is neither shown nor opened.
    const client = s.erpClient;
    const checked = files.map((f): LiveFile => { const why = f.url ? urlBlocked(client, f.url, true) : null; return why ? { ...f, url: null, blocked: why } : f; });
    v = { ok: true, raw, parsed: p.success ? p.data : null, issues, files: checked, fetchedAt: new Date() };
  } catch (e) {
    const msg = e instanceof Error
      ? e.name === "TimeoutError" ? "The ERP did not answer within 20 seconds"
        : e instanceof SyntaxError ? "The ERP did not send JSON"
        : /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(`${e.message} ${String((e as { cause?: unknown }).cause ?? "")}`) ? "Could not reach the ERP's site-survey URL (check the address under Design requests → ERP connection)"
        : e.message
      : String(e);
    v = { ok: false, error: msg };
  }
  const c = cache();
  if (c.size > 500) c.clear();
  if (v.ok) c.set(url, { at: Date.now(), v });
  return v;
}

/** Photo and file slots from the ERP's live list: shown straight from the ERP's links. */
export function liveSlotViews(d: Extract<LiveDetails, { ok: true }>): SlotView[] {
  const present = d.files.map((f) => f.slot);
  const expected = d.parsed ? expectedSlots(d.parsed, present) : present.map((slot) => ({ slot, required: false }));
  return expected.map(({ slot, required }) => {
    const f = d.files.find((x) => x.slot === slot);
    return {
      slot, label: slotLabel(slot), type: f?.type ?? slotType(slot), required,
      state: f?.url ? "stored" : "missing", url: f?.url ?? null, mimeType: f?.mimeType ?? null,
      error: f && !f.url ? (f.blocked ? `Not opened: ${f.blocked}` : "No link in the ERP's survey") : null, by: f?.url ? "erp-live" : null, bytes: null,
    };
  });
}

/** The ERP's survey as the AI and the team pages use it: stored (older full surveys) or read live. */
export async function surveyDetails(id: string, fresh = false): Promise<{ payload: SurveyPayload | null; live: LiveDetails | null; client?: Pick<ErpClient, "id" | "name" | "allowedDomain" | "fileHosts"> | null }> {
  const s = await db.surveyRequest.findUnique({ where: { id }, select: { payload: true, liveDetails: true, erpSurveyId: true, code: true, erpClient: { select: { id: true, name: true, surveyUrl: true, baseUrl: true, erpTokenEnc: true, signToPverp: true, testOpenUntil: true, signingSecret: true, allowedDomain: true, fileHosts: true } } } });
  if (!s) return { payload: null, live: null };
  if (!s.liveDetails) return { payload: s.payload as unknown as SurveyPayload | null, live: null };
  const live = await liveSurvey(s, fresh);
  return { payload: live.ok ? live.parsed : null, live, client: s.erpClient };
}

