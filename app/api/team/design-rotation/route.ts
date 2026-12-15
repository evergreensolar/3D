// Design head / admin: take a designer out of the design-request round robin, or put them back.
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { assignWaitingQuietly } from "@/lib/erp/assign";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

const body = z.object({ userId: z.string().min(1).max(40), inRotation: z.boolean() }).strict();

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || (u.role !== "ADMIN" && u.role !== "DESIGN_HEAD")) return NextResponse.json({ error: "Only admins and design heads" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const n = await db.user.updateMany({ where: { id: p.data.userId, role: "DESIGNER" }, data: { inRotation: p.data.inRotation } });
  if (!n.count) return NextResponse.json({ error: "Not a designer" }, { status: 404 });
  if (p.data.inRotation) await assignWaitingQuietly(); // anything waiting for somebody goes out now
  return NextResponse.json({ ok: true });
}
