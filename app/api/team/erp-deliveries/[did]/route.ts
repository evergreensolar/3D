// Admin: send a failed (or waiting) webhook call to the ERP again now.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { runDeliveries } from "@/lib/erp/service";

export async function POST(_: Request, { params }: { params: Promise<{ did: string }> }) {
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const d = await db.erpDelivery.findUnique({ where: { id: (await params).did } });
  if (!d || d.status === "DELIVERED") return NextResponse.json({ error: "Nothing to resend" }, { status: 400 });
  await db.erpDelivery.update({ where: { id: d.id }, data: { status: "PENDING", attempts: 0, nextRetryAt: new Date() } });
  await runDeliveries();
  const after = await db.erpDelivery.findUniqueOrThrow({ where: { id: d.id } });
  return NextResponse.json({ status: after.status, lastStatus: after.lastStatus, lastResponse: after.lastResponse });
}
