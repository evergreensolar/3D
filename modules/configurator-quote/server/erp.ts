// Bridge to PVERP. Inbound: the ERP creates a 3D quote for an inquiry (POST /api/erp/v1/quotes, same API key
// and HMAC signing as the survey API). Outbound: signed webhooks quote.finalized / quote.converted with the
// final snapshot and the BOM (ERP material codes) — retried 1 min → 24 h, delivered by the in-process scheduler.
import { randomUUID } from "node:crypto";
import type { ErpClient, Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { signatureHeaders } from "@/lib/erp/sign";
import { erpFetch } from "@/lib/erp/apilog";
import { nextRetry } from "@/lib/erp/status";
import { newShareToken, nextProjectCode } from "@/lib/projects";
import { buildBom, unmappedChoices, type PriceResult } from "../engine";
import { loadCatalog } from "./catalog";
import { createQuote, logQuoteEvent, QuoteError, shareQuote, type Actor } from "./quotes";
import { assignQuote, takeTurn } from "@/lib/erp/sales";
import { pverpHeaders, resolveUrl } from "@/lib/erp/pverp";

const iso = (d: Date) => d.toISOString();

// ------------------------------------------------------------------ outbound

export type QuoteEvent = "quote.finalized" | "quote.converted" | "quote.cancelled" | "inquiry.created" | "inquiry.reassigned";

export async function queueQuoteWebhook(quoteId: string, event: QuoteEvent) {
  const q = await db.quote3D.findUnique({ where: { id: quoteId } });
  if (!q) return;
  const client = q.erpClientId
    ? await db.erpClient.findUnique({ where: { id: q.erpClientId } })
    : await db.erpClient.findFirst({ where: { active: true, webhookUrl: { not: null } }, orderBy: { createdAt: "asc" } });
  if (!client?.active || !client.webhookUrl) return;
  await db.quote3DDelivery.create({ data: { eventId: randomUUID(), event, erpClientId: client.id, quoteId, payload: {} } });
}

/** inquiry.created / inquiry.reassigned: a lead for PVERP's CRM — who the customer is and which salesperson has it.
 *  For inquiry.created the ERP answers 2xx with {"erpInquiryId": "…"} so later events carry its own id. */
export async function inquiryPayload(quoteId: string, event: string, eventId: string) {
  const q = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true, createdBy: { select: { name: true, email: true, phone: true, erpUserId: true } }, events: { where: { type: { in: ["SELF_CREATED", "ERP_CREATED", "ASSIGNED", "REASSIGNED"] } }, orderBy: { createdAt: "desc" }, take: 1 } } });
  if (!q) throw new Error("Quote not found");
  const last = q.events[0]?.meta as { from?: string } | undefined;
  const prev = event === "inquiry.reassigned" && last?.from ? await db.user.findUnique({ where: { id: last.from }, select: { name: true, email: true, erpUserId: true } }) : null;
  return {
    event, eventId, sentAt: iso(new Date()),
    source: q.erpClientId && q.erpInquiryId ? "ERP" : "WEBSITE",
    // how the lead reached its salesperson: LINK (their own customer link), ROUND_ROBIN, WEBSITE, ERP or STAFF
    leadSource: q.leadSource ?? null,
    erpInquiryId: q.erpInquiryId, erpCustomerId: q.erpCustomerId, portalQuoteId: q.id, quoteCode: q.code, status: q.status, erpStatus: q.erpStatus,
    customer: { name: q.customerName, salutation: q.customerSalutation, mobile: q.customerMobile, email: q.customerEmail, address: q.address, language: q.language },
    requestedKw: q.currentVersion?.kw ?? null, totalInclGst: q.currentVersion?.totalPrice ?? null,
    salesperson: { name: q.createdBy.name, email: q.createdBy.email, phone: q.createdBy.phone, erpUserId: q.createdBy.erpUserId },
    previousSalesperson: prev, assignedAt: q.assignedAt ? iso(q.assignedAt) : null, createdAt: iso(q.createdAt),
    staffUrl: `${env.appUrl}/team/quotes/${q.id}`,
  };
}

/** Webhook body, built at send time from the stored (immutable) current version. */
export async function quotePayload(quoteId: string, event: string, eventId: string) {
  const q = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true, createdBy: { select: { name: true, erpUserId: true } } } });
  if (!q?.currentVersion) throw new Error("Quote has no version");
  const v = q.currentVersion;
  const r = v.result as unknown as PriceResult & { finance?: { subsidy: number; net: number } };
  const snap = v.catalogSnapshot as unknown as {
    options: { slotKey: string; key: string; name: { en: string }; spec?: { erpProductId?: string }; erpMaterials?: { code: string }[] }[]; package?: { key: string; name: { en: string } };
    structureDesign?: { name: { en: string }; files?: { name: string; key: string }[] } | null;
  };
  const optionName = (slot: string, key: string) => snap.options.find((o) => o.slotKey === slot && o.key === key)?.name.en ?? key;
  // BOM from the version's own snapshot so later catalogue edits cannot change a finalized order.
  const bom = buildBom({ settings: (await loadCatalog()).catalog.settings, slots: [], presets: [], packages: snap.package ? [snap.package as never] : [], options: snap.options as never }, r);
  return {
    event, eventId, sentAt: iso(new Date()),
    erpInquiryId: q.erpInquiryId, erpCustomerId: q.erpCustomerId, portalQuoteId: q.id, quoteCode: q.code, status: q.status,
    salesperson: { name: q.createdBy.name, erpUserId: q.createdBy.erpUserId },
    customer: { name: q.customerName, mobile: q.customerMobile, email: q.customerEmail, address: q.address },
    siteInfo: q.siteInfo,
    version: {
      number: v.versionNo, finalizedAt: v.finalizedAt ? iso(v.finalizedAt) : null, packageKey: r.packageKey, packageType: r.packageType,
      dcKwp: r.dcKwp, kwTier: r.kwTier, panelCount: r.panelCount, panelWp: r.panelWp, floors: r.floors, cableM: r.cableM,
      structure: r.structure ? {
        designKey: r.structure.designKey, optionKey: r.structure.optionKey, name: snap.structureDesign?.name.en ?? r.structure.designKey,
        panelsFrom: r.structure.minPanels, panelsUpTo: r.structure.maxPanels, tiers: r.structure.tiers, cost: r.structure.cost,
        files: (snap.structureDesign?.files ?? []).map((f) => ({ name: f.name, url: `${env.appUrl}/api/cq/structure-files?design=${encodeURIComponent(r.structure!.designKey)}&key=${encodeURIComponent(f.key)}` })),
      } : null,
      laExtension: r.la && r.la.metres > 0 ? { pieces: r.la.units, pieceLengthM: r.la.unitM, ratePerPiece: r.la.rate, mandatory: r.la.mandatory, metres: r.la.metres, neededByStructureM: r.la.neededM, enteredByStaff: r.la.override, note: r.la.note, amount: r.la.amount } : null,
      freeGifts: (r.offers ?? []).filter((o) => o.unlocked).map((o) => ({ key: o.key, gift: o.gift.en, erpCode: o.erpCode })),
      // erpProductId: the PVERP inventory item the admin mapped this answer to (null when not mapped yet)
      components: Object.entries(r.choices).map(([slotKey, optionKey]) => {
        const o = snap.options.find((x) => x.slotKey === slotKey && x.key === optionKey);
        return { slotKey, optionKey, name: optionName(slotKey, optionKey), erpProductId: o?.spec?.erpProductId ?? null, amount: r.lines.find((l) => l.slotKey === slotKey)?.amount ?? 0 };
      }),
      price: {
        basePrice: r.basePrice, extraPanels: r.extraPanels.amount, discount: r.discount?.amount ?? 0, discountReason: r.discount?.reason ?? null,
        totalInclGst: r.tax.inclusive, totalExclGst: r.tax.exclusive, gst: r.tax.gst, gstPct: r.tax.gstPct,
        subsidy: r.finance?.subsidy ?? 0, netAfterSubsidy: r.finance?.net ?? r.tax.inclusive,
      },
    },
    bom,
    projectId: q.projectId,
    staffUrl: `${env.appUrl}/team/quotes/${q.id}`,
  };
}

export async function runQuoteDeliveries() {
  const due = await db.quote3DDelivery.findMany({ where: { status: "PENDING", nextRetryAt: { lte: new Date() } }, include: { erpClient: true }, orderBy: { createdAt: "asc" }, take: 20 });
  for (const d of due) {
    const claimed = await db.quote3DDelivery.updateMany({ where: { id: d.id, status: "PENDING", attempts: d.attempts }, data: { attempts: { increment: 1 }, nextRetryAt: new Date(Date.now() + 10 * 60_000) } });
    if (!claimed.count) continue;
    const attempts = d.attempts + 1;
    let code: number | null = null, text = "";
    try {
      const hook = resolveUrl(d.erpClient, d.erpClient.webhookUrl);
      if (!hook) throw new Error("No webhook URL set for this ERP");
      const body = JSON.stringify(d.event.startsWith("inquiry.") ? await inquiryPayload(d.quoteId, d.event, d.eventId) : await quotePayload(d.quoteId, d.event, d.eventId));
      const res = await erpFetch(d.erpClient, hook, {
        method: "POST", body, timeoutMs: 10_000,
        headers: { "content-type": "application/json", "user-agent": "EvergreenDesignPortal/1 (quote webhook)", ...pverpHeaders(d.erpClient, hook, body) },
      }, { what: `Webhook ${d.event}`, maxBytes: 1_000_000 });
      code = res.status;
      text = res.text.slice(0, 1000);
    } catch (e) {
      text = e instanceof Error ? e.message : String(e);
    }
    const ok = code !== null && code >= 200 && code < 300;
    // The ERP's own inquiry id for a website lead, so its later updates (status, owner) find this quote.
    if (ok && d.event === "inquiry.created") {
      try {
        const id = (JSON.parse(text) as { erpInquiryId?: unknown }).erpInquiryId;
        if (typeof id === "string" && /^[\w.\-/:]{1,64}$/.test(id)) await db.quote3D.updateMany({ where: { id: d.quoteId, erpInquiryId: null }, data: { erpInquiryId: id, erpClientId: d.erpClientId } });
      } catch { /* the ERP may answer without a body */ }
    }
    const retry = ok ? null : nextRetry(attempts);
    await db.quote3DDelivery.update({
      where: { id: d.id },
      data: ok ? { status: "DELIVERED", deliveredAt: new Date(), lastStatus: code, lastResponse: text, nextRetryAt: null }
        : { status: retry ? "PENDING" : "FAILED", lastStatus: code, lastResponse: text, nextRetryAt: retry },
    });
  }
}

// ------------------------------------------------------------------ inbound (ERP → portal)

export const erpQuoteSchema = z.object({
  erpInquiryId: z.string().trim().min(1).max(64),
  erpCustomerId: z.string().trim().max(64).optional(),
  customer: z.object({
    salutation: z.enum(["MR", "MRS", "MS", "DR", "NONE"]).default("NONE"),
    name: z.string().trim().min(2).max(120),
    mobile: z.string().trim().min(10).max(20),
    email: z.string().trim().email().nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
  }),
  salesperson: z.object({ erpUserId: z.string().max(64).optional(), email: z.string().email().optional() }).optional(),
  requestedKw: z.coerce.number().min(0.5).max(1000).optional(),
  packageKey: z.string().max(64).optional(),
  language: z.enum(["bn", "en"]).optional(),
  /** PM Surya Ghar subsidy quote or not (default: the scheme, when subsidy is on in Settings). */
  subsidyScheme: z.enum(["PM_SURYA_GHAR", "NONE"]).optional(),
  /** Create the customer link and send it (WhatsApp/SMS) right away. */
  share: z.object({ send: z.array(z.enum(["WHATSAPP", "SMS", "EMAIL"])).default([]) }).optional(),
  /** Always create a new quote even if one is open for this inquiry. */
  forceNew: z.boolean().optional(),
});

export async function createFromErp(client: ErpClient, body: z.infer<typeof erpQuoteSchema>) {
  const existing = !body.forceNew && await db.quote3D.findFirst({
    where: { erpClientId: client.id, erpInquiryId: body.erpInquiryId, status: { notIn: ["CANCELLED", "EXPIRED"] } }, orderBy: { createdAt: "desc" },
  });
  if (existing) return { status: 200 as const, quote: existing, share: null };
  const sp = body.salesperson;
  const user = (sp?.erpUserId && await db.user.findFirst({ where: { erpUserId: sp.erpUserId, active: true, role: { in: ["SALES", "ADMIN", "DESIGN_HEAD"] } } }))
    || (sp?.email && await db.user.findFirst({ where: { email: sp.email, active: true, role: { in: ["SALES", "ADMIN", "DESIGN_HEAD"] } } }))
    || null;
  // No salesperson named (or not active here): the next one in the round robin, else the first admin.
  const turn = user ? null : await takeTurn();
  const owner = user || (turn && await db.user.findUnique({ where: { id: turn.id } })) || await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!owner) throw new QuoteError(409, "No active portal user to own the quote");
  const actor = { type: "SALES" as const, user: owner };
  const quote = await createQuote({
    customerSalutation: body.customer.salutation, customerName: body.customer.name, customerMobile: body.customer.mobile,
    customerEmail: body.customer.email ?? undefined, address: body.customer.address ?? undefined, erpInquiryId: body.erpInquiryId,
    erpCustomerId: body.erpCustomerId, erpClientId: client.id, language: body.language, requestedKw: body.requestedKw, packageKey: body.packageKey,
    subsidyScheme: body.subsidyScheme, leadSource: turn ? "ROUND_ROBIN" : "ERP",
  }, actor);
  await logQuoteEvent(quote.id, "ERP_CREATED", "erp", { client: client.name });
  if (turn) await assignQuote(quote.id, owner.id, "ROUND_ROBIN");
  const share = body.share ? await shareQuote(quote.id, actor, { send: body.share.send }) : null;
  return { status: 201 as const, quote, share };
}

// ------------------------------------------------------------------ convert to project / order

export const convertSchema = z.object({
  address: z.string().trim().min(5).max(500),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
});

/** Creates the portal design project for the survey/design team and tells PVERP (BOM in the webhook). */
export async function convertQuote(quoteId: string, actor: Actor & { type: "SALES" }, site: z.infer<typeof convertSchema>) {
  const q = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true } });
  if (!q?.currentVersion) throw new QuoteError(404, "Quote not found");
  if (q.status !== "FINALIZED") throw new QuoteError(409, "Only a finalized quotation can be converted");
  const r = q.currentVersion.result as unknown as PriceResult;
  const project = await db.project.create({
    data: {
      code: await nextProjectCode(), customerName: q.customerName, customerSalutation: q.customerSalutation, customerMobile: q.customerMobile,
      customerEmail: q.customerEmail, address: site.address, latitude: site.latitude, longitude: site.longitude, shareToken: newShareToken(),
      panelWattage: r.panelWp, panelCount: r.panelCount, systemSizeKw: r.dcKwp, createdById: actor.user.id,
      structureType: r.choices.structure ?? null,
    },
  });
  const moved = await db.quote3D.updateMany({ where: { id: quoteId, status: "FINALIZED" }, data: { status: "CONVERTED_TO_PROJECT", projectId: project.id, address: site.address, latitude: site.latitude, longitude: site.longitude } });
  if (!moved.count) { await db.project.delete({ where: { id: project.id } }); throw new QuoteError(409, "Already converted"); }
  await db.projectEvent.create({ data: { projectId: project.id, type: "quote.converted", actor: `user:${actor.user.id}`, data: { quoteCode: q.code } as Prisma.InputJsonValue } });
  const cat = (await loadCatalog()).catalog;
  await logQuoteEvent(quoteId, "CONVERTED", actor, { projectId: project.id, projectCode: project.code, unmapped: unmappedChoices(cat, r) });
  await queueQuoteWebhook(quoteId, "quote.converted");
  return project;
}
