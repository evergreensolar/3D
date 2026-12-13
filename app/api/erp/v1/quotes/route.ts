// ERP → portal: create a 3D quotation for an inquiry (Mode B chosen in PVERP), or list the quotes of an
// inquiry. Same API key + HMAC signing as /api/erp/v1/surveys (docs/erp-api.md, docs/3d-quotation/API.md).
import { db } from "@/lib/db";
import { authenticateErp, erpError, rawBody } from "@/lib/erp/service";
import { createFromErp, erpQuoteSchema } from "@/modules/configurator-quote/server/erp";
import { QuoteError } from "@/modules/configurator-quote/server/quotes";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";

const view = (q: { id: string; code: string; status: string; erpInquiryId: string | null; validUntil: Date | null; finalizedAt: Date | null; createdAt: Date; currentVersion?: { versionNo: number; kw: number; totalPrice: number } | null }) => ({
  portalQuoteId: q.id, quoteCode: q.code, status: q.status, erpInquiryId: q.erpInquiryId,
  version: q.currentVersion ? { number: q.currentVersion.versionNo, dcKwp: q.currentVersion.kw, totalInclGst: q.currentVersion.totalPrice } : null,
  validUntil: q.validUntil?.toISOString() ?? null, finalizedAt: q.finalizedAt?.toISOString() ?? null, createdAt: q.createdAt.toISOString(),
});

async function handlePOST(req: Request) {
  const raw = await rawBody(req, 64 * 1024);
  if (!raw) return erpError(413, "Body too large (max 64 KB)");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  let body: unknown;
  try { body = JSON.parse(raw.toString("utf8")); } catch { return erpError(400, "Body is not valid JSON"); }
  const p = erpQuoteSchema.safeParse(body);
  if (!p.success) return erpError(422, "Validation failed", { errors: p.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
  try {
    const r = await createFromErp(auth.client, p.data);
    const q = await db.quote3D.findUnique({ where: { id: r.quote.id }, include: { currentVersion: true, createdBy: { select: { name: true, email: true, erpUserId: true } } } });
    return Response.json({ ...view(q!), salesperson: q!.createdBy, staffUrl: `/team/quotes/${q!.id}`, customerLink: r.share?.link ?? null, whatsappText: r.share?.whatsappText ?? null }, { status: r.status });
  } catch (e) {
    if (e instanceof QuoteError) return erpError(e.status, e.message);
    console.error("[erp quotes]", e);
    return erpError(500, "Internal error");
  }
}

/** GET ?erpInquiryId=… → the quotes of that inquiry, newest first. */
async function handleGET(req: Request) {
  const auth = await authenticateErp(req, Buffer.alloc(0));
  if ("res" in auth) return auth.res;
  const inquiry = new URL(req.url).searchParams.get("erpInquiryId");
  if (!inquiry) return erpError(400, "erpInquiryId is required");
  const list = await db.quote3D.findMany({ where: { erpClientId: auth.client.id, erpInquiryId: inquiry }, include: { currentVersion: true }, orderBy: { createdAt: "desc" }, take: 50 });
  return Response.json({ quotes: list.map(view) });
}

export const POST = withApiLog(handlePOST);
export const GET = withApiLog(handleGET);
