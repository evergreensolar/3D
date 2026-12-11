// Channel partner (CP) plan: stored in AppSetting "cpPlan", edited by price editors. The plan, the earnings and
// the top-up are staff data: they never reach a customer page or the customer's price API.
import "server-only";
import { z } from "zod";
import { Prisma, type User } from "@prisma/client";
import { db } from "@/lib/db";
import { DEFAULT_CP_PLAN, cpEarning, floorPart, maxTopUp, optionsOf, price, type CpEarning, type CpPlan, type PriceResult, type Text2 } from "../engine";
import { loadCatalog, type FullCatalog } from "./catalog";
import { canEditPrices } from "./settings";
import { QuoteError, logQuoteEvent, priceOnServer, saveVersion, type Actor } from "./quotes";

const KEY = "cpPlan";
const amt = z.object({ mode: z.enum(["PCT", "INR"]), value: z.coerce.number().finite().min(-10_000_000).max(10_000_000) })
  .refine((a) => a.mode !== "PCT" || (a.value >= -100 && a.value <= 100), "A percentage must be between −100 and 100");
const rule = z.object({ profit: amt, install: amt });
const ruleKey = z.string().trim().min(1).max(130).regex(/^[A-Za-z0-9_.-]+(:[A-Za-z0-9_.-]*)?$/);

export const cpPlanSchema = z.object({
  enabled: z.boolean(),
  package: rule,
  packages: z.record(ruleKey, rule).refine((r) => Object.keys(r).length <= 200, "Too many packages"),
  options: z.record(ruleKey, rule).refine((r) => Object.keys(r).length <= 1000, "Too many answers"),
  floors: z.array(rule).max(20),
  extraPanels: rule,
  topUp: z.object({ allowed: z.boolean(), maxPct: z.coerce.number().min(0).max(100), maxInr: z.coerce.number().int().min(0).max(10_000_000) }),
  discountFromProfit: z.boolean(),
});

export async function getCpPlan(): Promise<CpPlan> {
  const row = await db.appSetting.findUnique({ where: { key: KEY } });
  const p = cpPlanSchema.safeParse({ ...DEFAULT_CP_PLAN, ...((row?.value as object) ?? {}) });
  return p.success ? (p.data as CpPlan) : DEFAULT_CP_PLAN;
}

export async function saveCpPlan(raw: unknown): Promise<CpPlan> {
  const plan = cpPlanSchema.parse(raw) as CpPlan;
  const value = plan as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return plan;
}

// ------------------------------------------------------------------ admin preview

export interface CpPreview {
  packages: { key: string; name: Text2; type: string; kwTier: number; basePrice: number; includedFloors: number; extraPanelRate: number;
    /** ₹ extra for each floor above the included ones (first extra floor, second, …), with the package's own answers. */
    floors: number[];
    /** "slot:option" → ₹ extra of choosing that answer (without floor items) on this package. */
    options: Record<string, number> }[];
  slots: { key: string; kind: string; name: Text2; options: { key: string; name: Text2 }[] }[];
}

/** What each answer and floor adds on each package, so the admin sees a % as ₹ (and ₹ as %). */
export function cpPreview(full: FullCatalog): CpPreview {
  const cat = full.catalog;
  const packages = [...cat.packages].sort((a, b) => (a.type === b.type ? a.kwTier - b.kwTier : a.type === "CONFIGURABLE" ? -1 : 1));
  const slots = [...cat.slots].sort((a, b) => a.sort - b.sort).filter((s) => s.kind !== "INFO")
    .map((s) => ({ key: s.key, kind: s.kind, name: s.name, options: optionsOf(cat, s.key).map((o) => ({ key: o.key, name: o.name })) }))
    .filter((s) => s.options.length > 0);
  const base = (pkgKey: string, kw: number) => ({ requestedKw: kw, packageKey: pkgKey, choices: {} as Record<string, string>, inverterMode: "AUTO" as const });
  const lineOf = (r: PriceResult, slot: string) => r.lines.find((l) => l.slotKey === slot);
  return {
    slots,
    packages: packages.map((p) => {
      const floors: number[] = [];
      let prev = 0;
      for (let k = 1; k <= 4; k++) {
        const r = price(cat, { ...base(p.key, p.kwTier), floors: p.includedFloors + k });
        const total = r.lines.reduce((n, l) => n + floorPart(l.parts), 0);
        floors.push(Math.round(total - prev)); prev = total;
      }
      const options: Record<string, number> = {};
      for (const s of slots) for (const o of s.options) {
        if (p.lockedSlots?.includes(s.key)) continue;
        const r = price(cat, { ...base(p.key, p.kwTier), choices: { [s.key]: o.key }, ...(s.kind === "INVERTER" ? { inverterMode: "MANUAL" as const } : {}) });
        const l = lineOf(r, s.key);
        if (l && l.optionKey === o.key) options[`${s.key}:${o.key}`] = Math.round(l.amount - floorPart(l.parts));
      }
      return { key: p.key, name: p.name, type: p.type, kwTier: p.kwTier, basePrice: p.basePrice, includedFloors: p.includedFloors, extraPanelRate: p.extraPanelRate, floors, options };
    }),
  };
}

// ------------------------------------------------------------------ on a quote

type Owner = Pick<User, "id" | "channelPartner">;
type Viewer = Pick<User, "id" | "role">;

/** Who sees the CP figures of a quote: the CP who owns it, and price editors (admin / manager). */
export async function canSeeCp(viewer: Viewer, owner: Owner) {
  if (!owner.channelPartner) return false;
  if (viewer.id === owner.id) return true;
  return canEditPrices((await loadCatalog()).settings, viewer.role);
}

export interface CpQuoteView { plan: CpPlan; topUp: number; maxTopUp: number; earning: CpEarning; canTopUp: boolean }

/** The CP block for the staff quote page (null when the viewer may not see it or the plan is off). */
export async function cpQuoteView(viewer: Viewer, q: { cpTopUp: number; createdBy: Owner; status: string }, r: PriceResult, full: FullCatalog): Promise<CpQuoteView | null> {
  if (!(await canSeeCp(viewer, q.createdBy))) return null;
  const plan = await getCpPlan();
  if (!plan.enabled) return null;
  const locked = ["FINALIZED", "CONVERTED_TO_PROJECT", "CANCELLED"].includes(q.status);
  return {
    plan, topUp: q.cpTopUp, maxTopUp: maxTopUp(plan, r.total - q.cpTopUp),
    earning: cpEarning(full.catalog, r, plan, q.cpTopUp), canTopUp: !locked && plan.topUp.allowed,
  };
}

export const topUpSchema = z.object({ amount: z.coerce.number().int().min(0).max(10_000_000), selection: z.unknown().optional() });

/** The CP (or a price editor) sets the top-up; the quote is re-priced on the server as a new version. */
/** `selection` (optional) is the configuration on screen, so unsaved changes are kept in the new version. */
export async function setTopUp(quoteId: string, amount: number, actor: Actor & { type: "SALES" }, req?: { ip?: string; userAgent?: string }, selection?: unknown) {
  const q = await db.quote3D.findUnique({ where: { id: quoteId }, include: { createdBy: { select: { id: true, channelPartner: true } }, currentVersion: true } });
  if (!q?.currentVersion) throw new QuoteError(404, "Quote not found");
  if (!q.createdBy.channelPartner) throw new QuoteError(403, "Only a channel partner's quotation can have a top-up.", "NOT_CP");
  if (!(await canSeeCp(actor.user, q.createdBy))) throw new QuoteError(403, "Only the channel partner or an admin can change the top-up.", "FORBIDDEN");
  if (["FINALIZED", "CONVERTED_TO_PROJECT", "CANCELLED"].includes(q.status)) throw new QuoteError(409, "This quotation is locked", "LOCKED");
  const plan = await getCpPlan();
  if (!plan.enabled || !plan.topUp.allowed) throw new QuoteError(403, "Top-ups are switched off.", "TOPUP_OFF");
  const cur = q.currentVersion;
  // The total without any top-up, for the configuration being saved.
  const before = priceOnServer(await loadCatalog(), selection ?? cur.selection, cur.discount > 0 ? { amount: cur.discount, reason: cur.discountReason ?? "" } : null).result.total;
  const max = maxTopUp(plan, before);
  if (amount > max) throw new QuoteError(403, `The top-up can be at most ₹${max.toLocaleString("en-IN")} on this quotation.`, "TOPUP_LIMIT");
  if (amount === q.cpTopUp && selection === undefined) return { unchanged: true as const };
  await db.quote3D.update({ where: { id: quoteId }, data: { cpTopUp: amount } });
  await logQuoteEvent(quoteId, "CP_TOP_UP", actor, { from: q.cpTopUp, to: amount }, req);
  try {
    await saveVersion(quoteId, selection ?? q.currentVersion.selection, actor, { note: `Top-up ₹${amount.toLocaleString("en-IN")}`, req });
  } catch (e) {
    await db.quote3D.update({ where: { id: quoteId }, data: { cpTopUp: q.cpTopUp } });
    throw e;
  }
  return { unchanged: false as const };
}
