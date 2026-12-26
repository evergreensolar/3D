// Savings figures of a project from its saved inputs and the design's energy estimate.
import type { Project } from "@prisma/client";
import type { EnergyEstimate } from "@/lib/energy/model";
import type { BatteryResult } from "@/lib/engineering/types";
import { batterySplit, computeFinance, DEFAULT_FINANCE, storageFor, type FinanceInputs, type FinanceResult, type FinanceStorage } from "./model";

export function financeInputs(p: Pick<Project, "finance">): FinanceInputs | null {
  return p.finance ? { ...DEFAULT_FINANCE, ...(p.finance as unknown as Partial<FinanceInputs>) } : null;
}

/** First-year generation of each month, kWh (cleaned panels, P50: expected in an average year). */
export function monthlyKwh(est: EnergyEstimate | null, kwp: number | null) {
  if (!est || !kwp) return null;
  // the months are rounded figures; scale them to add up to the yearly P50, so savings use the headline units exactly
  const sum = est.months.reduce((s, m) => s + m.clean, 0);
  const k = sum > 0 && est.annual?.clean > 0 ? est.annual.clean / sum : 1;
  return est.months.map((m) => m.clean * k * kwp);
}

/**
 * Savings from the saved finance inputs. `est` is per kWp; `kwp` is the size the figures are for — pass the final
 * estimate's (lib/engineering/yield.ts finalEstimate: the kWp in the design's strings) so the savings use the same
 * units a year as every other figure. Without it, the project's system size. `asApproved`: a version approved with
 * the earlier savings keeps them (lib/processing/server.ts savingsAsApproved).
 */
export function projectFinance(p: Pick<Project, "finance" | "systemSizeKw">, est: EnergyEstimate | null, kwp?: number | null, battery?: BatteryResult | null, asApproved = false): { inputs: FinanceInputs; result: FinanceResult } | null {
  const inputs = financeInputs(p);
  const size = kwp && kwp > 0 ? kwp : p.systemSizeKw;
  const months = monthlyKwh(est, size);
  if (!inputs || !months || !size) return null;
  return { inputs, result: computeFinance(inputs, size, months, financeStorage(inputs, est, size, battery, asApproved)) };
}

/**
 * The self-use split for the savings: the design's battery simulation when it has a battery; otherwise, only when the
 * metering is not annual net metering, the PV profile against a home load shape (net metering needs no split, so the
 * savings of an on-grid design stay exactly as before).
 */
export function financeStorage(inputs: Pick<FinanceInputs, "meteringMode" | "monthlyUnits">, est: EnergyEstimate | null, kwp: number | null, battery?: BatteryResult | null, asApproved = false): FinanceStorage | null {
  return storageFor(inputs, profileOf(est), kwp, batterySplit(battery), asApproved);
}

/** The estimate's typical-day profile (per kWp) for the savings' self-use split. */
export const profileOf = (est: EnergyEstimate | null) => (est?.profile?.length ? { perKwp: est.profile, hours: est.hours, days: est.months.map((m) => m.days) } : null);
