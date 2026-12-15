// Survey phone app, level 1: the form arrives (lib/survey/submit.ts). Answers with the files still to send.
import { NextResponse } from "next/server";
import { saveSubmission, view } from "@/lib/survey/submit";
import { phoneUser, sameSite } from "@/lib/survey/phone-user";
import { overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  if (!sameSite(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) return NextResponse.json({ error: "Too large" }, { status: 413 });
  if (overLimit(`survey-submit:${user.id}`, 30, 60_000)) return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  const r = await saveSubmission(user, await req.json().catch(() => null));
  if (!r.ok) return NextResponse.json({ error: r.error, errors: r.errors }, { status: r.status });
  return NextResponse.json({ ok: true, submission: await view(r.sub) });
}
