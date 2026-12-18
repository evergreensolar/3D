// Loads the admin-edited catalogue from the database into the engine's plain-data Catalog, and seeds the
// illustrative data the first time the module is used (no script needed on Hostinger).
export type { VoiceRuleData } from "../voice/override";
import { voiceOverrideOf, type VoiceOverride } from "../voice/override";
import type { ConfiguratorOption, ConfiguratorPackage, ConfiguratorSlot, Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import type { Catalog, CatalogOption, CatalogPackage, CatalogSlot, CoachText, Preset, StructureDesign, Text2 } from "../engine/types";
import type { Question, RecommendRule } from "../engine/recommend";
import {
  SEED_BATTERIES, SEED_BRANDS, SEED_OPTIONS, SEED_PACKAGES, SEED_PRESETS, SEED_QUESTIONS, SEED_RECOMMEND_RULES, SEED_SLOTS, SEED_STRUCTURE_DESIGNS,
  FLOOR_ITEMS,
} from "../seed/catalog";
import { getSettings, type CqSettings } from "./settings";

const t2 = (en?: string | null, bn?: string | null): Text2 | undefined => (en || bn ? { en: en ?? "", bn: bn ?? en ?? "" } : undefined);
const json = <T>(v: unknown, fallback: T): T => (v === null || v === undefined ? fallback : (v as T));

export const slotFromRow = (r: ConfiguratorSlot): CatalogSlot => ({
  key: r.key, kind: r.kind as CatalogSlot["kind"], name: { en: r.nameEn, bn: r.nameBn }, desc: t2(r.descEn, r.descBn),
  modelKey: r.modelKey, sort: r.sort, badges: json<string[]>(r.badges, []), coach: json<CoachText | undefined>(r.coach, undefined),
});

export const optionFromRow = (r: ConfiguratorOption): CatalogOption => ({
  key: r.key, slotKey: r.slotKey, name: { en: r.nameEn, bn: r.nameBn }, desc: t2(r.descEn, r.descBn), benefit: t2(r.benefitEn, r.benefitBn),
  why: t2(r.whyEn, r.whyBn), warranty: t2(r.warrantyEn, r.warrantyBn), brandKey: r.brandKey, spec: json(r.spec, {}), terms: json(r.terms, []),
  rules: json(r.rules, undefined), erpMaterials: json(r.erpMaterials, undefined), coach: json(r.coach, undefined),
  imageUrl: r.imageUrl, modelUrl: r.modelUrl, sort: r.sort,
});

export const packageFromRow = (r: ConfiguratorPackage): CatalogPackage => ({
  key: r.key, type: r.type, name: { en: r.nameEn, bn: r.nameBn }, kwTier: r.kwTier, basePrice: r.basePrice, defaults: json(r.defaults, {}),
  baselinePanelCount: r.baselinePanelCount, includedFloors: r.includedFloors, includedCableM: r.includedCableM, extraPanelRate: r.extraPanelRate,
  lockedSlots: json<string[]>(r.lockedSlots, []), erpMaterials: json(r.erpMaterials, undefined),
});

export interface Brand { key: string; name: string; logoUrl: string | null; authorisedPartner: boolean }

export interface FullCatalog {
  catalog: Catalog;
  questions: Question[];
  recommendRules: RecommendRule[];
  brands: Brand[];
  settings: CqSettings;
  /** Scene models uploaded by admins (e.g. "person" → its .glb file in storage). */
  sceneModels: Record<string, { key: string; name: string; uploadedAt?: string }>;
  /** Voice guide changes (rule type VOICE, key = clip key): own recordings and caption text. */
  voice: Record<string, VoiceOverride>;
}

/**
 * Designs linked to a Library structure take their panel count from it and cannot be used once it is hidden or
 * deleted. A structure type with linked designs uses only those: its older hand-made bands are left out
 * (kit designs are not touched).
 */
async function withLibrary(designs: StructureDesign[]): Promise<StructureDesign[]> {
  const ids = [...new Set(designs.map((d) => d.libraryId).filter((x): x is string => !!x))];
  if (!ids.length) return designs;
  const rows = await db.structureTemplate.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, panelCount: true, active: true } });
  const tpl = new Map(rows.map((t) => [t.id, t]));
  const libTypes = new Set(designs.filter((d) => d.libraryId && !d.kitKey).map((d) => d.optionKey));
  const out = designs.filter((d) => d.libraryId || d.kitKey || !libTypes.has(d.optionKey)).map((d) => {
    if (!d.libraryId) return d;
    const t = tpl.get(d.libraryId);
    if (!t?.active) return { ...d, unavailable: true };
    // Panels the structure holds: never more than the model was read with, nor than the admin set, nor than its
    // name says ("6P Low Rise" holds 6 even when a spare module drawn beside it was counted as a 7th).
    const named = Number(/(\d+)\s*P\b/i.exec(t.name)?.[1]);
    const max = Math.min(d.maxPanels, t.panelCount || d.maxPanels, named > 0 ? named : Infinity);
    return { ...d, maxPanels: max, minPanels: Math.min(d.minPanels, max) };
  });
  // The bands of the Library structures of one type follow from what each holds: the smallest starts at 1 panel and
  // each bigger one starts right after the one before, so no panel count falls between two structures.
  for (const type of libTypes) {
    const list = out.filter((d) => d.libraryId && !d.kitKey && !d.unavailable && d.optionKey === type).sort((a, b) => a.maxPanels - b.maxPanels);
    let from = 1, last = 0;
    for (const d of list) {
      if (d.maxPanels !== last) { from = last + 1; last = d.maxPanels; }
      d.minPanels = from;
    }
  }
  return out;
}

// The catalogue is read on every price check (every ~0.5 s while a customer configures), so it is kept in
// memory for a short while. Every write that changes it calls invalidateCatalog(); the TTL only covers changes
// made outside this process (another server, a script, a direct SQL edit).
const CATALOG_TTL_MS = 30_000;
type CatalogCache = { gen: number; at: number; value?: FullCatalog; pending?: Promise<FullCatalog> };
const gc = globalThis as unknown as { __cqCatalog?: CatalogCache };
const catalogCache = () => (gc.__cqCatalog ??= { gen: 0, at: 0 });

/** Drops the cached catalogue. Call after any write to slots, options, packages, rules, brands, the module
 *  settings or the Library structures that designs link to. */
export function invalidateCatalog() {
  const c = catalogCache();
  c.gen++; // a read already under way does not put its (older) result back
  c.value = undefined;
  c.pending = undefined;
}

/**
 * The active catalogue. Inactive slots/options/packages are left out (old versions keep their own snapshot).
 * Served from memory for up to 30 s; `fresh` reads the database (admin screens that edit the catalogue).
 * Each caller gets its own copy, so a caller that changes the object never changes the cached one.
 */
export async function loadCatalog(opts: { fresh?: boolean } = {}): Promise<FullCatalog> {
  const c = catalogCache();
  if (!opts.fresh && c.value && Date.now() - c.at < CATALOG_TTL_MS) return structuredClone(c.value);
  if (opts.fresh || !c.pending) {
    // one database read at a time is shared by everyone who asks while it runs
    const gen = c.gen, at = Date.now();
    const p = readCatalog().then((v) => { if (c.gen === gen) { c.value = v; c.at = at; } return v; })
      .finally(() => { if (c.pending === p) c.pending = undefined; });
    if (opts.fresh) return structuredClone(await p);
    c.pending = p;
  }
  return structuredClone(await c.pending!);
}

async function readCatalog(): Promise<FullCatalog> {
  await ensureSeeded();
  const [settings, slots, allOptions, packages, rules, allBrands] = await Promise.all([
    getSettings(),
    db.configuratorSlot.findMany({ where: { active: true }, orderBy: [{ sort: "asc" }, { key: "asc" }] }),
    db.configuratorOption.findMany({ where: { active: true, slot: { active: true } }, orderBy: [{ sort: "asc" }, { key: "asc" }] }),
    db.configuratorPackage.findMany({ where: { active: true }, orderBy: [{ kwTier: "asc" }, { sort: "asc" }] }),
    db.configuratorRule.findMany({ where: { active: true }, orderBy: [{ sort: "asc" }, { key: "asc" }] }),
    db.configuratorBrand.findMany({ orderBy: { name: "asc" } }),
  ]);
  // A brand turned off in Brands takes its products out of the choices too (a package's own default stays, so the
  // base price does not move; it is shown without the brand chip).
  const offBrands = new Set(allBrands.filter((b) => !b.active).map((b) => b.key));
  const defaultKeys = new Set(packages.flatMap((p) => Object.values((p.defaults ?? {}) as Record<string, string>)));
  const options = allOptions.filter((o) => !o.brandKey || !offBrands.has(o.brandKey) || defaultKeys.has(o.key));
  const brands = allBrands.filter((b) => b.active);
  const structureDesigns = await withLibrary(rules.filter((r) => r.type === "STRUCTURE_DESIGN").map((r) => ({ ...(r.data as unknown as StructureDesign), key: r.key, sort: r.sort })));
  const presets: Preset[] = rules.filter((r) => r.type === "PRESET").map((r) => ({ ...(r.data as unknown as Preset), key: r.key, sort: r.sort }));
  return {
    settings,
    catalog: { settings: settings.engine, slots: slots.map(slotFromRow), options: options.map(optionFromRow), packages: packages.map(packageFromRow), presets, structureDesigns },
    questions: rules.filter((r) => r.type === "QUESTION").map((r) => ({ ...(r.data as unknown as Question), key: r.key, sort: r.sort })),
    recommendRules: rules.filter((r) => r.type === "RECOMMEND").map((r) => ({ ...(r.data as unknown as RecommendRule), key: r.key })),
    brands: brands.map((b) => ({ key: b.key, name: b.name, logoUrl: b.logoUrl, authorisedPartner: b.authorisedPartner })),
    sceneModels: Object.fromEntries(rules.filter((r) => r.type === "SCENE_MODEL").map((r) => [r.key, r.data as { key: string; name: string; uploadedAt?: string }])),
    voice: Object.fromEntries(rules.filter((r) => r.type === "VOICE").map((r) => [r.key, voiceOverrideOf(r.data)])),
  };
}

// ------------------------------------------------------------------ rows from engine objects (seed + CSV import)

export function slotToRow(s: CatalogSlot): Prisma.ConfiguratorSlotCreateInput {
  return {
    key: s.key, kind: s.kind, nameEn: s.name.en, nameBn: s.name.bn, descEn: s.desc?.en ?? null, descBn: s.desc?.bn ?? null,
    modelKey: s.modelKey, sort: s.sort, badges: (s.badges ?? []) as Prisma.InputJsonValue, coach: (s.coach ?? undefined) as Prisma.InputJsonValue | undefined,
  };
}

export function optionToRow(o: CatalogOption): Prisma.ConfiguratorOptionUncheckedCreateInput {
  return {
    slotKey: o.slotKey, key: o.key, nameEn: o.name.en, nameBn: o.name.bn, descEn: o.desc?.en ?? null, descBn: o.desc?.bn ?? null,
    benefitEn: o.benefit?.en ?? null, benefitBn: o.benefit?.bn ?? null, whyEn: o.why?.en ?? null, whyBn: o.why?.bn ?? null,
    warrantyEn: o.warranty?.en ?? null, warrantyBn: o.warranty?.bn ?? null, brandKey: o.brandKey ?? null,
    spec: o.spec as Prisma.InputJsonValue, terms: o.terms as unknown as Prisma.InputJsonValue,
    rules: (o.rules ?? undefined) as Prisma.InputJsonValue | undefined, erpMaterials: (o.erpMaterials ?? undefined) as Prisma.InputJsonValue | undefined,
    coach: (o.coach ?? undefined) as Prisma.InputJsonValue | undefined, imageUrl: o.imageUrl ?? null, modelUrl: o.modelUrl ?? null, sort: o.sort,
  };
}

export function packageToRow(p: CatalogPackage, sort = 0): Prisma.ConfiguratorPackageCreateInput {
  return {
    key: p.key, type: p.type, nameEn: p.name.en, nameBn: p.name.bn, kwTier: p.kwTier, basePrice: Math.round(p.basePrice),
    defaults: p.defaults, baselinePanelCount: p.baselinePanelCount, includedFloors: p.includedFloors, includedCableM: p.includedCableM,
    extraPanelRate: Math.round(p.extraPanelRate), lockedSlots: (p.lockedSlots ?? []) as Prisma.InputJsonValue,
    erpMaterials: (p.erpMaterials ?? undefined) as Prisma.InputJsonValue | undefined, sort,
  };
}

/** Inserts the illustrative catalogue when the module has never been set up. Idempotent. */
export async function seedCatalog(client: PrismaClient | typeof db = db): Promise<boolean> {
  if ((await client.configuratorSlot.count()) > 0) return false;
  for (const s of SEED_SLOTS) await client.configuratorSlot.create({ data: slotToRow(s) });
  for (const o of SEED_OPTIONS) await client.configuratorOption.create({ data: optionToRow(o) });
  for (const [i, p] of SEED_PACKAGES.entries()) await client.configuratorPackage.create({ data: packageToRow(p, i) });
  for (const p of SEED_PRESETS) await client.configuratorRule.create({ data: { type: "PRESET", key: p.key, sort: p.sort, data: { name: p.name, desc: p.desc, choices: p.choices } as unknown as Prisma.InputJsonValue } });
  for (const q of SEED_QUESTIONS) await client.configuratorRule.create({ data: { type: "QUESTION", key: q.key, sort: q.sort, data: q as unknown as Prisma.InputJsonValue } });
  for (const r of SEED_RECOMMEND_RULES) await client.configuratorRule.create({ data: { type: "RECOMMEND", key: r.key, sort: r.priority, data: r as unknown as Prisma.InputJsonValue } });
  for (const b of SEED_BRANDS) await client.configuratorBrand.create({ data: b });
  await seedStructureDesigns(client);
  return true;
}

export const designToRule = (d: StructureDesign) => {
  const { key, sort, ...data } = d;
  return { type: "STRUCTURE_DESIGN", key, sort: sort ?? 0, data: data as unknown as Prisma.InputJsonValue };
};

/** Structure designs arrived after the first release: add them to catalogues that have none yet. */
export async function seedStructureDesigns(client: PrismaClient | typeof db = db) {
  if (await client.configuratorRule.count({ where: { type: "STRUCTURE_DESIGN" } })) return false;
  for (const d of SEED_STRUCTURE_DESIGNS) await client.configuratorRule.create({ data: designToRule(d) });
  return true;
}

/**
 * One-time top-up of catalogues created before inverter brands and the LA extension: adds the missing brands and
 * inverter options, brands the old PV Blink (std-*) / Growatt (prem-*) rows that had no brand, and records the
 * LA extension each structure needs. Never overwrites a value an admin set. Runs once (marker rule).
 */
export async function seedBrandsAndLa(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-inverter-brands-la" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const brands = new Set((await client.configuratorBrand.findMany({ select: { key: true } })).map((b) => b.key));
  for (const b of SEED_BRANDS) if (!brands.has(b.key)) await client.configuratorBrand.create({ data: b });
  const have = await client.configuratorOption.findMany({ where: { slotKey: { in: ["inverter", "structure"] } } });
  const exists = new Set(have.map((o) => `${o.slotKey}:${o.key}`));
  for (const o of SEED_OPTIONS.filter((x) => x.slotKey === "inverter" && !exists.has(`inverter:${x.key}`))) await client.configuratorOption.create({ data: optionToRow(o) });
  for (const row of have) {
    const seed = SEED_OPTIONS.find((x) => x.slotKey === row.slotKey && x.key === row.key);
    if (!seed) continue;
    if (row.slotKey === "inverter" && !row.brandKey && seed.brandKey) {
      await client.configuratorOption.update({ where: { id: row.id }, data: { brandKey: seed.brandKey, nameEn: seed.name.en, nameBn: seed.name.bn } });
    }
    const spec = (row.spec ?? {}) as Record<string, unknown>;
    if (row.slotKey === "structure" && spec.laExtensionM === undefined && seed.spec.laExtensionM !== undefined) {
      await client.configuratorOption.update({ where: { id: row.id }, data: { spec: { ...spec, laExtensionM: seed.spec.laExtensionM } as Prisma.InputJsonValue } });
    }
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString() } } });
  return true;
}

/**
 * One-time top-up (Dec 2026 price list): copper-mounted LA is the included one, brass LA is +₹3,500, and the LA
 * extender is a 3 m piece at ₹2,500, compulsory on high-rise. Adds the brass option, renames the old seed name of the
 * included LA, and moves the high-rise need from the old 2 m seed value to 3 m. Values an admin changed are kept.
 */
export async function seedLaTypes(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-la-brass-extender" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const rows = await client.configuratorOption.findMany({ where: { slotKey: { in: ["la", "structure"] } } });
  const brass = SEED_OPTIONS.find((x) => x.slotKey === "la" && x.key === "brass");
  if (brass && !rows.some((r) => r.slotKey === "la" && r.key === "brass")) await client.configuratorOption.create({ data: optionToRow(brass) });
  const std = SEED_OPTIONS.find((x) => x.slotKey === "la" && x.key === "std");
  for (const row of rows) {
    if (row.slotKey === "la" && row.key === "std" && std && row.nameEn === "Conventional lightning arrester") {
      await client.configuratorOption.update({ where: { id: row.id }, data: { nameEn: std.name.en, nameBn: std.name.bn } });
    }
    const spec = (row.spec ?? {}) as Record<string, unknown>;
    if (row.slotKey === "structure" && row.key === "highrise" && spec.laExtensionM === 2) {
      await client.configuratorOption.update({ where: { id: row.id }, data: { spec: { ...spec, laExtensionM: 3 } as Prisma.InputJsonValue } });
    }
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString() } } });
  return true;
}

/** Renames the seed name of the included LA ("copper-mounted" → "copper-bonded"); admin edits are kept. */
export async function renameCopperBondedLa(client: PrismaClient | typeof db = db) {
  const std = SEED_OPTIONS.find((x) => x.slotKey === "la" && x.key === "std");
  if (!std) return 0;
  const r = await client.configuratorOption.updateMany({ where: { slotKey: "la", key: "std", nameEn: "Copper-mounted lightning arrester" }, data: { nameEn: std.name.en, nameBn: std.name.bn } });
  return r.count;
}

/** One-time top-up: the hardware slot becomes a choice with the SS nuts & bolts option (it unlocks the free
 *  insurance offer). Renames the old seed name of the included GI hardware; admin edits are kept. */
export async function seedSsHardware(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-ss-hardware-offers" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const slot = await client.configuratorSlot.findFirst({ where: { key: "hardware" } });
  if (slot && slot.kind === "INFO") await client.configuratorSlot.update({ where: { id: slot.id }, data: { kind: "CHOICE" } });
  const rows = await client.configuratorOption.findMany({ where: { slotKey: "hardware" } });
  const ss = SEED_OPTIONS.find((x) => x.slotKey === "hardware" && x.key === "ss");
  if (slot && ss && !rows.some((r) => r.key === "ss")) await client.configuratorOption.create({ data: optionToRow(ss) });
  const inc = SEED_OPTIONS.find((x) => x.slotKey === "hardware" && x.key === "included");
  for (const r of rows) if (r.key === "included" && inc && r.nameEn === "SS/GI nuts, bolts, GI strips, conduits") {
    await client.configuratorOption.update({ where: { id: r.id }, data: { nameEn: inc.name.en, nameBn: inc.name.bn } });
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString() } } });
  return true;
}

/**
 * Earthing in three ways: aluminium 10 sq mm cable is what the packages include; GI strips cost ₹10,000 more and
 * copper ₹15,000 more. Prices an admin already changed are left alone. Runs once (marker rule).
 */
export async function seedEarthingThree(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-earthing-aluminium" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count({ where: { key: "earthing" } }))) return false;
  const rows = await client.configuratorOption.findMany({ where: { slotKey: "earthing" } });
  const seed = (k: string) => SEED_OPTIONS.find((x) => x.slotKey === "earthing" && x.key === k)!;
  if (!rows.some((r) => r.key === "aluminium")) await client.configuratorOption.create({ data: optionToRow(seed("aluminium")) });
  const terms = (r: (typeof rows)[number]) => (r.terms as { type: string; rate: number }[] | null) ?? [];
  const gi = rows.find((r) => r.key === "gi");
  if (gi && terms(gi).length === 0) await client.configuratorOption.update({ where: { id: gi.id }, data: { terms: seed("gi").terms as unknown as Prisma.InputJsonValue } });
  const cu = rows.find((r) => r.key === "copper");
  if (cu && terms(cu).length === 1 && terms(cu)[0].type === "FIXED" && terms(cu)[0].rate === 9500) {
    await client.configuratorOption.update({ where: { id: cu.id }, data: { terms: seed("copper").terms as unknown as Prisma.InputJsonValue } });
  }
  // standard packages that included GI strips now include the aluminium cable (kits keep what they are sold with)
  for (const p of await client.configuratorPackage.findMany({ where: { type: "CONFIGURABLE" } })) {
    const d = (p.defaults ?? {}) as Record<string, string>;
    if (d.earthing === "gi") await client.configuratorPackage.update({ where: { id: p.id }, data: { defaults: { ...d, earthing: "aluminium" } } });
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString() } } });
  return true;
}

/** One-time switch to the Library: the configurator's panels and inverters are replaced by the Design Portal
 *  Library's (Equipment), with prices carried over (see library-sync.ts). Admins can re-sync any time. */
export async function seedLibraryOptions(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-library-panels-inverters" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const { syncFromLibrary } = await import("./library-sync");
  const r = await syncFromLibrary(client);
  if (!r.ok) return false; // empty Library: try again next start
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), ...r } as Prisma.InputJsonValue } });
  return true;
}

/** One-time: the base packages use Premier Energies 550 Wp (after the Library sync). */
export async function seedPremierDefault(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-premier-550-default" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorRule.findUnique({ where: { type_key: { type: "MIGRATION", key: "2026-12-library-panels-inverters" } } }))) return false;
  const { setPreferredPanelDefault } = await import("./library-sync");
  const key = await setPreferredPanelDefault(client);
  if (!key) return false;
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), panels: key } as Prisma.InputJsonValue } });
  return true;
}

/** One-time: the walkway is offered on sheet roofs only (tin / asbestos); on RCC it is hidden. Other admin edits
 *  to the option's rules are kept. */
export async function seedTinOnlyWalkway(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-walkway-tin-only" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const rows = await client.configuratorOption.findMany({ where: { slotKey: "walkway" } });
  for (const r of rows) {
    if (r.key === "none") continue;
    const rules = (r.rules && typeof r.rules === "object" ? r.rules : {}) as Record<string, unknown>;
    const notNeeded = Array.isArray(rules.notNeededIf) ? (rules.notNeededIf as { field?: string }[]).filter((c) => c?.field !== "roofType") : rules.notNeededIf;
    const next = { ...rules, showIf: [{ field: "roofType", op: "in", value: ["TIN_SHED", "ASBESTOS"] }], ...(notNeeded !== undefined ? { notNeededIf: notNeeded } : {}) };
    await client.configuratorOption.update({ where: { id: r.id }, data: { rules: next as Prisma.InputJsonValue } });
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), options: rows.length } as Prisma.InputJsonValue } });
  return true;
}

/** Low-rise up to 6 panels starts as double tier (2 × 3): adds that design where it is missing and puts it first;
 *  the single-tier design stays as the other choice. Runs once; admins can reorder afterwards (Sort). */
export async function seedLowrise6Double(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-lowrise-6p-double" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  const rows = await client.configuratorRule.findMany({ where: { type: "STRUCTURE_DESIGN" } });
  if (!rows.length) return false;
  const d = (r: (typeof rows)[number]) => r.data as unknown as StructureDesign;
  const small = rows.filter((r) => d(r).optionKey === "lowrise" && d(r).minPanels <= 1 && d(r).maxPanels >= 6 && d(r).maxPanels <= 6);
  let double = small.find((r) => d(r).tiers === 2);
  if (!double) {
    const seed = SEED_STRUCTURE_DESIGNS.find((x) => x.optionKey === "lowrise" && x.maxPanels === 6 && x.tiers === 2)!;
    const single = small.find((r) => d(r).tiers === 1);
    const { key, sort: _s, ...data } = { ...seed, cost: single ? d(single).cost : seed.cost };
    double = await client.configuratorRule.create({ data: { type: "STRUCTURE_DESIGN", key: rows.some((r) => r.key === key) ? `${key}-${Date.now()}` : key, sort: 0, data: data as unknown as Prisma.InputJsonValue } });
  }
  const others = small.filter((r) => r.id !== double!.id);
  const top = Math.min(0, ...others.map((r) => r.sort));
  await client.configuratorRule.update({ where: { id: double.id }, data: { sort: top - 1, active: true } });
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), design: double.key } as Prisma.InputJsonValue } });
  return true;
}

/** DC cable, AC cable and ACDB/DCDB are shown as the make and spec we give, not priced per metre: the standard
 *  option of each loses its per-metre price (included in the package), the other options are turned off (an admin
 *  can turn one back on). Runs once. */
export async function seedCablesSpecOnly(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-cables-spec-only" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const slots = ["dc_cable", "ac_cable", "acdb_dcdb"];
  const pkg = await client.configuratorPackage.findFirst({ where: { active: true, type: "CONFIGURABLE" }, orderBy: { kwTier: "asc" } });
  const defaults = (pkg?.defaults ?? {}) as Record<string, string>;
  const changed: string[] = [];
  for (const slotKey of slots) {
    const rows = await client.configuratorOption.findMany({ where: { slotKey }, orderBy: [{ sort: "asc" }] });
    if (!rows.length) continue;
    const std = rows.find((r) => r.key === defaults[slotKey]) ?? rows.find((r) => r.active) ?? rows[0];
    for (const r of rows) {
      if (r.id === std.id) {
        const terms = ((r.terms ?? []) as { type?: string }[]).filter((t) => t.type !== "PER_METRE");
        await client.configuratorOption.update({ where: { id: r.id }, data: { terms: terms as Prisma.InputJsonValue, active: true } });
      } else if (r.active) {
        await client.configuratorOption.update({ where: { id: r.id }, data: { active: false } });
      }
      changed.push(`${slotKey}/${r.key}`);
    }
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), options: changed } as Prisma.InputJsonValue } });
  return true;
}

/** Dec 2026: the AC cable is aluminium armoured and runs in a conduit pipe; both are included up to G+1 and each
 *  floor above adds a per-floor amount the admin enters. Adds those two per-floor items to every building answer
 *  (rate 0 until set), drops "conduit" from the labour item's name and renames the standard AC cable. */
export async function seedFloorItems(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-floor-cable-pipe" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const changed: string[] = [];
  for (const r of await client.configuratorOption.findMany({ where: { slotKey: "building" } })) {
    type T = { type?: string; rate?: number; label?: { en?: string; bn?: string } };
    const terms = ((r.terms ?? []) as T[]).map((t) => (t.label?.en === "Lifting, conduit and labour per extra floor" ? { ...t, label: { en: "Lifting and labour per extra floor", bn: "প্রতি বাড়তি তলায় তোলা ও মজুরি" } } : t));
    for (const it of FLOOR_ITEMS) if (!terms.some((t) => t.label?.en === it.label.en)) terms.push(it);
    await client.configuratorOption.update({ where: { id: r.id }, data: { terms: terms as Prisma.InputJsonValue } });
    changed.push(r.key);
  }
  const ac = await client.configuratorOption.findFirst({ where: { slotKey: "ac_cable", key: "ac_std", nameEn: "4 sq mm copper AC cable" } });
  if (ac) await client.configuratorOption.update({ where: { id: ac.id }, data: { nameEn: "Aluminium armoured AC cable (with conduit pipe)", nameBn: "অ্যালুমিনিয়াম আর্মার্ড এসি তার (কন্ডুইট পাইপ সহ)" } });
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), options: changed } as Prisma.InputJsonValue } });
  return true;
}

/**
 * Battery backup (Dec 2026): adds the battery slot with "No battery" (what every package includes) and the generic
 * battery banks. The banks carry awaitingPrice, so nobody is offered them until an admin saves a price. The seeded
 * hybrid-ready inverters (family "hybrid") are marked as hybrid. Adds only what is missing: an admin's slot, options,
 * package defaults and inverter specs are never overwritten. Runs once (marker rule).
 */
export async function seedBatterySlot(client: PrismaClient | typeof db = db) {
  const marker = { type: "MIGRATION", key: "2026-12-battery-slot" };
  if (await client.configuratorRule.findUnique({ where: { type_key: marker } })) return false;
  if (!(await client.configuratorSlot.count())) return false;
  const added: string[] = [];
  const seedSlot = SEED_SLOTS.find((x) => x.key === "battery")!;
  if (!(await client.configuratorSlot.findFirst({ where: { key: seedSlot.key } }))) { await client.configuratorSlot.create({ data: slotToRow(seedSlot) }); added.push("slot"); }
  const have = new Set((await client.configuratorOption.findMany({ where: { slotKey: seedSlot.key }, select: { key: true } })).map((r) => r.key));
  for (const o of SEED_BATTERIES) if (!have.has(o.key)) { await client.configuratorOption.create({ data: optionToRow(o) }); added.push(o.key); }
  // every package includes "no battery" (only where it has no battery default yet)
  for (const p of await client.configuratorPackage.findMany()) {
    const d = (p.defaults ?? {}) as Record<string, string>;
    if (!d[seedSlot.key]) await client.configuratorPackage.update({ where: { id: p.id }, data: { defaults: { ...d, [seedSlot.key]: "none" } as Prisma.InputJsonValue } });
  }
  // the seeded hybrid-ready inverters can take a battery
  for (const r of await client.configuratorOption.findMany({ where: { slotKey: "inverter" } })) {
    const spec = (r.spec ?? {}) as Record<string, unknown>;
    if (spec.family !== "hybrid" || spec.hybrid !== undefined) continue;
    const seed = SEED_OPTIONS.find((x) => x.slotKey === "inverter" && x.key === r.key);
    const batBus = spec.batBus ?? seed?.spec.batBus ?? (Number(spec.phase) === 3 ? "HV" : "LV");
    await client.configuratorOption.update({ where: { id: r.id }, data: { spec: { ...spec, hybrid: true, topology: spec.topology ?? "hybrid", batBus } as Prisma.InputJsonValue } });
    added.push(`inverter:${r.key}`);
  }
  await client.configuratorRule.create({ data: { ...marker, sort: 0, data: { at: new Date().toISOString(), added } as Prisma.InputJsonValue } });
  return true;
}

const g = globalThis as unknown as { __cqSeeded?: boolean };
export async function ensureSeeded() {
  if (g.__cqSeeded) return;
  await seedCatalog().then(async (done) => { if (!done) await seedStructureDesigns(); await seedBrandsAndLa(); await seedLaTypes(); await renameCopperBondedLa(); await seedSsHardware(); await seedEarthingThree(); await seedLibraryOptions(); await seedPremierDefault(); await seedTinOnlyWalkway(); await seedLowrise6Double(); await seedCablesSpecOnly(); await seedFloorItems(); await seedBatterySlot(); }).catch((e) => {
    // A concurrent first request may have seeded already (unique keys): ignore that case.
    if (!String(e?.code ?? "").startsWith("P2002")) throw e;
  });
  g.__cqSeeded = true;
}
