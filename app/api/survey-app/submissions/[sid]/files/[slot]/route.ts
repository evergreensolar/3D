// Survey phone app: one part of one photo / video / document (PUT ?part=N, the bytes as the body, at most 2 MB).
// The last part joins the file; a dropped network only loses the part that was on its way.
import { NextResponse } from "next/server";
import { ownSubmission, savePart } from "@/lib/survey/submit";
import { phoneUser, sameSite } from "@/lib/survey/phone-user";
import { PART_BYTES } from "@/lib/survey/send";
import { SLOT_RE } from "@/lib/erp/schema";
import { overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

export async function PUT(req: Request, { params }: { params: Promise<{ sid: string; slot: string }> }) {
  const user = await phoneUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  if (!sameSite(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { sid, slot } = await params;
  if (!SLOT_RE.test(slot)) return NextResponse.json({ error: "Unknown slot" }, { status: 400 });
  if (Number(req.headers.get("content-length") ?? 0) > PART_BYTES) return NextResponse.json({ error: "Part too large" }, { status: 413 });
  if (overLimit(`survey-part:${user.id}`, 600, 60_000)) return NextResponse.json({ error: "Too many requests. Wait a minute." }, { status: 429 });
  const s = await ownSubmission(user.id, sid);
  if (!s) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const part = Number(new URL(req.url).searchParams.get("part"));
  let buf: Buffer;
  try { buf = Buffer.from(await req.arrayBuffer()); } catch { return NextResponse.json({ error: "The part was cut off. It will be sent again." }, { status: 400 }); }
  if (buf.length > PART_BYTES) return NextResponse.json({ error: "Part too large" }, { status: 413 });
  const r = await savePart(s, slot, part, buf);
  return r.ok ? NextResponse.json({ ok: true, stored: r.stored }) : NextResponse.json({ error: r.error }, { status: r.status });
}
