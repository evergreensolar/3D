// Site engineer sign-in: { action: "send", mobile } then { action: "verify", mobile, code }.
import { NextResponse } from "next/server";
import { normaliseMobile } from "@/lib/validation";
import { sendFieldOtp, verifyFieldOtp } from "@/lib/auth/field";
import { clientMeta } from "@/lib/request";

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
    const r = await verifyFieldOtp(mobile, String(b.code ?? ""));
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
