// API 1 body (POST /api/erp/v1/surveys): what the ERP sends for one completed site survey.
// All lengths in metres, angles in degrees, times ISO 8601 with offset. Enum values UPPER_SNAKE_CASE.
// "Required" means present and not zero: a measured value, or an explicit null where the doc allows
// "not applicable" (e.g. no parapet). Keep docs/erp-api.md in step with this file.
import { createHash } from "node:crypto";
import { z } from "zod";
import { normaliseMobile } from "@/lib/validation";

export const ROOF_TYPES = ["RCC", "TIN_SHED", "ASBESTOS", "TILED", "OTHER"] as const;
export const SYSTEM_TYPES = ["ON_GRID", "OFF_GRID", "HYBRID"] as const;
export const STRUCTURE_TYPES = ["STANDARD", "ELEVATED", "FLUSH", "CUSTOM"] as const;
export const OBSTACLE_KINDS = ["STAIR", "TANK", "NEIGHBOUR", "TREE", "BOX", "VENT", "SKYLIGHT", "PILLAR", "WALKWAY", "OTHER"] as const;
export const HEIGHT_SOURCES = ["MEASURED", "MARKER_PHOTO", "ESTIMATED", "UNKNOWN"] as const;
export const EARTHING_SURFACES = ["SOIL", "ROCK", "CONCRETE", "OTHER"] as const;
export const LA_TYPES = ["STANDARD", "ESE", "NONE"] as const;
export const FILE_TYPES = ["PHOTO", "SKETCH", "VIDEO", "DOCUMENT"] as const;
export const CORNERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export const PHASES = ["SINGLE", "THREE"] as const;
/** When the power usually goes: 06–10, 10–16, 17–22, 22–06 (lib/energy/storage.ts CUT_WINDOWS). */
export const CUT_TIMES = ["MORNING", "DAY", "EVENING", "NIGHT"] as const;

/** Largest file accepted per type (bytes). */
export const MAX_FILE_BYTES: Record<(typeof FILE_TYPES)[number], number> = {
  PHOTO: 25 * 1024 * 1024,
  SKETCH: 25 * 1024 * 1024,
  DOCUMENT: 25 * 1024 * 1024,
  VIDEO: 300 * 1024 * 1024,
};

/** Fixed photo slots every survey must have (plus OBSTACLE_<n> for each obstacle, and SKETCH unless edges are given). */
export const REQUIRED_SLOTS = [
  "ROOF_CORNER_1", "ROOF_CORNER_2", "ROOF_CORNER_3", "ROOF_CORNER_4",
  "HORIZON_NORTH", "HORIZON_EAST", "HORIZON_SOUTH", "HORIZON_WEST",
  "COMPASS", "DB_METER", "ELECTRICITY_BILL",
] as const;
export const OPTIONAL_SLOTS = ["SKETCH", "WALKAROUND"] as const;
/** OBSTACLE_1, OBSTACLE_1_B … (n = obstacle's position in `obstacles`, from 1) and EXTRA_<anything>. */
export const SLOT_RE = /^(ROOF_CORNER_[1-4]|HORIZON_(NORTH|EAST|SOUTH|WEST)|COMPASS|DB_METER|ELECTRICITY_BILL|SKETCH|WALKAROUND|OBSTACLE_\d{1,2}(_[A-Z0-9]{1,8})?|EXTRA_[A-Z0-9_]{1,24})$/;

/** PVERP's photo slots outside the fixed list, as PVERP's "Site survey report" labels them. */
const PVERP_SLOT_LABELS: Record<string, string> = {
  EXTRA_PANEL_AREA: "Panel installation area", EXTRA_PANEL_INSTALLATION_AREA: "Panel installation area",
  EXTRA_INVERTER_POSITION: "Inverter position", EXTRA_EARTHING: "Earthing installation", EXTRA_EARTHING_INSTALLATION: "Earthing installation",
  EXTRA_LA_POSITION: "Lightning arrester position", EXTRA_MAIN_SWITCH: "Main switch area", EXTRA_MAIN_SWITCH_AREA: "Main switch area",
};

/** Human labels for the slots (team and engineer screens). */
export function slotLabel(slot: string): string {
  const fixed: Record<string, string> = {
    ROOF_CORNER_1: "Roof corner 1", ROOF_CORNER_2: "Roof corner 2", ROOF_CORNER_3: "Roof corner 3", ROOF_CORNER_4: "Roof corner 4",
    HORIZON_NORTH: "Horizon — north", HORIZON_EAST: "Horizon — east", HORIZON_SOUTH: "Horizon — south", HORIZON_WEST: "Horizon — west",
    // as PVERP's own survey report names them
    COMPASS: "Compass", DB_METER: "Main switch area / DB & meter", ELECTRICITY_BILL: "Electricity bill", SKETCH: "Drawing", WALKAROUND: "Walk-around video",
  };
  if (fixed[slot]) return fixed[slot];
  const named = slotRules().labels[slot];
  if (named) return named;
  // PVERP's own photo slots (sent as EXTRA_<NAME>), with PVERP's labels
  const pverp = PVERP_SLOT_LABELS[slot];
  if (pverp) return pverp;
  const nth = slot.match(/^EXTRA_(SITE|ADDITIONAL|VIDEO|VOICE|SKETCH|DRAWING)_(\d{1,3})$/);
  if (nth) return `${({ SITE: "Additional photo", ADDITIONAL: "Additional photo", VIDEO: "Video", VOICE: "Voice remark", SKETCH: "Drawing", DRAWING: "Drawing" } as Record<string, string>)[nth[1]]} ${Number(nth[2])}`;
  const o = slot.match(/^OBSTACLE_(\d+)(?:_(\w+))?$/);
  if (o) return `Obstacle ${o[1]}${o[2] ? ` (${o[2]})` : ""}`;
  const tape = slot.match(/^EXTRA_TAPE_(\d+)$/);
  if (tape) return `Tape photo, wall ${tape[1]}`;
  return slot.replace(/^EXTRA_/, "Extra: ").replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export const slotType = (slot: string): (typeof FILE_TYPES)[number] =>
  slot === "SKETCH" ? "SKETCH" : slot === "WALKAROUND" ? "VIDEO" : slot === "ELECTRICITY_BILL" ? "DOCUMENT" : "PHOTO";

const pos = (what: string) => z.number({ message: `${what} is required (metres)` }).positive(`${what} must be more than 0`);
const iso = z.string().datetime({ offset: true, message: "Use ISO 8601 with offset, e.g. 2026-09-15T22:12:00+05:30" });
const mobile = z.string().transform((v, ctx) => {
  const n = normaliseMobile(v);
  if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit mobile number" });
  return n ?? "";
});
const str = (max: number, what: string) => z.string({ message: `${what} is required` }).trim().min(1, `${what} is required`).max(max);

/**
 * `additional`: everything else the ERP's survey form holds, so nothing the engineer wrote is lost. Keys are the
 * ERP's own labels; values are text, numbers, yes/no, lists of those, or one level of grouping. Shown to the
 * designer as it is; the portal does not read it for pricing or routing.
 */
const scalar = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);
const leaf = z.union([scalar, z.array(scalar).max(100)]);
const label = z.string().trim().min(1).max(80);
const additionalSchema = z
  .record(label, z.union([leaf, z.record(label, leaf).refine((o) => Object.keys(o).length <= 100, "At most 100 entries in a group")]))
  .refine((o) => Object.keys(o).length <= 200, "At most 200 entries in additional")
  .refine((o) => JSON.stringify(o).length <= 64 * 1024, "additional is larger than 64 KB");

const fileSchema = z.object({
  slot: z.string().regex(SLOT_RE, "Unknown slot name"),
  type: z.enum(FILE_TYPES),
  url: z.string().url().max(4000).nullish(),
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, "mimeType like image/jpeg").max(100),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, "sha256 as 64 hex characters").nullish(),
});

const obstacleSchema = z.object({
  kind: z.enum(OBSTACLE_KINDS),
  name: str(120, "Obstacle name"),
  widthM: pos("Obstacle width"),
  depthM: pos("Obstacle depth"),
  heightM: pos("Obstacle height"),
  heightSource: z.enum(HEIGHT_SOURCES),
  /** Where it stands: from a roof corner, along the edge that starts there, then inward. */
  distanceFromCornerM: z.object({ corner: z.enum(CORNERS), alongEdgeM: z.number().min(0), inwardM: z.number().min(0) }).nullish(),
  /** Ground obstacles (neighbouring building, tree): false. Default true. */
  onRoof: z.boolean().optional(),
});

/**
 * Optional: power cuts and backup needs (hybrid / off-grid systems, or any site with power cuts). Every field may be
 * left out or `null` (not asked / not known); an older survey without the block is read as before. The design uses
 * it as the starting backup need and battery position (lib/engineering/supply.ts siteBackupFrom).
 */
export const backupSchema = z.object({
  cutsPerDay: z.number().min(0).max(24).nullish(),
  cutHoursPerDay: z.number().min(0).max(24).nullish(),
  cutTimes: z.array(z.enum(CUT_TIMES)).max(4).transform((a) => [...new Set(a)]).nullish(),
  backupHoursWanted: z.number().min(0).max(72).nullish(),
  /** Total of the loads to keep running in a cut (W). */
  criticalLoadW: z.number().positive("Use null when not known, not 0").max(500_000).nullish(),
  criticalLoads: z.array(z.object({
    what: str(60, "Load name"),
    watts: z.number().positive("Watts must be more than 0").max(50_000),
    qty: z.number().int().min(1).max(100),
    hours: z.number().min(0).max(24),
  })).max(40).nullish(),
  existingInverterBattery: z.boolean().nullish(),
  existingDg: z.boolean().nullish(),
  batteryLocation: z.string().trim().max(300).nullish(),
  batteryToInverterM: z.number().positive("Use null when not known, not 0").max(500).nullish(),
});
export type SurveyBackupPayload = z.infer<typeof backupSchema>;

const CUT_TIME_TEXT: Record<(typeof CUT_TIMES)[number], string> = { MORNING: "morning", DAY: "daytime", EVENING: "evening", NIGHT: "night" };
const num = (x: number) => String(Math.round(x * 100) / 100);
/** The backup block as label / value rows for the team pages (only what was answered). */
export function backupRows(b: SurveyBackupPayload | null | undefined): [string, string][] {
  if (!b) return [];
  const yn = (v: boolean | null | undefined) => (v == null ? null : v ? "Yes" : "No");
  const loads = (b.criticalLoads ?? []).map((l) => `${l.qty > 1 ? `${l.qty} × ` : ""}${l.what} ${num(l.watts)} W${l.hours ? ` for ${num(l.hours)} h` : ""}`).join(", ");
  const rows: [string, string | null][] = [
    ["Power cuts a day", b.cutsPerDay != null ? num(b.cutsPerDay) : null],
    ["Hours without power a day", b.cutHoursPerDay != null ? `${num(b.cutHoursPerDay)} h` : null],
    ["Cuts usually", b.cutTimes?.length ? b.cutTimes.map((t) => CUT_TIME_TEXT[t]).join(", ") : null],
    ["Backup wanted", b.backupHoursWanted != null ? `${num(b.backupHoursWanted)} h` : null],
    ["Critical load", b.criticalLoadW != null ? `${num(b.criticalLoadW)} W` : null],
    ["Loads to keep on", loads || null],
    ["Has an inverter / battery now", yn(b.existingInverterBattery)],
    ["Has a generator (DG)", yn(b.existingDg)],
    ["Battery place", b.batteryLocation || null],
    ["Battery to inverter", b.batteryToInverterM != null ? `${num(b.batteryToInverterM)} m` : null],
  ];
  return rows.filter((r): r is [string, string] => r[1] != null);
}

export const surveySchema = z.object({
  erpSurveyId: z.string().trim().min(1).max(64).regex(/^[\w.\-:]+$/, "Letters, digits, . - _ : only"),
  erpProjectId: z.string().trim().max(64).nullish(),
  customer: z.object({
    name: str(120, "Customer name"),
    mobile,
    email: z.string().trim().email().max(200).nullish(),
    address: str(500, "Address"),
    lat: z.number().min(-90).max(90).refine((v) => v !== 0, "Latitude is required"),
    lng: z.number().min(-180).max(180).refine((v) => v !== 0, "Longitude is required"),
  }),
  system: z.object({
    type: z.enum(SYSTEM_TYPES),
    capacityKw: z.number().positive("Capacity must be more than 0").max(10000),
    structureRequired: z.enum(STRUCTURE_TYPES),
  }),
  roof: z.object({
    type: z.enum(ROOF_TYPES),
    floors: z.number().int().min(1, "Floors must be 1 or more").max(60),
    floorHeightM: pos("Floor height"),
    /** null = no parapet (not applicable). 0 is not accepted. */
    parapetHeightM: z.number().positive("Use null when there is no parapet, not 0").nullable(),
    slopeDeg: z.number().min(0).max(60),
    /** Clockwise angle from the sketch's "up" to true north (from the compass photo). */
    northBearingDeg: z.number().min(0).lt(360),
    /** More than one roof level (e.g. a raised portion): needs a designer review. */
    multiLevel: z.boolean().optional(),
    edges: z.array(z.object({ label: z.string().trim().min(1).max(8), lengthM: pos("Edge length") })).max(40).default([]),
    diagonals: z.array(z.object({ from: z.string().max(16), to: z.string().max(16), lengthM: pos("Diagonal length") })).max(40).default([]),
  }),
  obstacles: z.array(obstacleSchema).max(60),
  survey: z.object({
    scheduledAt: iso.nullish(),
    completedAt: iso,
    engineer: z.object({ erpUserId: str(64, "Engineer id"), name: str(120, "Engineer name"), mobile }),
  }),
  electrical: z.object({
    earthingSurface: z.enum(EARTHING_SURFACES),
    lightningArrester: z.enum(LA_TYPES),
    dbToRoofDistanceM: pos("DB to roof distance"),
    // Optional: the connection as the engineer found it
    discom: z.string().trim().max(120).nullish(),
    consumerNumber: z.string().trim().max(60).nullish(),
    sanctionedLoadKw: z.number().positive("Use null when not known, not 0").max(10000).nullish(),
    connectionPhase: z.enum(PHASES).nullish(),
    meterType: z.string().trim().max(120).nullish(),
    averageMonthlyUnitsKwh: z.number().positive("Use null when not known, not 0").max(1_000_000).nullish(),
    inverterLocation: z.string().trim().max(300).nullish(),
    acCableRunM: z.number().positive("Use null when not known, not 0").max(5000).nullish(),
  }),
  /** Optional: power cuts and backup needs. */
  backup: backupSchema.nullish(),
  /** The engineer's own remarks, as written. */
  notes: z.string().trim().max(4000).nullish(),
  additional: additionalSchema.nullish(),
  files: z.array(fileSchema).min(1).max(120),
});

export type SurveyPayload = z.infer<typeof surveySchema>;
export interface FieldError { field: string; message: string }

/**
 * The admin's survey form (lib/survey/slot-config.ts) loosens the fixed rules for everyone: a built-in slot made
 * optional or switched off is no longer required, and obstacle photos can be optional. Custom required slots
 * (alsoRequired) are checked only for the phone app (crossCheck's `phone` option). Kept on globalThis, loaded at
 * start-up and whenever the admin saves (lib/survey/slot-config-server.ts).
 */
export interface SlotRules { notRequired: string[]; alsoRequired: string[]; obstaclePhoto: "required" | "optional" | "off"; labels: Record<string, string> }
const rulesHolder = globalThis as unknown as { __evgSlotRules?: SlotRules };
export const slotRules = (): SlotRules => rulesHolder.__evgSlotRules ?? { notRequired: [], alsoRequired: [], obstaclePhoto: "required", labels: {} };
export function setSlotRules(r: SlotRules) { rulesHolder.__evgSlotRules = r; }
export const requiredSlots = (): string[] => { const r = slotRules(); return REQUIRED_SLOTS.filter((s) => !r.notRequired.includes(s)); };

/** Rules across fields: required slots, one photo per obstacle, file sizes. `phone`: also the admin's own required slots. */
export function crossCheck(p: SurveyPayload, opts: { phone?: boolean } = {}): { errors: FieldError[]; tooLarge?: { slot: string; maxBytes: number } } {
  const errors: FieldError[] = [];
  const slots = new Set(p.files.map((f) => f.slot));
  const rules = slotRules();
  for (const s of [...requiredSlots(), ...(opts.phone ? rules.alsoRequired : [])]) if (!slots.has(s)) errors.push({ field: "files", message: `Missing required file slot ${s}` });
  if (!slots.has("SKETCH") && p.roof.edges.length < 3) errors.push({ field: "files", message: "Missing slot SKETCH (required unless at least 3 roof edges are given in roof.edges)" });
  if (rules.obstaclePhoto === "required") p.obstacles.forEach((_, i) => {
    if (![...slots].some((s) => s === `OBSTACLE_${i + 1}` || s.startsWith(`OBSTACLE_${i + 1}_`))) errors.push({ field: `obstacles[${i}]`, message: `Missing photo slot OBSTACLE_${i + 1} for this obstacle` });
  });
  const dup = p.files.map((f) => f.slot).filter((s, i, a) => a.indexOf(s) !== i);
  for (const s of new Set(dup)) errors.push({ field: "files", message: `Slot ${s} is sent more than once` });
  p.files.forEach((f, i) => {
    if (f.type !== slotType(f.slot) && !f.slot.startsWith("EXTRA_")) errors.push({ field: `files[${i}].type`, message: `Slot ${f.slot} must be type ${slotType(f.slot)}` });
  });
  const big = p.files.find((f) => f.sizeBytes > MAX_FILE_BYTES[f.type]);
  return { errors, tooLarge: big ? { slot: big.slot, maxBytes: MAX_FILE_BYTES[big.type] } : undefined };
}

/** zod issues → [{ field, message }] with dotted paths ("roof.edges[1].lengthM"). */
export function zodErrors(e: z.ZodError): FieldError[] {
  return e.issues.map((i) => ({
    field: i.path.reduce<string>((a, k) => (typeof k === "number" ? `${a}[${k}]` : a ? `${a}.${String(k)}` : String(k)), "") || "(body)",
    message: i.message,
  }));
}

/**
 * Stable hash of a survey for idempotency. File URLs are left out: they are short-lived signed links that
 * change on every resend, while the file itself is identified by slot, size and sha256.
 */
export function surveyHash(p: SurveyPayload): string {
  const body = { ...p, files: p.files.map(({ url: _u, ...f }) => f).sort((a, b) => a.slot.localeCompare(b.slot)) };
  return createHash("sha256").update(canonical(body)).digest("hex");
}

/** JSON with sorted keys, so the same data always gives the same text. */
export function canonical(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

/** Every slot a survey should have, in screen order: required ones, then recommended / extra ones already sent. */
export function expectedSlots(p: Pick<SurveyPayload, "roof" | "obstacles">, present: string[] = []): { slot: string; required: boolean }[] {
  const rules = slotRules();
  const out: { slot: string; required: boolean }[] = requiredSlots().map((slot) => ({ slot, required: true }));
  out.push({ slot: "SKETCH", required: (p.roof.edges?.length ?? 0) < 3 });
  if (rules.obstaclePhoto !== "off") p.obstacles.forEach((_, i) => out.push({ slot: `OBSTACLE_${i + 1}`, required: rules.obstaclePhoto === "required" }));
  out.push({ slot: "WALKAROUND", required: false });
  for (const s of present) if (!out.some((o) => o.slot === s)) out.push({ slot: s, required: false });
  return out;
}
