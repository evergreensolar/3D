// API 2 — where the design is and who holds it. ?include=history adds the status history.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authenticateErp, erpError, statusView, surveyForClient } from "@/lib/erp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ erpSurveyId: string }> }) {
  const auth = await authenticateErp(req, Buffer.alloc(0));
  if ("res" in auth) return auth.res;
  const s = await surveyForClient(auth.client.id, decodeURIComponent((await params).erpSurveyId));
  if (!s) return erpError(404, "No design request or survey with this id");
  const withHistory = new URL(req.url).searchParams.get("include") === "history";
  const history = withHistory ? await db.surveyEvent.findMany({ where: { surveyId: s.id }, orderBy: { createdAt: "asc" }, select: { createdAt: true, status: true, by: true } }) : undefined;
  return NextResponse.json(statusView(s, history));
}
