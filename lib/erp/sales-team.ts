// The sales team as the portal sees it: every salesperson ID (most come in by clicking "Connect" in PVERP — the
// account is made on the first click, nobody creates IDs by hand), whether they are active, in the round robin,
// when they last signed in, and their leads. Used by the admin page, its CSV and PVERP's GET /api/erp/v1/users.
import { db } from "@/lib/db";
import { IST_OFFSET_MIN } from "@/lib/time";

const CLOSED = ["CONVERTED_TO_PROJECT", "EXPIRED", "CANCELLED"] as const;

export interface SalesRow {
  id: string; name: string; email: string; phone: string | null; erpUserId: string | null;
  kind: "SALES" | "CHANNEL_PARTNER"; active: boolean; inRotation: boolean;
  /** Came in through PVERP (Connect / the team list) rather than being added on the portal. */
  fromPverp: boolean;
  firstSeenAt: Date; lastSignInAt: Date | null; lastInPverpListAt: Date | null;
  hasOwnLink: boolean; openLeads: number; leadsThisMonth: number; fromOwnLinkThisMonth: number; approvedThisMonth: number;
}

export function istMonthStart(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MIN * 60000);
}

export async function salesTeamReport(now = new Date()): Promise<{ rows: SalesRow[]; summary: { ids: number; active: number; inactive: number; inRotation: number; channelPartners: number; signedInLast7Days: number; fromPverp: number } }> {
  const month = istMonthStart(now);
  const users = await db.user.findMany({ where: { role: "SALES" }, orderBy: [{ active: "desc" }, { name: "asc" }] });
  const ids = users.map((u) => u.id);
  const [signIns, open, thisMonth, linkMonth, approved] = await Promise.all([
    db.loginLog.groupBy({ by: ["userId"], where: { userId: { in: ids }, ok: true, kind: { in: ["PVERP_SSO", "STAFF_PASSWORD"] } }, _max: { at: true } }),
    db.quote3D.groupBy({ by: ["createdById"], where: { createdById: { in: ids }, status: { notIn: [...CLOSED] } }, _count: { _all: true } }),
    db.quote3D.groupBy({ by: ["createdById"], where: { createdById: { in: ids }, createdAt: { gte: month } }, _count: { _all: true } }),
    db.quote3D.groupBy({ by: ["createdById"], where: { createdById: { in: ids }, leadSource: "LINK", createdAt: { gte: month } }, _count: { _all: true } }),
    db.quote3D.groupBy({ by: ["createdById"], where: { createdById: { in: ids }, finalizedAt: { gte: month } }, _count: { _all: true } }),
  ]);
  const last = new Map(signIns.map((s) => [s.userId, s._max.at]));
  const n = (g: { createdById: string; _count: { _all: number } }[], id: string) => g.find((x) => x.createdById === id)?._count._all ?? 0;
  const rows: SalesRow[] = users.map((u) => ({
    id: u.id, name: u.name, email: u.email, phone: u.phone, erpUserId: u.erpUserId,
    kind: u.channelPartner ? "CHANNEL_PARTNER" : "SALES", active: u.active, inRotation: u.inRotation && !u.channelPartner,
    fromPverp: !!u.erpUserId, firstSeenAt: u.createdAt, lastSignInAt: last.get(u.id) ?? null, lastInPverpListAt: u.erpSyncedAt,
    hasOwnLink: !!u.salesRef, openLeads: n(open, u.id), leadsThisMonth: n(thisMonth, u.id), fromOwnLinkThisMonth: n(linkMonth, u.id), approvedThisMonth: n(approved, u.id),
  }));
  const week = now.getTime() - 7 * 86400000;
  return {
    rows,
    summary: {
      ids: rows.length, active: rows.filter((r) => r.active).length, inactive: rows.filter((r) => !r.active).length,
      inRotation: rows.filter((r) => r.active && r.inRotation).length, channelPartners: rows.filter((r) => r.kind === "CHANNEL_PARTNER").length,
      signedInLast7Days: rows.filter((r) => r.lastSignInAt && r.lastSignInAt.getTime() > week).length, fromPverp: rows.filter((r) => r.fromPverp).length,
    },
  };
}

/** One CSV cell: quoted, and never read as a formula by a spreadsheet. */
const cell = (v: unknown) => {
  let s = v == null ? "" : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function salesTeamCsv(rows: SalesRow[]) {
  const head = ["Name", "Email", "Phone", "PVERP user id", "Kind", "Active", "In round robin", "Came from PVERP", "First seen", "Last sign-in", "Last in PVERP list", "Own link", "Open leads", "Leads this month", "From own link this month", "Approved this month"];
  const lines = rows.map((r) => [r.name, r.email, r.phone, r.erpUserId, r.kind === "CHANNEL_PARTNER" ? "Channel partner" : "Sales", r.active ? "yes" : "no", r.inRotation ? "yes" : "no", r.fromPverp ? "yes" : "no",
    r.firstSeenAt, r.lastSignInAt, r.lastInPverpListAt, r.hasOwnLink ? "yes" : "no", r.openLeads, r.leadsThisMonth, r.fromOwnLinkThisMonth, r.approvedThisMonth].map(cell).join(","));
  return "﻿" + [head.map(cell).join(","), ...lines].join("\r\n") + "\r\n";
}
