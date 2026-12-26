// Channel partner (CP) earnings: what a channel partner earns on a quotation, split into profit and
// installation, from the admin's CP plan. Pure (no I/O), so the server and the staff configurator compute
// the same figures. Never sent to a customer.
//
//  - Main package: profit and installation, each a % of the package price (before any top-up) or a flat ₹.
//    One default for every package, optionally overridden per package.
//  - Building floors above what the package includes (G+2, G+3 …): one rule per floor; a % is of that
//    floor's extra price (the PER_FLOOR items, or the amount typed in for that height), a ₹ is per that floor.
//    The last rule repeats for higher floors.
//  - Every other answer (panel brand, inverter, structure, walkway, earthing …): a % of that answer's extra
//    over the package (negative when the answer is cheaper, so the CP earns less), or a flat ± ₹ that applies
//    when the answer differs from what the package includes.
//  - Extra panels above the package: a % of their price or ₹ per extra panel.
//  - Answers and floors without a rule of their own: the "upsell" rule (panel answers, and an inverter made bigger
//    by itself for more panels with the same brand: the "panel" rule). The
//    flat plan (FLAT_CP_PLAN) is 5% of every kit with installation and everything in it, 5% on panels, and 15% on
//    every other upgrade (G+1 → G+2, lightning arrester, walkway …).
//  - Top-up: the CP may add their own profit to the customer's price (within the admin's cap); all of it is theirs.
//    With `plusGst` the customer pays it plus GST. The customer sees it inside the package price, never as a line.
import type { Catalog, PriceResult, Text2 } from "./types";

export type CpMode = "PCT" | "INR";
export interface CpAmt { mode: CpMode; value: number }
export interface CpRule { profit: CpAmt; install: CpAmt }
export interface CpPlan {
  enabled: boolean;
  /** Default for every package. */
  package: CpRule;
  /** packageKey → its own rule. */
  packages: Record<string, CpRule>;
  /** "slotKey:optionKey" → share of that answer's extra. */
  options: Record<string, CpRule>;
  /** Floors above the included ones: [first extra floor, second, …]; the last repeats. */
  floors: CpRule[];
  /** Panels above the package's count. ₹ = per extra panel. */
  extraPanels: CpRule;
  /** Every answer (not a panel) and every extra floor without a rule of its own. */
  upsell?: CpRule;
  /** Every panel answer (brand / wattage) without a rule of its own. */
  panelUpsell?: CpRule;
  /** `plusGst`: the CP types their own profit and the customer pays it plus GST (the caps are on that profit). */
  topUp: { allowed: boolean; maxPct: number; maxInr: number; plusGst?: boolean };
  /** A discount on a CP quotation comes out of the CP's profit. */
  discountFromProfit: boolean;
}

export const ZERO: CpAmt = { mode: "INR", value: 0 };
export const ZERO_RULE: CpRule = { profit: ZERO, install: ZERO };
const pct = (value: number): CpRule => ({ profit: { mode: "PCT", value }, install: ZERO });
/** The flat plan: 5% of every kit (installation and everything else included in it), 5% on panels, 15% on every
 *  other upgrade, and the CP's own profit on top (plus GST). */
export const FLAT_CP_PLAN: CpPlan = {
  enabled: true,
  package: pct(5),
  packages: {},
  options: {},
  floors: [],
  extraPanels: pct(5),
  upsell: pct(15),
  panelUpsell: pct(5),
  topUp: { allowed: true, maxPct: 0, maxInr: 0, plusGst: true },
  discountFromProfit: true,
};
/** The plan before the flat plan (kept for plans saved without the newer fields). */
export const DEFAULT_CP_PLAN: CpPlan = {
  enabled: false,
  package: { profit: { mode: "PCT", value: 10 }, install: { mode: "INR", value: 6000 } },
  packages: {},
  options: {},
  floors: [],
  extraPanels: ZERO_RULE,
  upsell: ZERO_RULE,
  panelUpsell: ZERO_RULE,
  topUp: { allowed: true, maxPct: 10, maxInr: 0, plusGst: false },
  discountFromProfit: true,
};

export interface CpRow {
  kind: "package" | "floor" | "option" | "extraPanels";
  key: string;
  label: Text2;
  /** ₹ the customer pays for this part (what a % is taken of). */
  base: number;
  profit: number;
  install: number;
  /** Part of the flat plan: the kit, panels (more or better panels), or another upgrade. */
  group?: "kit" | "panels" | "upsell";
}

export interface CpEarning {
  rows: CpRow[];
  packagePrice: number;
  /** Folded into the customer's price (the CP's own profit, plus GST when the plan says so). */
  topUp: number;
  /** The CP's own profit inside the top-up. */
  topUpProfit: number;
  /** The customer's total without the top-up: the company's price, the least the customer may be asked. */
  companyPrice: number;
  /** Discount taken from the profit (0 when the plan says discounts are the company's). */
  discount: number;
  profit: number;
  install: number;
  /** profit + install + own profit − discount */
  total: number;
}

const r0 = (n: number) => Math.round(n);
/** ₹ for one rule part: a % of base, or a flat ₹ × units. */
export const cpAmount = (a: CpAmt | undefined, base: number, units = 1) => (!a ? 0 : a.mode === "PCT" ? (base * a.value) / 100 : a.value * units);
/** The same amount the other way round, for showing both: % → ₹, ₹ → % of base. */
export const cpOther = (a: CpAmt, base: number, units = 1) =>
  a.mode === "PCT" ? { mode: "INR" as const, value: r0(cpAmount(a, base, units)) } : { mode: "PCT" as const, value: base ? Math.round(((a.value * units) / base) * 10000) / 100 : 0 };

export const ruleForPackage = (plan: CpPlan, packageKey: string) => plan.packages[packageKey] ?? plan.package;
export const ruleForFloor = (plan: CpPlan, i: number) => (plan.floors.length ? plan.floors[Math.min(i, plan.floors.length - 1)] : plan.upsell ?? ZERO_RULE);

/** GST the customer pays on the CP's own profit: none when the catalogue's prices are before GST (the GST is added
 *  to the whole total then) or when the plan does not add it. */
export interface CpGst { pct: number; pricesIncludeGst: boolean }
const gstFactor = (plan: CpPlan, g: CpGst) => (plan.topUp.plusGst && g.pricesIncludeGst ? 1 + g.pct / 100 : 1);
/** The amount folded into the customer's price for the CP's own profit. */
export const topUpGross = (plan: CpPlan, g: CpGst, profit: number) => Math.round(profit * gstFactor(plan, g));
/** The CP's own profit inside a folded amount (what they earn of it; the rest is GST). */
export const topUpProfit = (plan: CpPlan, g: CpGst, gross: number) => Math.round(gross / gstFactor(plan, g));
/** GST settings as a priced result shows them. */
export const gstOf = (r: Pick<PriceResult, "total" | "tax">): CpGst => ({ pct: r.tax.gstPct, pricesIncludeGst: r.tax.inclusive === r.total });

/** Which part of the flat plan a row belongs to: the kit, panels, or another upgrade. */
export const cpGroupOf = (row: Pick<CpRow, "kind" | "group">): "kit" | "panels" | "upsell" =>
  row.group ?? (row.kind === "package" ? "kit" : row.kind === "extraPanels" ? "panels" : "upsell");

/** ₹ of a price line that comes from the floors (PER_FLOOR items, or the amount typed in for the height): selected
 *  minus included. Results stored before the mark existed keep the figures they had. */
export function floorPart(parts: PriceResult["lines"][number]["parts"]) {
  return parts.reduce((n, p) => (p.type !== "PER_FLOOR" && !p.floor ? n : p.side === "selected" ? n + p.amount : n - p.amount), 0);
}

/** The package price a result was built on: its base price minus the top-up folded into it. */
export const packagePriceOf = (r: Pick<PriceResult, "basePrice">, topUp: number) => r.basePrice - topUp;

/** A copy of the catalogue with the top-up folded into every package price (how the customer is priced). */
export function withTopUp<C extends Pick<Catalog, "packages">>(cat: C, topUp: number): C {
  if (!topUp) return cat;
  return { ...cat, packages: cat.packages.map((p) => ({ ...p, basePrice: p.basePrice + topUp })) };
}

/** Largest top-up allowed on a total (before the top-up). 0 when top-ups are off. */
export function maxTopUp(plan: CpPlan, totalBefore: number) {
  // (with plusGst this is the most the CP's own profit may be, before GST)
  if (!plan.topUp.allowed) return 0;
  const caps = [plan.topUp.maxPct > 0 ? (totalBefore * plan.topUp.maxPct) / 100 : Infinity, plan.topUp.maxInr > 0 ? plan.topUp.maxInr : Infinity];
  const m = Math.min(...caps);
  return Number.isFinite(m) ? Math.floor(m) : Math.floor(totalBefore); // no cap set: at most the price itself
}

/** What the CP earns on this priced result. `topUp` is the amount folded into result.basePrice. */
export function cpEarning(cat: Pick<Catalog, "packages" | "options"> & Partial<Pick<Catalog, "slots">>, r: PriceResult, plan: CpPlan, topUp = 0): CpEarning {
  const rows: CpRow[] = [];
  const pkg = cat.packages.find((p) => p.key === r.packageKey);
  const packagePrice = packagePriceOf(r, topUp);
  const pr = ruleForPackage(plan, r.packageKey);
  rows.push({ kind: "package", key: r.packageKey, label: pkg?.name ?? { en: r.packageKey, bn: r.packageKey }, base: packagePrice, profit: cpAmount(pr.profit, packagePrice), install: cpAmount(pr.install, packagePrice) });

  // Floors: the floor part of every line, split evenly per extra floor (the items are linear in floors).
  const floorTotal = r.lines.reduce((n, l) => n + floorPart(l.parts), 0);
  const included = r.floors - r.extraFloors;
  for (let i = 0; i < r.extraFloors; i++) {
    const base = floorTotal / r.extraFloors;
    const rule = ruleForFloor(plan, i);
    rows.push({ kind: "floor", key: String(included + 1 + i), label: { en: `G+${included + 1 + i} floor`, bn: `G+${included + 1 + i} তলা` }, base, profit: cpAmount(rule.profit, base), install: cpAmount(rule.install, base) });
  }

  // Each answer's extra (without its floor items, counted above).
  for (const l of r.lines) {
    const base = l.amount - floorPart(l.parts);
    const changed = !!l.optionKey && l.optionKey !== l.baselineOptionKey;
    if (!base && !changed) continue;
    // No rule of its own: a panel answer, or a line that only grew with the panel count (same answer as the package,
    // e.g. more structure for more panels), takes the panel rule; any other upgrade (incl. the lightning arrester's
    // extra length) the upsell rule.
    // An inverter made bigger by itself because of more panels (same brand / family as the package's) counts as
    // part of the panels too; choosing another inverter brand is an upgrade.
    const kind = cat.slots?.find((s) => s.key === l.slotKey)?.kind;
    const famOf = (key: string | null | undefined) => cat.options.find((x) => x.slotKey === l.slotKey && x.key === key)?.spec?.family;
    const autoInverter = kind === "INVERTER" && !!r.inverter?.auto && r.inverter.optionKey === l.optionKey
      && (famOf(l.optionKey) ?? null) === (famOf(l.baselineOptionKey) ?? null);
    const panel = kind === "PANEL" || autoInverter || (!changed && l.slotKey !== "la");
    const rule = plan.options[`${l.slotKey}:${l.optionKey}`] ?? (panel ? plan.panelUpsell : plan.upsell);
    if (!rule) continue;
    const flat = (a: CpAmt) => (a.mode === "PCT" ? cpAmount(a, base) : changed ? a.value : 0);
    const profit = flat(rule.profit);
    const install = flat(rule.install);
    if (!profit && !install) continue;
    const o = cat.options.find((x) => x.slotKey === l.slotKey && x.key === l.optionKey);
    rows.push({ kind: "option", key: `${l.slotKey}:${l.optionKey}`, label: o?.name ?? { en: l.optionKey || l.slotKey, bn: l.optionKey || l.slotKey }, base, profit, install, group: panel ? "panels" : "upsell" });
  }

  if (r.extraPanels.count > 0) {
    const e = plan.extraPanels;
    const profit = cpAmount(e.profit, r.extraPanels.amount, r.extraPanels.count);
    const install = cpAmount(e.install, r.extraPanels.amount, r.extraPanels.count);
    if (profit || install) rows.push({ kind: "extraPanels", key: "extraPanels", label: { en: `${r.extraPanels.count} extra panel${r.extraPanels.count === 1 ? "" : "s"}`, bn: `${r.extraPanels.count}টি বাড়তি প্যানেল` }, base: r.extraPanels.amount, profit, install });
  }

  for (const x of rows) { x.base = r0(x.base); x.profit = r0(x.profit); x.install = r0(x.install); }
  const profit = rows.reduce((n, x) => n + x.profit, 0);
  const install = rows.reduce((n, x) => n + x.install, 0);
  const discount = plan.discountFromProfit ? r.discount?.amount ?? 0 : 0;
  const own = topUp ? topUpProfit(plan, gstOf(r), topUp) : 0;
  return { rows, packagePrice, topUp, topUpProfit: own, companyPrice: r.total - topUp, discount, profit, install, total: profit + install + own - discount };
}
