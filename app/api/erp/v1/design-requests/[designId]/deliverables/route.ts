// Fresh 24-hour download links for the final files of an approved design.
import * as S from "../../../surveys/[erpSurveyId]/deliverables/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.GET(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}
