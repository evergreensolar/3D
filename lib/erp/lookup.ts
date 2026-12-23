// Finding a request by PVERP's survey id. A survey can have more than one design request over time (a newer one
// "replaces" the earlier one), so erpSurveyId is not unique on its own: the newest (highest surveySeq) is the one
// that counts. The older ones stay, closed, under their own design ids.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

/** The newest request for this survey id (optionally narrowed, e.g. to one ERP connection), or null. */
export function latestForSurvey<I extends Prisma.SurveyRequestInclude = Record<never, never>>(erpSurveyId: string, where: Prisma.SurveyRequestWhereInput = {}, include?: I) {
  return db.surveyRequest.findFirst({ where: { ...where, erpSurveyId }, orderBy: { surveySeq: "desc" }, include: (include ?? {}) as I });
}
