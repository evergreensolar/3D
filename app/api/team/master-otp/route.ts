// Admin: change the shared test code (lib/auth/test-code.ts), or turn its use as master code (confirming a survey on the
// phone app; never sign-in or forgot password) on or off.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { masterSwitch, setMasterSwitch } from "@/lib/auth/master-otp";
import { setTestCode, testCode } from "@/lib/auth/test-code";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

const body = z.union([z.object({ on: z.boolean() }).strict(), z.object({ code: z.string().trim().max(20) }).strict()]);

export async function GET() {
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json({ on: await masterSwitch(), code: await testCode(), envOff: process.env.OTP_MASTER_CODE?.trim() === "off" }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const by = u.name || u.email;
  if ("on" in p.data) await setMasterSwitch(p.data.on, by);
  else {
    const r = await setTestCode(p.data.code, by);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, on: await masterSwitch(), code: await testCode() }, { headers: { "Cache-Control": "no-store" } });
}
