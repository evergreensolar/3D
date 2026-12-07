// Bill of materials for "Convert to project / order": every selected option (and the package itself)
// maps to one or more ERP material codes with a quantity rule, so PVERP stock and procurement keep working.
import { findOption } from "./pricing";
import type { BomMaterial, Catalog, PriceResult } from "./types";

export interface BomLine { code: string; name: string; qty: number; uom: string; source: string }

function qtyOf(m: BomMaterial, r: PriceResult): number {
  const q = m.per === "PANEL" ? m.qty * r.panelCount
    : m.per === "KW" ? m.qty * r.dcKwp
    : m.per === "METRE" ? m.qty * r.cableM
    : m.per === "FLOOR" ? m.qty * r.extraFloors
    : m.qty;
  return Math.round(q * 100) / 100;
}

export function buildBom(cat: Catalog, r: PriceResult): BomLine[] {
  const out = new Map<string, BomLine>();
  const add = (m: BomMaterial, source: string) => {
    const qty = qtyOf(m, r);
    if (qty <= 0) return;
    const prev = out.get(m.code);
    if (prev) prev.qty = Math.round((prev.qty + qty) * 100) / 100;
    else out.set(m.code, { code: m.code, name: m.name, qty, uom: m.uom ?? (m.per === "METRE" ? "m" : "nos"), source });
  };
  const pkg = cat.packages.find((p) => p.key === r.packageKey);
  for (const m of pkg?.erpMaterials ?? []) add(m, `package:${pkg!.key}`);
  for (const [slotKey, optionKey] of Object.entries(r.choices)) {
    for (const m of findOption(cat, slotKey, optionKey)?.erpMaterials ?? []) add(m, `${slotKey}:${optionKey}`);
  }
  // LA mast extension (raised structures, or entered by staff for the site)
  if (r.la && r.la.metres > 0) add({ code: "LA-EXTENDER", name: `Lightning arrester extender, ${r.la.unitM} m`, qty: r.la.units, per: "UNIT", uom: "pc" }, "la:extension");
  // free gifts the quote unlocked (zero price; the store issues them with the order)
  for (const o of r.offers ?? []) if (o.unlocked && o.erpCode) add({ code: o.erpCode, name: `Free gift: ${o.gift.en}`, qty: 1, per: "UNIT", uom: "nos" }, `offer:${o.key}`);
  return [...out.values()];
}

/** Options without a material mapping (shown as a warning before converting). */
export function unmappedChoices(cat: Catalog, r: PriceResult): string[] {
  return Object.entries(r.choices).filter(([s, k]) => !(findOption(cat, s, k)?.erpMaterials?.length)).map(([s, k]) => `${s}:${k}`);
}
