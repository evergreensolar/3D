// Fresh 24-hour download links for the final files of an approved design.
import * as S from "../../../surveys/[erpSurveyId]/deliverables/route";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const { designId } = await params;
  return S.GET(req, { params: Promise.resolve({ erpSurveyId: designId }) });
}

export const GET = withApiLog(handleGET);
