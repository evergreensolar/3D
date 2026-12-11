// Channel partner (CP) earnings: what a channel partner earns on a quotation, split into profit and
// installation, from the admin's CP plan. Pure (no I/O), so the server and the staff configurator compute
// the same figures. Never sent to a customer.
//
//  - Main package: profit and installation, each a % of the package price (before any top-up) or a flat ₹.
//    One default for every package, optionally overridden per package.
//  - Building floors above what the package includes (G+2, G+3 …): one rule per floor; a % is of that
//    floor's extra price (the PER_FLOOR items), a ₹ is per that floor. The last rule repeats for higher floors.
//  - Every other answer (panel brand, inverter, structure, walkway, earthing …): a % of that answer's extra
//    over the package (negative when the answer is cheaper, so the CP earns less), or a flat ± ₹ that applies
//    when the answer differs from what the package includes.
//  - Extra panels above the package: a % of their price or ₹ per extra panel.
//  - Top-up: the CP may add an amount to the customer's price (within the admin's cap); all of it is theirs.
//    The customer sees it inside the package price, never as a line.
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
  topUp: { allowed: boolean; maxPct: number; maxInr: number };
  /** A discount on a CP quotation comes out of the CP's profit. */
  discountFromProfit: boolean;
}

export const ZERO: CpAmt = { mode: "INR", value: 0 };
export const ZERO_RULE: CpRule = { profit: ZERO, install: ZERO };
export const DEFAULT_CP_PLAN: CpPlan = {
  enabled: false,
  package: { profit: { mode: "PCT", value: 10 }, install: { mode: "INR", value: 6000 } },
  packages: {},
  options: {},
  floors: [],
  extraPanels: ZERO_RULE,
  topUp: { allowed: true, maxPct: 10, maxInr: 0 },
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
}

export interface CpEarning {
  rows: CpRow[];
  packagePrice: number;
  topUp: number;
  /** Discount taken from the profit (0 when the plan says discounts are the company's). */
  discount: number;
  profit: number;
  install: number;
  /** profit + install + top-up − discount */
  total: number;
}

const r0 = (n: number) => Math.round(n);
/** ₹ for one rule part: a % of base, or a flat ₹ × units. */
export const cpAmount = (a: CpAmt | undefined, base: number, units = 1) => (!a ? 0 : a.mode === "PCT" ? (base * a.value) / 100 : a.value * units);
/** The same amount the other way round, for showing both: % → ₹, ₹ → % of base. */
export const cpOther = (a: CpAmt, base: number, units = 1) =>
  a.mode === "PCT" ? { mode: "INR" as const, value: r0(cpAmount(a, base, units)) } : { mode: "PCT" as const, value: base ? Math.round(((a.value * units) / base) * 10000) / 100 : 0 };

export const ruleForPackage = (plan: CpPlan, packageKey: string) => plan.packages[packageKey] ?? plan.package;
export const ruleForFloor = (plan: CpPlan, i: number) => (plan.floors.length ? plan.floors[Math.min(i, plan.floors.length - 1)] : ZERO_RULE);

/** ₹ of a price line that comes from the floors (PER_FLOOR items): selected minus included. */
export function floorPart(parts: PriceResult["lines"][number]["parts"]) {
  return parts.reduce((n, p) => (p.type !== "PER_FLOOR" ? n : p.side === "selected" ? n + p.amount : n - p.amount), 0);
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
  if (!plan.topUp.allowed) return 0;
  const caps = [plan.topUp.maxPct > 0 ? (totalBefore * plan.topUp.maxPct) / 100 : Infinity, plan.topUp.maxInr > 0 ? plan.topUp.maxInr : Infinity];
  const m = Math.min(...caps);
  return Number.isFinite(m) ? Math.floor(m) : Math.floor(totalBefore); // no cap set: at most the price itself
}

/** What the CP earns on this priced result. `topUp` is the amount folded into result.basePrice. */
export function cpEarning(cat: Pick<Catalog, "packages" | "options">, r: PriceResult, plan: CpPlan, topUp = 0): CpEarning {
  const rows: CpRow[] = [];
  const pkg = cat.packages.find((p) => p.key === r.packageKey);
  const packagePrice = packagePriceOf(r, topUp);
  const pr = ruleForPackage(plan, r.packageKey);
  rows.push({ kind: "package", key: r.packageKey, label: pkg?.name ?? { en: r.packageKey, bn: r.packageKey }, base: packagePrice, profit: cpAmount(pr.profit, packagePrice), install: cpAmount(pr.install, packagePrice) });

  // Floors: the PER_FLOOR part of every line, split evenly per extra floor (the items are linear in floors).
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
    const rule = plan.options[`${l.slotKey}:${l.optionKey}`];
    if (!rule) continue;
    const flat = (a: CpAmt) => (a.mode === "PCT" ? cpAmount(a, base) : changed ? a.value : 0);
    const profit = flat(rule.profit);
    const install = flat(rule.install);
    if (!profit && !install) continue;
    const o = cat.options.find((x) => x.slotKey === l.slotKey && x.key === l.optionKey);
    rows.push({ kind: "option", key: `${l.slotKey}:${l.optionKey}`, label: o?.name ?? { en: l.optionKey || l.slotKey, bn: l.optionKey || l.slotKey }, base, profit, install });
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
  return { rows, packagePrice, topUp, discount, profit, install, total: profit + install + topUp - discount };
}
