// Smart Recommendation: turns the guided questionnaire into a ready configuration with a one-line
// "Why we recommend this" per component. The questions, the rules and every text are admin data
// (ConfiguratorRule rows of type QUESTION / RECOMMEND); only the kW sizing formula is fixed here.
import { fires, type Ctx } from "./conditions";
import { applyPreset, clamp } from "./pricing";
import type { Catalog, ConditionList, RoofType, Selection, Text2 } from "./types";

/** Answer keys the engine understands. Admin questions may add more keys for their own rules. */
export interface Answers {
  monthlyUnits?: number | null;
  monthlyBill?: number | null;
  roofType?: RoofType | null;
  floors?: number | null;
  roofAccess?: "STAIRS" | "OPENING" | "NONE" | null;
  shadeOrTank?: boolean | null;
  walkway?: "YES" | "NO" | "UNSURE" | null;
  phase?: 1 | 3 | null;
  budget?: "GOOD" | "BETTER" | "BEST" | null;
  [key: string]: string | number | boolean | null | undefined;
}

export interface Question {
  key: string;
  text: Text2;
  help?: Text2;
  /** CHOICE: big buttons; NUMBER: numeric keypad. */
  type: "CHOICE" | "NUMBER";
  choices?: { value: string | number | boolean; label: Text2; icon?: string }[];
  unit?: Text2;
  sort: number;
  /** Only ask when these hold (e.g. ask about the walkway only for tin sheds). */
  showIf?: ConditionList;
}

export interface RecommendRule {
  key: string;
  when: ConditionList;
  slotKey: string;
  optionKey: string;
  reason: Text2;
  /** Higher runs later and wins. */
  priority: number;
}

export interface Recommendation {
  selection: Selection;
  presetKey: string | null;
  kwReason: Text2;
  reasons: Record<string, Text2>;
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);

/** Units per kWp per day used to size a system from the bill when Settings has no sizingUnitsPerKwpPerDay. */
export const SIZING_UNITS_PER_KWP_PER_DAY = 3.8;

/** kW from the bill: units ÷ (sizing units per kWp per day × 30), rounded up to the sizing step. */
export function sizeFromUsage(a: Answers, cat: Catalog): { kw: number; reason: Text2 } {
  const s = cat.settings;
  const units = a.monthlyUnits && a.monthlyUnits > 0 ? a.monthlyUnits
    : a.monthlyBill && a.monthlyBill > 0 && s.savings.tariff > 0 ? a.monthlyBill / s.savings.tariff : null;
  if (!units) {
    const kw = clamp(3, s.minKw, s.maxKw);
    return { kw, reason: { en: `A ${kw} kW system suits most homes; tell us your monthly units for an exact size.`, bn: `বেশিরভাগ বাড়ির জন্য ${kw} কিলোওয়াট উপযুক্ত; সঠিক মাপের জন্য মাসিক ইউনিট জানান।` } };
  }
  // Sizing has its own figure (default 3.8, as before), so the P50 generation figure does not change sizes or prices.
  const sizing = s.savings.sizingUnitsPerKwpPerDay ?? SIZING_UNITS_PER_KWP_PER_DAY;
  const perKw = (sizing > 0 ? sizing : SIZING_UNITS_PER_KWP_PER_DAY) * 30;
  const raw = units / perKw;
  const step = s.sizingStepKw > 0 ? s.sizingStepKw : 1;
  const kw = clamp(Math.ceil(raw / step - 1e-6) * step, s.minKw, s.maxKw);
  return {
    kw,
    reason: {
      en: `You use about ${Math.round(units)} units a month. 1 kW makes about ${fmt(perKw)} units a month here, so ${kw} kW covers your bill.`,
      bn: `আপনার মাসে প্রায় ${Math.round(units)} ইউনিট লাগে। এখানে ১ কিলোওয়াট মাসে প্রায় ${fmt(perKw)} ইউনিট তৈরি করে, তাই ${kw} কিলোওয়াট আপনার বিল মেটাবে।`,
    },
  };
}

export function recommend(cat: Catalog, answers: Answers, rules: RecommendRule[]): Recommendation {
  const { kw, reason: kwReason } = sizeFromUsage(answers, cat);
  let selection: Selection = {
    requestedKw: kw,
    floors: answers.floors ?? null,
    roofType: answers.roofType ?? null,
    phase: answers.phase ?? null,
    choices: {},
    inverterMode: "AUTO",
    answers: { ...answers } as Selection["answers"],
  };
  const presetKey = answers.budget ? answers.budget.toLowerCase() : null;
  const preset = presetKey ? cat.presets.find((p) => p.key === presetKey) : undefined;
  if (preset) selection = applyPreset(selection, preset);
  selection.inverterMode = "AUTO"; // the engine sizes the inverter; presets may still pick the family

  const reasons: Record<string, Text2> = {};
  const ctx: Ctx = { answers, roofType: answers.roofType, floors: answers.floors, phase: answers.phase, requestedKw: kw };
  for (const r of [...rules].sort((a, b) => a.priority - b.priority)) {
    if (!fires(ctx, r.when)) continue;
    if (!cat.options.some((o) => o.slotKey === r.slotKey && o.key === r.optionKey)) continue;
    selection.choices[r.slotKey] = r.optionKey;
    reasons[r.slotKey] = r.reason;
  }
  return { selection, presetKey: preset?.key ?? null, kwReason, reasons };
}
