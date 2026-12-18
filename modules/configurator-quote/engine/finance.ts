// PM Surya Ghar subsidy, savings & payback, and EMI — all driven by admin settings (no scheme values in code).
// Generation is the P50 figure (expected, average year); the poor-year P90 next to it uses the same P90 factor as the
// design model (lib/energy/losschain.ts), so nothing here hard-codes it.
import { p90Factor } from "@/lib/energy/losschain";
import { roundRupee } from "./format";
import type { EngineSettings, PriceResult } from "./types";

/** Subsidy for a capacity from the configured slabs (pro-rata inside a slab), capped at maxAmount. */
export function subsidyFor(kw: number, s: EngineSettings["subsidy"]): number {
  if (!s.enabled || kw <= 0) return 0;
  let total = 0;
  for (const slab of [...s.slabs].sort((a, b) => a.fromKw - b.fromKw)) {
    const inSlab = Math.max(0, Math.min(kw, slab.toKw) - slab.fromKw);
    total += inSlab * slab.perKw;
  }
  return roundRupee(Math.min(total, s.maxAmount > 0 ? s.maxAmount : total));
}

/** One slab of the subsidy as worked out for a capacity (for the "how the subsidy is worked out" table). */
export interface SubsidyStep { fromKw: number; toKw: number; kw: number; perKw: number; amount: number }

/** The subsidy worked out slab by slab, with the cap applied (the steps add up to more than `total` when capped). */
export function subsidyBreakdown(kw: number, s: EngineSettings["subsidy"]): { steps: SubsidyStep[]; beforeCap: number; total: number; capped: boolean } {
  const steps: SubsidyStep[] = [];
  if (s.enabled && kw > 0) {
    for (const slab of [...s.slabs].sort((a, b) => a.fromKw - b.fromKw)) {
      const inSlab = Math.max(0, Math.min(kw, slab.toKw) - slab.fromKw);
      if (inSlab > 0) steps.push({ fromKw: slab.fromKw, toKw: slab.toKw, kw: Math.round(inSlab * 1000) / 1000, perKw: slab.perKw, amount: roundRupee(inSlab * slab.perKw) });
    }
  }
  const beforeCap = steps.reduce((n, x) => n + x.amount, 0);
  const total = subsidyFor(kw, s);
  return { steps, beforeCap, total, capped: total < beforeCap };
}

/** "PM_SURYA_GHAR": the quote is made for the subsidy scheme. "NONE": no subsidy (commercial, non-DCR, customer's
 *  choice). Unset = the scheme when subsidy is enabled in Settings (quotes made before the choice existed). */
export type SubsidyScheme = "PM_SURYA_GHAR" | "NONE";

/** Long-run figures (defaults when Settings has none): 25 years, panels lose 0.5 % a year, tariff unchanged,
 *  0.716 kg CO₂ per unit (CEA grid baseline, the factor the design reports use). */
export const SAVINGS_DEFAULTS = { years: 25, degradationPct: 0.5, tariffRisePct: 0, co2KgPerUnit: 0.716 } as const;

/** The generation and savings basis a quotation was priced with (printed with its figures, even if Settings change). */
export interface GenerationBasis { unitsPerKwpPerDay: number; degradationPct: number; tariffRisePct: number }

export interface FinanceView {
  gross: number;
  subsidy: number;
  subsidyEligible: boolean;
  net: number;
  /** Units a year: P50, the expected figure for an average year. */
  yearlyUnits: number;
  monthlyUnits: number;
  /** Poor year, 1 in 10 (P90): yearlyUnits × the design model's P90 factor. Absent on quotes priced before it existed. */
  yearlyUnitsP90?: number;
  /** Generation basis at pricing time (absent on older quotes: the current Settings are printed then). */
  basis?: GenerationBasis;
  yearlySaving: number;
  monthlySaving: number;
  paybackYears: number | null;
  emi: { monthly: number; months: number; ratePct: number; downPayment: number; loan: number } | null;
  /** The scheme this quote is made for (unset on quotes priced before the choice existed). */
  scheme?: SubsidyScheme;
  /** What PM Surya Ghar would give for this size (also on a "no subsidy" quote, to compare); 0 when not eligible. */
  subsidyPossible?: number;
  /** Why no subsidy although the scheme was chosen: "DCR" = the panel is not DCR, "OFF" = turned off in Settings. */
  subsidyBlocked?: "DCR" | "OFF" | null;
  subsidySteps?: SubsidyStep[];
  subsidyCapped?: boolean;
  /** Payback with no subsidy (shown next to the subsidy payback). */
  paybackYearsNoSubsidy?: number | null;
  /** Saving in the first year as a % of what the customer pays (net): "like earning X % a year". */
  yearlyReturnPct?: number | null;
  years?: number;
  /** Units and ₹ saved over `years` (panels slowly lose output; tariff as Settings say). */
  lifetimeUnits?: number;
  lifetimeSaving?: number;
  /** lifetimeSaving − net: the money left over after the system has paid for itself. */
  lifetimeProfit?: number;
  /** Total saved by the end of each year (index 0 = year 1), for the "money back" chart. */
  cumulative?: number[];
  co2Tonnes?: number;
  tariff?: number;
}

/** EMI for a loan: P·r·(1+r)^n / ((1+r)^n − 1), r monthly. */
export function emi(loan: number, ratePct: number, months: number): number {
  if (loan <= 0 || months <= 0) return 0;
  const r = ratePct / 1200;
  if (r === 0) return roundRupee(loan / months);
  const f = Math.pow(1 + r, months);
  return roundRupee((loan * r * f) / (f - 1));
}

/** Years until the running savings reach `cost`, with a fraction inside the year (null if never within the period). */
function paybackFrom(cumulative: number[], cost: number): number | null {
  let prev = 0;
  for (let i = 0; i < cumulative.length; i++) {
    if (cumulative[i] >= cost) return Math.round((i + (cost - prev) / Math.max(1, cumulative[i] - prev)) * 10) / 10;
    prev = cumulative[i];
  }
  return null;
}

export function financeFor(res: PriceResult, s: EngineSettings, o: { panelIsDcr: boolean; tariff?: number | null; scheme?: SubsidyScheme | null }): FinanceView {
  const gross = res.tax.inclusive;
  const scheme: SubsidyScheme = o.scheme ?? (s.subsidy.enabled ? "PM_SURYA_GHAR" : "NONE");
  const dcrOk = !s.subsidy.requiresDcr || o.panelIsDcr;
  const subsidyEligible = s.subsidy.enabled && dcrOk;
  const breakdown = subsidyBreakdown(res.dcKwp, s.subsidy);
  const subsidyPossible = subsidyEligible ? Math.min(breakdown.total, gross) : 0;
  const subsidy = scheme === "PM_SURYA_GHAR" ? subsidyPossible : 0;
  const net = gross - subsidy;
  const sv = { ...SAVINGS_DEFAULTS, ...s.savings };
  const yearlyUnits = Math.round(res.dcKwp * s.savings.unitsPerKwpPerDay * 365);
  const tariff = o.tariff && o.tariff > 0 ? o.tariff : s.savings.tariff;
  const yearlySaving = roundRupee(yearlyUnits * tariff);
  const downPayment = roundRupee((net * s.emi.downPaymentPct) / 100);
  const loan = net - downPayment;
  // Year by year: output drops by the degradation each year; the tariff rises as set.
  const years = Math.max(1, Math.min(40, Math.round(sv.years)));
  const cumulative: number[] = [];
  let units = 0, saved = 0;
  for (let y = 0; y < years; y++) {
    const u = yearlyUnits * Math.pow(1 - sv.degradationPct / 100, y);
    units += u;
    saved += u * tariff * Math.pow(1 + sv.tariffRisePct / 100, y);
    cumulative.push(roundRupee(saved));
  }
  const on = s.savings.enabled && yearlySaving > 0;
  return {
    gross, subsidy, subsidyEligible, net,
    yearlyUnits, monthlyUnits: Math.round(yearlyUnits / 12),
    yearlyUnitsP90: Math.round(yearlyUnits * p90Factor()),
    basis: { unitsPerKwpPerDay: s.savings.unitsPerKwpPerDay, degradationPct: sv.degradationPct, tariffRisePct: sv.tariffRisePct },
    yearlySaving, monthlySaving: roundRupee(yearlySaving / 12),
    paybackYears: on ? paybackFrom(cumulative, net) : null,
    emi: s.emi.enabled ? { monthly: emi(loan, s.emi.ratePct, s.emi.months), months: s.emi.months, ratePct: s.emi.ratePct, downPayment, loan } : null,
    scheme, subsidyPossible,
    subsidyBlocked: scheme === "PM_SURYA_GHAR" && subsidy === 0 ? (!s.subsidy.enabled ? "OFF" : !dcrOk ? "DCR" : null) : null,
    subsidySteps: breakdown.steps, subsidyCapped: breakdown.capped,
    paybackYearsNoSubsidy: on ? paybackFrom(cumulative, gross) : null,
    yearlyReturnPct: on && net > 0 ? Math.round((yearlySaving / net) * 1000) / 10 : null,
    years, lifetimeUnits: Math.round(units), lifetimeSaving: roundRupee(saved), lifetimeProfit: roundRupee(saved - net),
    cumulative: on ? cumulative : [], co2Tonnes: Math.round((units * sv.co2KgPerUnit) / 100) / 10, tariff,
  };
}
