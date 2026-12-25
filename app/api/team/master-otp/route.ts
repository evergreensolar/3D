// Admin: turn the master test code (111222) on or off. It only confirms a survey on the phone app (never sign-in or forgot password).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { masterEnvCode, masterSwitch, setMasterSwitch } from "@/lib/auth/master-otp";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

const body = z.object({ on: z.boolean() }).strict();

export async function GET() {
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json({ on: await masterSwitch(), envOff: masterEnvCode() === null });
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  await setMasterSwitch(p.data.on, u.name || u.email);
  return NextResponse.json({ ok: true, on: p.data.on, envOff: masterEnvCode() === null });
}
