// Fresh 24-hour download links for the final files of an approved design.
import { NextResponse } from "next/server";
import { authenticateErp, deliverableLinks, erpError, iso, surveyForClient, type Deliverables } from "@/lib/erp/service";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request, { params }: { params: Promise<{ erpSurveyId: string }> }) {
  const auth = await authenticateErp(req, Buffer.alloc(0));
  if ("res" in auth) return auth.res;
  const s = await surveyForClient(auth.client.id, decodeURIComponent((await params).erpSurveyId));
  if (!s) return erpError(404, "No design request or survey with this id");
  const d = s.deliverables as unknown as Deliverables | null;
  if (!d) return erpError(409, "Final files are not ready — the customer has not approved the design yet", { status: s.status });
  return NextResponse.json({
    designId: s.code, erpSurveyId: s.erpSurveyId, portalSurveyId: s.code, designVersion: d.version, approval: { approvedAt: d.approvedAt, recordHash: d.recordHash },
    summary: d.summary, files: await deliverableLinks(d), linksExpireAt: iso(new Date(Date.now() + 24 * 3600_000)),
  });
}

export const GET = withApiLog(handleGET);
