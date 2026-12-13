// Stop a design request. Body: { "reason": "…" } (optional). Sending the request again later re-opens it.
import * as S from "../../../surveys/[erpSurveyId]/cancel/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.POST(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}
