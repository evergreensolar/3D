// The pricing engine. Pure and deterministic: the same catalogue + selection always gives the same
// result, in the browser (instant optimistic total) and on the server (the authority — the browser never
// sends a price). See docs/3d-quotation/README.md §Pricing for worked examples.
//
//   total = basePackagePrice(tier)
//         + Σ slot lines        line = cost(selected option, actual qty) − cost(baseline option, included qty)
//         + extra panels        (panels − baseline panels) × package.extraPanelRate
//         − discount            (staff only, within the role's limit)
import { BATTERY_SLOT, batteryFits, batteryPick, isAwaitingPrice, isBatteryOption, isHybridInverter, isPcu } from "./battery";
import { all, fires, type Ctx } from "./conditions";
import { roundRupee } from "./format";
import { pickInverter } from "./inverter";
import { designsFor, pickDesign } from "./structure";
import type {
  CalcPart, Catalog, CatalogOption, CatalogPackage, CatalogSlot, LaExtension, OfferRule, OfferStatus, OptionStatus, PriceLine, PriceResult, PriceTerm, Selection, StructurePick, Warning,
} from "./types";

const EPS = 1e-9;
const r2 = (x: number) => Math.round(x * 100) / 100;
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Quantities one cost is measured against. */
interface Qty { panels: number; dcKwp: number; extraFloors: number; cableM: number; skuQty: number }

const UNIT: Record<PriceTerm["type"], CalcPart["unit"]> = {
  FIXED: "unit", PER_PANEL: "panel", PER_KW: "kW", PER_FLOOR: "floor", PER_METRE: "m", DELTA_VS_BASELINE_SKU: "unit",
};

function qtyFor(t: PriceTerm, q: Qty): number {
  switch (t.type) {
    case "FIXED": return 1;
    case "PER_PANEL": return q.panels;
    case "PER_KW": return q.dcKwp;
    case "PER_FLOOR": return q.extraFloors;
    case "PER_METRE": return q.cableM;
    case "DELTA_VS_BASELINE_SKU": return q.skuQty;
  }
}

/** Absolute cost of an option for the given quantities, with the parts for the explainer. */
export function optionCost(o: CatalogOption | undefined, q: Qty, side: CalcPart["side"], isPanelSlot: boolean): { amount: number; parts: CalcPart[] } {
  if (!o) return { amount: 0, parts: [] };
  let amount = 0;
  const parts: CalcPart[] = [];
  for (const t of o.terms) {
    const qty = qtyFor(t, q);
    const a = qty * t.rate;
    amount += a;
    if (t.rate !== 0) {
      parts.push({
        side, type: t.type, qty: r2(qty), rate: t.rate, amount: roundRupee(a), label: t.label,
        unit: t.type === "DELTA_VS_BASELINE_SKU" && isPanelSlot ? "panel" : UNIT[t.type],
      });
    }
  }
  return { amount, parts };
}

export const optionsOf = (cat: Catalog, slotKey: string) =>
  cat.options.filter((o) => o.slotKey === slotKey).sort((a, b) => a.sort - b.sort || a.key.localeCompare(b.key));

export const findOption = (cat: Catalog, slotKey: string, key: string | undefined | null) =>
  key ? cat.options.find((o) => o.slotKey === slotKey && o.key === key) : undefined;

export const panelSlot = (cat: Catalog) => cat.slots.find((s) => s.kind === "PANEL");
export const inverterSlot = (cat: Catalog) => cat.slots.find((s) => s.kind === "INVERTER");
export const wpOf = (o: CatalogOption | undefined) => Number(o?.spec?.wp ?? 0);

/** Configurable package for a DC kWp: the largest tier at or below it (the smallest tier when below all). */
/** The panel count whose watt-peak is nearest the size (on an exact tie, the fewer panels). */
export function nearestCount(kw: number, wp: number): number {
  return Math.max(1, Math.ceil((kw * 1000) / wp - 0.5 - EPS));
}

export function tierFor(cat: Catalog, kwp: number): CatalogPackage {
  const tiers = cat.packages.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => packageSize(cat, a) - packageSize(cat, b));
  if (!tiers.length) throw new Error("No configurable package is set up");
  let pick = tiers[0];
  for (const t of tiers) if (packageSize(cat, t) <= kwp + EPS) pick = t;
  return pick;
}

/** The kW a configurable package stands for: its "Size kW", unless that cannot be its size at all (a slip such as
 *  22 typed for 2.2, far from what its panels make): then the kWp of its panels. A fixed kit keeps its own size. */
export function packageSize(cat: Catalog, p: CatalogPackage): number {
  if (p.type !== "CONFIGURABLE") return p.kwTier;
  const kwp = packageKwp(cat, p);
  return kwp > 0 && Math.abs(kwp - p.kwTier) > Math.max(0.6, p.kwTier * 0.25) ? r2(kwp) : p.kwTier;
}

/**
 * The price line of the standard packages by watt-peak. Each package is a point (its panels × the Wp of its
 * panel → its price); between two packages the price runs in a straight line, and past the ends it carries on
 * at the slope of the nearest stretch. So a system of a given kWp has one price, however it was reached.
 */
/** Size of a configurable package in kWp: its panels × the Wp of its own panel. When that panel is no longer in the
 *  catalogue (hidden, renamed), the Wp of another package's panel stands in, so the package keeps its place. */
export function packageKwp(cat: Catalog, p: CatalogPackage): number {
  const pk = panelSlot(cat)?.key ?? "panels";
  const own = (x: CatalogPackage) => wpOf(cat.options.find((o) => o.key === x.defaults[pk] && o.slotKey === pk));
  let w = own(p);
  if (!(w > 0)) for (const x of cat.packages) { if (x.type === "CONFIGURABLE" && own(x) > 0) { w = own(x); break; } }
  return w > 0 && p.baselinePanelCount > 0 ? (p.baselinePanelCount * w) / 1000 : p.kwTier;
}

/** Problems in the package list that make sizes in between come out wrong (for the admin price screen). */
export function packageProblems(cat: Catalog): { key: string; kw: number; text: string; fixPanel?: string }[] {
  const pk = panelSlot(cat)?.key ?? "panels";
  const list = cat.packages.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => a.kwTier - b.kwTier);
  const out: { key: string; kw: number; text: string; fixPanel?: string }[] = [];
  // The panel most packages are priced on: a package on another panel prices every panel against that one instead
  // (a dearer panel there makes the standard panel and upgrades all come out at the package price).
  const uses = new Map<string, number>();
  for (const p of list) if (p.defaults[pk]) uses.set(p.defaults[pk], (uses.get(p.defaults[pk]) ?? 0) + 1);
  const ranked = [...uses].sort((a, b) => b[1] - a[1]);
  const common = ranked[0] && ranked[0][1] >= 2 && (!ranked[1] || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : undefined;
  const nameOf = (k: string) => cat.options.find((o) => o.slotKey === pk && o.key === k)?.name.en ?? k;
  if (common && cat.options.some((o) => o.slotKey === pk && o.key === common)) {
    for (const p of list) if (p.defaults[pk] && p.defaults[pk] !== common) out.push({ key: p.key, kw: p.kwTier, fixPanel: common, text: `its panel is "${nameOf(p.defaults[pk])}", the other packages use "${nameOf(common)}" — other panels are priced against the package's own panel, so a dearer one here makes cheaper panels and upgrades all cost the package price` });
  }
  let prev: { kwp: number; price: number; kw: number } | null = null;
  for (const p of list) {
    const own = cat.options.find((o) => o.slotKey === pk && o.key === p.defaults[pk]);
    const kwp = packageKwp(cat, p);
    if (!own) out.push({ key: p.key, kw: p.kwTier, text: `its panel "${p.defaults[pk] ?? "—"}" is not in the panel list (hidden or removed) — choose its panel again` });
    if (Math.abs(kwp - p.kwTier) > Math.max(0.6, p.kwTier * 0.25)) out.push({ key: p.key, kw: p.kwTier, text: `size ${p.kwTier} kW but its panels make ${r2(kwp)} kWp — check "Size kW" and "Panels in the package"` });
    if (prev && kwp <= prev.kwp + 0.005) out.push({ key: p.key, kw: p.kwTier, text: `its panels (${r2(kwp)} kWp) are not more than the ${prev.kw} kW package's (${r2(prev.kwp)} kWp)` });
    if (prev && p.basePrice <= prev.price) out.push({ key: p.key, kw: p.kwTier, text: `its price is not more than the ${prev.kw} kW package's` });
    prev = { kwp, price: p.basePrice, kw: p.kwTier };
  }
  return out;
}

export function sizeCurve(cat: Catalog) {
  const pts: { kwp: number; price: number; pkg: CatalogPackage }[] = [];
  const pk = panelSlot(cat)?.key ?? "panels";
  const all = cat.packages.filter((x) => x.type === "CONFIGURABLE");
  const anchor = cat.settings.sizeAnchor ? all.find((x) => x.key === cat.settings.sizeAnchor) : undefined;
  let perPanel = 0, anchorWp = 0;
  for (const p of anchor ? [anchor] : all) {
    const po = cat.options.find((o) => o.key === p.defaults[pk] && o.slotKey === pk);
    const w = wpOf(po);
    if (anchor) { anchorWp = w; perPanel = Number(po?.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")?.rate ?? 0) + p.extraPanelRate; }
    const kwp = packageKwp(cat, p);
    if (kwp > 0 && !pts.some((x) => Math.abs(x.kwp - kwp) < 0.01)) pts.push({ kwp, price: p.basePrice, pkg: p });
  }
  pts.sort((a, b) => a.kwp - b.kwp);
  if (!pts.length) throw new Error("No configurable package is set up");
  const at = (kwp: number) => {
    // one standard kit: every panel more or less costs the kit panel's price + cable and installation
    if (anchor && anchorWp > 0 && perPanel > 0) return Math.max(0, roundRupee(pts[0].price + (((kwp - pts[0].kwp) * 1000) / anchorWp) * perPanel));
    if (pts.length === 1) return roundRupee((pts[0].price * kwp) / pts[0].kwp);
    const hit = pts.find((x) => Math.abs(x.kwp - kwp) < 0.005);
    if (hit) return hit.price;
    let i = pts.findIndex((x) => x.kwp > kwp);
    i = i === -1 ? pts.length - 1 : Math.max(1, i);
    const a = pts[i - 1], b = pts[i];
    const v = a.price + ((b.price - a.price) * (kwp - a.kwp)) / (b.kwp - a.kwp);
    return Math.max(0, Math.round(v / 100) * 100);
  };
  /** The package whose size is closest (the larger one on a tie): its included items apply. */
  const nearest = (kwp: number) => pts.reduce((best, x) => (Math.abs(x.kwp - kwp) <= Math.abs(best.kwp - kwp) + EPS ? x : best), pts[0]).pkg;
  return { points: pts.map(({ kwp, price }) => ({ kwp: r2(kwp), price })), at, nearest };
}

/** Status of each option of a slot for the context (before the current choice is applied). */
function statusesFor(opts: CatalogOption[], ctx: Ctx): Record<string, OptionStatus> {
  const out: Record<string, OptionStatus> = {};
  for (const o of opts) {
    const r = o.rules;
    // no admin-set price yet (a seeded / Library battery or hybrid inverter): never offered
    if (isAwaitingPrice(o)) out[o.key] = "HIDDEN";
    else if (r?.showIf && !all(ctx, r.showIf, false)) out[o.key] = "HIDDEN";
    else if (fires(ctx, r?.incompatibleIf)) out[o.key] = "INCOMPATIBLE";
    else if (fires(ctx, r?.recommendIf)) out[o.key] = "RECOMMENDED";
    else if (fires(ctx, r?.notNeededIf)) out[o.key] = "NOT_NEEDED";
    else out[o.key] = "AVAILABLE";
  }
  return out;
}
const selectable = (s: OptionStatus | undefined) => s !== undefined && s !== "HIDDEN" && s !== "INCOMPATIBLE";

export interface PriceOptions {
  /** Staff discount (₹, positive). Role limits are enforced by the server before calling. */
  discount?: { amount: number; reason: string } | null;
}

export function price(cat: Catalog, sel: Selection, opt: PriceOptions = {}): PriceResult {
  const s = cat.settings;
  const warnings: Warning[] = [];
  const pSlot = panelSlot(cat);
  if (!pSlot) throw new Error("The catalogue has no panel slot");

  // ---- 1. capacity and package
  let requestedKw = Number(sel.requestedKw);
  if (!Number.isFinite(requestedKw) || requestedKw < s.minKw - EPS || requestedKw > s.maxKw + EPS) {
    warnings.push({ code: "KW_OUT_OF_RANGE", severity: "error", vars: { min: s.minKw, max: s.maxKw } });
    requestedKw = clamp(Number.isFinite(requestedKw) ? requestedKw : s.minKw, s.minKw, s.maxKw);
  }
  const kit = sel.packageKey ? cat.packages.find((p) => p.key === sel.packageKey && p.type === "FIXED_KIT") : undefined;
  if (sel.packageKey && !kit && !cat.packages.some((p) => p.key === sel.packageKey)) warnings.push({ code: "PACKAGE_UNKNOWN", severity: "warn" });
  const locked = new Set(kit?.lockedSlots ?? []);
  const prelim = kit ?? tierFor(cat, requestedKw);

  // ---- 2. panels → DC kWp → tier
  const panelOpts = optionsOf(cat, pSlot.key);
  const baseCtx: Ctx = {
    roofType: sel.roofType ?? undefined, phase: sel.phase ?? undefined, answers: sel.answers ?? {},
    packageType: prelim.type, kwTier: packageSize(cat, prelim), requestedKw,
  };
  const optionStatus: PriceResult["optionStatus"] = {};
  optionStatus[pSlot.key] = statusesFor(panelOpts, baseCtx);
  let panelKey = locked.has(pSlot.key) ? prelim.defaults[pSlot.key] : (sel.choices[pSlot.key] ?? prelim.defaults[pSlot.key]);
  if (!selectable(optionStatus[pSlot.key][panelKey])) {
    const fallback = selectable(optionStatus[pSlot.key][prelim.defaults[pSlot.key]]) ? prelim.defaults[pSlot.key]
      : panelOpts.find((o) => selectable(optionStatus[pSlot.key][o.key]))?.key;
    if (!fallback) throw new Error("No panel option is available");
    if (sel.choices[pSlot.key]) warnings.push({ code: "OPTION_RESET", slotKey: pSlot.key, severity: "info" });
    panelKey = fallback;
  }
  const panel = findOption(cat, pSlot.key, panelKey)!;
  const wp = wpOf(panel);
  if (!(wp > 0)) throw new Error(`Panel option ${panel.key} has no Wp`);

  const countLocked = !!kit && locked.has(pSlot.key);
  let panelCountAuto = countLocked || sel.panelCount == null;
  // asked for exactly a package's size with that package's own panel: the package's own panel count
  const asked = kit ? undefined : cat.packages.find((x) => x.type === "CONFIGURABLE" && Math.abs(packageSize(cat, x) - requestedKw) < 0.005);
  const askedOwn = asked && asked.baselinePanelCount > 0 && Math.abs(packageKwp(cat, asked) * 1000 - asked.baselinePanelCount * wp) < 0.5 ? asked.baselinePanelCount : null;
  let panelCount = countLocked ? kit!.baselinePanelCount
    : sel.panelCount != null ? Math.round(sel.panelCount) : askedOwn ?? nearestCount(asked ? packageKwp(cat, asked) : requestedKw, wp);
  if (panelCount < s.minPanels || panelCount > s.maxPanels) {
    if (sel.panelCount != null && !countLocked) warnings.push({ code: "PANELS_OUT_OF_RANGE", severity: "warn", vars: { min: s.minPanels, max: s.maxPanels } });
    panelCount = clamp(panelCount, s.minPanels, s.maxPanels);
    panelCountAuto = panelCountAuto && sel.panelCount == null;
  }
  // The smallest system the company builds is its smallest package: never fewer panels than the count nearest its
  // watt-peak (the same rule as the automatic count: 2.46 kWp of 4 × 615 → 4 × 550 = 2.2 is allowed, not held at 5).
  let panelFloor: number | undefined;
  if (!kit) {
    const sizes = cat.packages.filter((x) => x.type === "CONFIGURABLE").map((x) => packageKwp(cat, x)).filter((x) => x > 0);
    if (sizes.length) {
      const minKwp = Math.min(...sizes);
      panelFloor = nearestCount(minKwp, wp);
      if (panelCount < panelFloor) {
        if (sel.panelCount != null) warnings.push({ code: "BELOW_MIN_SYSTEM", slotKey: pSlot.key, severity: "warn", vars: { kw: r2(minKwp), panels: panelFloor } });
        panelCount = panelFloor;
      }
    }
  }
  // "PACKAGE" pricing: the size picks one package. A panel count the customer sets is priced in one way whatever size
  // was asked first: of the packages whose limits allow the count, the one whose own size is nearest (on a tie the
  // smaller one, with panels added); when no package's limits allow it, the nearest package all the same. The count is
  // held only past the largest package's limit (and the smallest system, above).
  const mode = s.sizePricing ?? "WP";
  let panelRange: PriceResult["panelRange"];
  let extraEq = 0;
  let inPkg = prelim;
  if (!kit && mode === "PACKAGE") {
    const tiers = cat.packages.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => packageSize(cat, a) - packageSize(cat, b));
    const rangeOf = (p: CatalogPackage) => {
      const baseWp = wpOf(findOption(cat, pSlot.key, p.defaults[pSlot.key])) || wp;
      const lim = s.panelLimits?.[p.key] ?? { less: 1, more: 1 };
      // the package's own panel: its own count; another panel: the count whose watt-peak is nearest what the package's
      // own panels make (5 kW of 9 × 550 = 4.95 kWp with 615 Wp → 8 = 4.92 kWp, not 9 = 5.54 kWp)
      const auto = panelKey === p.defaults[pSlot.key] ? p.baselinePanelCount : nearestCount(packageKwp(cat, p), wp);
      const min = Math.max(1, Math.min(auto, Math.ceil(((p.baselinePanelCount - Math.max(0, lim.less)) * baseWp) / wp - EPS)));
      const max = Math.max(auto, Math.floor(((p.baselinePanelCount + Math.max(0, lim.more)) * baseWp) / wp + EPS));
      return { auto, min: Math.max(min, Math.min(panelFloor ?? 1, max)), max, baseWp };
    };
    let r = rangeOf(inPkg);
    if (sel.panelCount == null) panelCount = r.auto;
    else {
      const kwpNow = (panelCount * wp) / 1000;
      const near = (list: CatalogPackage[]) => list.reduce((a, b) => (Math.abs(packageKwp(cat, b) - kwpNow) < Math.abs(packageKwp(cat, a) - kwpNow) - 0.001 ? b : a));
      const fits = tiers.filter((p) => { const x = rangeOf(p); return panelCount >= x.min && panelCount <= x.max; });
      const last = tiers[tiers.length - 1];
      const best = fits.length ? near(fits) : panelCount > rangeOf(last).max ? last : near(tiers);
      if (best.key !== inPkg.key) {
        warnings.push({ code: "PACKAGE_SHIFT", slotKey: pSlot.key, severity: "info", vars: { from: packageSize(cat, inPkg), to: packageSize(cat, best), panels: panelCount } });
        inPkg = best; r = rangeOf(best);
      }
    }
    const at = tiers.findIndex((p) => p.key === inPkg.key);
    const sizeAt = (i: number) => (tiers[i] ? packageSize(cat, tiers[i]) : undefined);
    panelRange = { min: r.min, max: r.max, nextKw: sizeAt(at + 1), prevKw: sizeAt(at - 1) };
    if (panelCount > r.max && !panelRange.nextKw) { warnings.push({ code: "PACKAGE_PANEL_MAX", slotKey: pSlot.key, severity: "warn", vars: { max: r.max, kw: packageSize(cat, inPkg), next: packageSize(cat, inPkg) } }); panelCount = r.max; }
    if (panelCount < r.min && !panelRange.prevKw) { warnings.push({ code: "PACKAGE_PANEL_MIN", slotKey: pSlot.key, severity: "warn", vars: { min: r.min, kw: packageSize(cat, inPkg), prev: packageSize(cat, inPkg) } }); panelCount = r.min; }
    // cable and installation follow the size: whole package-panels more or less than the package
    extraEq = Math.round((panelCount * wp - inPkg.baselinePanelCount * r.baseWp) / r.baseWp);
  }
  const dcKwp = r2((panelCount * wp) / 1000);
  if (dcKwp > s.maxKw * 1.25 + EPS) warnings.push({ code: "KWP_ABOVE_MAX", severity: "error", vars: { max: s.maxKw } });
  // By watt-peak (default): the size is priced on the line through the package prices, and everything else is
  // compared with the included items at this very size.
  const curve = !kit && mode === "WP" ? sizeCurve(cat) : null;
  // The customer asked for exactly a package's kW and did not change the panel count (or set the package's own count):
  // that package, at its own price — the price list is what a package costs, whatever its panels add up to.
  // (with another panel the size is priced by its watt-peak, so every brand is compared on the same line)
  const exact = curve && asked && !s.sizeAnchor && panelKey === asked.defaults[pSlot.key] && (sel.panelCount == null || panelCount === asked.baselinePanelCount) ? asked : undefined;
  const pkg = kit ?? exact ?? (curve ? curve.nearest(dcKwp) : mode === "PACKAGE" ? inPkg : tierFor(cat, dcKwp));
  const basePrice = exact ? exact.basePrice : curve ? curve.at(dcKwp) : pkg.basePrice;

  // ---- 3. floors and cable
  const floors = clamp(Math.round(sel.floors ?? pkg.includedFloors), 0, 20);
  const extraFloors = Math.max(0, floors - pkg.includedFloors);
  const fx = Number(s.floorExtra?.[pkg.key]?.[String(floors)]);
  const floorDirect = extraFloors > 0 && Number.isFinite(fx) && cat.slots.some((x) => x.key === "building") ? fx : null;
  const cableM = Math.max(5, r2(pkg.includedCableM + (floorDirect != null ? 0 : s.cableMetresPerFloor * (floors - pkg.includedFloors)) + Math.max(0, sel.extraCableM ?? 0)));

  // ---- 4. resolve every slot (rules see the choices of earlier slots)
  const choices: Record<string, string> = { [pSlot.key]: panelKey };
  const ctx: Ctx = { ...baseCtx, packageType: pkg.type, kwTier: packageSize(cat, pkg), dcKwp, panelCount, floors, choice: choices };
  const slots = [...cat.slots].sort((a, b) => a.sort - b.sort || a.key.localeCompare(b.key));
  const iSlot = inverterSlot(cat);
  let inverter: PriceResult["inverter"] = null;

  // ---- 4a. battery: a battery needs an inverter that can charge it. Worked out before the inverter is picked, so the
  // inverter can move to a hybrid one (same brand when it has one). No such inverter: the battery goes back to none.
  const bSlot = cat.slots.find((x) => x.key === BATTERY_SLOT && x.kind === "CHOICE");
  let hybridPool: Set<string> | null = null;
  let batteryBlocked = false;
  if (bSlot && !locked.has(bSlot.key)) {
    const bOpts = optionsOf(cat, bSlot.key);
    const bSt = statusesFor(bOpts, ctx);
    const wantKey = sel.choices[bSlot.key] ?? pkg.defaults[bSlot.key];
    const want = wantKey && selectable(bSt[wantKey]) ? findOption(cat, bSlot.key, wantKey) : undefined;
    if (want && isBatteryOption(want)) {
      const invOpts = iSlot ? optionsOf(cat, iSlot.key) : [];
      const iSt = statusesFor(invOpts, ctx);
      const fit = invOpts.filter((o) => selectable(iSt[o.key]) && batteryFits(o, want));
      const lockedInv = iSlot && locked.has(iSlot.key) ? pkg.defaults[iSlot.key] : null;
      if (!fit.length || (lockedInv && !fit.some((o) => o.key === lockedInv))) {
        batteryBlocked = true;
        warnings.push({ code: "NO_HYBRID_INVERTER", severity: "warn", slotKey: bSlot.key });
      } else {
        // a real hybrid inverter before an off-grid PCU (a PCU never exports to the grid)
        const hybrids = fit.filter((o) => !isPcu(o));
        hybridPool = new Set((hybrids.length ? hybrids : fit).map((o) => o.key));
      }
    }
  }

  for (const slot of slots) {
    if (slot.kind === "PANEL") continue;
    const opts = optionsOf(cat, slot.key);
    if (!opts.length) continue;
    const st = statusesFor(opts, ctx);
    optionStatus[slot.key] = st;
    const def = pkg.defaults[slot.key];
    const isLocked = locked.has(slot.key);

    if (slot.kind === "INVERTER" && !isLocked) {
      const manual = sel.inverterMode === "MANUAL" && sel.choices[slot.key];
      let pool = opts.filter((o) => selectable(st[o.key]));
      let manualKey = manual ? sel.choices[slot.key] : null;
      let familyKey: string | undefined = sel.choices[slot.key] ?? def;
      if (hybridPool) {
        const hp = hybridPool;
        pool = pool.filter((o) => hp.has(o.key));
        if (manualKey && !hp.has(manualKey)) manualKey = null;
        if (!familyKey || !hp.has(familyKey)) {
          // keep the brand the customer chose when it makes a hybrid inverter
          const asked = findOption(cat, slot.key, familyKey);
          familyKey = (asked?.brandKey ? pool.find((o) => o.brandKey === asked.brandKey) : undefined)?.key;
          warnings.push({ code: "BATTERY_NEEDS_HYBRID", severity: "info", slotKey: slot.key });
        }
      }
      const pick = pickInverter(pool, dcKwp, s, {
        manualKey,
        familyOf: familyKey,
        supplyPhase: sel.phase ?? null,
        keep: { key: def, upToKwp: (pkg.baselinePanelCount * (wpOf(findOption(cat, pSlot.key, pkg.defaults[pSlot.key])) || wp)) / 1000 },
      });
      if (!pick) throw new Error("No inverter is available");
      inverter = pick.pick;
      warnings.push(...pick.warnings.map((w) => ({ ...w, slotKey: slot.key })));
      if (pick.pick.auto && st[pick.pick.optionKey] !== "NOT_NEEDED") st[pick.pick.optionKey] = "RECOMMENDED";
      choices[slot.key] = pick.pick.optionKey;
      ctx.inverter = inverterFacts(findOption(cat, slot.key, pick.pick.optionKey));
      continue;
    }

    let want = isLocked ? def : (sel.choices[slot.key] ?? def);
    if (!want || !selectable(st[want])) {
      const fallback = def && selectable(st[def]) ? def : opts.find((o) => selectable(st[o.key]))?.key;
      if (want && sel.choices[slot.key] && fallback !== want) warnings.push({ code: "OPTION_RESET", slotKey: slot.key, severity: "info" });
      want = fallback ?? "";
    }
    if (slot.key === BATTERY_SLOT && slot.kind === "CHOICE" && want && isBatteryOption(findOption(cat, slot.key, want))) {
      // the inverter in the end must be able to charge it (a locked kit inverter, a rule on the inverter …)
      const inv = iSlot ? findOption(cat, iSlot.key, choices[iSlot.key]) : undefined;
      const fits = !batteryBlocked && !!inv && batteryFits(inv, findOption(cat, slot.key, want)!);
      if (!fits) {
        if (!batteryBlocked) warnings.push({ code: "NO_HYBRID_INVERTER", severity: "warn", slotKey: slot.key });
        const none = (o: CatalogOption | undefined) => !!o && selectable(st[o.key]) && !isBatteryOption(o);
        want = none(findOption(cat, slot.key, def)) ? def : opts.find((o) => none(o))?.key ?? "";
      }
    }
    if (want) choices[slot.key] = want;
    if (slot.kind === "INVERTER" && want) {
      const o = findOption(cat, slot.key, want)!;
      const acKw = Number(o.spec.acKw ?? 0);
      inverter = { optionKey: want, acKw, phase: (Number(o.spec.phase) === 3 ? 3 : 1), ratio: acKw ? r2(dcKwp / acKw) : 0, auto: false, requiredPhase: 1, minAcKw: r2(dcKwp / s.dcAcMax) };
      ctx.inverter = inverterFacts(o);
    }
  }

  // ---- 5. price lines
  const basePanel = findOption(cat, pSlot.key, pkg.defaults[pSlot.key]) ?? panel;
  const baseQty = curve ? { panels: panelCount, dcKwp, extraFloors: 0, cableM: pkg.includedCableM }
    : { panels: pkg.baselinePanelCount, dcKwp: r2((pkg.baselinePanelCount * wpOf(basePanel)) / 1000), extraFloors: 0, cableM: pkg.includedCableM };
  const basePanels = curve ? panelCount : pkg.baselinePanelCount;
  const actQty = { panels: panelCount, dcKwp, extraFloors, cableM };
  const lines: PriceLine[] = [];
  const noCredit = !kit && mode === "PACKAGE" && s.panelCredit !== true;
  let structure: StructurePick | null = null;
  for (const slot of slots) {
    const key = choices[slot.key];
    if (!key) continue;
    const isPanel = slot.kind === "PANEL";
    const skuSel = isPanel ? panelCount : 1;
    // by watt-peak: the included panel is counted for the same total Wp (₹ per Wp of one brand against the other)
    const skuBase = !isPanel ? 1 : curve ? (panelCount * wp) / (wpOf(basePanel) || wp) : pkg.baselinePanelCount;
    const selected = findOption(cat, slot.key, key);
    const baseline = findOption(cat, slot.key, pkg.defaults[slot.key]);
    let a = optionCost(selected, { ...actQty, skuQty: skuSel }, "selected", isPanel);
    let b = optionCost(baseline, { ...baseQty, skuQty: skuBase }, "included", isPanel);
    let facts = factsFor(slot, selected, actQty);
    if (floorDirect != null) { // the typed-in amount for this height stands in for every per-floor rate
      for (const c of [a, b]) {
        c.amount -= c.parts.filter((x) => x.type === "PER_FLOOR").reduce((n, x) => n + x.amount, 0);
        c.parts = c.parts.filter((x) => x.type !== "PER_FLOOR");
      }
      if (slot.key === "building") {
        a.amount += floorDirect;
        a.parts.push({ side: "selected", type: "FIXED", floor: true, qty: 1, unit: "unit", rate: floorDirect, amount: roundRupee(floorDirect), label: { en: `Building height G+${floors}: lifting, labour and all accessories`, bn: `বাড়ির উচ্চতা G+${floors}: তোলা, মজুরি ও সব অ্যাক্সেসরিজ` } });
      }
    }
    // Structures with engineered designs are priced per design band, not per panel.
    const selDesigns = designsFor(cat, selected?.key, kit?.key);
    if (selDesigns.length) {
      const pick = pickDesign(selDesigns, panelCount, sel.structureTiers);
      if (pick) {
        const d = selDesigns.find((x) => x.key === pick.designKey)!;
        structure = pick;
        a = { amount: pick.cost, parts: [{ side: "selected", type: "FIXED", qty: 1, unit: "unit", rate: pick.cost, amount: roundRupee(pick.cost), label: d.name }] };
        if (pick.spare > 0) warnings.push({ code: "STRUCTURE_BAND", slotKey: slot.key, severity: "info", vars: { panels: panelCount, max: pick.maxPanels, tiers: pick.tiers } });
        facts = { ...(facts ?? {}), designMaxPanels: pick.maxPanels, tiers: pick.tiers, ...(d.steelKg ? { steelKg: d.steelKg } : {}) };
      } else {
        // Structures taken from the Library are the only ones the company builds: no fitting one, no quotation.
        const lib = selDesigns.some((d) => d.libraryId);
        const max = Math.max(0, ...selDesigns.filter((d) => !d.unavailable).map((d) => d.maxPanels));
        warnings.push(lib
          ? { code: "STRUCTURE_UNAVAILABLE", slotKey: slot.key, severity: "error", vars: { panels: panelCount, max } }
          : { code: "STRUCTURE_NO_DESIGN", slotKey: slot.key, severity: "warn", vars: { panels: panelCount } });
      }
    }
    const baseDesigns = designsFor(cat, baseline?.key, kit?.key);
    if (baseDesigns.length) {
      const bp = pickDesign(baseDesigns, basePanels);
      if (bp) {
        const d = baseDesigns.find((x) => x.key === bp.designKey)!;
        b = { amount: bp.cost, parts: [{ side: "included", type: "FIXED", qty: 1, unit: "unit", rate: bp.cost, amount: roundRupee(bp.cost), label: d.name }] };
      }
    }
    // An extra typed in for this very package ("this answer adds ₹X on the 3 kW package") wins over the formula.
    const direct = slot.kind === "CHOICE" && selected && selected.key !== baseline?.key ? Number((selected.spec?.extraByPkg as Record<string, unknown> | undefined)?.[pkg.key]) : NaN;
    if (Number.isFinite(direct)) {
      a = { amount: direct, parts: [{ side: "selected", type: "FIXED", qty: 1, unit: "unit", rate: direct, amount: roundRupee(direct), label: selected!.name }] };
      b = { amount: 0, parts: [] };
    }
    // Package pricing: the package price is the least the package costs. What follows from the size alone never takes
    // money off it: a cheaper or smaller panel, anything the system picks itself (the inverter, a structure for the
    // roof) and the package's own item in a smaller size (e.g. a smaller structure band). A dearer choice adds its difference; amounts the admin typed in for
    // a customer's own choice (e.g. an inverter they pick) stay as typed.
    const sizeDriven = isPanel || (slot.kind === "INVERTER" ? !!inverter?.auto : !sel.choices[slot.key]) || (!!selected && selected.key === baseline?.key);
    if (sizeDriven && noCredit && a.amount < b.amount) {
      a = { amount: 0, parts: [{ side: "selected", type: "FIXED", qty: 1, unit: "unit", rate: 0, amount: 0, label: { en: "Included in the package price", bn: "প্যাকেজের দামের মধ্যেই" } }] };
      b = { amount: 0, parts: [] };
    }
    lines.push({
      slotKey: slot.key, optionKey: key, baselineOptionKey: baseline?.key ?? null,
      amount: roundRupee(a.amount - b.amount), parts: [...a.parts, ...b.parts], locked: locked.has(slot.key),
      ...(facts ? { facts } : {}),
    });
  }

  // ---- 5b. lightning-arrester extension: a raised structure needs a taller LA mast. What the structure needs
  // comes from its design (else the option's spec); staff may enter the metres for the site. Priced on the "la" line.
  const la = laExtension(cat, sel, choices.structure, structure?.designKey ?? null, pkg.defaults.structure, basePanels, kit?.key);
  if (la.amount !== 0 || la.metres > 0) {
    const label = { en: `LA extender (${la.unitM} m each)`, bn: `এলএ এক্সটেন্ডার (প্রতিটি ${la.unitM} মিটার)` };
    const parts: CalcPart[] = la.units > 0 ? [{ side: "selected", type: "FIXED", qty: la.units, unit: "unit", rate: la.rate, amount: roundRupee(la.units * la.rate), label }] : [];
    const baseAmt = roundRupee(la.units * la.rate) - la.amount;
    if (baseAmt) parts.push({ side: "included", type: "FIXED", qty: Math.round(baseAmt / la.rate), unit: "unit", rate: la.rate, amount: baseAmt, label });
    const line = lines.find((l) => l.slotKey === "la");
    if (line) { line.amount += la.amount; line.parts.push(...parts); line.facts = { ...(line.facts ?? {}), laExtensionM: la.metres }; }
    else lines.push({ slotKey: "la", optionKey: "", baselineOptionKey: null, amount: la.amount, parts, locked: false, facts: { laExtensionM: la.metres } });
    if (la.metres > 0) warnings.push({ code: "LA_EXTENSION", slotKey: "la", severity: "info", vars: { m: la.metres, ft: `${Math.floor(Math.round(la.metres / 0.0254) / 12)}′${Math.round(la.metres / 0.0254) % 12}″` } });
  }

  // ---- 5c. the battery chosen (only when there is one: on-grid results keep their shape)
  const batOpt = bSlot ? findOption(cat, bSlot.key, choices[bSlot.key]) : undefined;
  const battery = batOpt && isBatteryOption(batOpt) ? batteryPick(batOpt, lines.find((l) => l.slotKey === bSlot!.key)?.amount ?? 0) : undefined;

  // ---- 6. extra panels, discount, totals
  const extraCount = countLocked || curve ? 0 : mode === "PACKAGE" ? extraEq : panelCount - pkg.baselinePanelCount;
  const extraPanels = { count: extraCount, rate: curve ? 0 : pkg.extraPanelRate, amount: curve ? 0 : roundRupee((noCredit ? Math.max(0, extraCount) : extraCount) * pkg.extraPanelRate) };
  const subtotal = basePrice + lines.reduce((n, l) => n + l.amount, 0) + extraPanels.amount;
  let discount: PriceResult["discount"] = null;
  if (opt.discount && opt.discount.amount > 0) {
    discount = { amount: Math.min(roundRupee(opt.discount.amount), Math.max(0, subtotal)), reason: opt.discount.reason };
  }
  const total = roundRupee(subtotal - (discount?.amount ?? 0));
  const g = s.gstPct / 100;
  const inclusive = s.pricesIncludeGst ? total : roundRupee(total * (1 + g));
  const exclusive = s.pricesIncludeGst ? roundRupee(total / (1 + g)) : total;

  // ---- 7. guard-rails
  if (sel.roofAreaM2 && sel.roofAreaM2 > 0) {
    const need = r2(panelCount * Number(panel.spec.areaM2 ?? s.defaultPanelAreaM2) * s.roofAreaFactor);
    if (need > sel.roofAreaM2) warnings.push({ code: "ROOF_AREA", slotKey: pSlot.key, severity: "warn", vars: { need, have: sel.roofAreaM2 } });
  }
  if (kit && sel.panelCount != null && countLocked && sel.panelCount !== kit.baselinePanelCount) warnings.push({ code: "KIT_LOCKED", slotKey: pSlot.key, severity: "info" });
  if (iSlot && !choices[iSlot.key]) warnings.push({ code: "NO_INVERTER", severity: "error" });

  return {
    packageKey: pkg.key, packageType: pkg.type, kwTier: packageSize(cat, pkg), requestedKw,
    panelOptionKey: panelKey, panelWp: wp, panelCount, panelCountAuto, ...(panelRange ? { panelRange } : {}), ...(panelFloor ? { panelFloor } : {}), dcKwp, floors, extraFloors, cableM,
    roofType: sel.roofType ?? null, choices, inverter, basePrice, lines, extraPanels, discount, total,
    tax: { gstPct: s.gstPct, inclusive, exclusive, gst: inclusive - exclusive, display: s.taxDisplay },
    optionStatus, warnings, structure, la, offers: offerStatus(s.offers ?? DEFAULT_OFFERS, total, choices), valid: !warnings.some((w) => w.severity === "error"),
    ...(battery ? { battery } : {}),
  };
}

/** Free gifts of the price list (Dec 2026): a cleaning brush from ₹1,90,000; one year of insurance from
 *  ₹2,00,000 with stainless-steel nuts & bolts. Admins can replace them with `engine.offers`. */
export const DEFAULT_OFFERS: OfferRule[] = [
  { key: "brush", emoji: "🧽", minTotal: 190000, erpCode: "GIFT-BRUSH",
    gift: { en: "Free solar panel cleaning brush", bn: "সোলার প্যানেল পরিষ্কারের ব্রাশ ফ্রি" },
    note: { en: "On systems of ₹1,90,000 or more", bn: "₹১,৯০,০০০ বা তার বেশি সিস্টেমে" } },
  { key: "insurance", emoji: "🛡️", minTotal: 200000, erpCode: "GIFT-INS-1Y", requires: [{ slotKey: "hardware", optionKey: "ss" }],
    gift: { en: "1 year system insurance free", bn: "১ বছরের সিস্টেম ইন্স্যুরেন্স ফ্রি" },
    note: { en: "On systems of ₹2,00,000 or more with SS (stainless steel) nuts & bolts", bn: "₹২,০০,০০০ বা তার বেশি সিস্টেমে, এসএস (স্টেইনলেস স্টিল) নাট-বোল্ট সহ" } },
];

/** Gift pictures shipped with the app (public/cq-gifts). */
export const GIFT_IMAGES = { brush: "/cq-gifts/brush.png" } as const;

/** Which gifts the quote unlocks. Worked out on the server like every price; the browser only displays it. */
export function offerStatus(rules: OfferRule[], total: number, choices: Record<string, string>): OfferStatus[] {
  return rules.map((o) => {
    const missing = (o.requires ?? []).filter((r) => choices[r.slotKey] !== r.optionKey);
    const shortBy = Math.max(0, roundRupee(o.minTotal - total));
    // the cleaning brush shows its picture unless the admin set another one
    const image = o.image ?? (o.key === "brush" || /brush/i.test(o.gift.en) ? GIFT_IMAGES.brush : null);
    return { key: o.key, gift: o.gift, note: o.note ?? null, emoji: o.emoji ?? "🎁", image, minTotal: o.minTotal, unlocked: shortBy === 0 && missing.length === 0, shortBy, missing, erpCode: o.erpCode ?? null };
  });
}

/** LA extender the selected structure needs (design, else option spec), the staff entry, and the ₹ above the base
 *  package. Extenders come in whole pieces (default 3 m, ₹2,500); a structure that needs one (high-rise) gets one by
 *  default, but the customer may decline it (LA on the stair room); staff set exact metres after the survey. */
export function laExtension(cat: Catalog, sel: Selection, structureKey: string | undefined, designKey: string | null, baselineKey: string | undefined, baselinePanels: number, kitKey?: string | null): LaExtension {
  const unitM = Math.max(0.5, cat.settings.laExtenderLengthM ?? 3);
  const rate = Math.max(0, cat.settings.laExtenderPrice ?? 2500);
  const pieces = (m: number) => (m > 0 ? Math.ceil(m / unitM - 1e-9) : 0);
  const needOf = (optKey: string | undefined, dKey: string | null) => {
    const d = dKey ? (cat.structureDesigns ?? []).find((x) => x.key === dKey) : undefined;
    if (d?.laExtensionM != null) return Math.max(0, d.laExtensionM);
    return Math.max(0, Number(findOption(cat, "structure", optKey)?.spec.laExtensionM ?? 0));
  };
  // A sheet roof (tin / asbestos) needs no extender: the arrester is clamped to the shed's own frame.
  if (["TIN_SHED", "ASBESTOS"].includes(String(sel.roofType ?? ""))) {
    return { neededM: 0, metres: 0, units: 0, unitM, rate, mandatory: false, amount: 0, override: false, note: sel.laNote?.trim() ? sel.laNote.trim().slice(0, 300) : null };
  }
  const neededM = r2(needOf(structureKey, designKey));
  const override = sel.laExtensionM != null && Number.isFinite(sel.laExtensionM);
  // High-rise recommends an extender (on by default) but the customer may decline it — the arrester can stand
  // on the stair room instead (answers.laExtender === false). Anywhere else they may ask for one. Staff metres
  // (site survey) win over both.
  const said = sel.answers?.laExtender;
  const wantM = override ? clamp(Number(sel.laExtensionM), 0, 30) : said === false ? 0 : said === true ? Math.max(neededM, unitM) : neededM;
  const units = pieces(wantM);
  const baseDesign = pickDesign(designsFor(cat, baselineKey, kitKey), baselinePanels);
  const baseUnits = pieces(needOf(baselineKey, baseDesign?.designKey ?? null));
  return { neededM, metres: r2(units * unitM), units, unitM, rate, mandatory: neededM > 0, amount: roundRupee(Math.max(0, units - baseUnits) * rate), override, note: sel.laNote?.trim() ? sel.laNote.trim().slice(0, 300) : null };
}

/** What admin rules may test about the chosen inverter ("inverter.hybrid eq false", "inverter.batBus eq HV"). */
function inverterFacts(o: CatalogOption | undefined) {
  if (!o) return undefined;
  return { hybrid: isHybridInverter(o), bus: o.spec.batBus ?? null, acKw: Number(o.spec.acKw ?? 0), phase: Number(o.spec.phase) === 3 ? 3 : 1, family: String(o.spec.family ?? o.brandKey ?? "") };
}

/** Quantity facts for the "How is this price calculated?" explainer (steel weight, legs, cable metres). */
function factsFor(slot: CatalogSlot, o: CatalogOption | undefined, q: { panels: number; cableM: number }) {
  if (!o) return undefined;
  const f: Record<string, number> = {};
  const kg = Number(o.spec.kgPerPanel ?? 0);
  if (kg) f.steelKg = Math.round(kg * q.panels);
  const legs = Number(o.spec.legsPerPanel ?? 0);
  if (legs) f.legs = Math.ceil(legs * q.panels);
  if (o.terms.some((t) => t.type === "PER_METRE")) f.cableM = q.cableM;
  if (slot.kind === "PANEL") f.panels = q.panels;
  return Object.keys(f).length ? f : undefined;
}

/** Applies a preset's choices on top of a selection (unknown slots/options are ignored by price()). */
export function applyPreset(sel: Selection, preset: { choices: Record<string, string> }): Selection {
  return { ...sel, choices: { ...sel.choices, ...preset.choices }, inverterMode: preset.choices.inverter ? "MANUAL" : sel.inverterMode };
}
