// The one loss list a customer sees: the design's loss chain in seven lines (eight with bifacial panels that get light
// from below) and one total. The report's generation page, the Generation and Electrical tabs of the online design, the
// team pages and the PVERP package all take their figures from here, so no two places show different losses.
// Isomorphic (no DOM, no node).
import { chainFactor, type LossKey, type LossStep } from "./losschain";

/** Each step of the chain belongs to exactly one group. */
export const SUMMARY_GROUPS: { id: "shade" | "glass" | "rear" | "heat" | "dc" | "ac" | "grid"; label: string; short: string; keys: LossKey[] }[] = [
  { id: "shade", label: "Shade from the roof and its surroundings", short: "shade", keys: ["farShade", "nearShade", "shadeElec"] },
  { id: "glass", label: "Glass reflection and dust", short: "glass and dust", keys: ["iam", "soiling"] },
  { id: "rear", label: "Light on the rear side of the panels (bifacial)", short: "rear side", keys: ["bifacial"] },
  { id: "heat", label: "Heat (panels make less when hot)", short: "heat", keys: ["temperature"] },
  { id: "dc", label: "Panels and DC wiring (weak sun, settling, mismatch, cables)", short: "panels and DC wiring", keys: ["irrLevel", "spectral", "quality", "lid", "mismatch", "mismatchStrings", "dcOhmic"] },
  { id: "ac", label: "Inverter and AC wiring", short: "inverter and AC wiring", keys: ["invEff", "invClip", "invVoltage", "invThreshold", "invNight", "acOhmic"] },
  { id: "grid", label: "Grid availability (outages, trips, upkeep)", short: "grid outages", keys: ["unavailability"] },
];

export const LOSS_START_LABEL = "Sunlight on the panels (what a perfect system would make)";
export const LOSS_END_LABEL = "Units at your meter, average year (P50)";
export const LOSS_TOTAL_LABEL = "All losses together";
export const LOSS_SHARE_NOTE = "Each loss is a share of what is left after the ones above it, so the lines do not simply add up to the total.";

export interface LossSummary {
  /** kWh per kWp a year: the sunlight on the panels, and the units at the meter. */
  start: number; end: number;
  /** `pct`: the group's share of what reached it (negative = a gain); `after`: what is left after it, kWh per kWp. */
  rows: { id: (typeof SUMMARY_GROUPS)[number]["id"]; label: string; short: string; pct: number; after: number }[];
  /** Everything between the two, % of the start (1 − performance ratio), from the chain itself: one figure on every page. */
  totalPct: number;
}

/** A group's loss from the chain, % (negative = a gain). */
const groupPct = (chain: LossStep[], keys: LossKey[]) => (1 - chain.filter((s) => keys.includes(s.key)).reduce((t, s) => t * chainFactor(s), 1)) * 100;

/** `p50`: the year's own unrounded figure, so the last line is the same number as everywhere else. Null without a chain. */
export function lossSummary(chain: LossStep[] | null | undefined, p50?: number): LossSummary | null {
  const at = (key: LossKey) => chain?.find((s) => s.key === key);
  const gi = at("globInc"), eg = at("eGrid");
  if (!chain || !gi || !eg || !(gi.value > 0)) return null;
  const end = p50 ?? eg.value;
  let v = gi.value;
  const groups = SUMMARY_GROUPS.filter((g) => g.id !== "rear" || Math.abs(at("bifacial")?.pct ?? 0) >= 0.05);
  const rows = groups.map((g, i) => {
    const pct = groupPct(chain, g.keys);
    // the array's and the meter's energy are the chain's own values, not the product of rounded percentages
    v = i === groups.length - 1 ? end : g.id === "dc" ? at("eArray")?.value ?? v * (1 - pct / 100) : v * (1 - pct / 100);
    return { id: g.id, label: g.label, short: g.short, pct, after: v };
  });
  return { start: gi.value, rows, end, totalPct: (1 - eg.value / gi.value) * 100 };
}

/**
 * One decimal, a half rounded up, as every page prints a loss. The chain keeps two decimals, so a step such as 7.85 sits
 * right between two figures and plain rounding would print 7.8 on one page and 7.9 on another.
 */
export const round1 = (x: number) => (Math.sign(x) * Math.round(Math.abs(x) * 10 + 1e-6)) / 10;
export const text1 = (x: number) => round1(x).toFixed(1);

/** A step's loss in % of what reached it, gains negative. */
export const stepLoss = (s: Pick<LossStep, "kind" | "pct">) => (s.kind === "gain" ? -s.pct : s.kind === "loss" ? s.pct : 0);

/** A loss as every page prints it: −3.0 % for a loss, +3.9 % for a gain, 0.0 % for nothing. */
export function lossPctText(pct: number) {
  const x = round1(pct);
  return x === 0 ? "0.0 %" : `${x > 0 ? "−" : "+"}${Math.abs(x).toFixed(1)} %`;
}

/** The year's heat loss (%), the chain's temperature step; null without a chain. */
export function heatLossPct(chain: LossStep[] | null | undefined): number | null {
  const s = chain?.find((x) => x.key === "temperature");
  return s ? s.pct : null;
}

/** The year's shade loss (%): the light blocked and, with `strings`, what the strings are held back; null without a chain. */
export function shadeLossPct(chain: LossStep[] | null | undefined, strings = true): number | null {
  return chain?.some((s) => s.key === "nearShade") ? groupPct(chain, SUMMARY_GROUPS[0].keys.filter((k) => strings || k !== "shadeElec")) : null;
}
