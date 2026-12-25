// Finding a request by PVERP's survey id. A survey can have more than one design request over time (a newer one
// "replaces" the earlier one), so erpSurveyId is not unique on its own: the newest (highest surveySeq) is the one
// that counts. The older ones stay, closed, under their own design ids.
import type { Prisma, SurveyStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { customerStatus, type CustomerStatus } from "./status";

/** The newest request for this survey id (optionally narrowed, e.g. to one ERP connection), or null. */
export function latestForSurvey<I extends Prisma.SurveyRequestInclude = Record<never, never>>(erpSurveyId: string, where: Prisma.SurveyRequestWhereInput = {}, include?: I) {
  return db.surveyRequest.findFirst({ where: { ...where, erpSurveyId }, orderBy: { surveySeq: "desc" }, include: (include ?? {}) as I });
}

// ------------------------------------------------------------------ the request that counts ("current")

const currentSelect = {
  id: true, code: true, status: true, erpClientId: true, erpSurveyId: true, surveySeq: true,
  project: { select: { status: true, sentToCustomerAt: true, versions: { where: { status: "READY" as const }, orderBy: { number: "desc" as const }, take: 1, select: { number: true } } } },
} satisfies Prisma.SurveyRequestSelect;
type CurrentRow = Prisma.SurveyRequestGetPayload<{ select: typeof currentSelect }>;

/** The request that counts for a survey: the newest one in its chain of "replaces" on the same connection. */
export interface CurrentRequest { designId: string; status: SurveyStatus; customerStatus: CustomerStatus; designVersion: number | null }
/** What every answer about a design request carries: the request that counts, and whether this one was replaced. */
export interface ChainFields { current: CurrentRequest; superseded: boolean }

const currentView = (c: CurrentRow): CurrentRequest => ({
  designId: c.code, status: c.status, customerStatus: customerStatus(c.project), designVersion: c.project?.versions[0]?.number ?? null,
});

type ChainKey = { id: string; erpClientId: string | null; erpSurveyId: string };
const keyOf = (s: Pick<ChainKey, "erpClientId" | "erpSurveyId">) => `${s.erpClientId ?? ""}\u0000${s.erpSurveyId}`;

/**
 * For each request, the request that counts for its survey (the newest, highest surveySeq, on the same connection;
 * the same as following replacedBy to the end) and `superseded`: true when that is another request. One query for
 * a whole list.
 */
export async function chainFieldsFor(list: ChainKey[]): Promise<Map<string, ChainFields>> {
  const out = new Map<string, ChainFields>();
  if (!list.length) return out;
  const groups = new Map<string | null, Set<string>>();
  for (const s of list) groups.set(s.erpClientId, (groups.get(s.erpClientId) ?? new Set()).add(s.erpSurveyId));
  const rows = await db.surveyRequest.findMany({
    where: { OR: [...groups].map(([erpClientId, ids]) => ({ erpClientId, erpSurveyId: { in: [...ids] } })) },
    select: currentSelect,
  });
  const newest = new Map<string, CurrentRow>();
  for (const r of rows) {
    const k = keyOf(r);
    const n = newest.get(k);
    if (!n || r.surveySeq > n.surveySeq) newest.set(k, r);
  }
  for (const s of list) {
    const c = newest.get(keyOf(s)) ?? rows.find((r) => r.id === s.id);
    if (c) out.set(s.id, { current: currentView(c), superseded: c.id !== s.id });
  }
  return out;
}

/** chainFieldsFor for one request (null if it is gone). */
export async function chainFields(s: ChainKey): Promise<ChainFields | null> {
  return (await chainFieldsFor([s])).get(s.id) ?? null;
}
