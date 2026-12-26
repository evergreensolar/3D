// Quote lifecycle: create → (share) → customer/sales edits as versions → finalize (immutable) → convert.
// Every price stored here is computed on the server by the engine from the selection alone.
import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { Prisma, type Quote3D, type Quote3DStatus, type Quote3DVersion, type Role, type User } from "@prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { encryptKey, decryptKey } from "@/lib/ai/settings";
import { dispatch } from "@/lib/notify";
import { normaliseMobile } from "@/lib/validation";
import { formatIST } from "@/lib/time";
import { price, financeFor, findOption, recommend, applyPreset, withTopUp, type PriceResult, type Selection, type Catalog, type FinanceView } from "../engine";
import { loadCatalog, type FullCatalog } from "./catalog";
import { canEditPrices, discountLimit, type CqSettings } from "./settings";
import { selectionSchema } from "./schema";
import { quoteMessages } from "./messages";

export type Actor = { type: "SALES"; user: Pick<User, "id" | "role" | "name"> } | { type: "CUSTOMER" } | { type: "SYSTEM" | "ERP"; label?: string };
const actorLabel = (a: Actor) => (a.type === "SALES" ? `user:${a.user.id}` : a.type === "CUSTOMER" ? "customer" : a.type === "ERP" ? "erp" : "system");

export const LOCKED: Quote3DStatus[] = ["FINALIZED", "CONVERTED_TO_PROJECT", "CANCELLED"];

// ------------------------------------------------------------------ pricing on the server

export interface Priced { result: PriceResult; finance: FinanceView; selection: Selection }

/** The authoritative price: validates the selection (dropping anything price-like) and runs the engine. */
export function priceOnServer(full: Pick<FullCatalog, "catalog">, raw: unknown, discount?: { amount: number; reason: string } | null): Priced {
  const selection = selectionSchema.parse(raw) as Selection;
  const result = price(full.catalog, selection, { discount });
  const panel = findOption(full.catalog, "panels", result.panelOptionKey) ?? full.catalog.options.find((o) => o.key === result.panelOptionKey);
  const tariff = typeof selection.answers?.tariff === "number" ? selection.answers.tariff : null;
  const finance = financeFor(result, full.catalog.settings, { panelIsDcr: !!panel?.spec?.dcr, tariff, scheme: selection.subsidyScheme });
  return { result, finance, selection };
}

/** The catalogue a quote is priced with: a channel partner's top-up folded into the package price (never a line). */
export function forQuote(full: FullCatalog, q: { cpTopUp?: number | null }): FullCatalog {
  return q.cpTopUp ? { ...full, catalog: withTopUp(full.catalog, q.cpTopUp) } : full;
}

/** The version as the page shows it, for the PDF and messages: an open quote's current version at today's prices (the
 *  page and the approval use them too); approved, cancelled, expired and older versions as stored. Stores nothing. */
export function versionForPrint(all: FullCatalog, q: Pick<Quote3D, "status" | "currentVersionId" | "cpTopUp">, v: Quote3DVersion): Quote3DVersion {
  if (LOCKED.includes(q.status) || q.status === "EXPIRED" || v.finalizedAt || v.id !== q.currentVersionId) return v;
  const cat = forQuote(all, q);
  const p = priceOnServer(cat, v.selection, v.discount > 0 ? { amount: v.discount, reason: v.discountReason ?? "" } : null);
  return {
    ...v, result: { ...p.result, finance: p.finance } as unknown as Prisma.JsonValue, catalogSnapshot: catalogSnapshot(cat.catalog, p.result) as unknown as Prisma.JsonValue,
    kw: p.result.dcKwp, panelCount: p.result.panelCount, floors: p.result.floors, totalPrice: p.result.tax.inclusive,
  };
}

/** Fields only staff may set (LA extension, PM Surya Ghar or not). A customer's selection keeps the values from the
 *  last saved version. */
export function keepStaffFields(raw: unknown, prev: unknown): unknown {
  const p = (prev ?? {}) as { laExtensionM?: number | null; laNote?: string | null; subsidyScheme?: "PM_SURYA_GHAR" | "NONE" | null };
  return { ...(raw && typeof raw === "object" ? raw : {}), laExtensionM: p.laExtensionM ?? null, laNote: p.laNote ?? null, subsidyScheme: p.subsidyScheme ?? null };
}

/** Names, terms and texts of everything a version used, so later catalogue edits never change it. */
export function catalogSnapshot(cat: Catalog, r: PriceResult) {
  const pkg = cat.packages.find((p) => p.key === r.packageKey);
  const used = new Set(Object.entries(r.choices).map(([s, k]) => `${s}:${k}`));
  for (const l of r.lines) if (l.baselineOptionKey) used.add(`${l.slotKey}:${l.baselineOptionKey}`);
  return {
    package: pkg,
    slots: cat.slots.map((s) => ({ key: s.key, kind: s.kind, name: s.name, modelKey: s.modelKey, sort: s.sort, badges: s.badges })),
    options: cat.options.filter((o) => used.has(`${o.slotKey}:${o.key}`)),
    // The structure design this version was priced with (and its .BEN / drawing files), kept for the order.
    structureDesign: r.structure ? (cat.structureDesigns ?? []).find((d) => d.key === r.structure!.designKey) ?? null : null,
    settings: { gstPct: cat.settings.gstPct, pricesIncludeGst: cat.settings.pricesIncludeGst, taxDisplay: cat.settings.taxDisplay },
  };
}

// ------------------------------------------------------------------ codes, tokens, events

export async function nextQuoteCode(year = new Date().getFullYear()) {
  const prefix = `EQ-${year}-`;
  // the longest number first: as text "9999" would sort after "10000"
  const last = await db.$queryRaw<{ code: string }[]>`SELECT code FROM Quote3D WHERE code LIKE ${`${prefix}%`} ORDER BY CHAR_LENGTH(code) DESC, code DESC LIMIT 1`;
  return prefix + String((last[0] ? parseInt(last[0].code.slice(prefix.length), 10) : 0) + 1).padStart(4, "0");
}

/** Runs again when another request took the same number (or the same row) at that very moment. */
async function retryOnClash<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (e) {
      const code = (e as { code?: string }).code;
      if ((code !== "P2002" && code !== "P2034") || attempt >= 9) throw e;
      await new Promise((r) => setTimeout(r, 10 + Math.random() * 40 * (attempt + 1)));
    }
  }
}

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const quoteLink = (token: string) => `${env.appUrl}/q/${token}`;

export async function logQuoteEvent(quoteId: string, type: string, actor: Actor | string, meta?: Record<string, unknown>, req?: { ip?: string; userAgent?: string }) {
  await db.quote3DEvent.create({
    data: {
      quoteId, type, actor: typeof actor === "string" ? actor : actorLabel(actor), meta: (meta ?? undefined) as Prisma.InputJsonValue | undefined,
      ip: req?.ip, userAgent: req?.userAgent?.slice(0, 400),
    },
  });
}

/** Expiry is evaluated lazily (no cron): an open quote past its validity becomes EXPIRED when next read. */
export async function refreshExpiry<T extends Quote3D>(q: T): Promise<T> {
  if (q.validUntil && q.validUntil < new Date() && ["DRAFT", "SHARED", "CUSTOMER_EDITED"].includes(q.status)) {
    await db.quote3D.update({ where: { id: q.id }, data: { status: "EXPIRED" } });
    await logQuoteEvent(q.id, "EXPIRED", "system");
    return { ...q, status: "EXPIRED" };
  }
  return q;
}

const validUntilFrom = (s: CqSettings) => new Date(Date.now() + s.validityDays * 86400_000);

// ------------------------------------------------------------------ create

export interface CreateInput {
  customerSalutation?: "MR" | "MRS" | "MS" | "DR" | "NONE";
  customerName: string;
  customerMobile: string;
  customerEmail?: string;
  address?: string;
  erpInquiryId?: string;
  erpCustomerId?: string;
  erpClientId?: string;
  language?: "bn" | "en";
  requestedKw?: number;
  packageKey?: string;
  answers?: Record<string, string | number | boolean | null>;
  subsidyScheme?: "PM_SURYA_GHAR" | "NONE";
  /** How the lead came: LINK (salesperson's own link), ROUND_ROBIN / WEBSITE (website), ERP, STAFF. */
  leadSource?: "LINK" | "ROUND_ROBIN" | "WEBSITE" | "ERP" | "STAFF";
}

export async function createQuote(input: CreateInput, actor: Actor & { type: "SALES" }) {
  const mobile = normaliseMobile(input.customerMobile);
  if (!mobile) throw new QuoteError(400, "Enter a valid 10-digit mobile number");
  const full = await loadCatalog();
  let selection: Selection = { requestedKw: input.requestedKw && input.requestedKw > 0 ? input.requestedKw : 3, choices: {}, inverterMode: "AUTO" };
  if (input.answers && Object.keys(input.answers).length) selection = recommend(full.catalog, input.answers, full.recommendRules).selection;
  if (input.packageKey) selection.packageKey = input.packageKey;
  if (input.subsidyScheme) selection.subsidyScheme = input.subsidyScheme;
  const priced = priceOnServer(full, selection);
  const quote = await retryOnClash(async () => {
    const code = await nextQuoteCode();
    return db.$transaction(async (tx) => {
      const q = await tx.quote3D.create({
        data: {
          code, customerSalutation: input.customerSalutation ?? "NONE", customerName: input.customerName.trim(), customerMobile: mobile,
          customerEmail: input.customerEmail || null, address: input.address || null, erpInquiryId: input.erpInquiryId || null,
          erpCustomerId: input.erpCustomerId || null, erpClientId: input.erpClientId || null, language: input.language ?? full.settings.defaultLanguage,
          answers: (input.answers ?? undefined) as Prisma.InputJsonValue | undefined, validUntil: validUntilFrom(full.settings), createdById: actor.user.id,
          leadSource: input.leadSource ?? (input.erpClientId ? "ERP" : "STAFF"),
        },
      });
      const v = await tx.quote3DVersion.create({ data: versionData(q.id, 1, priced, full.catalog, actor, "Created") });
      return tx.quote3D.update({ where: { id: q.id }, data: { currentVersionId: v.id } });
    });
  });
  await logQuoteEvent(quote.id, "CREATED", actor, { erpInquiryId: input.erpInquiryId ?? null, total: priced.result.tax.inclusive, subsidyScheme: priced.finance.scheme });
  return quote;
}

function versionData(quoteId: string, versionNo: number, p: Priced, cat: Catalog, actor: Actor, note?: string | null, finalized = false): Prisma.Quote3DVersionUncheckedCreateInput {
  return {
    quoteId, versionNo, selection: p.selection as unknown as Prisma.InputJsonValue,
    result: { ...p.result, finance: p.finance } as unknown as Prisma.InputJsonValue,
    catalogSnapshot: catalogSnapshot(cat, p.result) as unknown as Prisma.InputJsonValue,
    kw: p.result.dcKwp, panelCount: p.result.panelCount, floors: p.result.floors, totalPrice: p.result.tax.inclusive,
    discount: p.result.discount?.amount ?? 0, discountReason: p.result.discount?.reason ?? null,
    createdByType: actor.type === "SALES" ? "SALES" : actor.type === "CUSTOMER" ? "CUSTOMER" : "SYSTEM",
    createdById: actor.type === "SALES" ? actor.user.id : null, note: note ?? null, finalizedAt: finalized ? new Date() : null,
  };
}

export class QuoteError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

// ------------------------------------------------------------------ versions (save)

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));

/** Holds the quote's row until the transaction ends: whoever changes the same quote waits, then reads the result. */
const lockQuote = (tx: Prisma.TransactionClient, quoteId: string) => tx.$queryRaw`SELECT id FROM Quote3D WHERE id = ${quoteId} FOR UPDATE`;

/** For saveVersion: "the selection the quote has now", whatever was saved a moment ago. */
export const CURRENT_SELECTION = Symbol("current selection");

/**
 * Saves a new version from a selection. The server prices it; a discount is only accepted from staff and
 * within their role's limit. Saving the same configuration again does not create a new version.
 * Without `discount` the approved one stays; `checkKept` holds that one to the role limits too.
 */
export async function saveVersion(quoteId: string, rawSelection: unknown, actor: Actor, o: { discount?: { amount: number; reason: string } | null; checkKept?: boolean; note?: string | null; req?: { ip?: string; userAgent?: string } } = {}) {
  const found = await db.quote3D.findUnique({ where: { id: quoteId } });
  if (!found) throw new QuoteError(404, "Quote not found");
  await refreshExpiry(found);
  const all = await loadCatalog();

  const done = await retryOnClash(() => db.$transaction(async (tx) => {
    await lockQuote(tx, quoteId);
    const quote = await tx.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true } });
    if (!quote) throw new QuoteError(404, "Quote not found");
    if (LOCKED.includes(quote.status)) throw new QuoteError(409, "This quotation is locked", "LOCKED");
    if (quote.status === "EXPIRED" && actor.type === "CUSTOMER") throw new QuoteError(409, "Prices have expired. Please re-confirm with our sales team.", "EXPIRED");
    const full = forQuote(all, quote);

    // Discount: staff only, within the role limit (% of the undiscounted total), and only in the price once an
    // admin (a price-editor role) has approved it. A salesperson's new discount is stored as a request and the
    // price keeps the last approved discount; removing or lowering it needs no approval. Customers can never
    // give or change a discount: they keep the approved one.
    const prev = quote.currentVersion;
    const approved = prev && prev.discount > 0 ? { amount: prev.discount, reason: prev.discountReason ?? "" } : null;
    let discount = approved;
    let request: DiscountRequest | null | undefined; // undefined: leave the stored request as it is
    if (actor.type === "SALES" && o.discount !== undefined) {
      const asked = o.discount && o.discount.amount > 0 ? { amount: Math.round(o.discount.amount), reason: o.discount.reason.trim() } : null;
      const priceEditor = canApproveDiscounts(full.settings, actor.user.role);
      // the approval adds who approved it to the reason, so for a salesperson the same amount is the same discount
      const same = (asked?.amount ?? 0) === (approved?.amount ?? 0) && (!asked || !priceEditor || asked.reason === approved?.reason);
      if (same) {
        // unchanged: keep the approved discount and any request waiting for approval
      } else if (priceEditor) {
        discount = asked; request = null;
      } else if (!asked || (approved && asked.amount < approved.amount)) {
        discount = asked; // removing or lowering needs no approval
      } else {
        request = { amount: asked.amount, reason: asked.reason, byId: actor.user.id, byName: actor.user.name, at: new Date().toISOString() };
      }
    }
    const wanted = rawSelection === CURRENT_SELECTION ? prev?.selection : rawSelection;
    const priced = priceOnServer(full, actor.type === "SALES" ? wanted : keepStaffFields(wanted, prev?.selection), discount);
    const toCheck = o.discount === undefined && o.checkKept ? approved : o.discount;
    if (actor.type === "SALES" && toCheck && toCheck.amount > 0) {
      // the role limit applies to what was asked, approved or not
      checkDiscount(full.settings, actor.user.role, priced, toCheck.amount, approved?.amount ?? 0);
    }
    if (request !== undefined) {
      await tx.quote3D.update({ where: { id: quoteId }, data: { discountRequest: request === null ? Prisma.DbNull : (request as unknown as Prisma.InputJsonValue) } });
    }
    if (prev && stable(prev.selection) === stable(priced.selection) && prev.discount === (priced.result.discount?.amount ?? 0) && prev.totalPrice === priced.result.tax.inclusive) {
      return { quote, version: prev, priced, request, unchanged: true as const };
    }
    // A customer change after sending it to sales takes it back to "edited" (they send it again).
    const status: Quote3DStatus = actor.type === "CUSTOMER" ? "CUSTOMER_EDITED" : quote.status === "EXPIRED" ? "DRAFT" : quote.status;
    const nextNo = ((await tx.quote3DVersion.aggregate({ where: { quoteId }, _max: { versionNo: true } }))._max.versionNo ?? 0) + 1;
    const version = await tx.quote3DVersion.create({ data: versionData(quoteId, nextNo, priced, full.catalog, actor, o.note) });
    await tx.quote3D.update({
      where: { id: quoteId },
      data: { currentVersionId: version.id, status, ...(actor.type === "CUSTOMER" ? { submittedAt: null } : {}), ...(quote.status === "EXPIRED" && actor.type === "SALES" ? { validUntil: validUntilFrom(full.settings) } : {}) },
    });
    return { quote: { ...quote, status }, version, priced, request, unchanged: false as const };
  }, { maxWait: 10_000, timeout: 15_000 }));

  const { request, ...saved } = done;
  if (request) {
    await logQuoteEvent(quoteId, "DISCOUNT_REQUESTED", actor, { amount: request.amount, reason: request.reason }, o.req);
    await notifyApprovers(saved.quote, request).catch(() => {});
  }
  if (!saved.unchanged) {
    const r = saved.priced.result;
    await logQuoteEvent(quoteId, "SAVED", actor, { versionNo: saved.version.versionNo, total: r.tax.inclusive, discount: r.discount?.amount ?? 0, reason: r.discount?.reason }, o.req);
  }
  return saved;
}

/** The role's limit on a discount. One an admin already approved (or less) may stay when a salesperson saves other
 *  changes: up to what the approving roles may give, so it cannot grow past that on a smaller system. */
export function checkDiscount(s: CqSettings, role: Role, p: Priced, amount: number, approved = 0) {
  const gross = p.result.total + (p.result.discount?.amount ?? 0); // total before the discount
  const pct = gross > 0 ? (amount / gross) * 100 : 100;
  const limit = Math.max(discountLimit(s, role), ...(amount <= approved ? s.priceEditorRoles.map((r) => discountLimit(s, r)) : []));
  if (pct > limit + 1e-9) throw new QuoteError(403, `Your role may give at most ${limit}% discount (asked ${pct.toFixed(1)}%).`, "DISCOUNT_LIMIT");
}

// ------------------------------------------------------------------ finalize

/** Recomputes the price on the server from the current selection and locks it as an immutable final version. */
export async function finalizeQuote(quoteId: string, actor: Actor, req?: { ip?: string; userAgent?: string }) {
  // Approval is the salesperson's, and only for a quotation the customer has checked and sent to sales
  // (SUBMITTED). A customer only sends it; staff never approve one the customer has not sent.
  if (actor.type !== "SALES") throw new QuoteError(403, "The customer sends the quotation to sales; our sales team approves it.", "SALES_ONLY");
  let quote = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true, createdBy: true } });
  if (!quote || !quote.currentVersion) throw new QuoteError(404, "Quote not found");
  quote = await refreshExpiry(quote);
  if (LOCKED.includes(quote.status)) throw new QuoteError(409, "This quotation is already finalized", "LOCKED");
  if (quote.status === "EXPIRED") throw new QuoteError(409, "Prices have expired. Please re-confirm with our sales team.", "EXPIRED");
  if (quote.status !== "SUBMITTED") throw new QuoteError(409, "The customer has not sent this quotation to sales yet. Send them the link; they check it and send it.", "NOT_SUBMITTED");
  if (quote.discountRequest) throw new QuoteError(409, "A discount is waiting for admin approval. Approve or reject it first.", "DISCOUNT_PENDING");
  const full = forQuote(await loadCatalog(), quote);
  const cur = quote.currentVersion!;
  const priced = priceOnServer(full, cur.selection, cur.discount > 0 ? { amount: cur.discount, reason: cur.discountReason ?? "" } : null);
  if (!priced.result.valid) throw new QuoteError(422, "Please fix the highlighted problems before confirming.", "INVALID");
  const nextNo = cur.versionNo + 1;
  const finalized = await db.$transaction(async (tx) => {
    await lockQuote(tx, quoteId);
    const now = await tx.quote3D.findUniqueOrThrow({ where: { id: quoteId }, select: { status: true, currentVersionId: true, discountRequest: true, cpTopUp: true } });
    if (now.discountRequest) throw new QuoteError(409, "A discount is waiting for admin approval. Approve or reject it first.", "DISCOUNT_PENDING");
    // changed since it was read above: whoever approves must see it first
    if (now.status === "SUBMITTED" && (now.currentVersionId !== cur.id || now.cpTopUp !== quote!.cpTopUp)) throw new QuoteError(409, "This quotation was changed a moment ago. Please check it again, then approve.", "CHANGED");
    // Guard against a double submit: only one finalize can move the status.
    const moved = await tx.quote3D.updateMany({ where: { id: quoteId, status: "SUBMITTED" }, data: { status: "FINALIZED", finalizedAt: new Date(), finalizedBy: actorLabel(actor) } });
    if (moved.count !== 1) throw new QuoteError(409, "This quotation is already finalized", "LOCKED");
    const v = await tx.quote3DVersion.create({ data: versionData(quoteId, nextNo, priced, full.catalog, actor, "Approved by sales", true) });
    await tx.quote3D.update({ where: { id: quoteId }, data: { currentVersionId: v.id } });
    return v;
  });
  await logQuoteEvent(quoteId, "FINALIZED", actor, { versionNo: nextNo, total: priced.result.tax.inclusive, priceChanged: priced.result.tax.inclusive !== cur.totalPrice }, req);

  // Notify: customer (WhatsApp) that sales approved it, ERP (webhook).
  const lang = quote.language === "en" ? "en" : "bn";
  await dispatch({ template: "quote_finalized", rendered: quoteMessages.finalizedForCustomer(quote, { code: quote.code, total: priced.result.tax.inclusive, lang }), channels: ["WHATSAPP"], to: { mobile: quote.customerMobile } }).catch(() => {});
  const { queueQuoteWebhook } = await import("./erp");
  await queueQuoteWebhook(quoteId, "quote.finalized").catch((e) => console.error("[cq] webhook", e));
  return { version: finalized, priced };
}

// ------------------------------------------------------------------ customer sends it to sales

export type DiscountRequest = { amount: number; reason: string; byId: string; byName: string; at: string };
export const canApproveDiscounts = (s: CqSettings, role: Role) => canEditPrices(s, role);

/** The customer has checked the quotation and sends it to sales (a pre-approval quotation until sales approve). */
export async function submitQuote(quoteId: string, req?: { ip?: string; userAgent?: string }) {
  let quote = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true, createdBy: true } });
  if (!quote || !quote.currentVersion) throw new QuoteError(404, "Quote not found");
  quote = await refreshExpiry(quote);
  if (LOCKED.includes(quote.status)) throw new QuoteError(409, "This quotation is already approved", "LOCKED");
  if (quote.status === "EXPIRED") throw new QuoteError(409, "Prices have expired. Please re-confirm with our sales team.", "EXPIRED");
  const full = forQuote(await loadCatalog(), quote);
  const cur = quote.currentVersion!;
  const priced = priceOnServer(full, cur.selection, cur.discount > 0 ? { amount: cur.discount, reason: cur.discountReason ?? "" } : null);
  if (!priced.result.valid) throw new QuoteError(422, "Please fix the highlighted problems before sending.", "INVALID");
  const moved = await db.quote3D.updateMany({ where: { id: quoteId, status: { notIn: [...LOCKED, "EXPIRED"] } }, data: { status: "SUBMITTED", submittedAt: new Date() } });
  if (moved.count !== 1) throw new QuoteError(409, "This quotation is locked", "LOCKED");
  await logQuoteEvent(quoteId, "SUBMITTED", "customer", { versionNo: cur.versionNo, total: priced.result.tax.inclusive }, req);
  if (quote.createdBy.email && !quote.createdBy.email.endsWith(".invalid")) {
    await dispatch({
      template: "quote_submitted_sales", channels: ["EMAIL"], to: { email: quote.createdBy.email },
      rendered: quoteMessages.submittedForSales({ name: quote.createdBy.name, customer: quote.customerName, code: quote.code, total: priced.result.tax.inclusive, link: `${env.appUrl}/team/quotes/${quote.id}` }),
    }).catch(() => {});
  }
  return { versionNo: cur.versionNo };
}

/** Admin approves the pending staff discount: it goes into the price as a new version. */
export async function approveDiscount(quoteId: string, actor: Actor & { type: "SALES" }, req?: { ip?: string; userAgent?: string }) {
  const full = await loadCatalog();
  if (!canApproveDiscounts(full.settings, actor.user.role)) throw new QuoteError(403, "Only an admin can approve a discount.", "FORBIDDEN");
  const q = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true } });
  if (!q?.currentVersion) throw new QuoteError(404, "Quote not found");
  const r = q.discountRequest as DiscountRequest | null;
  if (!r) throw new QuoteError(409, "There is no discount waiting for approval.");
  const saved = await saveVersion(quoteId, CURRENT_SELECTION, actor, { discount: { amount: r.amount, reason: `${r.reason} (asked by ${r.byName}, approved by ${actor.user.name})`.slice(0, 300) }, note: "Discount approved", req });
  await logQuoteEvent(quoteId, "DISCOUNT_APPROVED", actor, { amount: r.amount, askedBy: r.byName }, req);
  return saved;
}

export async function rejectDiscount(quoteId: string, actor: Actor & { type: "SALES" }, reason: string) {
  const full = await loadCatalog();
  if (!canApproveDiscounts(full.settings, actor.user.role)) throw new QuoteError(403, "Only an admin can reject a discount.", "FORBIDDEN");
  const q = await db.quote3D.findUnique({ where: { id: quoteId } });
  const r = q?.discountRequest as DiscountRequest | null;
  if (!r) throw new QuoteError(409, "There is no discount waiting for approval.");
  await db.quote3D.update({ where: { id: quoteId }, data: { discountRequest: Prisma.DbNull } });
  await logQuoteEvent(quoteId, "DISCOUNT_REJECTED", actor, { amount: r.amount, askedBy: r.byName, reason });
}

async function notifyApprovers(q: Pick<Quote3D, "id" | "code" | "customerName">, r: DiscountRequest) {
  const s = (await loadCatalog()).settings;
  const admins = await db.user.findMany({ where: { active: true, role: { in: s.priceEditorRoles } }, select: { email: true, name: true } });
  for (const a of admins) {
    if (!a.email || a.email.endsWith(".invalid")) continue;
    await dispatch({
      template: "quote_discount_request", channels: ["EMAIL"], to: { email: a.email },
      rendered: quoteMessages.discountRequest({ name: a.name, by: r.byName, customer: q.customerName, code: q.code, amount: r.amount, reason: r.reason, link: `${env.appUrl}/team/quotes/${q.id}` }),
    }).catch(() => {});
  }
}

// ------------------------------------------------------------------ share links

export async function shareQuote(quoteId: string, actor: Actor & { type: "SALES" }, o: { regenerate?: boolean; send?: ("WHATSAPP" | "SMS" | "EMAIL")[] } = {}) {
  const quote = await db.quote3D.findUnique({ where: { id: quoteId }, include: { currentVersion: true } });
  if (!quote) throw new QuoteError(404, "Quote not found");
  if (quote.status === "CANCELLED") throw new QuoteError(409, "This quotation is cancelled");
  const full = await loadCatalog();
  const s = full.settings;
  let token = !o.regenerate && quote.shareTokenEnc && quote.shareExpiresAt && quote.shareExpiresAt > new Date() ? safeDecrypt(quote.shareTokenEnc) : null;
  if (!token) {
    token = randomBytes(32).toString("base64url");
    await db.quote3D.update({
      where: { id: quoteId },
      data: {
        shareTokenHash: hashToken(token), shareTokenEnc: encryptKey(token), shareExpiresAt: new Date(Date.now() + s.shareLinkDays * 86400_000),
        sharedAt: new Date(), ...(quote.status === "DRAFT" ? { status: "SHARED" } : {}),
      },
    });
    await logQuoteEvent(quoteId, o.regenerate ? "LINK_REGENERATED" : "SHARED", actor);
  }
  const link = quoteLink(token);
  const lang = quote.language === "en" ? "en" : "bn";
  const shown = quote.currentVersion ? versionForPrint(full, quote, quote.currentVersion) : null;
  const total = shown?.totalPrice ?? 0;
  const kw = shown?.kw ?? 0;
  const rendered = quoteMessages.share(quote, { kw, total, link, code: quote.code, lang, validUntil: quote.validUntil ? formatIST(quote.validUntil, { dateStyle: "medium" }) : null });
  if (o.send?.length) {
    await dispatch({ template: "quote_share", rendered, channels: o.send, to: { mobile: quote.customerMobile, email: quote.customerEmail } });
    await logQuoteEvent(quoteId, "SENT", actor, { channels: o.send });
  }
  const qr = await QRCode.toDataURL(link, { margin: 1, width: 240 });
  return { link, qr, whatsappText: rendered.text, whatsappUrl: `https://wa.me/${quote.customerMobile.replace(/^\+/, "")}?text=${encodeURIComponent(rendered.text)}` };
}

export async function revokeLink(quoteId: string, actor: Actor) {
  await db.quote3D.update({ where: { id: quoteId }, data: { shareTokenHash: null, shareTokenEnc: null, shareExpiresAt: null } });
  await logQuoteEvent(quoteId, "LINK_REVOKED", actor);
}

const safeDecrypt = (s: string) => { try { return decryptKey(s); } catch { return null; } };

/** The quote a customer link points to (null when unknown, revoked or expired). */
export async function quoteByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const q = await db.quote3D.findUnique({ where: { shareTokenHash: hashToken(token) } });
  if (!q || !q.shareExpiresAt || q.shareExpiresAt < new Date()) return null;
  return refreshExpiry(q);
}

export async function cancelQuote(quoteId: string, actor: Actor, reason: string) {
  const q = await db.quote3D.updateMany({ where: { id: quoteId, status: { notIn: ["CONVERTED_TO_PROJECT", "CANCELLED"] } }, data: { status: "CANCELLED", cancelledReason: reason, shareTokenHash: null, shareTokenEnc: null } });
  if (!q.count) throw new QuoteError(409, "This quotation cannot be cancelled");
  await logQuoteEvent(quoteId, "CANCELLED", actor, { reason });
}

/** Saves the "site info" notes for the survey team. */
export async function saveSiteInfo(quoteId: string, info: Record<string, unknown>, actor: Actor) {
  await db.quote3D.update({ where: { id: quoteId }, data: { siteInfo: info as Prisma.InputJsonValue } });
  await logQuoteEvent(quoteId, "SITE_INFO", actor);
}

export { applyPreset };
