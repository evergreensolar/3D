// Shapes server data for the client configurator, and the access rules for team users.
import "server-only";
import type { Prisma, Quote3D, Quote3DVersion, User } from "@prisma/client";
import { db } from "@/lib/db";
import { isAwaitingPrice, type PriceResult, type FinanceView, type Selection } from "../engine";
import type { ClientCatalog, QuoteInfo, ServerPriced } from "../ui/types";
import { loadCatalog, type FullCatalog } from "./catalog";
import { isModuleEnabledFor } from "./settings";
import { LOCKED, priceOnServer } from "./quotes";

/**
 * Settings a customer's page needs (sizes, tax display, finance, the size limits). Rates, package rules and gift
 * thresholds stay on the server: the customer's prices all come from it.
 */
const CUSTOMER_SETTINGS = [
  "minKw", "maxKw", "minPanels", "maxPanels", "dcAcMin", "dcAcMax", "threePhaseAboveKw", "matchSupplyPhase", "cableMetresPerFloor",
  "roofAreaFactor", "defaultPanelAreaM2", "gstPct", "pricesIncludeGst", "taxDisplay", "subsidy", "savings", "emi", "sizingStepKw",
  "laExtenderLengthM", "includedMaterials",
] as const;

/** Option spec keys that are prices (kept off the customer's page). */
const PRICE_SPEC = new Set(["extraByPkg"]);

/**
 * Catalogue for the browser. ERP material codes never leave the server; coach texts only for staff.
 * Customers get no rates at all (option price terms, package prices, per-panel rates, floor amounts, gift thresholds):
 * their configurator asks the server for every price, so the rate card cannot be read off the page.
 * Structure band prices stay: the customer's structure sheet shows them anyway.
 */
export function clientCatalog(full: FullCatalog, mode: "customer" | "sales"): ClientCatalog {
  const models: Record<string, string> = {};
  for (const s of full.catalog.slots) {
    const withModel = full.catalog.options.find((o) => o.slotKey === s.key && o.modelUrl);
    if (withModel?.modelUrl) models[s.modelKey] = withModel.modelUrl;
  }
  // an uploaded person is shown only while it is switched on; otherwise 3D draws its own walking person
  for (const [name, f] of Object.entries(full.sceneModels ?? {})) if (name !== "person" || (f as { use?: boolean }).use === true) models[`scene:${name}`] = `/api/cq/scene-model?name=${encodeURIComponent(name)}&v=${encodeURIComponent(f.key.slice(-24))}${(f as { turn?: number }).turn ? `&turn=${Number((f as { turn?: number }).turn)}` : ""}`;
  const strip = mode === "customer";
  return {
    catalog: {
      ...full.catalog,
      slots: full.catalog.slots.map((s) => (strip ? { ...s, coach: undefined } : s)),
      settings: strip ? (Object.fromEntries(CUSTOMER_SETTINGS.filter((k) => k in full.catalog.settings).map((k) => [k, full.catalog.settings[k]])) as unknown as typeof full.catalog.settings) : full.catalog.settings,
      // options still waiting for an admin's price (a new battery or hybrid inverter) are never offered to a customer
      options: full.catalog.options.filter((o) => !(strip && isAwaitingPrice(o))).map((o) => ({
        ...o, erpMaterials: undefined,
        ...(strip ? { coach: undefined, terms: [], spec: Object.fromEntries(Object.entries(o.spec ?? {}).filter(([k]) => !PRICE_SPEC.has(k))) } : {}),
      })),
      // customers: no prices; kits keep their order (cheapest first), which the page sorts by
      packages: (strip ? [...full.catalog.packages].sort((a, b) => a.basePrice - b.basePrice) : full.catalog.packages)
        .map((p) => ({ ...p, erpMaterials: undefined, ...(strip ? { basePrice: 0, extraPanelRate: 0 } : {}) })),
      // Engineering files are for staff only (downloaded through an authenticated route).
      structureDesigns: (full.catalog.structureDesigns ?? []).map((d) => {
        const glb = (d.files ?? []).filter((f) => /\.glb$/i.test(f.name)).pop();
        const withModel = d.libraryId && !d.unavailable ? { ...d, modelUrl: `/api/cq/structure-model?design=${encodeURIComponent(d.key)}&v=${encodeURIComponent(d.libraryId.slice(-12))}` } : glb ? { ...d, modelUrl: `/api/cq/structure-model?design=${encodeURIComponent(d.key)}&v=${encodeURIComponent(glb.key.slice(-24))}` } : d;
        return strip ? { ...withModel, files: undefined, steelKg: undefined } : withModel;
      }),
    },
    brands: full.brands,
    offering: full.settings.offering,
    questions: full.questions,
    recommendRules: full.recommendRules,
    coach: !strip,
    models,
    voice: full.voice,
  };
}

export function quoteInfo(q: Quote3D, v: Quote3DVersion | null): QuoteInfo {
  return {
    id: q.id, code: q.code, status: q.status, customerName: q.customerName, validUntil: q.validUntil?.toISOString() ?? null,
    expired: q.status === "EXPIRED", locked: LOCKED.includes(q.status), submitted: q.status === "SUBMITTED", language: q.language === "en" ? "en" : "bn", versionNo: v?.versionNo ?? 0,
  };
}

/**
 * Initial state for the configurator. Locked quotes show exactly what was stored; open quotes are re-priced
 * with today's catalogue so the customer never sees a stale figure.
 */
export function initialPriced(full: FullCatalog, q: Quote3D, v: Quote3DVersion): ServerPriced {
  if (LOCKED.includes(q.status) || q.status === "EXPIRED") {
    const r = v.result as unknown as PriceResult & { finance: FinanceView };
    return { result: r, finance: r.finance, selection: v.selection as unknown as Selection };
  }
  return priceOnServer(full, v.selection, v.discount > 0 ? { amount: v.discount, reason: v.discountReason ?? "" } : null);
}

export async function baselineResult(quoteId: string): Promise<PriceResult | null> {
  const v1 = await db.quote3DVersion.findFirst({ where: { quoteId }, orderBy: { versionNo: "asc" } });
  return (v1?.result as unknown as PriceResult) ?? null;
}

// ------------------------------------------------------------------ team access

type Who = Pick<User, "id" | "role">;

/** Admin and design head see every quote; sales and designers see the quotes they created. */
export function quoteScope(u: Who): Prisma.Quote3DWhereInput {
  return u.role === "ADMIN" || u.role === "DESIGN_HEAD" ? {} : { createdById: u.id };
}

export async function canAccessQuote(u: Who, quoteId: string) {
  return (await db.quote3D.count({ where: { id: quoteId, ...quoteScope(u) } })) > 0;
}

export async function moduleEnabled(u: Who) {
  const full = await loadCatalog();
  return isModuleEnabledFor(full.settings, u.role);
}
