// PVERP is the master of the sales team and of the leads (its CRM). This module keeps the portal in step:
//  • the sales team: pushed by the ERP (POST /api/erp/v1/users) or read every night from the ERP (usersUrl);
//    a salesperson the ERP marks inactive (or leaves out of a complete list) is deactivated here at once;
//  • round robin: every new website enquiry (and ERP quote without a salesperson) goes to the next active
//    salesperson in turn; the ERP is told (webhook inquiry.created → it returns its inquiry id);
//  • when a salesperson leaves, their open leads go round robin to the others (inquiry.reassigned), but leads the
//    CRM marks LOST / WON / CLOSED stay where they are. The ERP can also move a lead itself (inquiry status API).
import { randomBytes } from "node:crypto";
import type { ErpClient, Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { signatureHeaders } from "@/lib/erp/sign";
import { erpFetch } from "./apilog";
import { pverpHeaders, resolveUrl } from "./pverp";

/** CRM statuses that close a lead: such leads are never moved to another salesperson. */
export const CLOSED_ERP_STATUS = ["LOST", "WON", "CLOSED", "DEAD", "CONVERTED", "CANCELLED", "DUPLICATE"];
/** Quote statuses that are finished on the portal side. */
const DONE_QUOTE = ["CONVERTED_TO_PROJECT", "EXPIRED", "CANCELLED"] as const;

export const erpUser = z.object({
  erpUserId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().max(20).nullable().optional(),
  /** Portal role. ADMIN is never given from the ERP. CHANNEL_PARTNER = a sales user flagged as channel partner
   * (own quotations only, CP earnings, never in the round robin). */
  role: z.enum(["SALES", "DESIGNER", "DESIGN_HEAD", "CHANNEL_PARTNER"]).default("SALES"),
  active: z.boolean().default(true),
  /** false = active but left out of the round robin (e.g. a manager). */
  inRotation: z.boolean().default(true),
});
export const usersPush = z.object({
  users: z.array(erpUser).max(2000),
  /** true = this is the whole sales team: salespeople missing from it are deactivated. */
  complete: z.boolean().default(false),
});
export type ErpUser = z.infer<typeof erpUser>;

/** A user the portal creates for the ERP: no usable password (they always come in through PVERP). */
export async function unusablePassword() {
  return hashPassword(randomBytes(32).toString("base64url"));
}

// ------------------------------------------------------------------ round robin

const ROTATION = "salesRotation";

/** Active salespeople in the round robin, in a fixed order. */
export async function rotation() {
  return db.user.findMany({ where: { role: "SALES", channelPartner: false, active: true, inRotation: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, email: true, erpUserId: true } });
}

/** Pure: the next one after `lastId` (wrapping), skipping `except`. */
export function nextInTurn<T extends { id: string }>(list: T[], lastId: string | null | undefined, except?: string | null): T | null {
  const pool = list.filter((u) => u.id !== except);
  if (!pool.length) return null;
  const at = lastId ? list.findIndex((u) => u.id === lastId) : -1;
  for (let i = 1; i <= list.length; i++) {
    const u = list[(Math.max(at, -1) + i) % list.length];
    if (u.id !== except) return u;
  }
  return pool[0];
}

/** Takes the next salesperson in turn and moves the pointer. null when nobody is in the rotation. */
export async function takeTurn(except?: string | null) {
  const list = await rotation();
  const row = await db.appSetting.findUnique({ where: { key: ROTATION } });
  const last = (row?.value as { lastUserId?: string } | null)?.lastUserId ?? null;
  const pick = nextInTurn(list, last, except);
  if (!pick) return null;
  const value = { lastUserId: pick.id, at: new Date().toISOString() } as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key: ROTATION }, create: { key: ROTATION, value }, update: { value } });
  return pick;
}

// ------------------------------------------------------------------ a salesperson's own customer link

/** Letters and digits that can't be confused when read aloud or typed (no 0/o, 1/l/i). */
const REF_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const SALES_REF_RE = /^[a-z2-9]{8,24}$/;

/** A fresh random link code (10 characters ≈ 49 bits: can't be guessed or counted through). */
export function newSalesRef(randomIndex: (n: number) => number) {
  let s = "";
  for (let i = 0; i < 10; i++) s += REF_ALPHABET[randomIndex(REF_ALPHABET.length)];
  return s;
}

/** Who may own a customer link: active salespeople (channel partners too — the lead is then theirs). */
const linkOwner = { role: "SALES" as Role, active: true };

/** The salesperson's link code, made the first time it is asked for. `renew` makes a new one (the old link stops). */
export async function salesRefFor(userId: string, renew = false): Promise<string | null> {
  const { randomInt } = await import("node:crypto");
  const u = await db.user.findFirst({ where: { id: userId, ...linkOwner }, select: { salesRef: true } });
  if (!u) return null;
  if (u.salesRef && !renew) return u.salesRef;
  for (let i = 0; i < 5; i++) {
    const ref = newSalesRef(randomInt);
    try {
      await db.user.update({ where: { id: userId }, data: { salesRef: ref } });
      return ref;
    } catch { /* taken: try another */ }
  }
  throw new Error("Could not make a link code");
}

/** The active salesperson a link code belongs to (null when unknown, switched off or no longer sales). */
export async function salesUserByRef(ref: string | null | undefined) {
  if (!ref || !SALES_REF_RE.test(ref)) return null;
  return db.user.findFirst({ where: { salesRef: ref, ...linkOwner }, select: { id: true, name: true, channelPartner: true } });
}

/** Gives a quote (lead) to `userId`, logs it and tells the ERP. */
export async function assignQuote(quoteId: string, userId: string, why: "ROUND_ROBIN" | "REASSIGNED" | "ERP" | "LINK", meta: Record<string, unknown> = {}) {
  const before = await db.quote3D.findUnique({ where: { id: quoteId }, select: { createdById: true } });
  if (!before) return;
  await db.quote3D.update({ where: { id: quoteId }, data: { createdById: userId, assignedAt: new Date() } });
  await db.quote3DEvent.create({ data: { quoteId, type: why === "ROUND_ROBIN" || why === "LINK" ? "ASSIGNED" : "REASSIGNED", actor: why === "ERP" ? "erp" : "system", meta: { to: userId, from: before.createdById, why, ...meta } as Prisma.InputJsonValue } });
  if (why === "REASSIGNED") {
    const { queueQuoteWebhook } = await import("@/modules/configurator-quote/server/erp");
    await queueQuoteWebhook(quoteId, "inquiry.reassigned");
  }
}

/** Moves every open lead of a salesperson who left to the others, in turn. Closed CRM leads stay. */
export async function reassignOpenLeads(userId: string) {
  const open = await db.quote3D.findMany({
    where: { createdById: userId, status: { notIn: [...DONE_QUOTE] }, OR: [{ erpStatus: null }, { erpStatus: { notIn: CLOSED_ERP_STATUS } }] },
    select: { id: true }, orderBy: { createdAt: "asc" },
  });
  let moved = 0;
  for (const q of open) {
    const to = await takeTurn(userId);
    if (!to) break;
    await assignQuote(q.id, to.id, "REASSIGNED", { reason: "salesperson inactive" });
    moved++;
  }
  return { open: open.length, moved };
}

// ------------------------------------------------------------------ sales-team sync

export interface SyncResult { created: number; updated: number; deactivated: number; reassigned: number; skipped: string[] }

/** Applies the ERP's list of users (sales and design team). Admins are never changed; site engineers never touched. */
export async function applyErpUsers(list: ErpUser[], complete: boolean): Promise<SyncResult> {
  const out: SyncResult = { created: 0, updated: 0, deactivated: 0, reassigned: 0, skipped: [] };
  const now = new Date();
  const seen = new Set<string>();
  const left: string[] = [];
  for (const u of list) {
    seen.add(u.erpUserId);
    let user = await db.user.findUnique({ where: { erpUserId: u.erpUserId } });
    if (!user) {
      const byEmail = await db.user.findUnique({ where: { email: u.email } });
      if (byEmail && (byEmail.erpUserId || byEmail.role === "ADMIN")) { out.skipped.push(`${u.erpUserId}: email ${u.email} belongs to another portal user`); continue; }
      user = byEmail;
    }
    if (user?.role === "ADMIN") { await db.user.update({ where: { id: user.id }, data: { erpSyncedAt: now } }); continue; }
    if (user?.role === "SITE_ENGINEER") { out.skipped.push(`${u.erpUserId}: is a site engineer here`); continue; }
    const clash = await db.user.findFirst({ where: { email: u.email, NOT: { id: user?.id ?? "" } } });
    const cp = u.role === "CHANNEL_PARTNER";
    const data = { name: u.name, phone: u.phone || null, active: u.active, inRotation: cp ? false : u.inRotation, erpSyncedAt: now, role: (cp ? "SALES" : u.role) as Role, channelPartner: cp, ...(clash ? {} : { email: u.email }) };
    if (user) {
      await db.user.update({ where: { id: user.id }, data: { ...data, erpUserId: u.erpUserId } });
      if (user.active && !u.active) left.push(user.id);
      out.updated++;
    } else if (u.active) {
      if (clash) { out.skipped.push(`${u.erpUserId}: email ${u.email} is taken`); continue; }
      await db.user.create({ data: { ...data, email: u.email, erpUserId: u.erpUserId, passwordHash: await unusablePassword() } });
      out.created++;
    }
  }
  if (complete) {
    // Everyone PVERP manages (sales and design team linked to an ERP id) and is missing from a complete list.
    // Only the roles this list covers: a list of salespeople never switches off the design team.
    // Channel partners count as their own kind: a list of salespeople never switches them off either.
    const kinds = new Set<string>(["SALES", ...list.map((x) => x.role)]);
    const gone = await db.user.findMany({ where: { role: { in: ["SALES", "DESIGNER", "DESIGN_HEAD"] }, active: true, erpUserId: { not: null } }, select: { id: true, erpUserId: true, role: true, channelPartner: true } });
    for (const g of gone) {
      if (seen.has(g.erpUserId!) || !kinds.has(g.channelPartner ? "CHANNEL_PARTNER" : g.role)) continue;
      await db.user.update({ where: { id: g.id }, data: { active: false, erpSyncedAt: now } });
      left.push(g.id);
    }
  }
  out.deactivated = left.length;
  for (const id of left) out.reassigned += (await reassignOpenLeads(id)).moved;
  return out;
}

/** Reads the sales team from the ERP (GET usersUrl, signed like our webhooks) and applies it as a complete list. */
export async function pullErpUsers(client: ErpClient): Promise<SyncResult> {
  const addr = resolveUrl(client, client.usersUrl);
  if (!addr) throw new Error("No sales-team URL set for this ERP");
  const u = new URL(addr);
  if (u.protocol !== "https:" && process.env.ERP_ALLOW_HTTP_FILES !== "true") throw new Error("The sales-team URL must be https");
  const res = await erpFetch(client, u.toString(), { headers: { accept: "application/json", "user-agent": "EvergreenDesignPortal/1 (sales sync)", ...pverpHeaders(client, addr) } }, { what: "Sales-team list", maxBytes: 2_000_000 });
  if (!res.ok) throw new Error(`Sales-team URL answered HTTP ${res.status}`);
  const text = res.text;
  const p = usersPush.safeParse({ complete: true, ...JSON.parse(text) });
  if (!p.success) throw new Error(`Sales-team list not valid: ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
  // An empty list would deactivate everybody: treat it as a mistake.
  if (p.data.complete && !p.data.users.some((x) => x.active && x.role === "SALES")) throw new Error("The ERP sent no active salesperson — nothing changed");
  return applyErpUsers(p.data.users, p.data.complete);
}

const syncNote = (r: SyncResult) => `${r.created} new, ${r.updated} updated, ${r.deactivated} inactive, ${r.reassigned} leads moved${r.skipped.length ? `; skipped: ${r.skipped.slice(0, 5).join("; ")}` : ""}`;

export async function syncClient(client: ErpClient) {
  try {
    const r = await pullErpUsers(client);
    await db.erpClient.update({ where: { id: client.id }, data: { usersSyncedAt: new Date(), usersSyncNote: syncNote(r) } });
    return r;
  } catch (e) {
    await db.erpClient.update({ where: { id: client.id }, data: { usersSyncNote: `Failed ${new Date().toISOString()}: ${(e as Error).message}`.slice(0, 1000) } });
    throw e;
  }
}

/** India date "YYYY-MM-DD" and hour for the nightly run. */
const ist = (d: Date) => { const t = new Date(d.getTime() + 5.5 * 3600_000); return { day: t.toISOString().slice(0, 10), hour: t.getUTCHours() }; };

/** Called by the scheduler every minute: once a night (from 02:00 IST) reads the sales team of every ERP that has a URL. */
export async function nightlySalesSync(now = new Date()) {
  const { day, hour } = ist(now);
  if (hour < 2) return;
  const row = await db.appSetting.findUnique({ where: { key: "salesSync" } });
  if ((row?.value as { day?: string } | null)?.day === day) return;
  await db.appSetting.upsert({ where: { key: "salesSync" }, create: { key: "salesSync", value: { day } }, update: { value: { day } } });
  for (const c of await db.erpClient.findMany({ where: { active: true, usersUrl: { not: null } } })) {
    await syncClient(c).catch((e) => console.error("[sales sync]", c.name, (e as Error).message));
  }
}
