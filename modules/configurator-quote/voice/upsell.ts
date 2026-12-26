// The upgrades the review screen still suggests: add-ons left on their basic choice (see UPSELL), and an economy
// inverter brand. Each comes with its price difference from the same pure engine the server uses (the server
// prices the quote again on save, so this figure is for display only).
import { findOption, price, type Catalog, type PriceResult, type Selection } from "../engine";
import { ECONOMY_INVERTERS, UPSELL, inverterVoiceBrand } from "./scripts";

export interface Upsell { slot: string; to: string | null; delta: number | null }

// "Not needed" upgrades (high-rise frame, ESE arrester) are still offered: they are worth having, not required.
const ok = (s: string | undefined) => s !== undefined && s !== "HIDDEN" && s !== "INCOMPATIBLE";

/** `run`: where prices come from (the server on the customer's page; undefined = on its way). Default: the engine here. */
export function upsells(cat: Catalog, selection: Selection, result: PriceResult, brandName: (key?: string | null) => string | undefined,
  run?: (s: Selection, opt: { discount: PriceResult["discount"] }) => PriceResult | null | undefined): Upsell[] {
  const out: Upsell[] = [];
  const locked = new Set(result.lines.filter((l) => l.locked).map((l) => l.slotKey));
  const inv = findOption(cat, "inverter", result.choices.inverter);
  if (inv && !locked.has("inverter") && ECONOMY_INVERTERS.includes(inverterVoiceBrand(brandName(inv.brandKey), inv.spec.family))) {
    const better = cat.options.some((o) => o.slotKey === "inverter" && ok(result.optionStatus.inverter?.[o.key])
      && !ECONOMY_INVERTERS.includes(inverterVoiceBrand(brandName(o.brandKey), o.spec.family)));
    if (better) out.push({ slot: "inverter", to: null, delta: null });
  }
  for (const [slot, u] of Object.entries(UPSELL)) {
    if (locked.has(slot) || !u.basic.includes(result.choices[slot] ?? "")) continue;
    if (!findOption(cat, slot, u.upgrade) || !ok(result.optionStatus[slot]?.[u.upgrade])) continue;
    const s: Selection = { ...selection, choices: { ...selection.choices, [slot]: u.upgrade } };
    let r: PriceResult | null | undefined;
    const opt = { discount: result.discount }; // the same discount on both sides of the difference
    if (run) r = run(s, opt);
    else { try { r = price(cat, s, opt); } catch { r = null; /* not possible with this selection */ } }
    if (r === undefined) { out.push({ slot, to: u.upgrade, delta: null }); continue; } // price on its way: shown without it
    if (!r || r.choices[slot] !== u.upgrade) continue;
    out.push({ slot, to: u.upgrade, delta: r.total - result.total });
  }
  return out;
}
