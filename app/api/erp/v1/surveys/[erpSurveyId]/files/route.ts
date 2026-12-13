// Fallback for ERPs that cannot give download URLs: multipart upload of survey files.
// Form fields: slot (e.g. ROOF_CORNER_1) and file. The signature covers the raw multipart body.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authenticateErp, erpError, rawBody, storeSurveyFile, surveyForClient } from "@/lib/erp/service";
import { MAX_FILE_BYTES, SLOT_RE, slotType } from "@/lib/erp/schema";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: Request, { params }: { params: Promise<{ erpSurveyId: string }> }) {
  const raw = await rawBody(req, MAX_FILE_BYTES.VIDEO + 1024 * 1024);
  if (!raw) return erpError(413, "File too large", { maxBytes: MAX_FILE_BYTES.VIDEO });
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  const s = await surveyForClient(auth.client.id, decodeURIComponent((await params).erpSurveyId));
  if (!s) return erpError(404, "Survey not found");
  if (s.status === "CANCELLED") return erpError(409, "Survey is cancelled");
  let form: FormData;
  try {
    form = await new Request("http://local/", { method: "POST", headers: { "content-type": req.headers.get("content-type") ?? "" }, body: new Uint8Array(raw) }).formData();
  } catch {
    return erpError(400, "Send multipart/form-data with fields slot and file");
  }
  const slot = String(form.get("slot") ?? "");
  const file = form.get("file");
  if (!SLOT_RE.test(slot)) return NextResponse.json({ error: "Validation failed", errors: [{ field: "slot", message: "Unknown slot name" }] }, { status: 400 });
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "Validation failed", errors: [{ field: "file", message: "File is missing" }] }, { status: 400 });
  const type = slotType(slot);
  if (file.size > MAX_FILE_BYTES[type]) return erpError(413, "File too large", { slot, maxBytes: MAX_FILE_BYTES[type] });
  const mime = file.type || "application/octet-stream";
  const row = (await db.surveyFile.findFirst({ where: { surveyId: s.id, slot } })) ??
    (await db.surveyFile.create({ data: { surveyId: s.id, slot, type, mimeType: mime, sizeBytes: file.size, status: "AWAITING" } }));
  try {
    await storeSurveyFile(row.id, Buffer.from(await file.arrayBuffer()), mime, "erp");
  } catch (e) {
    return erpError(400, e instanceof Error ? e.message : String(e), { slot });
  }
  const f = await db.surveyFile.findUniqueOrThrow({ where: { id: row.id } });
  return NextResponse.json({ slot, status: f.status, sizeBytes: f.storedBytes, sha256: f.storedSha256 });
}

export const POST = withApiLog(handlePOST);
