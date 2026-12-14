import { NextResponse } from "next/server";
import { customerProject } from "@/lib/customer";
import { sendOtp } from "@/lib/auth/otp";
import { clientMeta } from "@/lib/request";

/** OTP that confirms the design approval (separate from the login OTP). */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const p = await customerProject((await params).token);
  if (!p) return NextResponse.json({ error: "Please verify your mobile number first" }, { status: 401 });
  // WhatsApp (and email when we have one) — never SMS
  const r = await sendOtp(p, "APPROVAL", "WHATSAPP", clientMeta(req));
  return NextResponse.json(r, { status: r.ok ? 200 : 429 });
}
