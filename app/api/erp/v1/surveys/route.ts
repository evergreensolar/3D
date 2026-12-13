// API 1 — POST: the ERP pushes a completed site survey. API 2 (list) — GET ?updatedSince=&status=.
// See docs/erp-api.md.
import { NextResponse } from "next/server";
import type { SurveyStatus } from "@prisma/client";
import { acceptSurvey, authenticateErp, erpError, listForClient, rawBody, statusView } from "@/lib/erp/service";
import { crossCheck, surveySchema, zodErrors } from "@/lib/erp/schema";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES: SurveyStatus[] = ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFTING", "WAITING_ENGINEER", "AI_DRAFT_READY", "DESIGN_IN_PROGRESS", "DESIGN_HEAD_REVIEW", "SENT_TO_CUSTOMER", "REVISION", "APPROVED", "FINAL_READY", "CANCELLED"];

async function handlePOST(req: Request) {
  const raw = await rawBody(req, 1024 * 1024);
  if (!raw) return erpError(413, "Body larger than 1 MB — send files as URLs, not inline");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Body is not valid JSON", errors: [{ field: "(body)", message: "Invalid JSON" }] }, { status: 400 });
  }
  const parsed = surveySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Validation failed", errors: zodErrors(parsed.error) }, { status: 400 });
  const { errors, tooLarge } = crossCheck(parsed.data);
  if (tooLarge) return NextResponse.json({ error: "File too large", ...tooLarge }, { status: 413 });
  if (errors.length) return NextResponse.json({ error: "Validation failed", errors }, { status: 400 });
  try {
    const r = await acceptSurvey(auth.client, parsed.data);
    return NextResponse.json(r.body, { status: r.status === 200 ? 202 : r.status });
  } catch (e) {
    console.error("[erp] survey failed", e);
    return erpError(500, "Could not store the survey — retry with the same erpSurveyId");
  }
}

async function handleGET(req: Request) {
  const auth = await authenticateErp(req, Buffer.alloc(0));
  if ("res" in auth) return auth.res;
  const q = new URL(req.url).searchParams;
  const since = q.get("updatedSince");
  const status = q.get("status");
  if (since && Number.isNaN(Date.parse(since))) return erpError(400, "updatedSince must be an ISO 8601 time");
  if (status && !STATUSES.includes(status as SurveyStatus)) return erpError(400, `status must be one of ${STATUSES.join(", ")}`);
  const take = Math.min(200, Math.max(1, Number(q.get("limit")) || 100));
  const rows = await listForClient(auth.client.id, { ...(since ? { updatedAt: { gt: new Date(since) } } : {}), ...(status ? { status: status as SurveyStatus } : {}) }, take + 1);
  const items = rows.slice(0, take).map((s) => statusView(s));
  return NextResponse.json({ items, hasMore: rows.length > take, nextUpdatedSince: items.length ? items[items.length - 1].updatedAt : since });
}

export const POST = withApiLog(handlePOST);
export const GET = withApiLog(handleGET);
