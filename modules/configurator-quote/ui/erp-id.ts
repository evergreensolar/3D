// PVERP product ids on catalogue options (admin screens). The BOM sent to the ERP uses erpMaterials[].code.
/** The PVERP product id of an option: what the BOM sends to the ERP (null = not entered yet; the portal's own
 *  made-up code does not count). */
export const erpIdOf = (o: { spec?: Record<string, unknown> | null; erpMaterials?: unknown }) => {
  const id = (o.spec as { erpProductId?: unknown } | null | undefined)?.erpProductId;
  return typeof id === "string" && id.trim() ? id.trim() : null;
};

/** Sets the ERP product id: the first material line's code (a new line when there is none). */
export function withErpId<T extends { spec?: Record<string, unknown> | null; erpMaterials?: unknown; nameEn?: string }>(o: T, id: string, per: "PANEL" | "UNIT"): T {
  const code = id.trim();
  const spec = { ...(o.spec ?? {}) };
  if (code) spec.erpProductId = code; else delete spec.erpProductId;
  const mats = Array.isArray(o.erpMaterials) ? [...(o.erpMaterials as { code: string; name: string; qty: number; per: string }[])] : [];
  if (code) {
    if (mats.length) mats[0] = { ...mats[0], code };
    else mats.push({ code, name: o.nameEn ?? code, qty: 1, per });
  }
  return { ...o, spec, erpMaterials: mats.length ? mats : null };
}

