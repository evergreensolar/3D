// 3D quotations (team): price · save · finalize (sales approve a quote the customer sent) · discount-approve/-reject (admin) · share · revoke · access-code · cancel · convert · site-info · pdf.
import { z } from "zod";
import { db } from "@/lib/db";
import { clientMeta } from "@/lib/request";
import { canAccessQuote } from "@/modules/configurator-quote/server/view";
import { approveDiscount, forQuote, versionForPrint, rejectDiscount, cancelQuote, finalizeQuote, priceOnServer, quoteLink, revokeLink, saveSiteInfo, saveVersion, shareQuote, checkDiscount, logQuoteEvent, QuoteError } from "@/modules/configurator-quote/server/quotes";
import { convertQuote, convertSchema } from "@/modules/configurator-quote/server/erp";
import { newAccessCode } from "@/modules/configurator-quote/server/customer-auth";
import { discountSchema, siteInfoSchema } from "@/modules/configurator-quote/server/schema";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { cachedQuotePdf } from "@/modules/configurator-quote/server/pdf";
import { decryptKey } from "@/lib/ai/settings";
import { fail, handleError, json, readJson, requireModuleUser } from "@/modules/configurator-quote/server/http";
import { setTopUp, topUpSchema } from "@/modules/configurator-quote/server/cp";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string; action: string }> };

const pricedBody = z.object({ selection: z.unknown(), discount: discountSchema.nullable().optional(), note: z.string().max(500).optional() });

export async function POST(req: Request, ctx: Ctx) {
  const { id, action } = await ctx.params;
  const user = await requireModuleUser(req);
  if (user instanceof Response) return user;
  if (!(await canAccessQuote(user, id))) return fail(404, "Quote not found");
  const actor = { type: "SALES" as const, user };
  const meta = clientMeta(req);
  try {
    const body = await readJson(req);
    switch (action) {
      case "price": {
        const b = pricedBody.parse(body);
        const quote = await db.quote3D.findUnique({ where: { id }, select: { cpTopUp: true, currentVersion: { select: { discount: true } } } });
        const full = forQuote(await loadCatalog(), quote ?? {});
        const p = priceOnServer(full, b.selection, b.discount ?? null);
        if (b.discount) checkDiscount(full.settings, user.role, p, b.discount.amount, quote?.currentVersion?.discount ?? 0);
        return json(p);
      }
      case "save": {
        const b = pricedBody.parse(body);
        // no discount in the request: the one in the price stays (null takes it off)
        const r = await saveVersion(id, b.selection, actor, { discount: b.discount, checkKept: true, note: b.note, req: meta });
        return json({ ok: true, versionNo: r.version.versionNo, unchanged: r.unchanged, priced: r.priced });
      }
      case "finalize": {
        const r = await finalizeQuote(id, actor, meta);
        return json({ ok: true, versionNo: r.version.versionNo });
      }
      case "topup": {
        const b = topUpSchema.parse(body);
        const r = await setTopUp(id, b.amount, actor, meta, b.selection);
        return json({ ok: true, ...r });
      }
      case "discount-approve": {
        const r = await approveDiscount(id, actor, meta);
        return json({ ok: true, versionNo: r.version.versionNo });
      }
      case "discount-reject": {
        const b = z.object({ reason: z.string().trim().max(300).default("") }).parse(body);
        await rejectDiscount(id, actor, b.reason);
        return json({ ok: true });
      }
      case "share": {
        const b = z.object({ regenerate: z.boolean().optional(), send: z.array(z.enum(["WHATSAPP", "SMS", "EMAIL"])).optional() }).parse(body);
        return json({ ok: true, ...(await shareQuote(id, actor, b)) });
      }
      case "revoke": await revokeLink(id, actor); return json({ ok: true });
      case "access-code": {
        const full = await loadCatalog();
        if (!full.settings.accessCodeEnabled) return fail(400, "Access codes are switched off in the settings");
        const code = await newAccessCode(id);
        await logQuoteEvent(id, "ACCESS_CODE_CREATED", actor);
        return json({ ok: true, code });
      }
      case "cancel": {
        const b = z.object({ reason: z.string().trim().min(3).max(300) }).parse(body);
        await cancelQuote(id, actor, b.reason);
        return json({ ok: true });
      }
      case "convert": {
        const p = await convertQuote(id, actor, convertSchema.parse(body));
        return json({ ok: true, projectId: p.id, projectCode: p.code });
      }
      case "site-info": await saveSiteInfo(id, siteInfoSchema.parse(body), actor); return json({ ok: true });
      default: return fail(404, "Unknown action");
    }
  } catch (e) { return handleError(e); }
}

/** GET pdf → the quotation PDF of the current version (or ?v=<versionNo>). */
export async function GET(req: Request, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (action !== "pdf") return fail(404, "Unknown action");
  const user = await requireModuleUser();
  if (user instanceof Response) return user;
  if (!(await canAccessQuote(user, id))) return fail(404, "Quote not found");
  try {
    const q = await db.quote3D.findUnique({ where: { id }, include: { currentVersion: true } });
    const vNo = Number(new URL(req.url).searchParams.get("v") ?? 0);
    const v = vNo ? await db.quote3DVersion.findUnique({ where: { quoteId_versionNo: { quoteId: id, versionNo: vNo } } }) : q?.currentVersion;
    if (!q || !v) throw new QuoteError(404, "Quote not found");
    const full = await loadCatalog();
    const token = q.shareTokenEnc && q.shareExpiresAt && q.shareExpiresAt > new Date() ? (() => { try { return decryptKey(q.shareTokenEnc!); } catch { return null; } })() : null;
    const pdf = await cachedQuotePdf({ quote: q, version: versionForPrint(full, q, v), settings: full.settings, link: token ? quoteLink(token) : null, brands: full.brands });
    await logQuoteEvent(id, "PDF_GENERATED", { type: "SALES", user }, { versionNo: v.versionNo });
    return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${q.code}-v${v.versionNo}.pdf"`, "cache-control": "no-store" } });
  } catch (e) { return handleError(e); }
}
