// ERP → portal: the CRM status and owner of an inquiry (docs/erp-api.md §10). PVERP is the master: a new
// salesperson moves the quote to them; LOST / WON / CLOSED leads are never reassigned by the portal.
import { z } from "zod";
import { db } from "@/lib/db";
import { authenticateErp, erpError, rawBody } from "@/lib/erp/service";
import { assignQuote } from "@/lib/erp/sales";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";

const body = z.object({
  status: z.string().trim().toUpperCase().regex(/^[A-Z_]{2,30}$/).optional(),
  salesperson: z.object({ erpUserId: z.string().trim().min(1).max(64) }).optional(),
  note: z.string().max(500).optional(),
});

async function handlePOST(req: Request, { params }: { params: Promise<{ erpInquiryId: string }> }) {
  const raw = await rawBody(req, 16 * 1024);
  if (!raw) return erpError(413, "Body too large");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  const inquiry = decodeURIComponent((await params).erpInquiryId).slice(0, 64);
  let json: unknown;
  try { json = JSON.parse(raw.toString("utf8")); } catch { return erpError(400, "Body is not valid JSON"); }
  const p = body.safeParse(json);
  if (!p.success) return erpError(422, "Validation failed", { errors: p.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
  const quotes = await db.quote3D.findMany({ where: { erpInquiryId: inquiry, OR: [{ erpClientId: auth.client.id }, { erpClientId: null }] }, select: { id: true, createdById: true } });
  if (!quotes.length) return erpError(404, "No quotation for this inquiry");
  let owner: { id: string } | null = null;
  if (p.data.salesperson) {
    owner = await db.user.findFirst({ where: { erpUserId: p.data.salesperson.erpUserId, active: true, role: { in: ["SALES", "ADMIN", "DESIGN_HEAD"] } }, select: { id: true } });
    if (!owner) return erpError(404, "That salesperson is not an active portal user (sync the sales team first)");
  }
  for (const q of quotes) {
    if (p.data.status) {
      await db.quote3D.update({ where: { id: q.id }, data: { erpStatus: p.data.status } });
      await db.quote3DEvent.create({ data: { quoteId: q.id, type: "ERP_STATUS", actor: "erp", meta: { status: p.data.status, note: p.data.note ?? null } } });
    }
    if (owner && owner.id !== q.createdById) await assignQuote(q.id, owner.id, "ERP");
  }
  return Response.json({ ok: true, quotes: quotes.length });
}

export const POST = withApiLog(handlePOST);
