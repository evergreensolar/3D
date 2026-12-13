// Stop a design request. Body: { "reason": "…" } (optional). Sending the request again later re-opens it.
import * as S from "../../../surveys/[erpSurveyId]/cancel/route";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.POST(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}

export const POST = withApiLog(handlePOST);
