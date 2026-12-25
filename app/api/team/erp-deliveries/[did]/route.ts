// Admin: send a failed (or waiting) webhook call to the ERP again now, with its SAME eventId (it was never
// delivered). The answer carries the HTTP status, PVERP's whole answer and, for the approved design, the files sent.
import { NextResponse } from "next/server";
import { getTeamUser } from "@/lib/auth/session";
import { sendDeliveryNow } from "@/lib/erp/service";

export async function POST(_: Request, { params }: { params: Promise<{ did: string }> }) {
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const r = await sendDeliveryNow((await params).did);
  return r.ok ? NextResponse.json(r.result) : NextResponse.json({ error: r.error }, { status: r.status });
}
