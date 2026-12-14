// A customer starts a quotation themselves: name + mobile → a quote owned by the salesperson whose link they used
// (/quote/<code>), else the next one in the round robin, else the default
// portal user, and the customer's link. The link opens behind the usual gate (OTP, or the mobile number while no WhatsApp
// provider is connected), so nothing is shown until the mobile number is checked. Limited per IP and per mobile; an open quotation for the same mobile is reused
// (the enquiry and the customer's own quote stay one quotation that staff and customer both work on).
import { z } from "zod";
import { db } from "@/lib/db";
import { normaliseMobile } from "@/lib/validation";
import { loadCatalog } from "./catalog";
import { LOCKED, QuoteError, createQuote, logQuoteEvent, shareQuote } from "./quotes";
import { queueQuoteWebhook } from "./erp";
import { SALES_REF_RE, assignQuote, salesUserByRef, takeTurn } from "@/lib/erp/sales";

export const selfQuoteSchema = z.object({
  customerName: z.string().trim().min(2, "Please enter your name").max(120),
  customerMobile: z.string().trim().min(10).max(20),
  requestedKw: z.coerce.number().min(1).max(100).optional(),
  language: z.enum(["bn", "en"]).optional(),
  /** The salesperson's own link code (/quote/<ref>): the enquiry goes straight to them. */
  ref: z.string().trim().regex(SALES_REF_RE).optional().or(z.literal("").transform(() => undefined)),
  /** Honeypot: people never fill it in. */
  website: z.string().max(200).optional(),
});

const g = globalThis as unknown as { __cqSelfHits?: Map<string, number[]> };
const hits = () => (g.__cqSelfHits ??= new Map());
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const list = (hits().get(key) ?? []).filter((t: number) => now - t < windowMs);
  if (list.length >= max) return true;
  list.push(now);
  hits().set(key, list);
  return false;
}

/**
 * `opts.mayReuse`: whether an open quotation for this mobile may be handed back (default: yes — it opens behind the
 * OTP). Without OTP the caller only allows it for a browser that already opened that quotation; anyone else gets a
 * new one, so typing someone's number never shows their quotation.
 */
export async function startSelfQuote(input: z.infer<typeof selfQuoteSchema>, meta: { ip?: string; userAgent?: string },
  opts: { mayReuse?: (q: { id: string; customerMobile: string }) => Promise<boolean> } = {}) {
  const full = await loadCatalog();
  if (!full.settings.selfServeEnabled) throw new QuoteError(403, "Please contact our sales team for a quotation.", "DISABLED");
  if (input.website) throw new QuoteError(400, "Please try again.");
  const mobile = normaliseMobile(input.customerMobile);
  if (!mobile) throw new QuoteError(400, "Enter a valid 10-digit mobile number", "MOBILE");
  if (limited(`ip:${meta.ip ?? "?"}`, 6, 3600_000) || limited(`m:${mobile}`, 4, 86400_000)) {
    throw new QuoteError(429, "Too many requests. Please try again later.", "RATE");
  }
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new QuoteError(409, "Quotations are not open yet. Please contact our sales team.");

  const candidates = await db.quote3D.findMany({
    where: { customerMobile: mobile, status: { notIn: [...LOCKED, "EXPIRED"] }, shareTokenHash: { not: null }, shareExpiresAt: { gt: new Date() }, createdAt: { gt: new Date(Date.now() - 30 * 86400_000) } },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  // the newest open one; without OTP, the newest one this browser has already opened
  let open: (typeof candidates)[number] | null = null;
  for (const c of candidates) if (!opts.mayReuse || await opts.mayReuse(c)) { open = c; break; }
  // A new enquiry from a salesperson's own link goes to that salesperson. Otherwise to the next active salesperson in
  // turn (round robin); nobody in the rotation → the admin. A customer who already has an open quotation keeps it
  // (and its salesperson), whichever link they came back through.
  const viaLink = open ? null : await salesUserByRef(input.ref);
  const turn = open || viaLink ? null : await takeTurn();
  const ownerId = open ? open.createdById : viaLink?.id ?? turn?.id ?? null;
  const owner = ownerId ? await db.user.findUnique({ where: { id: ownerId } }) : null;
  const actor = { type: "SALES" as const, user: owner?.active ? owner : admin };
  const leadSource = viaLink ? "LINK" as const : turn ? "ROUND_ROBIN" as const : "WEBSITE" as const;
  const quote = open ?? await createQuote({ customerName: input.customerName, customerMobile: mobile, requestedKw: input.requestedKw, language: input.language, leadSource }, actor);
  await logQuoteEvent(quote.id, open ? "SELF_REOPENED" : "SELF_CREATED", "customer", { kw: input.requestedKw ?? null, ...(input.ref ? { via: viaLink ? "salesperson link" : "unknown or inactive link" } : {}) }, meta);
  if (!open) {
    if (viaLink) await assignQuote(quote.id, actor.user.id, "LINK");
    else if (turn) await assignQuote(quote.id, actor.user.id, "ROUND_ROBIN");
    // Into PVERP's inquiry dashboard (CRM), with the salesperson it went to.
    await queueQuoteWebhook(quote.id, "inquiry.created");
  }
  const { link } = await shareQuote(quote.id, actor);
  return { path: new URL(link).pathname, quote: { id: quote.id, customerMobile: quote.customerMobile } };
}
