// "What you changed" — compares two priced results slot by slot (before finalizing, and in version history).
import { BATTERY_SLOT } from "./battery";
import type { PriceResult } from "./types";

export interface Change {
  kind: "option" | "panels" | "floors" | "kw" | "discount" | "total";
  slotKey?: string;
  from: string | number | null;
  to: string | number | null;
  /** ₹ effect of this change on the total. */
  delta: number;
}

export function diffResults(a: PriceResult, b: PriceResult): Change[] {
  const out: Change[] = [];
  if (a.dcKwp !== b.dcKwp) out.push({ kind: "kw", from: a.dcKwp, to: b.dcKwp, delta: 0 });
  if (a.panelCount !== b.panelCount) out.push({ kind: "panels", from: a.panelCount, to: b.panelCount, delta: b.extraPanels.amount - a.extraPanels.amount + (b.basePrice - a.basePrice) });
  if (a.floors !== b.floors) out.push({ kind: "floors", from: a.floors, to: b.floors, delta: 0 });
  const keys = new Set([...Object.keys(a.choices), ...Object.keys(b.choices)]);
  for (const k of keys) {
    const la = a.lines.find((l) => l.slotKey === k);
    const lb = b.lines.find((l) => l.slotKey === k);
    const changed = a.choices[k] !== b.choices[k];
    const delta = (lb?.amount ?? 0) - (la?.amount ?? 0);
    // a quote priced before the battery slot existed has no battery choice: "no battery" at ₹0 then is no change
    if (k === BATTERY_SLOT && delta === 0 && ((a.choices[k] === undefined && !b.battery) || (b.choices[k] === undefined && !a.battery))) continue;
    if (changed || delta !== 0) out.push({ kind: "option", slotKey: k, from: a.choices[k] ?? null, to: b.choices[k] ?? null, delta });
  }
  const da = a.discount?.amount ?? 0, db = b.discount?.amount ?? 0;
  if (da !== db) out.push({ kind: "discount", from: da, to: db, delta: da - db });
  return out;
}
