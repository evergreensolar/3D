// Track a design: status, who has it now, customer status. ?include=history adds the history. Same body as
// GET /surveys/{erpSurveyId}/status; the design id or the erpSurveyId both work.
import * as S from "../../surveys/[erpSurveyId]/status/route";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.GET(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}

export const GET = withApiLog(handleGET);
