// Money and number formatting (Indian grouping: ₹1,75,000) with optional Bengali digits.

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

export const toBengaliDigits = (s: string) => s.replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
export const fromBengaliDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

/** Whole rupees, rounding half away from zero (so +₹0.5 → ₹1 and −₹0.5 → −₹1, symmetric for savings). */
export function roundRupee(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const r = Math.sign(x) * Math.round(Math.abs(x));
  return r === 0 ? 0 : r; // no −0
}

/** 175000 → "1,75,000" (Indian grouping). */
export function groupIndian(n: number): string {
  const neg = n < 0;
  const s = String(Math.abs(Math.round(n)));
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  return (neg ? "-" : "") + grouped;
}

export interface FormatOpts { bengaliDigits?: boolean }

/** ₹1,75,000 */
export function inr(n: number, o: FormatOpts = {}): string {
  const g = groupIndian(Math.abs(roundRupee(n)));
  const s = `${n < 0 ? "−" : ""}₹${g}`;
  return o.bengaliDigits ? toBengaliDigits(s) : s;
}

/** +₹7,000 / −₹4,500 / ₹0 */
export function inrSigned(n: number, o: FormatOpts = {}): string {
  const r = roundRupee(n);
  if (r === 0) return inr(0, o);
  const s = `${r > 0 ? "+" : "−"}₹${groupIndian(Math.abs(r))}`;
  return o.bengaliDigits ? toBengaliDigits(s) : s;
}

/** Number with up to `dp` decimals, trailing zeros dropped. */
export function num(n: number, dp = 2, o: FormatOpts = {}): string {
  const s = String(Number(n.toFixed(dp)));
  return o.bengaliDigits ? toBengaliDigits(s) : s;
}
