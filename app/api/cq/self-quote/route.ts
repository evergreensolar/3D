// Public: a customer starts their own 3D quotation. Same-origin only, zod-validated, rate limited; returns only
// the path of the customer's link (the page behind it asks for an OTP before showing anything).
import { clientMeta } from "@/lib/request";
import { selfQuoteSchema, startSelfQuote } from "@/modules/configurator-quote/server/self-serve";
import { channelsReady } from "@/lib/notify/otp";
import { customerLoginMode, hasQuoteSession, startQuoteSession } from "@/modules/configurator-quote/server/customer-auth";
import { getSettings } from "@/modules/configurator-quote/server/settings";
import { fail, handleError, json, readJson, sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return fail(403, "Cross-site request blocked");
  try {
    const b = selfQuoteSchema.parse(await readJson(req, 4 * 1024));
    // Without OTP (no WhatsApp provider yet): the customer who just typed their name and mobile goes straight into
    // their new quotation; an existing one is reused only for the browser that already opened it.
    await channelsReady();
    const mobileOnly = customerLoginMode(await getSettings()) === "MOBILE";
    const r = await startSelfQuote(b, clientMeta(req), mobileOnly ? { mayReuse: (q) => hasQuoteSession(q) } : {});
    if (mobileOnly) await startQuoteSession(r.quote);
    return json({ ok: true, path: r.path }, 201);
  } catch (e) { return handleError(e); }
}
