// The ERP stops a survey (customer dropped out, duplicate…). Body: { "reason": "…" } (optional). Idempotency-Key works.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authenticateErp, erpError, rawBody, setSurveyStatus, statusBody, surveyForClient } from "@/lib/erp/service";
import { withApiLog } from "@/lib/erp/apilog";
import { chainFields } from "@/lib/erp/lookup";
import { withIdempotency } from "@/lib/erp/idempotency";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: Request, { params }: { params: Promise<{ erpSurveyId: string }> }) {
  const raw = await rawBody(req, 16 * 1024);
  if (!raw) return erpError(413, "Body too large");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  const id = decodeURIComponent((await params).erpSurveyId);
  // Idempotency-Key (optional): the same key and body within 24 h gets the first answer again
  return withIdempotency(req, auth.client, raw, () => cancel(auth.client.id, id, raw));
}

async function cancel(clientId: string, id: string, raw: Buffer) {
  const s = await surveyForClient(clientId, id);
  if (!s) return erpError(404, "No design request or survey with this id");
  // replaced by a newer request: closed already, and its "Replaced by …" reason is kept
  if (s.replacedBy && s.status === "CANCELLED") return NextResponse.json(await statusBody(s));
  if (s.status === "APPROVED" || s.status === "FINAL_READY") return erpError(409, "The customer has already approved this design", { status: s.status, ...(await chainFields(s)) });
  let reason: string | null = null;
  try { reason = raw.length ? String((JSON.parse(raw.toString("utf8")) as { reason?: unknown }).reason ?? "").slice(0, 500) || null : null; } catch { return erpError(400, "Body is not valid JSON"); }
  await setSurveyStatus(s.id, "CANCELLED", "erp", reason ?? undefined, { cancelledReason: reason });
  await db.erpDelivery.updateMany({ where: { surveyId: s.id, status: "PENDING", event: "design.final_ready" }, data: { status: "FAILED", lastResponse: "Survey cancelled" } });
  return NextResponse.json(await statusBody((await surveyForClient(clientId, s.code))!));
}

export const POST = withApiLog(handlePOST);
