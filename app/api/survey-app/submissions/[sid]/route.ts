// Survey phone app: where a sent survey stands (which parts of which files have arrived), to pick up after a break.
import { NextResponse } from "next/server";
import { advance, ownSubmission, view } from "@/lib/survey/submit";
import { phoneUser } from "@/lib/survey/phone-user";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ sid: string }> }) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  const s = await ownSubmission(user.id, (await params).sid);
  if (!s) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // a confirmed survey whose last step failed earlier (e.g. the server restarted) moves on now
  if (s.status === "VERIFIED" || s.status === "SUBMITTED") await advance(s.id).catch(() => {});
  return NextResponse.json({ submission: await view((await ownSubmission(user.id, s.id))!) }, { headers: { "cache-control": "no-store" } });
}
