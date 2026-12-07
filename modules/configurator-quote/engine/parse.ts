// Parses the free-text capacity box: "2", "2 kw", "2kW", "2.5 KW", "3 kilowatt", "3000 W",
// "২ কিলোওয়াট", "২.৫ কিঃওঃ", "৩ কেডব্লিউ" (Bengali digits and words).
import { fromBengaliDigits } from "./format";

export type ParseResult =
  | { ok: true; kw: number }
  | { ok: false; error: "EMPTY" | "NOT_A_NUMBER" | "TOO_SMALL" | "TOO_LARGE"; min?: number; max?: number };

// Units are matched loosely on their first letters after removing the Bengali nukta, because "য়" can be
// typed as one code point (U+09DF) or as য + nukta, and NFC keeps it decomposed.
const canonUnit = (u: string) => u.normalize("NFD").replace(/়/g, "").replace(/[.\s:ঃ]/g, "").toLowerCase();
const isKw = (u: string) => /^(k|কি|কে)/.test(u);
const isW = (u: string) => /^(w|ওয)/.test(u) && !/^wh/.test(u);
const isFiller = (u: string) => /^(system|সিস্টেম|er|এর)?$/.test(u);

/** Parses a capacity. Values ≥ 100 with a watt unit (or no unit) are read as watts: "3000" → 3 kW. */
export function parseCapacity(input: string, limits?: { minKw: number; maxKw: number }): ParseResult {
  const raw = fromBengaliDigits(String(input ?? "")).trim();
  if (!raw) return { ok: false, error: "EMPTY" };
  // Comma or danda as the decimal separator ("২,৫" → 2.5).
  const s = raw.replace(/(\d)[,।](\d)/, "$1.$2");
  const m = s.match(/^\s*(\d+(?:\.\d+)?)\s*(.*)$/);
  if (!m) return { ok: false, error: "NOT_A_NUMBER" };
  let value = parseFloat(m[1]);
  if (!Number.isFinite(value)) return { ok: false, error: "NOT_A_NUMBER" };
  const unit = canonUnit(m[2]);
  const kw = isKw(unit);
  const w = !kw && isW(unit);
  // Something like "2 panels" or "abc": not a capacity.
  if (unit && !kw && !w && !isFiller(unit)) return { ok: false, error: "NOT_A_NUMBER" };
  if (w || (!kw && value >= 100)) value = value / 1000;
  value = Math.round(value * 100) / 100;
  if (limits) {
    if (value < limits.minKw) return { ok: false, error: "TOO_SMALL", min: limits.minKw, max: limits.maxKw };
    if (value > limits.maxKw) return { ok: false, error: "TOO_LARGE", min: limits.minKw, max: limits.maxKw };
  }
  if (value <= 0) return { ok: false, error: "TOO_SMALL", min: limits?.minKw, max: limits?.maxKw };
  return { ok: true, kw: value };
}
