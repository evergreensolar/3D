// PM Surya Ghar subsidy, savings & payback, and EMI — all driven by admin settings (no scheme values in code).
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

export interface FinanceView {
  gross: number;
  subsidy: number;
  subsidyEligible: boolean;
  net: number;
  yearlyUnits: number;
  monthlyUnits: number;
  yearlySaving: number;
  monthlySaving: number;
  paybackYears: number | null;
  emi: { monthly: number; months: number; ratePct: number; downPayment: number; loan: number } | null;
}

/** EMI for a loan: P·r·(1+r)^n / ((1+r)^n − 1), r monthly. */
export function emi(loan: number, ratePct: number, months: number): number {
  if (loan <= 0 || months <= 0) return 0;
  const r = ratePct / 1200;
  if (r === 0) return roundRupee(loan / months);
  const f = Math.pow(1 + r, months);
  return roundRupee((loan * r * f) / (f - 1));
}

export function financeFor(res: PriceResult, s: EngineSettings, o: { panelIsDcr: boolean; tariff?: number | null }): FinanceView {
  const gross = res.tax.inclusive;
  const subsidyEligible = s.subsidy.enabled && (!s.subsidy.requiresDcr || o.panelIsDcr);
  const subsidy = subsidyEligible ? Math.min(subsidyFor(res.dcKwp, s.subsidy), gross) : 0;
  const net = gross - subsidy;
  const yearlyUnits = Math.round(res.dcKwp * s.savings.unitsPerKwpPerDay * 365);
  const tariff = o.tariff && o.tariff > 0 ? o.tariff : s.savings.tariff;
  const yearlySaving = roundRupee(yearlyUnits * tariff);
  const downPayment = roundRupee((net * s.emi.downPaymentPct) / 100);
  const loan = net - downPayment;
  return {
    gross, subsidy, subsidyEligible, net,
    yearlyUnits, monthlyUnits: Math.round(yearlyUnits / 12),
    yearlySaving, monthlySaving: roundRupee(yearlySaving / 12),
    paybackYears: s.savings.enabled && yearlySaving > 0 ? Math.round((net / yearlySaving) * 10) / 10 : null,
    emi: s.emi.enabled ? { monthly: emi(loan, s.emi.ratePct, s.emi.months), months: s.emi.months, ratePct: s.emi.ratePct, downPayment, loan } : null,
  };
}
