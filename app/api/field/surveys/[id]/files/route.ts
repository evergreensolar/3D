// The site engineer adds or replaces a survey photo / video / sketch from the phone (multipart: slot, file).
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getFieldUser } from "@/lib/auth/field";
import { storeSurveyFile } from "@/lib/erp/service";
import { MAX_FILE_BYTES, SLOT_RE, slotType } from "@/lib/erp/schema";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getFieldUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  const s = await db.surveyRequest.findFirst({ where: { id: (await params).id, engineerId: user.id } });
  if (!s) return NextResponse.json({ error: "Survey not found" }, { status: 404 });
  if (["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status)) return NextResponse.json({ error: "This survey is closed" }, { status: 409 });
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: "Upload was interrupted. It will be retried." }, { status: 400 }); }
  const slot = String(form.get("slot") ?? "");
  const file = form.get("file");
  if (!SLOT_RE.test(slot)) return NextResponse.json({ error: "Unknown slot" }, { status: 400 });
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "No file" }, { status: 400 });
  const type = slotType(slot);
  if (file.size > MAX_FILE_BYTES[type]) return NextResponse.json({ error: `File is larger than ${Math.round(MAX_FILE_BYTES[type] / 1048576)} MB` }, { status: 413 });
  const mime = file.type || "application/octet-stream";
  if (type === "PHOTO" && !mime.startsWith("image/")) return NextResponse.json({ error: "Choose a photo" }, { status: 400 });
  if (type === "VIDEO" && !mime.startsWith("video/")) return NextResponse.json({ error: "Choose a video" }, { status: 400 });
  const row = (await db.surveyFile.findFirst({ where: { surveyId: s.id, slot } })) ??
    (await db.surveyFile.create({ data: { surveyId: s.id, slot, type, mimeType: mime, sizeBytes: file.size, status: "AWAITING", uploadedBy: `engineer:${user.id}` } }));
  await storeSurveyFile(row.id, Buffer.from(await file.arrayBuffer()), mime, `engineer:${user.id}`);
  await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: `user:${user.id}`, note: `Engineer added ${slot}` } });
  return NextResponse.json({ ok: true });
}
