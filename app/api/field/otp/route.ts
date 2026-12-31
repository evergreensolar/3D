// Site engineer sign-in: { action: "send", mobile } then { action: "verify", mobile, code }.
import { NextResponse } from "next/server";
import { normaliseMobile } from "@/lib/validation";
import { sendFieldOtp, verifyFieldOtp } from "@/lib/auth/field";
import { clientMeta } from "@/lib/request";
import { logLogin, maskMobile } from "@/lib/loginlog";
import { netOf } from "@/lib/erp/guard";
import { db } from "@/lib/db";
import { ipOf, overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { action?: string; mobile?: string; code?: string };
  const mobile = normaliseMobile(String(b.mobile ?? ""));
  if (!mobile) return NextResponse.json({ error: "Enter your 10-digit mobile number" }, { status: 400 });
  if (b.action === "send") {
    const r = await sendFieldOtp(mobile, clientMeta(req).ip);
    return r.ok ? NextResponse.json({ ok: true, devCode: r.devCode }) : NextResponse.json({ error: r.error }, { status: 429 });
  }
  if (b.action === "verify") {
    // 20 tries per address per 10 minutes, and 10 per number: nobody can guess codes (the master test code never signs anyone in)
    if (overLimit(`field-verify:${netOf(ipOf(req))}`, 20, 600_000) || overLimit(`field-verify-m:${mobile}`, 10, 600_000))
      return NextResponse.json({ error: "Too many tries. Wait 10 minutes and try again." }, { status: 429 });
    const r = await verifyFieldOtp(mobile, String(b.code ?? ""));
    const eng = await db.user.findFirst({ where: { role: "SITE_ENGINEER", phone: mobile }, select: { id: true, name: true } });
    await logLogin({ kind: "FIELD_OTP", ok: r.ok, userId: eng?.id, who: `${eng?.name ?? "Unknown"} (${maskMobile(mobile)})`, detail: r.ok ? "Site engineer" : r.error, req });
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
