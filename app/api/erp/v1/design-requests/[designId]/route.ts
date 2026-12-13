// Track a design: status, who has it now, customer status. ?include=history adds the history. Same body as
// GET /surveys/{erpSurveyId}/status; the design id or the erpSurveyId both work.
import * as S from "../../surveys/[erpSurveyId]/status/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.GET(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}
