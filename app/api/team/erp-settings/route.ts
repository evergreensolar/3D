// Admin: PVERP sign-in policy (password sign-in for admins only).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { setPasswordAdminsOnly } from "@/lib/erp/sso";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = z.object({ passwordAdminsOnly: z.boolean() }).strict().safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  await setPasswordAdminsOnly(p.data.passwordAdminsOnly);
  return NextResponse.json({ ok: true });
}
