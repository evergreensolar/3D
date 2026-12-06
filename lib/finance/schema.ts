// Validation of the saved tariff / consumption inputs (API input).
import { z } from "zod";

const n = (min: number, max: number) => z.number().finite().min(min).max(max);

export const financeSchema = z.object({
  tariff: n(0, 50),
  tariffEscalationPct: n(0, 20),
  monthlyUnits: n(0, 1e7).nullable().optional(),
  exportRate: n(0, 50),
  degradationPct: n(0, 5),
  years: z.number().int().min(5).max(40),
});
