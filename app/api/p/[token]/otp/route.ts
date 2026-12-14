import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sendOtp } from "@/lib/auth/otp";
import { clientMeta } from "@/lib/request";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const project = await db.project.findUnique({ where: { shareToken: token } });
  if (!project) return NextResponse.json({ error: "This link is not valid." }, { status: 404 });
  // The code goes by WhatsApp (and email when we have one) — never SMS, whatever the page asks for.
  const r = await sendOtp(project, "VIEW_ACCESS", "WHATSAPP", clientMeta(req));
  return NextResponse.json(r, { status: r.ok ? 200 : 429 });
}
