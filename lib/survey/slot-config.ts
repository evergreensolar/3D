// The photo / video / document slots of the survey phone app, as the admin (or CTO) set them on the portal
// (/team/survey-form): which are shown, which are required, their names, their order, and any extra slots.
// Shared by the server and the phone; the server keeps it in AppSetting "surveyForm".
import { z } from "zod";
import { SLOTS, type Accept, type SlotDef } from "./form";

export type ObstaclePhoto = "required" | "optional" | "off";
export type SlotGroup = "pverp" | "roof" | "doc" | "video";
export interface FormSlot { slot: string; label: string; en: string; accept: Accept; required: boolean; enabled: boolean; group: SlotGroup; tip?: string; tipEn?: string; builtIn: boolean }
export interface SurveyFormConfig { slots: FormSlot[]; obstaclePhoto: ObstaclePhoto; by?: string | null; at?: string | null }

const BUILT_IN = new Map(SLOTS.map((s) => [s.slot, s]));
export const isBuiltIn = (slot: string) => BUILT_IN.has(slot);
const asGroup = (g: SlotDef["group"]): SlotGroup => (g === "obstacle" ? "pverp" : g);
export const groupFor = (a: Accept): SlotGroup => (a === "video" ? "video" : a === "document" ? "doc" : "pverp");

/**
 * Until an admin saves the Survey form page: every slot shown and every one optional (the owner's choice while the
 * app is being tried out), obstacle photos optional. Tick "Required" on that page to ask for a photo again.
 */
export function defaultConfig(): SurveyFormConfig {
  return { slots: SLOTS.map((s) => ({ slot: s.slot, label: s.label, en: s.en, accept: s.accept, required: false, enabled: true, group: asGroup(s.group), tip: s.tip, tipEn: s.tipEn, builtIn: true })), obstaclePhoto: "optional" };
}

const text = (max: number) => z.string().trim().max(max);
export const slotSchema = z.object({
  slot: z.string().regex(/^EXTRA_[A-Z0-9_]{1,24}$|^(ROOF_CORNER_[1-4]|HORIZON_(NORTH|EAST|SOUTH|WEST)|COMPASS|DB_METER|ELECTRICITY_BILL|WALKAROUND)$/, "Unknown slot name"),
  label: text(60).min(1, "Every slot needs a Bengali name"),
  en: text(60).min(1, "Every slot needs an English name"),
  accept: z.enum(["photo", "video", "document"]),
  required: z.boolean(),
  enabled: z.boolean(),
  group: z.enum(["pverp", "roof", "doc", "video"]),
  tip: text(120).optional(),
  tipEn: text(120).optional(),
});
export const configSchema = z.object({
  slots: z.array(slotSchema).min(1).max(60),
  obstaclePhoto: z.enum(["required", "optional", "off"]),
}).strict();

/**
 * Any stored or sent config → a whole one: unknown slots dropped, a built-in slot keeps its kind of file (the
 * portal and PVERP expect it), a built-in slot missing from the list comes back (switched on), names are trimmed.
 */
export const FORM_VERSION = 2;
export function normaliseConfig(raw: unknown, opts: { stored?: boolean } = {}): SurveyFormConfig {
  const base = defaultConfig();
  const r = (raw ?? {}) as { slots?: unknown; obstaclePhoto?: unknown; by?: unknown; at?: unknown; v?: unknown };
  // A form saved before version 2 had every photo required. The owner made them all optional (Dec 2026): such a
  // stored form is read with nothing required, once; the admin can tick "Required" again and save.
  const before2 = opts.stored === true && r.v !== FORM_VERSION;
  const seen = new Set<string>();
  const slots: FormSlot[] = [];
  for (const x of Array.isArray(r.slots) ? r.slots : []) {
    const p = slotSchema.safeParse(x);
    if (!p.success || seen.has(p.data.slot)) continue;
    const b = BUILT_IN.get(p.data.slot);
    if (!b && !p.data.slot.startsWith("EXTRA_")) continue;
    seen.add(p.data.slot);
    slots.push({ ...p.data, required: before2 ? false : p.data.required, accept: b ? b.accept : p.data.accept, tip: p.data.tip || undefined, tipEn: p.data.tipEn || undefined, builtIn: !!b });
  }
  for (const s of base.slots) if (!seen.has(s.slot)) slots.push(s);
  const op = r.obstaclePhoto === "off" ? "off" : r.obstaclePhoto === "required" && !before2 ? "required" : "optional";
  return { slots, obstaclePhoto: op, by: typeof r.by === "string" ? r.by : null, at: typeof r.at === "string" ? r.at : null };
}

/** The slots the phone shows (switched-on ones, in the admin's order). A switched-off slot is never required. */
export const activeSlots = (c: SurveyFormConfig): SlotDef[] =>
  c.slots.filter((s) => s.enabled).map((s) => ({ slot: s.slot, label: s.label, en: s.en, accept: s.accept, required: s.required, group: s.group, tip: s.tip, tipEn: s.tipEn }));

/** A new slot's code from its English name: EXTRA_ROOF_TOP_VIEW, made unique. */
export function newSlotCode(en: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const stem = (en.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "SLOT").slice(0, 20);
  for (let i = 1; i < 1000; i++) {
    const code = `EXTRA_${i === 1 ? stem : `${stem.slice(0, 20 - String(i).length - 1)}_${i}`}`;
    if (!used.has(code)) return code;
  }
  return `EXTRA_S${Date.now().toString(36).toUpperCase().slice(-8)}`;
}

/** What the server checks need: slots no longer required, custom required slots, obstacle photos, names. */
export interface SlotRules { notRequired: string[]; alsoRequired: string[]; obstaclePhoto: ObstaclePhoto; labels: Record<string, string> }
export function rulesFrom(c: SurveyFormConfig): SlotRules {
  const on = (s: FormSlot) => s.enabled && s.required;
  return {
    notRequired: c.slots.filter((s) => !on(s)).map((s) => s.slot),
    alsoRequired: c.slots.filter((s) => on(s) && !s.builtIn).map((s) => s.slot),
    obstaclePhoto: c.obstaclePhoto,
    labels: Object.fromEntries(c.slots.map((s) => [s.slot, s.en])),
  };
}
