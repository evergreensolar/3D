// Module settings (admin → Quotes → Settings): engine auto-rules, subsidy, savings, tax, validity, OTP,
// PDF branding, the feature flag and role permissions. Stored as one AppSetting row ("cq.settings").
import type { Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import type { EngineSettings, Text2 } from "../engine/types";
import { SEED_OFFERING, SEED_SETTINGS } from "../seed/catalog";

export const SETTINGS_KEY = "cq.settings";

export interface CqSettings {
  /** Feature flag CONFIGURATOR_QUOTE: Mode B is offered only to these roles (empty = off). */
  enabledRoles: Role[];
  /** Who may edit prices, packages, options and rules. */
  priceEditorRoles: Role[];
  /** Largest discount each role may give, % of the total (0 = none). Reason is always required and logged. */
  discountLimitPct: Partial<Record<Role, number>>;
  validityDays: number;
  shareLinkDays: number;
  defaultLanguage: "bn" | "en";
  otp: { cooldownSec: number; maxPerHour: number; maxAttempts: number; lockAfterFailedCodes: number; lockMinutes: number; ttlMin: number };
  /** Optional per-quote access code as an alternative to OTP. */
  accessCodeEnabled: boolean;
  /**
   * How a customer opens their quotation. "AUTO": by OTP once an SMS or WhatsApp provider is connected, until then
   * with the registered mobile number only (no code can reach the customer yet). "OTP": always a code.
   * "MOBILE": the registered mobile number only (the link itself is the secret).
   */
  customerLogin: "AUTO" | "OTP" | "MOBILE";
  /** Customers may start a quotation themselves at /quote (mobile verified by OTP before they see it). */
  selfServeEnabled: boolean;
  branding: { companyName: string; phone: string; email: string; website: string; address: string; gstin: string; terms: string[]; termsBn?: string[]; termsHi?: string[] };
  offering: Record<string, Text2>;
  engine: EngineSettings;
}

export const DEFAULT_SETTINGS: CqSettings = {
  enabledRoles: ["ADMIN", "SALES", "DESIGN_HEAD"],
  priceEditorRoles: ["ADMIN"],
  discountLimitPct: { ADMIN: 15, DESIGN_HEAD: 5, SALES: 2, DESIGNER: 0 },
  validityDays: 15,
  shareLinkDays: 30,
  defaultLanguage: "bn",
  otp: { cooldownSec: 45, maxPerHour: 6, maxAttempts: 5, lockAfterFailedCodes: 3, lockMinutes: 30, ttlMin: 10 },
  accessCodeEnabled: false,
  customerLogin: "AUTO",
  selfServeEnabled: true,
  branding: {
    companyName: "Evergreen Solar", phone: "", email: "", website: "", address: "West Bengal", gstin: "",
    terms: [
      "Prices are for the configuration shown and are valid until the date above.",
      "Final price is confirmed after the site survey; structure and cable lengths may change with site conditions.",
      "Subsidy, where shown, is paid by the government under the scheme in force; Evergreen Solar assists with the application.",
      "Payment terms: as per the order confirmation.",
    ],
  },
  offering: SEED_OFFERING,
  engine: SEED_SETTINGS,
};

const text2 = z.object({ en: z.string().max(500), bn: z.string().max(500) });
const role = z.enum(["ADMIN", "DESIGNER", "SALES", "DESIGN_HEAD", "SITE_ENGINEER"]);
const pos = z.coerce.number().min(0);

export const engineSettingsSchema = z.object({
  minKw: pos, maxKw: pos, minPanels: z.coerce.number().int().min(1), maxPanels: z.coerce.number().int().min(1),
  dcAcMin: z.coerce.number().min(0.5).max(2), dcAcMax: z.coerce.number().min(0.5).max(2),
  threePhaseAboveKw: pos, matchSupplyPhase: z.boolean(), cableMetresPerFloor: pos, roofAreaFactor: z.coerce.number().min(1).max(5),
  defaultPanelAreaM2: pos, gstPct: z.coerce.number().min(0).max(50), pricesIncludeGst: z.boolean(), taxDisplay: z.enum(["INCLUSIVE", "EXCLUSIVE"]),
  subsidy: z.object({
    enabled: z.boolean(), maxAmount: pos, requiresDcr: z.boolean(), note: text2,
    slabs: z.array(z.object({ fromKw: pos, toKw: pos, perKw: pos })).max(20),
  }),
  savings: z.object({
    enabled: z.boolean(), unitsPerKwpPerDay: z.coerce.number().min(0).max(10), tariff: pos,
    // sizes the system from the bill (default 3.8); kept apart from the P50 generation figure above
    sizingUnitsPerKwpPerDay: z.coerce.number().min(1).max(10).optional(),
    years: z.coerce.number().int().min(1).max(40).optional(), degradationPct: z.coerce.number().min(0).max(5).optional(),
    tariffRisePct: z.coerce.number().min(0).max(20).optional(), co2KgPerUnit: z.coerce.number().min(0).max(2).optional(),
    // battery quotes: power-cut hours a day, and what a unit of backup is worth (0 / unset = not shown)
    outageHoursPerDay: z.coerce.number().min(0).max(24).optional(), backupValuePerKwh: z.coerce.number().min(0).max(1000).optional(),
  }),
  emi: z.object({ enabled: z.boolean(), ratePct: z.coerce.number().min(0).max(40), months: z.coerce.number().int().min(1).max(360), downPaymentPct: z.coerce.number().min(0).max(100) }),
  sizingStepKw: z.coerce.number().min(0.1).max(5),
  sizePricing: z.enum(["WP", "PANEL", "PACKAGE"]).optional(),
  inverterRule: z.enum(["NEAREST", "SMALLEST"]).optional(),
  panelCredit: z.boolean().optional(),
  floorExtra: z.record(z.string().regex(/^[A-Za-z0-9_.\-]{1,64}$/), z.record(z.string().regex(/^\d{1,2}$/), z.coerce.number().int().min(0).max(10_000_000))).optional(),
  panelLimits: z.record(z.string().regex(/^[A-Za-z0-9_.\-]{1,64}$/), z.object({ less: z.coerce.number().int().min(0).max(20), more: z.coerce.number().int().min(0).max(20) })).optional(),
  sizeAnchor: z.string().regex(/^[A-Za-z0-9_.\-]{1,64}$/).optional(),
  laExtenderLengthM: z.coerce.number().min(0.5).max(10).optional(),
  laExtenderPrice: z.coerce.number().min(0).max(100000).optional(),
  includedMaterials: z.array(z.object({ name: text2, detail: text2 })).max(40).optional(),
  offers: z.array(z.object({
    key: z.string().regex(/^[a-z0-9_-]{1,40}$/), gift: text2, note: text2.optional(), minTotal: z.coerce.number().min(0).max(100000000),
    requires: z.array(z.object({ slotKey: z.string().max(60), optionKey: z.string().max(60) })).max(10).optional(),
    erpCode: z.string().max(60).optional(), emoji: z.string().max(8).optional(),
    image: z.string().regex(/^\/cq-gifts\/[a-z0-9_-]{1,40}\.png$/).optional(),
  })).max(10).optional(),
}).refine((s) => s.minKw < s.maxKw && s.dcAcMin <= s.dcAcMax && s.minPanels <= s.maxPanels, { message: "Check the min/max values" });

export const settingsSchema = z.object({
  enabledRoles: z.array(role),
  priceEditorRoles: z.array(role).min(1),
  discountLimitPct: z.record(z.string(), z.coerce.number().min(0).max(100)),
  validityDays: z.coerce.number().int().min(1).max(365),
  shareLinkDays: z.coerce.number().int().min(1).max(365),
  defaultLanguage: z.enum(["bn", "en"]),
  otp: z.object({
    cooldownSec: z.coerce.number().int().min(10).max(600), maxPerHour: z.coerce.number().int().min(1).max(30),
    maxAttempts: z.coerce.number().int().min(1).max(10), lockAfterFailedCodes: z.coerce.number().int().min(1).max(20),
    lockMinutes: z.coerce.number().int().min(1).max(1440), ttlMin: z.coerce.number().int().min(2).max(60),
  }),
  accessCodeEnabled: z.boolean(),
  customerLogin: z.enum(["AUTO", "OTP", "MOBILE"]).default("AUTO"),
  selfServeEnabled: z.boolean().default(true),
  branding: z.object({
    companyName: z.string().max(120), phone: z.string().max(60), email: z.string().max(120), website: z.string().max(200),
    address: z.string().max(500), gstin: z.string().max(30), terms: z.array(z.string().max(500)).max(20),
    // The same terms in Bengali / Hindi for the PDF (empty: the built-in translation of the default terms, else English).
    termsBn: z.array(z.string().max(500)).max(20).optional(), termsHi: z.array(z.string().max(500)).max(20).optional(),
  }),
  offering: z.record(z.string().regex(/^[a-zA-Z0-9_]{1,40}$/), text2),
  engine: engineSettingsSchema,
});

/** Deep-merge saved values over the defaults, so new settings get their default after an upgrade. */
function merge<T>(def: T, saved: unknown): T {
  if (saved === undefined || saved === null) return def;
  if (Array.isArray(def) || typeof def !== "object" || def === null) return saved as T;
  if (typeof saved !== "object" || Array.isArray(saved)) return def;
  const out: Record<string, unknown> = { ...(def as Record<string, unknown>) };
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

/**
 * Settings saved before sizingUnitsPerKwpPerDay existed sized systems with their own unitsPerKwpPerDay: keep sizing
 * with that value (not the new default), so their recommended sizes and prices stay exactly as they were.
 */
function keepSizing(s: CqSettings, saved: unknown) {
  const sv = (saved as { engine?: { savings?: Record<string, unknown> } } | null | undefined)?.engine?.savings;
  if (sv && sv.sizingUnitsPerKwpPerDay === undefined && typeof sv.unitsPerKwpPerDay === "number" && sv.unitsPerKwpPerDay >= 1) {
    s.engine = { ...s.engine, savings: { ...s.engine.savings, sizingUnitsPerKwpPerDay: sv.unitsPerKwpPerDay } };
  }
  return s;
}

export async function getSettings(): Promise<CqSettings> {
  const row = await db.appSetting.findUnique({ where: { key: SETTINGS_KEY } });
  const s = keepSizing(merge(DEFAULT_SETTINGS, row?.value), row?.value);
  // Env override for emergencies / rollout: CONFIGURATOR_QUOTE=off hides Mode B for everyone.
  if (process.env.CONFIGURATOR_QUOTE === "off") s.enabledRoles = [];
  return s;
}

export async function saveSettings(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = settingsSchema.safeParse(input);
  if (!p.success) return { ok: false, error: `${p.error.issues[0]?.path.join(".")}: ${p.error.issues[0]?.message}` };
  await db.appSetting.upsert({ where: { key: SETTINGS_KEY }, create: { key: SETTINGS_KEY, value: p.data }, update: { value: p.data } });
  // the cached catalogue carries these settings (imported here, not at the top: catalog.ts imports this file)
  (await import("./catalog")).invalidateCatalog();
  return { ok: true };
}

export const isModuleEnabledFor = (s: CqSettings, r: Role) => s.enabledRoles.includes(r);
export const canEditPrices = (s: CqSettings, r: Role) => s.priceEditorRoles.includes(r);
export const discountLimit = (s: CqSettings, r: Role) => s.discountLimitPct[r] ?? 0;
