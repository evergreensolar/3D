// Admin CRUD for the catalogue (packages, slots, options, rules, brands) and CSV import/export of price tables.
// Only roles in settings.priceEditorRoles reach these functions (checked in the route).
import { listEquipment } from "@/lib/engineering/store";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";
import "server-only";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { ADJUSTMENT_TYPES } from "../engine/types";
import { applyAwaitingPrice } from "../engine/battery";
import { price } from "../engine/pricing";
import { checkDesigns } from "../engine/structure";
import { invalidateCatalog, loadCatalog } from "./catalog";

const key = z.string().trim().regex(/^[A-Za-z0-9_.\-]{1,64}$/, "Use letters, digits, - _ . only");
const text2 = z.object({ en: z.string().max(1000), bn: z.string().max(1000) });
const condition = z.object({ field: z.string().max(80), op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "in", "nin"]), value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]) });
const conditionList = z.array(z.union([condition, z.object({ any: z.array(condition) })])).max(20);
const rules = z.object({ showIf: conditionList.optional(), incompatibleIf: conditionList.optional(), recommendIf: conditionList.optional(), notNeededIf: conditionList.optional(), incompatibleReason: text2.optional() }).strict();
const material = z.object({ code: z.string().min(1).max(64), name: z.string().max(200), qty: z.number().min(0), per: z.enum(["UNIT", "PANEL", "KW", "METRE", "FLOOR"]), uom: z.string().max(20).optional() });
const coach = z.object({ points: z.array(text2).max(20).optional(), objections: z.array(z.object({ q: text2, a: text2 })).max(20).optional() });
const money = z.coerce.number().finite().min(-10_000_000).max(100_000_000);

export const packageInput = z.object({
  key, type: z.enum(["CONFIGURABLE", "FIXED_KIT"]), nameEn: z.string().min(1).max(200), nameBn: z.string().max(200),
  kwTier: z.coerce.number().min(0.1).max(1000), basePrice: z.coerce.number().int().min(0).max(100_000_000),
  defaults: z.record(key, key), baselinePanelCount: z.coerce.number().int().min(1).max(500), includedFloors: z.coerce.number().int().min(0).max(20),
  includedCableM: z.coerce.number().min(0).max(1000), extraPanelRate: z.coerce.number().int().min(0).max(1_000_000),
  lockedSlots: z.array(key).default([]), erpMaterials: z.array(material).nullable().optional(), sort: z.coerce.number().int().default(0), active: z.boolean().default(true),
});

export const slotInput = z.object({
  key, kind: z.enum(["PANEL", "INVERTER", "CHOICE", "INFO"]), nameEn: z.string().min(1).max(200), nameBn: z.string().max(200),
  descEn: z.string().max(2000).nullable().optional(), descBn: z.string().max(2000).nullable().optional(), modelKey: key,
  badges: z.array(z.string().max(40)).default([]), coach: coach.nullable().optional(), sort: z.coerce.number().int().default(0), active: z.boolean().default(true),
});

export const optionInput = z.object({
  slotKey: key, key, nameEn: z.string().min(1).max(200), nameBn: z.string().max(200),
  descEn: z.string().max(2000).nullable().optional(), descBn: z.string().max(2000).nullable().optional(),
  benefitEn: z.string().max(500).nullable().optional(), benefitBn: z.string().max(500).nullable().optional(),
  whyEn: z.string().max(500).nullable().optional(), whyBn: z.string().max(500).nullable().optional(),
  warrantyEn: z.string().max(500).nullable().optional(), warrantyBn: z.string().max(500).nullable().optional(),
  brandKey: key.nullable().optional(), spec: z.record(z.string(), z.unknown()).default({}),
  terms: z.array(z.object({ type: z.enum(ADJUSTMENT_TYPES as [string, ...string[]]), rate: money, label: text2.optional() })).max(10),
  rules: rules.nullable().optional(), erpMaterials: z.array(material).nullable().optional(), coach: coach.nullable().optional(),
  imageUrl: z.string().url().max(1000).nullable().optional().or(z.literal("")), modelUrl: z.string().max(1000).nullable().optional().or(z.literal("")),
  equipmentId: z.string().max(40).nullable().optional(), sort: z.coerce.number().int().default(0), active: z.boolean().default(true),
});

export const ruleInput = z.object({ type: z.enum(["RECOMMEND", "PRESET", "QUESTION", "STRUCTURE_DESIGN"]), key, data: z.record(z.string(), z.unknown()), sort: z.coerce.number().int().default(0), active: z.boolean().default(true) });

const designFile = z.object({ name: z.string().max(200), key: z.string().max(400), size: z.number().int().min(0), uploadedAt: z.string().max(40) });
/** The data of a STRUCTURE_DESIGN rule (the key and sort live on the rule row). */
export const structureDesignData = z.object({
  optionKey: key,
  minPanels: z.coerce.number().int().min(1).max(500),
  maxPanels: z.coerce.number().int().min(1).max(500),
  tiers: z.coerce.number().int().min(1).max(6),
  cost: z.coerce.number().int().min(0).max(100_000_000),
  name: text2,
  layout: text2.optional(),
  steelKg: z.coerce.number().min(0).max(100000).optional(),
  files: z.array(designFile).max(20).default([]),
  laExtensionM: z.coerce.number().min(0).max(30).optional(),
  kitKey: key.optional(),
  libraryId: z.string().regex(/^[a-z0-9]{10,40}$/i).optional(),
  footprintWM: z.coerce.number().min(0).max(200).optional(),
  footprintDM: z.coerce.number().min(0).max(200).optional(),
  heightFrontM: z.coerce.number().min(0).max(20).optional(),
  heightRearM: z.coerce.number().min(0).max(20).optional(),
}).refine((d) => d.maxPanels >= d.minPanels, { message: "maxPanels must be at least minPanels", path: ["maxPanels"] });
export const brandInput = z.object({ key, name: z.string().min(1).max(120), logoUrl: z.string().max(1000).nullable().optional(), authorisedPartner: z.boolean().default(false), active: z.boolean().default(true) });

const j = (v: unknown) => (v === null || v === undefined ? undefined : (v as Prisma.InputJsonValue));

/** After any catalogue change: the base package must still price without errors (catches broken defaults). */
async function smokeTest() {
  const { catalog } = await loadCatalog({ fresh: true });
  const gaps = checkDesigns(catalog.structureDesigns ?? []);
  if (gaps.length) return `Structure designs: ${gaps.join("; ")}`;
  for (const p of catalog.packages) {
    try { price(catalog, { requestedKw: p.kwTier, choices: {}, packageKey: p.type === "FIXED_KIT" ? p.key : null }); }
    catch (e) { return `Package ${p.key} no longer prices: ${(e as Error).message}`; }
  }
  return null;
}

export async function upsert(entity: string, input: unknown): Promise<{ ok: true; warning?: string | null } | { ok: false; error: string }> {
  try {
    if (entity === "packages") {
      const d = packageInput.parse(input);
      const data = { ...d, defaults: d.defaults, lockedSlots: d.lockedSlots, erpMaterials: j(d.erpMaterials) };
      await db.configuratorPackage.upsert({ where: { key: d.key }, create: data, update: data });
    } else if (entity === "slots") {
      const d = slotInput.parse(input);
      const data = { ...d, badges: d.badges, coach: j(d.coach) };
      await db.configuratorSlot.upsert({ where: { key: d.key }, create: data, update: data });
    } else if (entity === "options") {
      const d = optionInput.parse(input);
      if (!(await db.configuratorSlot.count({ where: { key: d.slotKey } }))) return { ok: false, error: `Unknown slot ${d.slotKey}` };
      // a price entered by an admin is no longer the Library import's placeholder
      const before = await db.configuratorOption.findUnique({ where: { slotKey_key: { slotKey: d.slotKey, key: d.key } }, select: { terms: true, spec: true } });
      const spec = d.spec as Record<string, unknown>;
      if (spec?.pricePlaceholder && before && JSON.stringify(before.terms) !== JSON.stringify(d.terms)) delete spec.pricePlaceholder;
      applyAwaitingPrice(d.slotKey, spec, d.terms, before?.terms, (before?.spec as { extraByPkg?: unknown } | null)?.extraByPkg);
      const data = {
        ...d, spec: d.spec as Prisma.InputJsonValue, terms: d.terms as Prisma.InputJsonValue, rules: j(d.rules), erpMaterials: j(d.erpMaterials), coach: j(d.coach),
        imageUrl: d.imageUrl || null, modelUrl: d.modelUrl || null,
      };
      await db.configuratorOption.upsert({ where: { slotKey_key: { slotKey: d.slotKey, key: d.key } }, create: data, update: data });
    } else if (entity === "rules") {
      const d = ruleInput.parse(input);
      if (d.type === "STRUCTURE_DESIGN") {
        const parsed = structureDesignData.parse(d.data);
        if (!(await db.configuratorOption.count({ where: { slotKey: "structure", key: parsed.optionKey } }))) return { ok: false, error: `Unknown structure option ${parsed.optionKey}` };
        if (parsed.kitKey && !(await db.configuratorPackage.count({ where: { key: parsed.kitKey, type: "FIXED_KIT" } }))) return { ok: false, error: `Unknown kit ${parsed.kitKey}` };
        if (parsed.libraryId) {
          // A Library structure: the panel count, rows and roof space come from the uploaded model.
          const t = await db.structureTemplate.findUnique({ where: { id: parsed.libraryId } });
          if (!t) return { ok: false, error: "This Library structure no longer exists" };
          const m = t.meta as { w?: number; d?: number; modules?: { z: number }[] } | null;
          // never more panels than the model has; fewer is allowed (the admin knows what the structure really holds)
          parsed.maxPanels = Math.min(parsed.maxPanels, t.panelCount);
          parsed.minPanels = Math.min(parsed.minPanels, parsed.maxPanels);
          const rowsZ = [...new Set((m?.modules ?? []).map((x) => Math.round(x.z / 0.5)))].length;
          if (rowsZ) parsed.tiers = Math.min(6, rowsZ);
          if (!parsed.footprintWM && m?.w) parsed.footprintWM = Math.round(m.w * 100) / 100;
          if (!parsed.footprintDM && m?.d) parsed.footprintDM = Math.round(m.d * 100) / 100;
        }
        // Files are attached through the upload endpoint only; keep the stored list.
        const prev = await db.configuratorRule.findUnique({ where: { type_key: { type: d.type, key: d.key } } });
        d.data = { ...parsed, files: ((prev?.data as { files?: unknown[] } | null)?.files ?? []) };
      }
      const data = { ...d, data: d.data as Prisma.InputJsonValue };
      await db.configuratorRule.upsert({ where: { type_key: { type: d.type, key: d.key } }, create: data, update: data });
    } else if (entity === "brands") {
      const d = brandInput.parse(input);
      await db.configuratorBrand.upsert({ where: { key: d.key }, create: d, update: d });
    } else return { ok: false, error: "Unknown entity" };
    invalidateCatalog(); // customers see the change at once
    return { ok: true, warning: await smokeTest() };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: `${e.issues[0]?.path.join(".")}: ${e.issues[0]?.message}` };
    throw e;
  }
}

export async function list(entity: string) {
  switch (entity) {
    case "packages": return db.configuratorPackage.findMany({ orderBy: [{ type: "asc" }, { kwTier: "asc" }] });
    case "slots": return db.configuratorSlot.findMany({ orderBy: { sort: "asc" } });
    case "options": return db.configuratorOption.findMany({ orderBy: [{ slotKey: "asc" }, { sort: "asc" }] });
    case "rules": return db.configuratorRule.findMany({ orderBy: [{ type: "asc" }, { sort: "asc" }] });
    case "brands": return db.configuratorBrand.findMany({ orderBy: { name: "asc" } });
    // the Library's panels and inverters (for the "Panels & inverters" tab: what is linked, what is new)
    case "library": {
      const [m, i] = await Promise.all([listEquipment<ModuleSpec>("module", true), listEquipment<InverterSpec>("inverter", true)]);
      return [...m.map((x) => ({ ...x, kind: "module" })), ...i.map((x) => ({ ...x, kind: "inverter" }))]
        .map((x) => ({ id: x.id, kind: x.kind, make: x.make, model: x.model, rating: x.rating, active: x.active }));
    }
    default: return null;
  }
}

// ------------------------------------------------------------------ bulk actions (multi-select)

const bulkSchema = z.object({
  action: z.enum(["deactivate", "activate", "delete"]),
  rows: z.array(z.object({ key, slotKey: key.optional(), type: z.string().max(64).optional() })).min(1).max(1000),
});

/** Deactivate / activate / delete many rows at once. Deleting skips rows still in use (a package default,
 *  a kit's locked item, a brand with options); slots are never deleted. Old quotes keep their own snapshot. */
export async function bulk(entity: string, input: unknown): Promise<{ ok: true; done: number; skipped: string[] } | { ok: false; error: string }> {
  const parsed = bulkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request" };
  const { action, rows } = parsed.data;
  if (action === "delete" && entity === "slots") return { ok: false, error: "Component slots can only be deactivated" };
  // rows may change on the way even when one fails, so the cached catalogue is dropped in every case
  try { return await bulkRows(entity, action, rows); } finally { invalidateCatalog(); }
}

async function bulkRows(entity: string, action: z.infer<typeof bulkSchema>["action"], rows: z.infer<typeof bulkSchema>["rows"]): Promise<{ ok: true; done: number; skipped: string[] } | { ok: false; error: string }> {
  const skipped: string[] = [];
  let done = 0;
  const pkgs = entity === "options" || entity === "brands" ? await db.configuratorPackage.findMany({ select: { key: true, defaults: true } }) : [];
  const usedOption = (slotKey: string, k: string) => pkgs.find((p) => (p.defaults as Record<string, string> | null)?.[slotKey] === k)?.key;
  for (const r of rows) {
    if (action !== "delete") {
      const data = { active: action === "activate" };
      const res = entity === "packages" ? await db.configuratorPackage.updateMany({ where: { key: r.key }, data })
        : entity === "slots" ? await db.configuratorSlot.updateMany({ where: { key: r.key }, data })
        : entity === "options" ? await db.configuratorOption.updateMany({ where: { key: r.key, slotKey: r.slotKey ?? "" }, data })
        : entity === "rules" ? await db.configuratorRule.updateMany({ where: { key: r.key, type: r.type ?? "" }, data })
        : entity === "brands" ? await db.configuratorBrand.updateMany({ where: { key: r.key }, data }) : null;
      if (!res) return { ok: false, error: "Unknown entity" };
      done += res.count;
      continue;
    }
    if (entity === "options") {
      const pk = usedOption(r.slotKey ?? "", r.key);
      if (pk) { skipped.push(`${r.key} (default of package ${pk} — deactivate it or change the package first)`); continue; }
      done += (await db.configuratorOption.deleteMany({ where: { key: r.key, slotKey: r.slotKey ?? "" } })).count;
    } else if (entity === "packages") {
      done += (await db.configuratorPackage.deleteMany({ where: { key: r.key } })).count;
    } else if (entity === "rules") {
      if (r.type === "MIGRATION") { skipped.push(`${r.key} (migration marker)`); continue; }
      done += (await db.configuratorRule.deleteMany({ where: { key: r.key, type: r.type ?? "" } })).count;
    } else if (entity === "brands") {
      if (await db.configuratorOption.count({ where: { brandKey: r.key } })) { skipped.push(`${r.key} (has options)`); continue; }
      done += (await db.configuratorBrand.deleteMany({ where: { key: r.key } })).count;
    } else return { ok: false, error: "Unknown entity" };
  }
  return { ok: true, done, skipped };
}

// ------------------------------------------------------------------ CSV (opens in Excel)

const COLS = {
  packages: ["key", "type", "nameEn", "nameBn", "kwTier", "basePrice", "baselinePanelCount", "includedFloors", "includedCableM", "extraPanelRate", "defaults", "lockedSlots", "erpMaterials", "sort", "active"],
  options: ["slotKey", "key", "nameEn", "nameBn", "brandKey", "terms", "spec", "rules", "erpMaterials", "warrantyEn", "warrantyBn", "benefitEn", "benefitBn", "modelUrl", "sort", "active"],
} as const;
const JSON_COLS = new Set(["defaults", "lockedSlots", "erpMaterials", "terms", "spec", "rules"]);

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formulas (CSV injection) and quote every field.
  return `"${(/^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export async function exportCsv(entity: "packages" | "options"): Promise<string> {
  const rows = (await list(entity)) as Record<string, unknown>[];
  const cols = COLS[entity];
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n");
}

export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], f = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(f); f = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(f); out.push(row); row = []; f = ""; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out.filter((r) => r.some((c) => c.trim()));
}

export async function importCsv(entity: "packages" | "options", text: string) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { ok: false as const, error: "The file has no rows" };
  const head = rows[0].map((h) => h.trim());
  const errors: string[] = [];
  let saved = 0;
  for (const [n, r] of rows.slice(1).entries()) {
    const o: Record<string, unknown> = {};
    head.forEach((h, i) => {
      let v: unknown = (r[i] ?? "").replace(/^'(?=[=+\-@])/, "");
      if (JSON_COLS.has(h)) { try { v = v ? JSON.parse(v as string) : null; } catch { errors.push(`Row ${n + 2}: ${h} is not valid JSON`); } }
      else if (h === "active") v = String(v).toLowerCase() !== "false";
      else if (v === "") v = null;
      o[h] = v;
    });
    if (entity === "options" && o.rules === null) delete o.rules;
    const res = await upsert(entity, o);
    if (res.ok) saved++; else errors.push(`Row ${n + 2}: ${res.error}`);
  }
  return { ok: true as const, saved, errors };
}

// ------------------------------------------------------------------ structure design files (.BEN, drawings)

export const DESIGN_FILE_MAX = 25 * 1024 * 1024;
const safeName = (n: string) => n.normalize("NFKC").replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "file";

/** Stores a file for a structure design (any engineering format: .BEN, .STD, .PDF, .DWG, images). */
export async function attachDesignFile(designKey: string, fileName: string, body: Buffer) {
  const rule = await db.configuratorRule.findUnique({ where: { type_key: { type: "STRUCTURE_DESIGN", key: designKey } } });
  if (!rule) return { ok: false as const, error: "Unknown structure design" };
  if (!body.length) return { ok: false as const, error: "The file is empty" };
  if (body.length > DESIGN_FILE_MAX) return { ok: false as const, error: "File too large (max 25 MB)" };
  const name = safeName(fileName);
  const storageKey = `configurator/structure/${designKey}/${Date.now()}-${name}`;
  await storage().put(storageKey, body, { contentType: "application/octet-stream", downloadName: name });
  const data = rule.data as Record<string, unknown>;
  const files = [...((data.files as unknown[]) ?? []), { name, key: storageKey, size: body.length, uploadedAt: new Date().toISOString() }];
  await db.configuratorRule.update({ where: { id: rule.id }, data: { data: { ...data, files } as Prisma.InputJsonValue } });
  invalidateCatalog(); // the design's file list is part of the catalogue
  return { ok: true as const, files };
}

export async function removeDesignFile(designKey: string, storageKey: string) {
  const rule = await db.configuratorRule.findUnique({ where: { type_key: { type: "STRUCTURE_DESIGN", key: designKey } } });
  if (!rule) return { ok: false as const, error: "Unknown structure design" };
  const data = rule.data as { files?: { key: string }[] };
  const files = (data.files ?? []).filter((f) => f.key !== storageKey);
  await db.configuratorRule.update({ where: { id: rule.id }, data: { data: { ...data, files } as Prisma.InputJsonValue } });
  invalidateCatalog();
  await storage().delete(storageKey).catch(() => {});
  return { ok: true as const, files };
}
