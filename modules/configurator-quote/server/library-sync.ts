// Panels and inverters of the quotation come from the Design Portal's Library (Equipment table), so sales quote
// exactly what the designers design with. The Library has datasheet values but no selling prices, so prices are
// carried over from the configurator: an option keeps the price an admin set; a new one takes the price of the
// matching old option (same brand and size), else a placeholder worked out from the nearest old price — and is
// flagged `pricePlaceholder` so admins see which prices still need entering.
// Hybrid inverters (and solar PCUs) keep spec.hybrid / batBus / batChems and a family of their own ("<brand>-hybrid"),
// so a battery can move the customer to one. A hybrid inverter or a battery without an admin price also carries
// `awaitingPrice`: it is never offered to anyone until an admin saves its price (a placeholder never reaches a customer).
// A generic Library hybrid ("Typical values") always starts waiting, even when an old hybrid of its size had a price.
// The Vikram 630 Wp panel, which the portal adds to the Library by itself, also waits for an admin's price.
// Library batteries with the maker's datasheet (not the generic typical values) become options of the battery slot.
//
// planLibrarySync() is pure (tested); syncFromLibrary() applies the plan to the database.
import type { Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { vikram630 } from "@/lib/engineering/catalog";
import { hasModule, listEquipment, type EquipmentRow } from "@/lib/engineering/store";
import { takesBattery, type BatterySpec, type InverterSpec, type ModuleSpec } from "@/lib/engineering/types";
import { BATTERY_SLOT, isHybridInverter } from "../engine/battery";
import type { CatalogOption, CatalogPackage, Preset } from "../engine/types";

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const round100 = (n: number) => Math.max(0, Math.round(n / 100) * 100);
const rateOf = (o: CatalogOption) => Number(o.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")?.rate ?? NaN);
const num = (v: unknown) => Number(v ?? NaN);

/** Brand the base packages are built on (Premier Energies 550 Wp); preferred when an option has to be replaced. */
export const PREFERRED_PANEL_BRAND = "premier";

/** Families of the old inverter options → the Library make they stand for (for prices and remapping). */
const OLD_FAMILY_MAKE: Record<string, string> = { std: "PV Blink", premium: "Growatt", microtek: "Microtek", solis: "Solis", sungrow: "Sungrow", huawei: "Huawei", hybrid: "PV Blink" };

export interface LibraryPlan {
  /** Options to create or update (panels and inverters from the Library). */
  upsert: CatalogOption[];
  /** Old option keys to delete, per slot. */
  remove: { slotKey: string; key: string }[];
  /** old key → new key, per slot (packages, presets, rules and draft defaults are pointed to the new key). */
  remap: Record<"panels" | "inverter", Record<string, string>>;
  /** Brands to add (key, name). */
  brands: { key: string; name: string }[];
  /** New options whose price is a placeholder. */
  placeholders: string[];
}

/** A battery option from a Library battery (one unit as the Library describes it). */
/** Spec keys a Library battery fills on every sync (the rest — backup hours, replacement year, per-package amounts, … — an admin may edit and a re-sync keeps). */
const LIBRARY_BATTERY_KEYS = ["kwh", "usableKwh", "chem", "bus", "nomV", "cycles", "warrantyYears", "needsHybrid", "pcuOk", "equipmentId", "awaitingPrice"];

export function batteryOption(e: EquipmentRow<BatterySpec>, prev: CatalogOption | undefined): CatalogOption {
  const b = e.spec;
  const lfp = b.chem === "LFP";
  const usable = Math.round(b.kwh * b.dodPct) / 100;
  const rate = prev ? Number(prev.terms.find((t) => t.type === "FIXED")?.rate ?? 0) : 0;
  const extra = Object.values((prev?.spec.extraByPkg ?? {}) as Record<string, unknown>).some((v) => Number(v) > 0);
  const priced = !!prev && (rate > 0 || extra) && !prev.spec.awaitingPrice;
  const kept = Object.fromEntries(Object.entries(prev?.spec ?? {}).filter(([k]) => !LIBRARY_BATTERY_KEYS.includes(k)));
  return {
    key: prev?.key ?? `b-${slug(e.make)}-${slug(e.model)}`.slice(0, 64), slotKey: BATTERY_SLOT, brandKey: prev?.brandKey ?? null,
    sort: 100 + Math.round(b.kwh * 10),
    name: { en: `${e.make} ${e.model} · ${b.kwh} kWh`, bn: `${e.make} ${e.model} · ${b.kwh} কিলোওয়াট-আওয়ার` },
    benefit: prev?.benefit, why: prev?.why, rules: prev?.rules,
    warranty: b.warrantyYears ? { en: `${b.warrantyYears}-year battery warranty`, bn: `${b.warrantyYears} বছর ব্যাটারি ওয়ারেন্টি` } : prev?.warranty,
    spec: {
      // at 1 kW through the inverter (about 90 % battery → AC); an admin's own figures (kept) win
      backupHrsAt1kW: Math.round(usable * 0.9 * 10) / 10, ...(lfp ? {} : { pcuOk: true, replaceYear: Math.max(1, Math.min(b.warrantyYears || 5, 6)) }),
      ...kept,
      kwh: b.kwh, usableKwh: usable, chem: b.chem, bus: b.bus, nomV: b.nomV, cycles: b.cycles, warrantyYears: b.warrantyYears, needsHybrid: true,
      equipmentId: e.id, ...(priced ? {} : { awaitingPrice: true }),
    },
    terms: prev?.terms.length ? prev.terms : [{ type: "FIXED", rate, label: { en: "Battery, rack, DC breaker and cable", bn: "ব্যাটারি, র‍্যাক, ডিসি ব্রেকার ও তার" } }],
    erpMaterials: prev?.erpMaterials ?? [{ code: `BAT-${slug(e.make).toUpperCase()}-${Math.round(b.kwh * 100)}`, name: `${e.make} ${e.model}`, qty: 1, per: "UNIT" }],
  };
}

/** Battery options from the Library: datasheet batteries only (the generic ones are the seeded banks already). An
 *  option whose battery left the Library is removed; prices an admin set are kept by key. */
export function planBatterySync(options: CatalogOption[], batteries: EquipmentRow<BatterySpec>[]) {
  const old = options.filter((o) => o.slotKey === BATTERY_SLOT && o.spec.equipmentId);
  const byEq = new Map(old.map((o) => [String(o.spec.equipmentId), o]));
  const upsert = batteries.filter((e) => e.spec.source !== "generic").map((e) => batteryOption(e, byEq.get(e.id)));
  const keep = new Set(upsert.map((o) => o.key));
  return { upsert, remove: old.filter((o) => !keep.has(o.key)).map((o) => ({ slotKey: BATTERY_SLOT, key: o.key })) };
}

export function planLibrarySync(o: {
  options: CatalogOption[];
  packages: CatalogPackage[];
  brands: { key: string; name: string }[];
  modules: EquipmentRow<ModuleSpec>[];
  inverters: EquipmentRow<InverterSpec>[];
}): LibraryPlan {
  const brandKey = new Map(o.brands.map((b) => [norm(b.name), b.key]));
  const newBrands: { key: string; name: string }[] = [];
  const keyForMake = (make: string) => {
    const k = brandKey.get(norm(make));
    if (k) return k;
    const nk = slug(make).replace(/-/g, "");
    brandKey.set(norm(make), nk);
    newBrands.push({ key: nk, name: make });
    return nk;
  };
  // options the fixed kits lock stay (the kit is sold as one unit)
  const kitKeys = new Set(o.packages.filter((p) => p.type === "FIXED_KIT").flatMap((p) => [p.defaults.panels, p.defaults.inverter]).filter(Boolean));
  const old = o.options.filter((x) => (x.slotKey === "panels" || x.slotKey === "inverter") && !kitKeys.has(x.key));
  const byEquipment = new Map(old.filter((x) => x.spec.equipmentId).map((x) => [String(x.spec.equipmentId), x]));
  const legacy = old.filter((x) => !x.spec.equipmentId);
  const placeholders: string[] = [];

  // ---- panels
  const oldPanels = legacy.filter((x) => x.slotKey === "panels" && Number.isFinite(rateOf(x)) && rateOf(x) > 0);
  const panelPrice = (m: ModuleSpec, bk: string): { rate: number; placeholder: boolean } => {
    const same = oldPanels.find((x) => x.brandKey === bk && num(x.spec.wp) === m.wp);
    if (same) return { rate: rateOf(same), placeholder: false };
    // ₹ per Wp of the nearest old panel (by Wp); imported (non-DCR) panels are cheaper
    const near = [...oldPanels].sort((a, b) => Math.abs(num(a.spec.wp) - m.wp) - Math.abs(num(b.spec.wp) - m.wp) || rateOf(a) - rateOf(b))[0];
    const perWp = near ? rateOf(near) / num(near.spec.wp) : 18.2;
    return { rate: round100(perWp * m.wp * (m.dcr ? 1 : 0.85)), placeholder: true };
  };
  const panels: CatalogOption[] = o.modules.map((e) => {
    const m = e.spec;
    const prev = byEquipment.get(e.id);
    const bk = keyForMake(e.make);
    const price = prev ? { rate: rateOf(prev), placeholder: !!prev.spec.pricePlaceholder } : panelPrice(m, bk);
    const key = prev?.key ?? `m-${slug(e.make)}-${slug(e.model)}`;
    if (price.placeholder) placeholders.push(`panels:${key}`);
    // a panel the portal added by itself (no admin imported it) is for designs until an admin saves its price
    // (unless it is the only panel: then there would be nothing to quote with)
    const awaiting = prev ? prev.spec.awaitingPrice === true : price.placeholder && o.modules.length > 1 && hasModule([e], vikram630());
    const bifacial = !!m.bifacial || /bifacial/i.test(m.tech);
    return {
      key, slotKey: "panels", brandKey: bk, sort: Math.round(m.wp),
      name: { en: `${e.make} ${e.model}`, bn: `${e.make} ${e.model}` },
      benefit: { en: `${m.tech} · ${m.wp} Wp${m.dcr ? " · DCR (subsidy eligible)" : ""}`, bn: `${m.tech} · ${m.wp} ওয়াট${m.dcr ? " · DCR (সাবসিডি পাওয়া যায়)" : ""}` },
      warranty: m.warrantyYears ? { en: `${m.warrantyYears}-year performance warranty`, bn: `${m.warrantyYears} বছর পারফরম্যান্স ওয়ারেন্টি` } : prev?.warranty,
      spec: {
        wp: m.wp, areaM2: Math.round((m.lengthMm * m.widthMm) / 1e4) / 100, dcr: !!m.dcr, bifacial, tech: m.tech,
        lengthMm: m.lengthMm, widthMm: m.widthMm, equipmentId: e.id, ...(price.placeholder ? { pricePlaceholder: true } : {}), ...(awaiting ? { awaitingPrice: true } : {}),
      },
      terms: [{ type: "DELTA_VS_BASELINE_SKU", rate: price.rate, label: { en: "Panel price", bn: "প্যানেলের দাম" } }],
      erpMaterials: prev?.erpMaterials ?? [{ code: `PV-${slug(e.make).toUpperCase()}-${m.wp}`, name: `${e.make} ${e.model}`, qty: 1, per: "PANEL" }],
    };
  });

  // ---- inverters
  const oldInv = legacy.filter((x) => x.slotKey === "inverter" && Number.isFinite(rateOf(x)) && rateOf(x) > 0);
  const makeOf = (x: CatalogOption) => OLD_FAMILY_MAKE[String(x.spec.family ?? "")] ?? o.brands.find((b) => b.key === x.brandKey)?.name ?? "";
  const interp = (list: CatalogOption[], kw: number) => {
    const pts = list.map((x) => [num(x.spec.acKw), rateOf(x)] as const).sort((a, b) => a[0] - b[0]);
    if (!pts.length) return NaN;
    if (kw <= pts[0][0]) return pts[0][1] * (kw / pts[0][0]) ** 0.6;
    for (let i = 1; i < pts.length; i++) if (kw <= pts[i][0]) {
      const [k0, r0] = pts[i - 1], [k1, r1] = pts[i];
      return r0 + ((r1 - r0) * (kw - k0)) / (k1 - k0);
    }
    const [kl, rl] = pts[pts.length - 1], [kp, rp] = pts[Math.max(0, pts.length - 2)];
    const slope = kl > kp ? (rl - rp) / (kl - kp) : rl / kl;
    return rl + slope * (kw - kl);
  };
  const invPrice = (e: EquipmentRow<InverterSpec>): { rate: number; placeholder: boolean } => {
    const s = e.spec;
    if (takesBattery(s)) {
      // a hybrid / PCU: the price of an older hybrid of the same size, else a placeholder (and it waits for a price).
      // A generic one (typical values, no maker's datasheet) always waits for an admin: the old price is only a suggestion.
      const hyb = oldInv.filter((x) => isHybridInverter(x));
      const same = hyb.find((x) => num(x.spec.acKw) === s.acKw && num(x.spec.phase) === s.phase && String(x.spec.topology ?? "hybrid") === s.topology);
      if (same) return { rate: rateOf(same), placeholder: s.source === "generic" };
      const r = hyb.length ? interp(hyb, s.acKw) : interp(oldInv.filter((x) => x.spec.family === "std"), s.acKw) * 1.6;
      return { rate: round100(Number.isFinite(r) ? r : s.acKw * 14000), placeholder: true };
    }
    const mine = oldInv.filter((x) => norm(makeOf(x)) === norm(e.make) && x.spec.family !== "hybrid");
    const same = mine.find((x) => num(x.spec.acKw) === s.acKw && num(x.spec.phase) === s.phase);
    if (same) return { rate: rateOf(same), placeholder: false };
    const base = mine.length ? mine : oldInv.filter((x) => x.spec.family === "std");
    const r = interp(base.length ? base : oldInv, s.acKw);
    return { rate: round100(Number.isFinite(r) ? r : s.acKw * 9000), placeholder: true };
  };
  const inverters: CatalogOption[] = o.inverters.map((e) => {
    const s = e.spec;
    const prev = byEquipment.get(e.id);
    const bk = keyForMake(e.make);
    const price = prev ? { rate: rateOf(prev), placeholder: !!prev.spec.pricePlaceholder } : invPrice(e);
    const key = prev?.key ?? `i-${slug(e.make)}-${slug(e.model)}`;
    if (price.placeholder) placeholders.push(`inverter:${key}`);
    // a hybrid (or PCU) takes a battery: its own family, so the customer's brand choice and a battery work together
    const hybrid = takesBattery(s);
    const awaiting = hybrid && (prev ? prev.spec.awaitingPrice === true : price.placeholder);
    const hybridSpec = hybrid ? { hybrid: true, topology: s.topology, ...(s.battery ? { batBus: s.battery.bus, batChems: s.battery.chems } : {}), ...(awaiting ? { awaitingPrice: true } : {}) } : {};
    return {
      key, slotKey: "inverter", brandKey: bk, sort: Math.round(s.acKw * 10) * 10 + (s.phase === 3 ? 1 : 0),
      name: { en: `${e.make} ${e.model} · ${s.acKw} kW ${s.phase}-phase`, bn: `${e.make} ${e.model} · ${s.acKw} কিলোওয়াট ${s.phase === 3 ? "থ্রি" : "সিঙ্গল"}-ফেজ` },
      warranty: prev?.warranty,
      spec: { acKw: s.acKw, phase: s.phase, family: hybrid ? `${bk}-${s.topology === "off-grid-pcu" ? "pcu" : "hybrid"}` : bk, mpptCount: s.mpptCount, effPct: s.effPct, equipmentId: e.id, ...(price.placeholder ? { pricePlaceholder: true } : {}), ...hybridSpec },
      terms: [{ type: "DELTA_VS_BASELINE_SKU", rate: price.rate, label: { en: "Inverter price", bn: "ইনভার্টারের দাম" } }],
      erpMaterials: prev?.erpMaterials ?? [{ code: `INV-${hybrid ? "HYB-" : ""}${slug(e.make).toUpperCase()}-${s.acKw}K-${s.phase}P`, name: `${e.make} ${e.model}`, qty: 1, per: "UNIT" }],
    };
  });

  // ---- old → new, so packages, presets and rules keep pointing at a real option (legacy options, and Library
  // items that were hidden or deleted in the Library since the last sync)
  const keepKeys = new Set([...panels, ...inverters].map((x) => `${x.slotKey}:${x.key}`));
  const gone = old.filter((x) => !keepKeys.has(`${x.slotKey}:${x.key}`));
  const remap: LibraryPlan["remap"] = { panels: {}, inverter: {} };
  for (const x of gone.filter((y) => y.slotKey === "panels")) {
    const wp = num(x.spec.wp);
    const bk = x.brandKey ?? PREFERRED_PANEL_BRAND;
    const cand = panels.filter((p) => !p.spec.awaitingPrice).sort((a, b) =>
      Math.abs(num(a.spec.wp) - wp) - Math.abs(num(b.spec.wp) - wp)
      || Number(b.spec.dcr === x.spec.dcr) - Number(a.spec.dcr === x.spec.dcr)
      || Number(b.brandKey === bk) - Number(a.brandKey === bk)
      || Number(b.brandKey === PREFERRED_PANEL_BRAND) - Number(a.brandKey === PREFERRED_PANEL_BRAND)
      || Number(/perc/i.test(String(b.spec.tech))) - Number(/perc/i.test(String(a.spec.tech)))
      || a.key.localeCompare(b.key));
    if (cand[0]) remap.panels[x.key] = cand[0].key;
  }
  for (const x of gone.filter((y) => y.slotKey === "inverter")) {
    const kw = num(x.spec.acKw), ph = num(x.spec.phase);
    const make = norm(makeOf(x));
    const pool = inverters.filter((i) => norm(o.brands.find((b) => b.key === i.brandKey)?.name ?? newBrands.find((b) => b.key === i.brandKey)?.name ?? "") === make);
    const hyb = isHybridInverter(x);
    const rank = (list: CatalogOption[]) => [...list].sort((a, b) =>
      Number(isHybridInverter(b) === hyb) - Number(isHybridInverter(a) === hyb)
      || Number(num(b.spec.phase) === ph) - Number(num(a.spec.phase) === ph)
      || Number(num(b.spec.acKw) >= kw) - Number(num(a.spec.acKw) >= kw)
      || Math.abs(num(a.spec.acKw) - kw) - Math.abs(num(b.spec.acKw) - kw))[0];
    // an old hybrid goes to a hybrid (of its make when there is one), so a quote with a battery keeps working
    const best = (hyb && !pool.some((i) => isHybridInverter(i)) ? rank(inverters.filter((i) => isHybridInverter(i))) : rank(pool)) ?? rank(inverters);
    if (best) remap.inverter[x.key] = best.key;
  }

  const remove = gone.map((x) => ({ slotKey: x.slotKey, key: x.key }));
  return { upsert: [...panels, ...inverters], remove, remap, brands: newBrands, placeholders };
}

/** Points a preset's / package's choices at the new keys. */
export function remapChoices(choices: Record<string, string>, remap: LibraryPlan["remap"]) {
  const out = { ...choices };
  for (const slot of ["panels", "inverter"] as const) if (out[slot] && remap[slot][out[slot]]) out[slot] = remap[slot][out[slot]];
  return out;
}

/**
 * Replaces the configurator's panels and inverters with the Library's (keeps the fixed kits' own items), and points
 * packages, presets and recommendation rules at the new options. Safe to run again: prices set by admins are kept,
 * new Library items are added and removed/deactivated ones disappear.
 */
export async function syncFromLibrary(client: PrismaClient | typeof db = db) {
  // read the rows directly (loadCatalog would re-enter the one-time seeding that calls this)
  const { optionFromRow, optionToRow, packageFromRow, invalidateCatalog } = await import("./catalog");
  const options = (await client.configuratorOption.findMany({ where: { slotKey: { in: ["panels", "inverter"] } } })).map(optionFromRow);
  const packages = (await client.configuratorPackage.findMany()).map(packageFromRow);
  const [modules, inverters] = await Promise.all([listEquipment<ModuleSpec>("module"), listEquipment<InverterSpec>("inverter")]);
  // batteries go to the battery slot when the catalogue has one
  const batteryPlan = (await client.configuratorSlot.count({ where: { key: BATTERY_SLOT } }))
    ? planBatterySync((await client.configuratorOption.findMany({ where: { slotKey: BATTERY_SLOT } })).map(optionFromRow), await listEquipment<BatterySpec>("battery"))
    : { upsert: [], remove: [] };
  if (!modules.length || !inverters.length) return { ok: false as const, error: "The Library has no panels or no inverters." };
  const brands = await client.configuratorBrand.findMany({ select: { key: true, name: true } });
  const plan = planLibrarySync({ options, packages, brands, modules, inverters });

  await client.$transaction(async (tx) => {
    for (const b of plan.brands) await tx.configuratorBrand.upsert({ where: { key: b.key }, create: { key: b.key, name: b.name }, update: {} });
    for (const r of plan.remove) await tx.configuratorOption.deleteMany({ where: { slotKey: r.slotKey, key: r.key } });
    const used = new Set((await tx.configuratorPackage.findMany()).map((p) => (p.defaults as Record<string, string> | null)?.[BATTERY_SLOT]).filter(Boolean));
    for (const r of batteryPlan.remove) if (!used.has(r.key)) await tx.configuratorOption.deleteMany({ where: { slotKey: r.slotKey, key: r.key } });
    for (const opt of [...plan.upsert, ...batteryPlan.upsert]) {
      const row = { ...optionToRow(opt), equipmentId: String(opt.spec.equipmentId) };
      const { slotKey, key, ...rest } = row;
      await tx.configuratorOption.upsert({ where: { slotKey_key: { slotKey, key } }, create: row, update: rest });
    }
    // packages (configurable ones; kits keep their own items)
    for (const p of await tx.configuratorPackage.findMany()) {
      if (p.type === "FIXED_KIT") continue;
      const defaults = remapChoices(p.defaults as Record<string, string>, plan.remap);
      await tx.configuratorPackage.update({ where: { id: p.id }, data: { defaults: defaults as Prisma.InputJsonValue } });
    }
    // presets and recommendation rules mention option keys
    for (const r of await tx.configuratorRule.findMany({ where: { type: { in: ["PRESET", "RECOMMEND"] } } })) {
      const json = JSON.stringify(r.data);
      let next = r.data as Record<string, unknown>;
      if (r.type === "PRESET") next = { ...(next as object), choices: remapChoices((next as unknown as Preset).choices ?? {}, plan.remap) };
      else {
        const d = next as { slotKey?: string; optionKey?: string };
        if ((d.slotKey === "panels" || d.slotKey === "inverter") && d.optionKey && plan.remap[d.slotKey][d.optionKey]) next = { ...d, optionKey: plan.remap[d.slotKey][d.optionKey] };
      }
      if (JSON.stringify(next) !== json) await tx.configuratorRule.update({ where: { id: r.id }, data: { data: next as Prisma.InputJsonValue } });
    }
  }, { timeout: 60_000 });
  invalidateCatalog(); // panels, inverters, package defaults and presets changed
  return { ok: true as const, panels: modules.length, inverters: inverters.length, batteries: batteryPlan.upsert.length, removed: plan.remove.length + batteryPlan.remove.length, placeholders: plan.placeholders.length, newBrands: plan.brands.map((b) => b.name) };
}

/** The Premier Energies 550 Wp (DCR) panel option, the base packages' default (null when the Library has none). */
export async function preferredPanelKey(client: PrismaClient | typeof db = db): Promise<string | null> {
  const rows = await client.configuratorOption.findMany({ where: { slotKey: "panels", brandKey: PREFERRED_PANEL_BRAND, equipmentId: { not: null } }, select: { key: true, spec: true } });
  const wp = (r: { spec: unknown }) => Number((r.spec as { wp?: number }).wp);
  const pick = rows.filter((r) => wp(r) === 550).sort((a, b) => Number(/perc/i.test(String((b.spec as { tech?: string }).tech))) - Number(/perc/i.test(String((a.spec as { tech?: string }).tech))))[0]
    ?? rows.sort((a, b) => Math.abs(wp(a) - 550) - Math.abs(wp(b) - 550))[0];
  return pick?.key ?? null;
}

/** Points every configurable package's default panel at Premier Energies 550 Wp. */
export async function setPreferredPanelDefault(client: PrismaClient | typeof db = db) {
  const key = await preferredPanelKey(client);
  if (!key) return null;
  for (const p of await client.configuratorPackage.findMany({ where: { type: { not: "FIXED_KIT" } } })) {
    const d = (p.defaults ?? {}) as Record<string, string>;
    if (d.panels !== key) await client.configuratorPackage.update({ where: { id: p.id }, data: { defaults: { ...d, panels: key } as Prisma.InputJsonValue } });
  }
  (await import("./catalog")).invalidateCatalog();
  return key;
}

// ---- the Library is the one list: switching an item on or off there re-syncs the quotation (debounced)
const gs = globalThis as unknown as { __cqResync?: ReturnType<typeof setTimeout> };
export function scheduleLibraryResync(delayMs = 1500) {
  if (gs.__cqResync) clearTimeout(gs.__cqResync);
  gs.__cqResync = setTimeout(() => {
    gs.__cqResync = undefined;
    void (async () => {
      const r = await syncFromLibrary();
      if (!r.ok) console.warn("[cq] library re-sync skipped:", r.error);
    })().catch((e) => console.error("[cq] library re-sync failed", e));
  }, delayMs);
}
