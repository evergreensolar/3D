// Savings figures of a project from its saved inputs and the design's energy estimate.
import type { Project } from "@prisma/client";
import type { EnergyEstimate } from "@/lib/energy/model";
import { computeFinance, DEFAULT_FINANCE, type FinanceInputs, type FinanceResult } from "./model";

export function financeInputs(p: Pick<Project, "finance">): FinanceInputs | null {
  return p.finance ? { ...DEFAULT_FINANCE, ...(p.finance as unknown as Partial<FinanceInputs>) } : null;
}

/** First-year generation of each month, kWh (cleaned panels). */
export function monthlyKwh(est: EnergyEstimate | null, kwp: number | null) {
  return est && kwp ? est.months.map((m) => m.clean * kwp) : null;
}

export function projectFinance(p: Pick<Project, "finance" | "systemSizeKw">, est: EnergyEstimate | null): { inputs: FinanceInputs; result: FinanceResult } | null {
  const inputs = financeInputs(p);
  const months = monthlyKwh(est, p.systemSizeKw);
  if (!inputs || !months || !p.systemSizeKw) return null;
  return { inputs, result: computeFinance(inputs, p.systemSizeKw, months) };
}
