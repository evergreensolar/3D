/** "VIKRAM SOLAR LIMITED" (the maker's PAN file) and "Vikram Solar" (the Library) are one maker. */
export const equipmentMake = (make: string) => (/^vikram solar\b/i.test(make.trim()) ? "Vikram Solar" : make);

/** Two Library entries with the same key are the same equipment: capitals, spaces around and the maker's long name don't matter. */
export const equipmentKey = (e: { make?: unknown; model?: unknown }) =>
  `${equipmentMake(String(e.make ?? "")).trim().toLowerCase()}|${String(e.model ?? "").trim().toLowerCase()}`;
