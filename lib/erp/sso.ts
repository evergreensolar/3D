// Sign-in from PVERP without a password (docs/erp-api.md §8):
//  1. The ERP's SERVER calls POST /api/erp/v1/sso (API key + HMAC, like every ERP call) with its user's id and
//     where to land (a quote, an inquiry, or the quotes list). The portal finds that user — or creates them from
//     the ERP's details — and answers with a link /sso/<ticket>.
//  2. The ERP sends the browser to that link. The page posts the ticket back (link scanners that only GET cannot
//     use it up), the ticket is used once, within 60 seconds, and the team session starts.
// Only the SHA-256 of the ticket is stored. The ERP can never sign anyone in as an admin unless an admin linked
// that portal account to the ERP id themselves; it can never make anyone an admin.
import { createHash, randomBytes } from "node:crypto";
import type { ErpClient, User } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { unusablePassword } from "./sales";

export const TICKET_TTL_SEC = 60;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

export const ssoRequest = z.object({
  user: z.object({
    erpUserId: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(200).optional(),
    phone: z.string().trim().max(20).optional(),
    /** Role for a user the portal does not know yet. */
    role: z.enum(["SALES", "DESIGNER", "DESIGN_HEAD", "CHANNEL_PARTNER"]).default("SALES"),
  }),
  /** Where to land: one of these (default: the quotations list). */
  target: z.object({
    quoteId: z.string().trim().max(40).optional(),
    erpInquiryId: z.string().trim().max(64).optional(),
    /** A survey the ERP pushed (design team): opens it in the survey queue. */
    erpSurveyId: z.string().trim().max(64).optional(),
    /** A portal page under /team, e.g. "/team/quotes/new". */
    path: z.string().trim().max(300).optional(),
  }).default({}),
});

/** Only pages inside the staff area; no protocol-relative or encoded tricks. */
export function safeNext(path: string | undefined | null): string {
  if (!path || !/^\/team(\/[\w\-./?=&%]*)?$/.test(path) || path.includes("//") || path.includes("..") || /%2f|%5c/i.test(path)) return "/team/quotes";
  return path;
}

export class SsoError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Finds (or, for a new person, creates) the portal user for an ERP user. */
export async function userForErp(u: z.infer<typeof ssoRequest>["user"]): Promise<User> {
  const linked = await db.user.findUnique({ where: { erpUserId: u.erpUserId } });
  if (linked) {
    if (!linked.active) throw new SsoError(403, "This user is not active on the Design Portal");
    if (linked.role === "SITE_ENGINEER") throw new SsoError(403, "Site engineers sign in on the field app");
    return linked;
  }
  if (u.email) {
    const byEmail = await db.user.findUnique({ where: { email: u.email } });
    if (byEmail) {
      // Linking an existing account by email: never an admin (an admin links that account by hand).
      if (byEmail.role === "ADMIN" || byEmail.role === "SITE_ENGINEER") throw new SsoError(403, "This portal account must be linked to the ERP by an admin");
      if (!byEmail.active) throw new SsoError(403, "This user is not active on the Design Portal");
      if (byEmail.erpUserId) throw new SsoError(409, "This email is linked to another ERP user");
      return db.user.update({ where: { id: byEmail.id }, data: { erpUserId: u.erpUserId } });
    }
  }
  if (!u.name || !u.email) throw new SsoError(404, "Unknown user: send name and email the first time");
  const cp = u.role === "CHANNEL_PARTNER";
  return db.user.create({ data: { name: u.name, email: u.email, phone: u.phone || null, role: u.role === "CHANNEL_PARTNER" ? "SALES" : u.role, channelPartner: cp, ...(cp ? { inRotation: false } : {}), erpUserId: u.erpUserId, passwordHash: await unusablePassword(), erpSyncedAt: new Date() } });
}

/** Where the ticket lands, resolved now so the link stays short and carries nothing about the customer. */
async function landing(client: ErpClient, user: User, t: z.infer<typeof ssoRequest>["target"]) {
  if (t.quoteId) {
    const q = await db.quote3D.findUnique({ where: { id: t.quoteId }, select: { id: true } });
    if (!q) throw new SsoError(404, "Quote not found");
    return `/team/quotes/${q.id}`;
  }
  if (t.erpInquiryId) {
    const q = await db.quote3D.findFirst({ where: { erpInquiryId: t.erpInquiryId, OR: [{ erpClientId: client.id }, { erpClientId: null }] }, orderBy: { createdAt: "desc" }, select: { id: true } });
    return q ? `/team/quotes/${q.id}` : `/team/quotes/new?erpInquiryId=${encodeURIComponent(t.erpInquiryId)}`;
  }
  if (t.erpSurveyId) {
    const sv = await db.surveyRequest.findFirst({ where: { erpSurveyId: t.erpSurveyId }, orderBy: { surveySeq: "desc" }, select: { id: true } }); // the newest request of the survey
    if (!sv) throw new SsoError(404, "Survey not found");
    return `/team/surveys/${sv.id}`;
  }
  // Default landing by role: sales → "My leads" (their own link and leads; channel partners → quotations),
  // design team → the dashboard (survey queue, projects).
  return t.path ? safeNext(t.path) : user.role === "SALES" && user.channelPartner ? "/team/quotes" : "/team";
}

export async function issueTicket(client: ErpClient, body: z.infer<typeof ssoRequest>) {
  const user = await userForErp(body.user);
  const next = await landing(client, user, body.target);
  const token = randomBytes(32).toString("base64url");
  await db.ssoTicket.create({ data: { tokenHash: hash(token), erpClientId: client.id, userId: user.id, next, expiresAt: new Date(Date.now() + TICKET_TTL_SEC * 1000) } });
  return { url: `${env.appUrl}/sso/${token}`, expiresInSec: TICKET_TTL_SEC, userId: user.id };
}

/** Uses up a ticket (once) and returns the user and the landing page, or null. */
export async function consumeTicket(token: string, ip?: string | null) {
  if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) return null;
  const row = await db.ssoTicket.findUnique({ where: { tokenHash: hash(token) } });
  if (!row) return null;
  const used = await db.ssoTicket.updateMany({ where: { id: row.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date(), ip: ip ?? null } });
  if (!used.count) return null;
  const user = await db.user.findUnique({ where: { id: row.userId } });
  if (!user?.active || user.role === "SITE_ENGINEER") return null;
  return { user, next: row.next.startsWith("/team") ? row.next : "/team/quotes" };
}

// ------------------------------------------------------------------ password sign-in policy

/** When on, only admins sign in with a password; everybody else comes in from PVERP. */
export async function passwordAdminsOnly() {
  const row = await db.appSetting.findUnique({ where: { key: "staffLogin" } });
  return !!(row?.value as { passwordAdminsOnly?: boolean } | null)?.passwordAdminsOnly;
}
export async function setPasswordAdminsOnly(on: boolean) {
  await db.appSetting.upsert({ where: { key: "staffLogin" }, create: { key: "staffLogin", value: { passwordAdminsOnly: on } }, update: { value: { passwordAdminsOnly: on } } });
}
