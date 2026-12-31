// Customer link API: otp · verify · access-code · price · save · submit (send to sales) · pdf.
// The customer can only reach the quote their link + verified mobile number point to.
import { z } from "zod";
import { db } from "@/lib/db";
import { clientMeta } from "@/lib/request";
import { overLimit } from "@/lib/ratelimit";
import { submitQuote, forQuote, versionForPrint, keepStaffFields, priceOnServer, quoteByToken, quoteLink, saveVersion, logQuoteEvent } from "@/modules/configurator-quote/server/quotes";
import { hasQuoteSession, sendQuoteOtp, startQuoteSession, verifyAccessCode, verifyMobileOnly, verifyQuoteOtp } from "@/modules/configurator-quote/server/customer-auth";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { cachedQuotePdf } from "@/modules/configurator-quote/server/pdf";
import { fail, handleError, json, readJson, sameOrigin } from "@/modules/configurator-quote/server/http";
import { logLogin, maskMobile } from "@/lib/loginlog";
import { isRetiredCode } from "@/lib/auth/test-code";

export const runtime = "nodejs";
/** Most selections one preview request may ask for. */
const PREVIEW_BATCH = 120;
type Ctx = { params: Promise<{ token: string; action: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { token, action } = await ctx.params;
  if (!sameOrigin(req)) return fail(403, "Cross-site request blocked");
  const q = await quoteByToken(token);
  if (!q) return fail(404, "This link is not valid or has expired.");
  const meta = clientMeta(req);
  const quoteLogin = (kind: "QUOTE_OTP" | "QUOTE_MOBILE" | "QUOTE_CODE", r: { ok: boolean; code?: string; error?: string }, typed: string, code = "") =>
    logLogin({ kind, ok: r.ok, who: `${q.customerName ?? "Customer"} (${maskMobile(r.ok ? q.customerMobile : typed)})`, detail: `Quotation ${q.code}${r.ok ? "" : ` · ${r.error}`}`, req, guess: !(r.code === "WRONG" && isRetiredCode(code)) }); // an old shared code; a wrong mobile always counts
  try {
    const body = await readJson(req, action === "preview" ? 256 * 1024 : 32 * 1024);
    if (action === "otp") {
      const b = z.object({ mobile: z.string().max(20), channel: z.enum(["SMS", "WHATSAPP"]).default("WHATSAPP") }).parse(body); // the code always goes by WhatsApp (+ email); SMS is never used
      const r = await sendQuoteOtp(q, b.mobile, b.channel, meta);
      return json(r, r.ok ? 200 : r.code === "MOBILE" ? 400 : 429);
    }
    if (action === "verify") {
      const b = z.object({ mobile: z.string().max(20), code: z.string().max(10) }).parse(body);
      const r = await verifyQuoteOtp(q, b.mobile, b.code, meta);
      await quoteLogin("QUOTE_OTP", r, b.mobile, b.code);
      if (r.ok) await startQuoteSession(q);
      return json(r, r.ok ? 200 : r.code === "LOCKED" ? 429 : 400);
    }
    if (action === "mobile") {
      const b = z.object({ mobile: z.string().max(20) }).parse(body);
      const r = await verifyMobileOnly(q, b.mobile, meta);
      await quoteLogin("QUOTE_MOBILE", r, b.mobile);
      if (r.ok) await startQuoteSession(q);
      return json(r, r.ok ? 200 : r.code === "MOBILE" || r.code === "DISABLED" ? 400 : 429);
    }
    if (action === "access-code") {
      const b = z.object({ mobile: z.string().max(20), code: z.string().max(20) }).parse(body);
      const r = await verifyAccessCode(q, b.mobile, b.code, meta);
      await quoteLogin("QUOTE_CODE", r, b.mobile);
      if (r.ok) await startQuoteSession(q);
      return json(r, r.ok ? 200 : 400);
    }
    if (!(await hasQuoteSession(q))) return fail(401, "Please verify your mobile number first.", "AUTH");
    switch (action) {
      case "price": {
        // Customers never send a discount; the stored one (if any) is kept by the server.
        const b = z.object({ selection: z.unknown() }).parse(body);
        const cur = q.currentVersionId ? await db.quote3DVersion.findUnique({ where: { id: q.currentVersionId } }) : null;
        return json(priceOnServer(forQuote(await loadCatalog(), q), keepStaffFields(b.selection, cur?.selection), cur && cur.discount > 0 ? { amount: cur.discount, reason: cur.discountReason ?? "" } : null));
      }
      // What-if prices for the configurator (option differences, gifts, kits): the customer's browser has no rates
      // and no engine — it sends the selections it wants to show and gets the results. Limited per link and address.
      case "preview": {
        const b = z.object({ items: z.array(z.object({ s: z.unknown(), d: z.boolean().default(false) })).min(1).max(PREVIEW_BATCH) }).parse(body);
        const ip = clientMeta(req).ip ?? "unknown";
        const n = b.items.length;
        if (overLimit(`pv:t:${q.id}`, 8000, 600_000, n) || overLimit(`pv:i:${ip}`, 16_000, 600_000, n) || overLimit(`pv:d:${q.id}`, 60_000, 86_400_000, n)) {
          return fail(429, "Too many requests. Please wait a minute.", "RATE");
        }
        const cur = q.currentVersionId ? await db.quote3DVersion.findUnique({ where: { id: q.currentVersionId } }) : null;
        const disc = cur && cur.discount > 0 ? { amount: cur.discount, reason: cur.discountReason ?? "" } : null;
        const full = forQuote(await loadCatalog(), q);
        const results = b.items.map((it) => {
          try { return priceOnServer(full, keepStaffFields(it.s, cur?.selection), it.d ? disc : null).result; } catch { return null; }
        });
        return json({ results });
      }
      case "save": {
        const b = z.object({ selection: z.unknown() }).parse(body);
        const r = await saveVersion(q.id, b.selection, { type: "CUSTOMER" }, { req: meta });
        return json({ ok: true, versionNo: r.version.versionNo, unchanged: r.unchanged, priced: r.priced });
      }
      // The customer checks it and sends it to sales ("finalize" kept for old pages); sales approve it.
      case "submit":
      case "finalize": {
        const r = await submitQuote(q.id, meta);
        return json({ ok: true, versionNo: r.versionNo, submitted: true });
      }
      default: return fail(404, "Unknown action");
    }
  } catch (e) { return handleError(e); }
}

export async function GET(_req: Request, ctx: Ctx) {
  const { token, action } = await ctx.params;
  if (action !== "pdf") return fail(404, "Unknown action");
  const q = await quoteByToken(token);
  if (!q) return fail(404, "This link is not valid or has expired.");
  if (!(await hasQuoteSession(q))) return fail(401, "Please verify your mobile number first.", "AUTH");
  try {
    const v = q.currentVersionId ? await db.quote3DVersion.findUnique({ where: { id: q.currentVersionId } }) : null;
    if (!v) return fail(404, "Quote not found");
    const full = await loadCatalog();
    const pdf = await cachedQuotePdf({ quote: q, version: versionForPrint(full, q, v), settings: full.settings, link: quoteLink(token), brands: full.brands });
    await logQuoteEvent(q.id, "PDF_GENERATED", "customer", { versionNo: v.versionNo });
    return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${q.code}.pdf"`, "cache-control": "no-store" } });
  } catch (e) { return handleError(e); }
}
