// One survey draft of the signed-in engineer: GET it back (another phone, after a crash), DELETE it.
import { NextResponse } from "next/server";
import { deleteDraft, getDraft } from "@/lib/survey/drafts";
import { phoneUser, sameSite } from "@/lib/survey/phone-user";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ formId: string }> }) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  const d = await getDraft(user.id, (await ctx.params).formId);
  return d ? NextResponse.json(d, { headers: { "cache-control": "no-store" } }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ formId: string }> }) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  if (!sameSite(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  await deleteDraft(user.id, (await ctx.params).formId);
  return NextResponse.json({ ok: true });
}
