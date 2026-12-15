// Survey phone app, level 1: the customer confirms the survey with a code sent to their WhatsApp / email.
// { action: "send" } then { action: "verify", code }.
import { NextResponse } from "next/server";
import { z } from "zod";
import { ownSubmission, sendCustomerCode, verifyCustomerCode, view } from "@/lib/survey/submit";
import { ipOf, phoneUser, sameSite } from "@/lib/survey/phone-user";
import { overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send") }).strict(),
  z.object({ action: z.literal("verify"), code: z.string().trim().max(12) }).strict(),
]);

export async function POST(req: Request, { params }: { params: Promise<{ sid: string }> }) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  if (!sameSite(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const s = await ownSubmission(user.id, (await params).sid);
  if (!s) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const b = body.safeParse(await req.json().catch(() => null));
  if (!b.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (overLimit(`survey-otp:${user.id}`, 20, 60_000)) return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  if (b.data.action === "send") {
    const r = await sendCustomerCode(s, user.name);
    return r.ok ? NextResponse.json({ ok: true, sentTo: r.sentTo, devCode: r.devCode }) : NextResponse.json({ error: r.error }, { status: r.status });
  }
  const r = await verifyCustomerCode(s, b.data.code, ipOf(req));
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, submission: await view((await ownSubmission(user.id, s.id))!) });
}
