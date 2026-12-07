// 3D quotations (team): create a quote. Thin route — logic lives in modules/configurator-quote.
import { createQuoteSchema } from "@/modules/configurator-quote/server/schema";
import { createQuote } from "@/modules/configurator-quote/server/quotes";
import { handleError, json, readJson, requireModuleUser } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const user = await requireModuleUser(req);
  if (user instanceof Response) return user;
  try {
    const p = createQuoteSchema.parse(await readJson(req));
    const q = await createQuote({ ...p, customerEmail: p.customerEmail || undefined, erpInquiryId: p.erpInquiryId || undefined, erpCustomerId: p.erpCustomerId || undefined, packageKey: p.packageKey || undefined }, { type: "SALES", user });
    return json({ ok: true, id: q.id, code: q.code }, 201);
  } catch (e) { return handleError(e); }
}
