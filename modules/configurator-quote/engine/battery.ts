// Battery backup in the quotation: one CHOICE slot ("battery") whose options are battery banks. A battery needs an
// inverter that can charge it (a hybrid inverter, or for lead-acid an off-grid PCU), so the engine moves the inverter
// to a hybrid one of the same brand when it can (pricing.ts). Prices are set by an admin only: an option the Library
// sync or the seed created carries spec.awaitingPrice and is never offered until an admin saves a price.
import type { CatalogOption, PriceResult } from "./types";

export const BATTERY_SLOT = "battery";

/** The option has no admin-set price yet (seeded / synced battery, synced hybrid inverter): not offered to anyone. */
export const isAwaitingPrice = (o: Pick<CatalogOption, "spec"> | undefined | null) => o?.spec?.awaitingPrice === true;

/** Nominal kWh of a battery option (0 for "no battery"). */
export const batteryKwh = (o: Pick<CatalogOption, "spec"> | undefined | null) => {
  const v = Number(o?.spec?.kwh ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
};

/** An option that is a real battery (needs an inverter that can charge it). */
export const isBatteryOption = (o: Pick<CatalogOption, "spec"> | undefined | null) => !!o && (batteryKwh(o) > 0 || o.spec?.needsHybrid === true);

const familyOf = (o: Pick<CatalogOption, "spec"> | undefined) => String(o?.spec?.family ?? "");

/** An inverter option that can take a battery: spec.hybrid (Library hybrids and PCUs, the seeded hybrid inverters),
 *  or an older catalogue's "hybrid" family. */
export const isHybridInverter = (o: Pick<CatalogOption, "spec"> | undefined | null) =>
  !!o && (o.spec?.hybrid === true || familyOf(o) === "hybrid" || /-hybrid$/.test(familyOf(o)));

/** An off-grid PCU (charges lead-acid; never exports). */
export const isPcu = (o: Pick<CatalogOption, "spec"> | undefined | null) => o?.spec?.topology === "off-grid-pcu";

/**
 * Whether this inverter can run this battery: the battery bus (48 V class "LV" or high-voltage "HV") and the chemistry
 * must match when both options say them; a PCU only takes a battery marked pcuOk (lead-acid).
 */
export function batteryFits(inv: Pick<CatalogOption, "spec">, bat: Pick<CatalogOption, "spec">): boolean {
  if (!isHybridInverter(inv)) return false;
  const iBus = inv.spec.batBus, bBus = bat.spec.bus;
  if (typeof iBus === "string" && typeof bBus === "string" && iBus !== bBus) return false;
  const chems = inv.spec.batChems, chem = bat.spec.chem;
  if (Array.isArray(chems) && chems.length && typeof chem === "string" && !chems.includes(chem)) return false;
  if (isPcu(inv) && bat.spec.pcuOk !== true) return false;
  return true;
}

/** Years until a battery is due for replacement: the option's own figure, else 10 for lithium (LFP), 5 for lead-acid. */
export function replaceYearOf(o: Pick<CatalogOption, "spec">): number {
  const own = Number(o.spec.replaceYear ?? 0);
  if (Number.isFinite(own) && own >= 1) return Math.round(own);
  return String(o.spec.chem ?? "LFP") === "LFP" ? 10 : 5;
}

/** Usable kWh: the option's figure, else kWh × depth of discharge (LFP 90 %, lead-acid 50 %). */
export function usableKwhOf(o: Pick<CatalogOption, "spec">): number {
  const u = Number(o.spec.usableKwh ?? 0);
  if (Number.isFinite(u) && u > 0) return u;
  const dod = Number(o.spec.dodPct ?? (String(o.spec.chem ?? "LFP") === "LFP" ? 90 : 50));
  return Math.round(batteryKwh(o) * dod) / 100;
}

/** Hours of backup at a steady 1 kW (fans, lights, TV, Wi-Fi): the option's figure, else usable kWh ÷ 1 kW, one decimal. */
export function backupHoursOf(o: Pick<CatalogOption, "spec">): number {
  const h = Number(o.spec.backupHrsAt1kW ?? 0);
  if (Number.isFinite(h) && h > 0) return h;
  return Math.round(usableKwhOf(o) * 10) / 10;
}

/** What the priced result says about the chosen battery (set only when a battery is chosen). */
export function batteryPick(o: CatalogOption, amount: number): NonNullable<PriceResult["battery"]> {
  const warrantyYears = Number(o.spec.warrantyYears ?? 0);
  return {
    optionKey: o.key, kwh: batteryKwh(o), usableKwh: usableKwhOf(o), chem: String(o.spec.chem ?? "LFP"),
    backupHrsAt1kW: backupHoursOf(o), replaceYear: replaceYearOf(o), amount,
    ...(warrantyYears > 0 ? { warrantyYears } : {}),
  };
}

/**
 * "Waiting for a price" (spec.awaitingPrice): seeded and Library-synced batteries and hybrid inverters are not offered
 * to anyone until an admin saves a price. Saving a changed price above ₹0 (terms or per-package amounts) clears the flag (the price screens also drop
 * it when the admin presses Save on a price). A battery is never offered at ₹0: with no price above 0 it keeps waiting.
 */
export function applyAwaitingPrice(slotKey: string, spec: Record<string, unknown>, terms: { rate: number }[], before?: unknown, beforeExtra?: unknown) {
  const priced = terms.some((t) => t.rate > 0) || Object.values((spec.extraByPkg ?? {}) as Record<string, unknown>).some((v) => Number(v) > 0);
  // a price saved on the price screen counts too: the terms, or the per-package amounts (PriceWizard saveExtra)
  const changed = before !== undefined && (JSON.stringify(before) !== JSON.stringify(terms) || JSON.stringify(beforeExtra ?? null) !== JSON.stringify(spec.extraByPkg ?? null));
  if (spec.awaitingPrice && priced && changed) delete spec.awaitingPrice;
  if (slotKey === BATTERY_SLOT && isBatteryOption({ spec }) && !priced) spec.awaitingPrice = true;
  if (spec.awaitingPrice !== undefined && spec.awaitingPrice !== true) delete spec.awaitingPrice;
  return spec;
}
