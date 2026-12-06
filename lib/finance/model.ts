// Electricity-bill savings of a rooftop system for the customer: units generated against the units used,
// the bill before and after solar, savings a month / year / over the system's life, and the CO2 it avoids.
// No system price here: the price is agreed by sales later. Pure functions; generation comes from the
// design's energy estimate.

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
}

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

export interface FinanceYear { year: number; generation: number; billWithout: number; billWith: number; saving: number; cumulative: number }

export interface FinanceResult {
  kwp: number;
  firstYearUnits: number;
  /** Generation as a share of the yearly use, % (null without consumption). */
  offsetPct: number | null;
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
  co2TonnesYear: number;
  co2TonnesLife: number;
  treesEquivalent: number;
  coalTonnesLife: number;
  years: FinanceYear[];
  /** Month by month in the first year. */
  months: { month: number; generation: number; use: number | null; billWithout: number | null; billWith: number | null; saving: number }[];
}

/**
 * @param kwp          system size (DC)
 * @param monthlyKwh   expected first-year generation of each month (12 values)
 */
export function computeFinance(inp: FinanceInputs, kwp: number, monthlyKwh: number[]): FinanceResult {
  const f = { ...DEFAULT_FINANCE, ...inp };
  const years = Math.max(1, Math.min(40, Math.round(f.years)));
  const gen1 = monthlyKwh.reduce((a, b) => a + b, 0);
  const use = f.monthlyUnits && f.monthlyUnits > 0 ? f.monthlyUnits : null;

  const rows: FinanceYear[] = [];
  let cumulative = 0;
  for (let y = 1; y <= years; y++) {
    const generation = gen1 * Math.pow(1 - f.degradationPct / 100, y - 1);
    const tariff = f.tariff * Math.pow(1 + f.tariffEscalationPct / 100, y - 1);
    let billWithout: number, billWith: number;
    if (use) {
      // net metering: units carry forward inside the year; the year's surplus is paid at the export rate
      const yearUse = use * 12;
      billWithout = yearUse * tariff;
      billWith = Math.max(0, yearUse - generation) * tariff - Math.max(0, generation - yearUse) * f.exportRate;
    } else {
      billWithout = generation * tariff;
      billWith = 0;
    }
    const saving = billWithout - billWith;
    cumulative += saving;
    rows.push({ year: y, generation: Math.round(generation), billWithout: Math.round(billWithout), billWith: Math.round(billWith), saving: Math.round(saving), cumulative: Math.round(cumulative) });
  }
  const lifeUnits = rows.reduce((s, r) => s + r.generation, 0);
  const first = rows[0];
  return {
    kwp,
    firstYearUnits: Math.round(gen1),
    offsetPct: use ? Math.round((gen1 / (use * 12)) * 1000) / 10 : null,
    billNow: use ? Math.round(use * f.tariff) : null,
    billAfter: use ? Math.round(first.billWith / 12) : null,
    firstYearSaving: first.saving,
    monthlySaving: Math.round(first.saving / 12),
    totalSaving: Math.round(cumulative),
    billWithoutTotal: Math.round(rows.reduce((s, r) => s + r.billWithout, 0)),
    billWithTotal: Math.round(rows.reduce((s, r) => s + r.billWith, 0)),
    surplusUnits: use ? Math.max(0, Math.round(gen1 - use * 12)) : 0,
    co2TonnesYear: Math.round((gen1 * GRID_KG_CO2_PER_KWH) / 100) / 10,
    co2TonnesLife: Math.round((lifeUnits * GRID_KG_CO2_PER_KWH) / 1000),
    treesEquivalent: Math.round((gen1 * GRID_KG_CO2_PER_KWH) / KG_CO2_PER_TREE_YEAR),
    coalTonnesLife: Math.round((lifeUnits * KG_COAL_PER_KWH) / 1000),
    years: rows,
    months: monthlyKwh.map((g, i) => {
      const bw = use ? Math.round(use * f.tariff) : null;
      // bill with solar in that month; negative = credit for units sent to the grid
      const bt = use ? Math.round(Math.max(0, use - g) * f.tariff - Math.max(0, g - use) * f.exportRate) : null;
      return { month: i + 1, generation: Math.round(g), use, billWithout: bw, billWith: bt, saving: use ? bw! - bt! : Math.round(g * f.tariff) };
    }),
  };
}

/** ₹ in the Indian grouping, e.g. ₹1,25,000. */
export const inr = (x: number) => `₹${Math.round(x).toLocaleString("en-IN")}`;
/** ₹ in lakh for big amounts (≥ 1 lakh). */
export const inrShort = (x: number) => (Math.abs(x) >= 100000 ? `₹${(x / 100000).toFixed(2)} lakh` : inr(x));
