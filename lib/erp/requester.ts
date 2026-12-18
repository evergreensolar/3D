// Who asked for a design in PVERP (the sales person on PVERP's own report). PVERP's design request carries
// `requestedBy.erpUserId` (and sometimes a name); the portal keeps it as the last line of SurveyRequest.requestNote:
//   "Requested by Sample Seller (PVERP user u-102)"  or  "Requested by PVERP user u-102"
// Requests accepted before that line had the id kept it only in the API log, so the log is read as a fallback.
// The id is then matched to the portal's synced sales team (User.erpUserId, synced nightly from PVERP).
// When neither says who asked (requests older than both), the live survey PVERP sends back is read: its
// request.requestedBy is the sales person's name and request.requested.requestedBy.erpUserId their PVERP id.
import type { User } from "@prisma/client";
import { db } from "@/lib/db";

/** What PVERP said about who asked: its user id and/or the name it sent. */
export interface RequesterRef { erpUserId: string | null; name: string | null; source: "note" | "log" | "survey" }

/** A portal user matched by PVERP user id. */
export interface KnownUser { erpUserId: string; name: string; phone: string | null; email: string | null; kind: "SALES" | "CHANNEL_PARTNER" | "STAFF"; role: User["role"]; active: boolean }

/** The sales person as the design-request page shows them. */
export type SalesPerson =
  | (KnownUser & { unresolved?: false; source: RequesterRef["source"] })
  /** Not in the synced team (or PVERP sent only a name): what PVERP sent. */
  | { unresolved: true; erpUserId: string | null; name: string | null; source: RequesterRef["source"] };

/** One line of text (line breaks and runs of spaces become one space, so a note line stays one line), or null. */
const clean = (v: unknown, max: number) => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t && t.length <= max ? t : null;
};
/** An id as the log keeps it: redacted values ("…hidden…") and anything with spaces or brackets are not ids. */
const usableId = (v: unknown) => {
  const s = clean(v, 64);
  return s && !/…|[\s()]/.test(s) ? s : null;
};

/** The requestNote line for a design request ("Requested by …"), or null when PVERP said nothing about who asked. */
export function requesterLine(erpUserId: string | null | undefined, name: string | null | undefined): string | null {
  const id = clean(erpUserId, 64), n = clean(name, 120);
  if (n && id) return `Requested by ${n} (PVERP user ${id})`;
  if (id) return `Requested by PVERP user ${id}`;
  if (n) return `Requested by ${n}`;
  return null;
}

/**
 * The requestNote line for an incoming design request: the name PVERP sent, else the name of the synced user with
 * that PVERP id, else only the id. One indexed lookup, and only when PVERP sent an id without a name.
 */
export async function requesterNoteLine(by: { erpUserId?: string | null; name?: string | null } | null | undefined): Promise<string | null> {
  const id = clean(by?.erpUserId, 64);
  let name = clean(by?.name, 120);
  if (id && !name) name = (await db.user.findUnique({ where: { erpUserId: id }, select: { name: true } }))?.name ?? null;
  return requesterLine(id, name);
}

/**
 * Who asked, read from requestNote: the last "Requested by" line. Reads the current format and the older
 * "Requested by Name (id)". Null when there is no such line.
 */
export function requesterFromNote(note: string | null | undefined): Omit<RequesterRef, "source"> | null {
  if (!note) return null;
  let out: Omit<RequesterRef, "source"> | null = null;
  for (const line of note.split(/\r?\n/)) {
    const m = /^Requested by (.+)$/.exec(line.trim());
    if (!m) continue;
    const rest = m[1];
    let r: RegExpExecArray | null;
    if ((r = /^PVERP user (\S+)$/.exec(rest))) out = { erpUserId: usableId(r[1]), name: null };
    else if ((r = /^(.+?) \(PVERP user (\S+)\)$/.exec(rest))) out = { erpUserId: usableId(r[2]), name: r[1].trim() };
    // before Dec 2026: "Name (id)"; the id has a digit, so a name such as "Ravi (Kolkata)" stays a name
    else if ((r = /^(.+?) \(([^\s()]*\d[^\s()]*)\)$/.exec(rest))) out = { erpUserId: usableId(r[2]), name: r[1].trim() };
    else out = { erpUserId: null, name: rest.trim() };
  }
  return out && (out.erpUserId || out.name) ? out : null;
}

/** The list's "Requested by" text from requestNote alone: a name if PVERP sent one, else the short id. */
export function requesterLabel(note: string | null | undefined, users?: Map<string, KnownUser>): string | null {
  const r = requesterFromNote(note);
  if (!r) return null;
  return (r.erpUserId ? users?.get(r.erpUserId)?.name : null) ?? r.name ?? (r.erpUserId ? `PVERP user ${r.erpUserId.length > 12 ? `${r.erpUserId.slice(0, 8)}…` : r.erpUserId}` : null);
}

/**
 * One logged design request (API log, call in): who asked, if this row is the request for this survey. A row is
 * this survey's when its body has the survey id or its answer has the design id (the log hides long ids such as
 * UUIDs, so the answer's design id is often the only match). Bodies that are not JSON (cut, or sizes only) give null.
 */
export function requesterFromLogRow(row: { reqBody: string | null; resBody: string | null }, s: { erpSurveyId: string; code: string }): Omit<RequesterRef, "source"> | null {
  const parse = (t: string | null): Record<string, unknown> | null => {
    if (!t || !t.trimStart().startsWith("{")) return null;
    try { const v = JSON.parse(t); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
  };
  const req = parse(row.reqBody);
  if (!req) return null;
  const res = parse(row.resBody);
  if (req.erpSurveyId !== s.erpSurveyId && res?.designId !== s.code) return null;
  const by = req.requestedBy as Record<string, unknown> | null | undefined;
  if (!by || typeof by !== "object") return null;
  const erpUserId = usableId(by.erpUserId), name = clean(by.name, 120);
  return erpUserId || name ? { erpUserId, name } : null;
}

const DESIGN_REQUESTS = "/api/erp/v1/design-requests";

/**
 * Who asked, from the API log: the newest accepted POST /design-requests of this ERP for this survey that names
 * someone. Bounded: one query on this ERP's calls in (index erpClientId, at) between the request coming and its last
 * change, at most 20 rows read.
 */
export async function requesterFromLog(s: { erpSurveyId: string; code: string; erpClientId: string | null; createdAt: Date; updatedAt: Date }): Promise<Omit<RequesterRef, "source"> | null> {
  if (!s.erpClientId) return null;
  // a request that changed the survey also changed updatedAt; later calls are identical re-sends (or other surveys)
  const until = new Date(Math.max(s.updatedAt.getTime(), s.createdAt.getTime()) + 10 * 60_000);
  const rows = await db.apiLog.findMany({
    where: {
      erpClientId: s.erpClientId, direction: "IN", method: "POST", ok: true, url: { in: [DESIGN_REQUESTS, `${DESIGN_REQUESTS}/`] },
      at: { gte: new Date(s.createdAt.getTime() - 10 * 60_000), lte: until },
      // as the values appear in the logged JSON (quoted, escaped); rows are checked again after parsing
      OR: [{ reqBody: { contains: JSON.stringify(s.erpSurveyId) } }, { resBody: { contains: JSON.stringify(s.code) } }],
    },
    orderBy: { at: "desc" }, take: 20, select: { reqBody: true, resBody: true },
  });
  for (const row of rows) {
    const r = requesterFromLogRow(row, s);
    if (r?.erpUserId) return r;
  }
  for (const row of rows) { // a name without an id is still better than nothing
    const r = requesterFromLogRow(row, s);
    if (r) return r;
  }
  return null;
}

/** Who asked for this design request: requestNote first, then the API log. Null for anything not from an ERP. */
export async function requesterOf(s: { erpSurveyId: string; code: string; erpClientId: string | null; createdAt: Date; updatedAt: Date; liveDetails: boolean; requestNote: string | null }): Promise<RequesterRef | null> {
  if (!s.liveDetails || !s.erpClientId) return null;
  const n = requesterFromNote(s.requestNote);
  if (n?.erpUserId) return { ...n, source: "note" };
  const l = await requesterFromLog(s);
  if (l?.erpUserId || (l?.name && !n)) return { ...l, source: "log" };
  return n ? { ...n, source: "note" } : null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Who asked, from PVERP's live site-survey answer: `request.requestedBy` (the sales person's name, or an object with
 * erpUserId / name) and `request.requested.requestedBy.erpUserId` (the original request's id). Also under data /
 * survey. Pure; null when the answer names nobody.
 */
export function requesterFromSurvey(raw: unknown): Omit<RequesterRef, "source"> | null {
  const top = obj(raw);
  const base = [top, obj(top?.data), obj(top?.survey), obj(top?.siteSurvey)].find((b) => b && obj(b.request)) ?? null;
  const req = obj(base?.request);
  if (!req) return null;
  const by = req.requestedBy;
  const orig = obj(obj(req.requested)?.requestedBy);
  const byObj = obj(by);
  const name = clean(typeof by === "string" ? by : byObj?.name, 120) ?? clean(orig?.name, 120);
  const erpUserId = usableId(byObj?.erpUserId) ?? usableId(orig?.erpUserId);
  return name || erpUserId ? { erpUserId, name } : null;
}

/**
 * The requester from the note / log, completed from the live survey when those gave no PVERP user id (older requests
 * such as DR-2026-000004): the survey's id, with the name the note / log gave or else the survey's.
 */
export function withSurveyRequester(ref: RequesterRef | null, raw: unknown | null): RequesterRef | null {
  if (ref?.erpUserId || raw == null) return ref;
  const s = requesterFromSurvey(raw);
  if (!s) return ref;
  if (s.erpUserId) return { erpUserId: s.erpUserId, name: ref?.name ?? s.name, source: "survey" };
  return ref ?? { ...s, source: "survey" };
}

export function knownUser(u: Pick<User, "erpUserId" | "name" | "phone" | "email" | "role" | "channelPartner" | "active">): KnownUser {
  return {
    erpUserId: u.erpUserId ?? "", name: u.name, phone: u.phone || null, email: u.email && !u.email.endsWith(".invalid") ? u.email : null,
    kind: u.channelPartner ? "CHANNEL_PARTNER" : u.role === "SALES" ? "SALES" : "STAFF", role: u.role, active: u.active,
  };
}

/** Portal users by PVERP user id, in one query (ids that match nobody are left out). */
export async function usersByErpId(ids: (string | null | undefined)[]): Promise<Map<string, KnownUser>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))].slice(0, 500);
  if (!want.length) return new Map();
  const rows = await db.user.findMany({ where: { erpUserId: { in: want } }, select: { erpUserId: true, name: true, phone: true, email: true, role: true, channelPartner: true, active: true } });
  return new Map(rows.map((u) => [u.erpUserId!, knownUser(u)]));
}

/** The sales person to show: the synced user when the id matches one, else what PVERP sent. */
export function salesPersonOf(ref: RequesterRef | null, users: Map<string, KnownUser>): SalesPerson | null {
  if (!ref) return null;
  const u = ref.erpUserId ? users.get(ref.erpUserId) : undefined;
  return u ? { ...u, source: ref.source } : { unresolved: true, erpUserId: ref.erpUserId, name: ref.name, source: ref.source };
}

/** requesterOf + usersByErpId + salesPersonOf, for one request. */
export async function salesPersonFor(s: Parameters<typeof requesterOf>[0]): Promise<SalesPerson | null> {
  const ref = await requesterOf(s);
  return salesPersonOf(ref, await usersByErpId([ref?.erpUserId]));
}
