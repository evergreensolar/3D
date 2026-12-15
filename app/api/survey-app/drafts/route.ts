// Survey phone app drafts (lib/survey/drafts.ts): GET the signed-in engineer's list, PUT one draft.
import { NextResponse } from "next/server";
import { listDrafts, MAX_DRAFT_BYTES, saveDraft } from "@/lib/survey/drafts";
import { phoneUser, sameSite } from "@/lib/survey/phone-user";
import { overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

export async function GET() {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  return NextResponse.json({ drafts: await listDrafts(user.id) }, { headers: { "cache-control": "no-store" } });
}

export async function PUT(req: Request) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  if (!sameSite(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_DRAFT_BYTES + 10_000) return NextResponse.json({ error: "Too large" }, { status: 413 });
  if (overLimit(`survey-draft:${user.id}`, 120, 600_000)) return NextResponse.json({ error: "Too many saves. Wait a few minutes." }, { status: 429 });
  const r = await saveDraft(user.id, await req.json().catch(() => null));
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
