// Public: a customer starts their own 3D quotation. Same-origin only, zod-validated, rate limited; returns only
// the path of the customer's link (the page behind it asks for an OTP before showing anything).
import { clientMeta } from "@/lib/request";
import { selfQuoteSchema, startSelfQuote } from "@/modules/configurator-quote/server/self-serve";
import { fail, handleError, json, readJson, sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return fail(403, "Cross-site request blocked");
  try {
    const b = selfQuoteSchema.parse(await readJson(req, 4 * 1024));
    return json({ ok: true, ...(await startSelfQuote(b, clientMeta(req))) }, 201);
  } catch (e) { return handleError(e); }
}
