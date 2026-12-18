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
  // metering and battery (all optional: inputs saved before them stay valid and mean annual net metering)
  meteringMode: z.enum(["NET", "NET_BILLING", "GROSS"]).optional(),
  backupValuePerKwh: n(0, 200).optional(),
  /** ₹; only an admin's value is kept (the route ignores it from anyone else). */
  batteryReplaceCost: n(0, 1e8).nullable().optional(),
});
