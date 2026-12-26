// Electricity-bill savings of a rooftop system for the customer: units generated against the units used,
// the bill before and after solar, savings a month / year / over the system's life, and the CO2 it avoids.
// No system price here: the price is agreed by sales later. Pure functions; generation comes from the
// design's energy estimate.
//
// Metering: NET (annual net metering, the default and the formula used before metering modes existed), NET_BILLING
// (imports bought at the tariff, exports paid at the export rate, settled month by month: the self-use split comes from
// the design's battery simulation, else from the PV profile against a home load shape) and GROSS (all generation sold at
// the export rate, all use bought at the tariff). A battery adds a separate backup value (critical load carried in
// power cuts × ₹ per unit of the diesel set / inverter-battery it replaces) and its replacement in the life year.
import { loadProfile, SLOT_H, SLOTS, type LoadShape } from "@/lib/energy/loadprofile";

export interface FinanceInputs {
  /** Current energy charge, ₹ per unit (kWh). */
  tariff: number;
  /** Yearly rise in the tariff, %. */
  tariffEscalationPct: number;
  /** Average units used per month (from the bill). Optional: without it all generation counts as saving. */
  monthlyUnits?: number | null;
  /** Rate paid for units sent to the grid beyond the year's use (net metering), ₹ per unit. */
  exportRate: number;
  /** Yearly panel degradation, %. */
  degradationPct: number;
  years: number;
  /** How the DISCOM settles the units; missing = "NET" (annual net metering). */
  meteringMode?: MeteringMode;
  /** Value of a unit of critical load the battery carries in a power cut (₹; diesel set / inverter-battery cost avoided). Default 25. */
  backupValuePerKwh?: number;
  /** Cost of replacing the battery (₹), set by an admin only; missing / null = not counted. */
  batteryReplaceCost?: number | null;
}

export type MeteringMode = "NET" | "NET_BILLING" | "GROSS";
export const METERING_LABEL: Record<MeteringMode, string> = {
  NET: "Net metering (yearly)",
  NET_BILLING: "Net billing (import at tariff, export at export rate)",
  GROSS: "Gross metering (all solar sold)",
};
export const DEFAULT_BACKUP_VALUE_PER_KWH = 25;

/**
 * Self-use split from the design (optional). `months`: per month, the share of the PV used on site (directly or through
 * the battery, solar share only) and the share exported (0–1). `battery`: what the battery adds outside the bill.
 */
export interface FinanceStorage {
  months?: { selfShare: number; exportShare: number; /** Share of the year's use in this month (more in summer); missing = 1/12. */ useShare?: number }[] | null;
  /** "battery" = the design's battery simulation; "profile" = PV profile against a home load shape, no battery. */
  source: "battery" | "profile";
  battery?: { usableKwh: number; replaceYear: number; backupHours: number; outageServedKwh: number } | null;
  /** The design has no grid at all (OFF_GRID): no import, no export, no bill — solar units used are valued at the tariff. */
  offGrid?: boolean;
  /** The design cannot export (solar PCU, or an export limit of 0 kW): surplus PV is lost, never credited, whatever the metering. */
  noExport?: boolean;
  /** Part of the surplus is lost to an export limit above 0 kW. */
  exportLimited?: boolean;
  /** A version approved with the earlier savings (SAVINGS_REV): kept as approved (the same use every month, lost units counted). */
  asApproved?: boolean;
}

/** How the units are settled when the design itself rules out the metering: no grid, or no export. */
export type Settlement = "OFF_GRID" | "NO_EXPORT";

export const DEFAULT_FINANCE: FinanceInputs = {
  tariff: 7.5,
  tariffEscalationPct: 3,
  monthlyUnits: null,
  exportRate: 2.5,
  degradationPct: 0.5,
  years: 25,
};

/** India grid emission factor (CEA CO2 baseline database), kg CO2 per kWh. */
export const GRID_KG_CO2_PER_KWH = 0.716;
/** CO2 a grown tree takes up in a year, kg. */
export const KG_CO2_PER_TREE_YEAR = 21;
/** Coal burnt for a unit in an Indian thermal plant, kg. */
export const KG_COAL_PER_KWH = 0.62;

export interface FinanceYear {
  year: number; generation: number; billWithout: number; billWith: number; saving: number; cumulative: number;
  /** With a battery: backup value that year, battery replacement paid that year, and the running total of saving + backup − replacement. */
  backupValue?: number; replacement?: number; netCumulative?: number;
}

/** What a battery adds outside the bill (present only for a design with a battery). */
export interface FinanceBattery {
  usableKwh: number;
  backupHours: number;
  /** Critical-load units carried in power cuts a year, their value a year and over the period. */
  backupUnits: number;
  backupValueYear: number;
  backupValueTotal: number;
  /** Life year of the battery, the years it is replaced in and the total cost (0 when no cost is set). */
  replaceYear: number;
  replacementYears: number[];
  replacementCost: number | null;
  replacementTotal: number;
  /** Bill saving + backup value − replacements over the period. */
  netBenefitTotal: number;
}

export interface FinanceResult {
  kwp: number;
  firstYearUnits: number;
  /** Generation as a share of the yearly use, % (null without consumption). With a battery: only the units used or sent to the grid, the lost ones cover nothing. */
  offsetPct: number | null;
  /** With a battery: the units used on site and sent to the grid in the first year (what offsetPct is made of). */
  coveredUnits?: number;
  /** Monthly bill (energy charge) today, without and with solar (null without consumption). */
  billNow: number | null;
  billAfter: number | null;
  firstYearSaving: number;
  monthlySaving: number;
  totalSaving: number;
  /** Bills over the period without solar (the cost of not going solar) and with it. */
  billWithoutTotal: number;
  billWithTotal: number;
  /** Units sent to the grid beyond the year's use, first year. */
  surplusUnits: number;
  /** CO2, trees and coal: of the units that replace other power (with a battery: those used or sent to the grid). */
  co2TonnesYear: number;
  co2TonnesLife: number;
  treesEquivalent: number;
  coalTonnesLife: number;
  years: FinanceYear[];
  /** Month by month in the first year. */
  months: { month: number; generation: number; use: number | null; billWithout: number | null; billWith: number | null; saving: number }[];
  /** Present only when not on net metering or with a self-use split: the mode and the first year's split (units). */
  meteringMode?: MeteringMode;
  split?: { selfUsedUnits: number; exportedUnits: number; importedUnits: number | null; from: "battery" | "profile" | "monthly" };
  battery?: FinanceBattery;
  /**
   * Present only when the design rules out the metering (off-grid, or no export): every month is settled on its own,
   * nothing is exported or credited; off-grid nothing is bought either ("bill with solar" = the units solar cannot
   * supply, valued at the tariff). `meteringMode` is then left out.
   */
  settlement?: Settlement;
}

/**
 * @param kwp          system size (DC)
 * @param monthlyKwh   expected first-year generation of each month (12 values)
 */
export function computeFinance(inp: FinanceInputs, kwp: number, monthlyKwh: number[], storage?: FinanceStorage | null): FinanceResult {
  const f = { ...DEFAULT_FINANCE, ...inp };
  const years = Math.max(1, Math.min(40, Math.round(f.years)));
  const gen1 = monthlyKwh.reduce((a, b) => a + b, 0);
  const use = f.monthlyUnits && f.monthlyUnits > 0 ? f.monthlyUnits : null;
  const mode: MeteringMode = f.meteringMode ?? "NET";
  // the self-use split per month: the design's (battery simulation or PV profile), else each month netted on its own
  const shares = storage?.months?.length === 12 ? storage.months : null;
  const splitFrom: "battery" | "profile" | "monthly" = shares ? storage!.source : "monthly";
  // the design rules out export (and off-grid, import): settle month by month at the tariff, exports worth nothing
  const settle: Settlement | null = storage?.offGrid ? "OFF_GRID" : storage?.noExport ? "NO_EXPORT" : null;
  // the split was worked out on a use that follows the seasons: the bills take the same use for each month
  const usedOnly = !!settle && !storage?.asApproved;
  // on a grid with a battery: what the export limit, power cuts and the battery itself lose never reaches the meter
  const reaching = shares && storage!.source === "battery" && !settle && !storage!.asApproved ? shares.map((s) => clamp01(clamp01(s.selfShare) + clamp01(s.exportShare))) : null;
  const metered = reaching ? monthlyKwh.map((g, m) => g * reaching[m]) : monthlyKwh;
  const metered1 = metered.reduce((a, b) => a + b, 0);
  const useOf = (m: number) => {
    const sh = storage?.asApproved ? undefined : shares?.[m]?.useShare;
    return use && sh !== undefined ? use * 12 * clamp01(sh) : use;
  };
  /** One month under NET_BILLING / GROSS (or a settlement): [bill without solar, bill with solar, self-used, exported, imported]. */
  const monthBill = (m: number, g: number, tariff: number): [number, number, number, number, number | null] => {
    const use = useOf(m);
    if (settle) {
      const sh = shares?.[m];
      const self = sh ? g * clamp01(sh.selfShare) : use ? Math.min(g, use) : g;
      const selfUsed = use ? Math.min(use, self) : self;
      if (!use) return [selfUsed * tariff, 0, selfUsed, 0, null];
      const rest = use - selfUsed;
      return [use * tariff, rest * tariff, selfUsed, 0, settle === "OFF_GRID" ? null : rest];
    }
    if (mode === "GROSS") g *= reaching?.[m] ?? 1;
    if (mode === "GROSS") return use ? [use * tariff, use * tariff - g * f.exportRate, 0, g, use] : [0, -g * f.exportRate, 0, g, null];
    const sh = shares?.[m];
    const self = sh ? g * clamp01(sh.selfShare) : use ? Math.min(g, use) : g;
    const selfUsed = use ? Math.min(use, self) : self;
    const exp = sh ? g * clamp01(sh.exportShare) : Math.max(0, g - selfUsed);
    if (!use) return [selfUsed * tariff, -exp * f.exportRate, selfUsed, exp, null];
    const imp = use - selfUsed;
    return [use * tariff, imp * tariff - exp * f.exportRate, selfUsed, exp, imp];
  };

  const rows: FinanceYear[] = [];
  let cumulative = 0;
  let used1 = 0, usedLife = 0; // units used on site, first year and over the period (settlements only)
  let meteredLife = 0;
  for (let y = 1; y <= years; y++) {
    const deg = Math.pow(1 - f.degradationPct / 100, y - 1);
    const generation = gen1 * deg, atMeter = metered1 * deg;
    meteredLife += atMeter;
    const tariff = f.tariff * Math.pow(1 + f.tariffEscalationPct / 100, y - 1);
    let billWithout: number, billWith: number;
    if (mode !== "NET" || settle) {
      billWithout = 0; billWith = 0;
      monthlyKwh.forEach((g, m) => { const b = monthBill(m, g * deg, tariff); billWithout += b[0]; billWith += b[1]; usedLife += b[2]; if (y === 1) used1 += b[2]; });
    } else if (use) {
      // net metering: units carry forward inside the year; the year's surplus is paid at the export rate
      const yearUse = use * 12;
      billWithout = yearUse * tariff;
      billWith = Math.max(0, yearUse - atMeter) * tariff - Math.max(0, atMeter - yearUse) * f.exportRate;
    } else {
      billWithout = atMeter * tariff;
      billWith = 0;
    }
    const saving = billWithout - billWith;
    cumulative += saving;
    rows.push({ year: y, generation: Math.round(generation), billWithout: Math.round(billWithout), billWith: Math.round(billWith), saving: Math.round(saving), cumulative: Math.round(cumulative) });
  }
  // units that replace other power: all that reach the meter; without export only the used ones (the rest is lost)
  const units1 = usedOnly ? used1 : metered1, lifeUnits = usedOnly ? usedLife : reaching ? meteredLife : rows.reduce((s, r) => s + r.generation, 0);
  const first = rows[0];

  // battery: backup value every year, replacement at the end of each life (cost only when an admin set it)
  let battery: FinanceBattery | undefined;
  const sb = storage?.battery;
  if (sb) {
    const perKwh = f.backupValuePerKwh ?? DEFAULT_BACKUP_VALUE_PER_KWH;
    const backupValueYear = Math.max(0, sb.outageServedKwh) * Math.max(0, perKwh);
    const ry = Math.max(1, Math.round(sb.replaceYear));
    const cost = f.batteryReplaceCost && f.batteryReplaceCost > 0 ? f.batteryReplaceCost : null;
    const replacementYears: number[] = [];
    for (let y = ry; y < years; y += ry) replacementYears.push(y);
    let net = 0;
    rows.forEach((r) => {
      const rep = cost && replacementYears.includes(r.year) ? cost : 0;
      net += r.saving + backupValueYear - rep;
      r.backupValue = Math.round(backupValueYear);
      r.replacement = Math.round(rep);
      r.netCumulative = Math.round(net);
    });
    battery = {
      usableKwh: Math.round(sb.usableKwh * 100) / 100, backupHours: Math.round(sb.backupHours * 10) / 10,
      backupUnits: Math.round(sb.outageServedKwh), backupValueYear: Math.round(backupValueYear), backupValueTotal: Math.round(backupValueYear * years),
      replaceYear: ry, replacementYears, replacementCost: cost, replacementTotal: Math.round((cost ?? 0) * replacementYears.length),
      netBenefitTotal: Math.round(net),
    };
  }
  // the first year's split (not for plain net metering without a design split: nothing new to show)
  let split: FinanceResult["split"];
  if (mode !== "NET" || shares || settle) {
    let su = 0, ex = 0, im = 0;
    monthlyKwh.forEach((g, m) => {
      const b = mode === "NET" && !settle ? monthBillNet(g, shares![m], useOf(m)) : monthBill(m, g, f.tariff);
      su += b[2]; ex += b[3]; im += b[4] ?? 0;
    });
    split = { selfUsedUnits: Math.round(su), exportedUnits: Math.round(ex), importedUnits: use && settle !== "OFF_GRID" ? Math.round(im) : null, from: mode === "GROSS" && !settle ? "monthly" : splitFrom };
  }
  return {
    kwp,
    firstYearUnits: Math.round(gen1),
    offsetPct: use ? Math.round((units1 / (use * 12)) * 1000) / 10 : null,
    ...(usedOnly || reaching ? { coveredUnits: Math.round(units1) } : {}),
    billNow: use ? Math.round(use * f.tariff) : null,
    billAfter: use ? Math.round(first.billWith / 12) : null,
    firstYearSaving: first.saving,
    monthlySaving: Math.round(first.saving / 12),
    totalSaving: Math.round(cumulative),
    billWithoutTotal: Math.round(rows.reduce((s, r) => s + r.billWithout, 0)),
    billWithTotal: Math.round(rows.reduce((s, r) => s + r.billWith, 0)),
    surplusUnits: use && !settle ? Math.max(0, Math.round(metered1 - use * 12)) : 0,
    co2TonnesYear: Math.round((units1 * GRID_KG_CO2_PER_KWH) / 100) / 10,
    co2TonnesLife: Math.round((lifeUnits * GRID_KG_CO2_PER_KWH) / 1000),
    treesEquivalent: Math.round((units1 * GRID_KG_CO2_PER_KWH) / KG_CO2_PER_TREE_YEAR),
    coalTonnesLife: Math.round((lifeUnits * KG_COAL_PER_KWH) / 1000),
    years: rows,
    months: monthlyKwh.map((g, i) => {
      if (mode !== "NET" || settle) {
        const b = monthBill(i, g, f.tariff);
        const bw = use ? Math.round(b[0]) : null, bt = use ? Math.round(b[1]) : null;
        return { month: i + 1, generation: Math.round(g), use: use ? Math.round(useOf(i)!) : use, billWithout: bw, billWith: bt, saving: Math.round(b[0] - b[1]) };
      }
      const bw = use ? Math.round(use * f.tariff) : null, at = metered[i];
      // bill with solar in that month; negative = credit for units sent to the grid
      const bt = use ? Math.round(Math.max(0, use - at) * f.tariff - Math.max(0, at - use) * f.exportRate) : null;
      return { month: i + 1, generation: Math.round(g), use, billWithout: bw, billWith: bt, saving: use ? bw! - bt! : Math.round(at * f.tariff) };
    }),
    ...(mode !== "NET" && !settle ? { meteringMode: mode } : {}),
    ...(split ? { split } : {}),
    ...(settle ? { settlement: settle } : {}),
    ...(battery ? { battery } : {}),
  };
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
/** Under net metering the split is information only: [_, _, self-used, exported, imported]. */
function monthBillNet(g: number, sh: { selfShare: number; exportShare: number }, use: number | null): [number, number, number, number, number | null] {
  const self = g * clamp01(sh.selfShare), selfUsed = use ? Math.min(use, self) : self;
  return [0, 0, selfUsed, g * clamp01(sh.exportShare), use ? use - selfUsed : null];
}

/**
 * Self-use split of a PV system without a battery (PVsyst §2.3, E_user = min(PV, load) every half-hour): the design's
 * typical-day AC profile (kW per kWp at `hours`) against a home / shop load shape of `monthlyUnits`.
 */
export function profileSplit(o: { perKwp: number[][]; hours: number[]; kwp: number; monthlyUnits: number; shape?: LoadShape; days?: number[] }): FinanceStorage | null {
  if (!(o.kwp > 0) || !(o.monthlyUnits > 0) || o.perKwp.length !== 12) return null;
  const lp = loadProfile({ monthlyUnits: o.monthlyUnits, shape: o.shape ?? "RESIDENTIAL", seasonal: true }, o.days);
  const months = o.perKwp.map((row, m) => {
    const pv = new Array<number>(SLOTS).fill(0);
    row.forEach((p, i) => {
      const s = Math.round((o.hours[i] ?? 5 + i * SLOT_H) / SLOT_H);
      if (s >= 0 && s < SLOTS) pv[s] += Math.max(0, p) * o.kwp * SLOT_H;
    });
    const tot = pv.reduce((a, b) => a + b, 0);
    const self = pv.reduce((a, x, s) => a + Math.min(x, lp.months[m].slots[s]), 0);
    const useShare = (lp.months[m].dailyKwh * lp.months[m].days) / lp.annualKwh;
    return tot > 0 ? { selfShare: self / tot, exportShare: 1 - self / tot, useShare } : { selfShare: 0, exportShare: 0, useShare };
  });
  return { months, source: "profile" };
}

/**
 * The self-use split for the savings: the battery's (when the design has one); otherwise, only off annual net metering,
 * the PV profile against a home load shape. Annual net metering needs no split, so an on-grid design's savings stay as before.
 */
export function storageFor(inputs: Pick<FinanceInputs, "meteringMode" | "monthlyUnits">, profile: { perKwp: number[][]; hours: number[]; days?: number[] } | null, kwp: number | null, battery: FinanceStorage | null, asApproved = false): FinanceStorage | null {
  if (battery) return asApproved ? { ...battery, asApproved } : battery;
  if ((inputs.meteringMode ?? "NET") === "NET" || !profile?.perKwp.length || !kwp || !inputs.monthlyUnits) return null;
  const s = profileSplit({ perKwp: profile.perKwp, hours: profile.hours, kwp, monthlyUnits: inputs.monthlyUnits, days: profile.days });
  return s && asApproved ? { ...s, asApproved } : s;
}

/** The battery simulation's split and backup figures for the savings (null without a simulation). */
export function batterySplit(b: {
  usableKwh: number; backupHoursGuaranteed: number; life: { years: number };
  /** false = off-grid design; exportAllowed false = PCU or a 0 kW export limit (missing = grid with export, as before). */
  grid?: boolean; exportAllowed?: boolean;
  sim: { months: { pvKwh: number; exportKwh: number; selfConsumptionPct: number; loadKwh?: number }[]; annual: { outageServedKwh: number; unusedKwh?: number } } | null;
} | null | undefined): FinanceStorage | null {
  if (!b) return null;
  const load = b.sim?.months.reduce((s, m) => s + (m.loadKwh ?? 0), 0) ?? 0;
  return {
    source: "battery",
    months: b.sim?.months.length === 12 ? b.sim.months.map((m) => ({ selfShare: m.selfConsumptionPct / 100, exportShare: m.pvKwh > 0 ? m.exportKwh / m.pvKwh : 0, ...(load > 0 && m.loadKwh !== undefined ? { useShare: m.loadKwh / load } : {}) })) : null,
    // off-grid every unit served is already valued at the tariff in the saving: no separate backup value (no double count)
    battery: { usableKwh: b.usableKwh, replaceYear: Math.max(1, Math.floor(b.life.years)), backupHours: b.backupHoursGuaranteed, outageServedKwh: b.grid === false ? 0 : b.sim?.annual.outageServedKwh ?? 0 },
    ...(b.grid === false ? { offGrid: true } : b.exportAllowed === false ? { noExport: true } : (b.sim?.annual.unusedKwh ?? 0) >= 1 ? { exportLimited: true } : {}),
  };
}

/** First-year units that neither the site nor the grid gets, on a grid with export and a battery (0 otherwise). */
export const lostUnits = (r: FinanceResult) => (r.settlement || r.coveredUnits === undefined ? 0 : Math.max(0, r.firstYearUnits - r.coveredUnits));
export const LOST_TO = "in the battery, over an export limit, or in a power cut with the battery full";

/** ₹ in the Indian grouping, e.g. ₹1,25,000. */
export const inr = (x: number) => `₹${Math.round(x).toLocaleString("en-IN")}`;
/** ₹ in lakh for big amounts (≥ 1 lakh). */
export const inrShort = (x: number) => (Math.abs(x) >= 100000 ? `₹${(x / 100000).toFixed(2)} lakh` : inr(x));
