// Admin: block / unblock an address by hand, and the "never block" list (office, PVERP's servers).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { callerIp, ipInList } from "@/lib/erp/guard";
import { allowIp, blockByHand, cleanIpEntry, unallowIp, unblock } from "@/lib/security/shield";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

const ip = z.string().trim().min(2).max(64);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("block"), ip, reason: z.string().trim().min(3).max(300), hours: z.union([z.literal(1), z.literal(24), z.literal(168), z.literal(720), z.null()]) }).strict(),
  z.object({ action: z.literal("unblock"), ip }).strict(),
  z.object({ action: z.literal("allow"), ip, note: z.string().trim().max(200).nullable().optional() }).strict(),
  z.object({ action: z.literal("unallow"), ip }).strict(),
]);

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const d = p.data;
  const entry = cleanIpEntry(d.ip);
  if (!entry) return NextResponse.json({ error: "Not an address. Write one like 203.0.113.7 or a range like 203.0.113.0/24." }, { status: 400 });
  const by = u.name || u.email;
  if (d.action === "block") {
    // Never let an admin lock themselves out by mistake.
    const me = callerIp(req).ip;
    if (me && ipInList(me, [entry])) return NextResponse.json({ error: `That would block your own address (${me}).` }, { status: 400 });
    await blockByHand(entry, d.reason, d.hours, by);
  } else if (d.action === "unblock") await unblock(entry, by);
  else if (d.action === "allow") await allowIp(entry, d.note?.trim() || null, by);
  else await unallowIp(entry, by);
  return NextResponse.json({ ok: true, ip: entry });
}
