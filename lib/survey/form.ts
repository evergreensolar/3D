// The site-survey form on the engineer's phone (docs/mobile-survey/PLAN.md section 4), prototype.
// Holds what PVERP already knows about the request (shown, mostly read-only), every field PVERP's own survey report
// has (Technical Details, Site Photos, Documents & Files), and the extra questions from the plan. Lengths are
// metres. `toPayload` turns it into the API 1 body (lib/erp/schema.ts) with the rest under `additional`.
import { closure, emptyRoof, letter, toSurvey, type RoofSketch } from "./roof-sketch";

export interface Person { name: string; email?: string; mobile?: string }
/** What the sales person / project coordinator entered in PVERP before the visit. */
export interface RequestInfo {
  enquiryNo: string;
  surveyType: "FREE" | "PAID";
  status: string;
  preferredDate?: string;
  scheduledDate?: string;
  requestedOn?: string;
  feeText?: string;
  requestedBy?: Person;
  coordinator?: Person;
  engineer?: Person;
  siteIncharge?: Person;
  /** Where it came from: the demo card, a portal survey, or a blank one. */
  source: "demo" | "portal" | "blank";
}

// Choices: [stored value, Bengali, English]. The app shows one language at a time (switch at the top).
export type Opt = readonly [string, string, string];
export const ROOF_TYPES = [
  ["RCC", "আরসিসি (ঢালাই ছাদ)", "RCC (concrete)"], ["TIN_SHED", "টিনের শেড", "Tin shed"], ["ASBESTOS", "অ্যাসবেস্টস", "Asbestos"], ["TILED", "টালি", "Tiled"], ["OTHER", "অন্য", "Other"],
] as const;
export const SYSTEM_TYPES = [["ON_GRID", "অন-গ্রিড", "On-grid"], ["OFF_GRID", "অফ-গ্রিড", "Off-grid"], ["HYBRID", "হাইব্রিড", "Hybrid"]] as const;
export const STRUCTURES = [
  ["STANDARD", "সাধারণ", "Standard"], ["MAN_HEIGHT", "মানুষ-সমান উঁচু (Man height)", "Man height"], ["ELEVATED", "আরও উঁচু", "Elevated (higher)"], ["FLUSH", "ছাদে লাগানো (Flush)", "Flush"], ["CUSTOM", "অন্য রকম", "Custom"],
] as const;
export const EARTHING = [["SOIL", "মাটি", "Soil"], ["ROCK", "পাথর", "Rock"], ["CONCRETE", "কংক্রিট", "Concrete"], ["OTHER", "অন্য", "Other"]] as const;
export const LA = [["STANDARD", "সাধারণ (Standard)", "Standard"], ["ESE", "ESE", "ESE"], ["NONE", "লাগবে না", "Not needed"]] as const;
export const ACCESS = [["STAIRS", "সিঁড়ি", "Stairs"], ["LADDER", "মই", "Ladder"], ["NONE", "ওঠার পথ নেই", "No access"]] as const;
export const CONDITION = [["GOOD", "ভালো", "Good"], ["CRACKS", "ফাটল আছে", "Cracks"], ["LEAKAGE", "জল চুঁইয়ে পড়ে", "Leakage"]] as const;
export const PHASE_OPTS = [["SINGLE", "সিঙ্গেল ফেজ", "Single phase"], ["THREE", "থ্রি ফেজ", "Three phase"]] as const;
export const SHADE_DIRS = [
  ["N", "উত্তর", "North"], ["NE", "উত্তর-পূর্ব", "North-east"], ["E", "পূর্ব", "East"], ["SE", "দক্ষিণ-পূর্ব", "South-east"],
  ["S", "দক্ষিণ", "South"], ["SW", "দক্ষিণ-পশ্চিম", "South-west"], ["W", "পশ্চিম", "West"], ["NW", "উত্তর-পশ্চিম", "North-west"],
] as const;
/** The label of a stored value in one language. */
export const optLabel = (list: readonly Opt[], v: string | null | undefined, lang: "bn" | "en" = "bn") => { const o = list.find(([k]) => k === v); return o ? (lang === "en" ? o[2] : o[1]) : null; };

type V<T extends readonly Opt[]> = T[number][0];

export interface ShadeItem { what: string; dir: string; distanceM: number | null; heightM: number | null }

export interface SurveyForm {
  v: 1;
  id: string;
  createdAt: string;
  updatedAt: string;
  request: RequestInfo;
  customer: { name: string; mobile: string; email: string; address: string; lat: number | null; lng: number | null; gpsAccuracyM: number | null };
  connection: { discom: string; consumerNumber: string; phase: "SINGLE" | "THREE" | null; sanctionedLoadKw: number | null; meterType: string; avgMonthlyUnits: number | null };
  building: {
    systemType: V<typeof SYSTEM_TYPES> | null; capacityKw: number | null; roofType: V<typeof ROOF_TYPES> | null;
    rccThicknessM: number | null; roofDegree: number | null; floors: number | null; floorHeightM: number | null;
    roofAccess: V<typeof ACCESS> | null; roofCondition: V<typeof CONDITION> | null; multiLevel: boolean | null;
  };
  parapet: { has: boolean | null; heightM: number | null; widthM: number | null };
  sketch: RoofSketch;
  /** PVERP's own fields (Technical Details); the sketch's tank / stair room fill them when present. */
  site: { waterTankHeightM: number | null; waterTankWidthM: number | null; staircaseHeightM: number | null; staircaseWidthM: number | null; shadowDetails: string; shade: ShadeItem[] };
  electrical: {
    earthingSurface: V<typeof EARTHING> | null; earthingPitDistanceM: number | null; lightningArrester: V<typeof LA> | null;
    dbLocation: string; dbToRoofDistanceM: number | null; acCableM: number | null; dcCableM: number | null; inverterLocation: string;
  };
  wants: { structure: V<typeof STRUCTURES> | null; structureHeightM: number | null; pmSuryaGhar: boolean | null; notes: string };
  /** Files taken on the phone (the bytes stay in the phone's storage): slot → what was taken. */
  files: Record<string, { name: string; type: string; size: number; at: string }>;
  /** Once sent (lib/survey/send.ts): the portal's id for it and how far it has got. */
  send?: { id: string; status: "DRAFT" | "VERIFIED" | "SUBMITTED" | "COMPLETE"; surveyCode: string | null; at: string };
}

export function newForm(request: RequestInfo, prefill: Partial<SurveyForm["customer"]> & { capacityKw?: number | null; roofType?: string | null; systemType?: string | null } = {}): SurveyForm {
  const now = new Date().toISOString();
  const roof = ROOF_TYPES.find(([k]) => k === prefill.roofType)?.[0] ?? null;
  const sys = SYSTEM_TYPES.find(([k]) => k === prefill.systemType)?.[0] ?? null;
  return {
    v: 1, id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: now, updatedAt: now, request,
    customer: { name: prefill.name ?? "", mobile: prefill.mobile ?? "", email: prefill.email ?? "", address: prefill.address ?? "", lat: prefill.lat ?? null, lng: prefill.lng ?? null, gpsAccuracyM: null },
    connection: { discom: "", consumerNumber: "", phase: null, sanctionedLoadKw: null, meterType: "", avgMonthlyUnits: null },
    building: { systemType: sys, capacityKw: prefill.capacityKw ?? null, roofType: roof, rccThicknessM: null, roofDegree: null, floors: null, floorHeightM: null, roofAccess: null, roofCondition: null, multiLevel: null },
    parapet: { has: null, heightM: null, widthM: null },
    sketch: emptyRoof(),
    site: { waterTankHeightM: null, waterTankWidthM: null, staircaseHeightM: null, staircaseWidthM: null, shadowDetails: "", shade: [] },
    electrical: { earthingSurface: null, earthingPitDistanceM: null, lightningArrester: null, dbLocation: "", dbToRoofDistanceM: null, acCableM: null, dcCableM: null, inverterLocation: "" },
    wants: { structure: null, structureHeightM: null, pmSuryaGhar: null, notes: "" },
    files: {},
  };
}

// ------------------------------------------------------------------ photos, documents, videos

export type Accept = "photo" | "video" | "document";
export interface SlotDef { slot: string; label: string; en: string; accept: Accept; required: boolean; group: "pverp" | "roof" | "doc" | "video" | "obstacle"; tip?: string; tipEn?: string }

/** PVERP's own photo slots go out as EXTRA_<name> (the API's slot names allow that). */
export const SLOTS: SlotDef[] = [
  { slot: "EXTRA_INVERTER_POSITION", label: "ইনভার্টার বসানোর জায়গা", en: "Inverter Position", accept: "photo", required: true, group: "pverp" },
  { slot: "EXTRA_PANEL_INSTALLATION", label: "প্যানেল বসানোর জায়গা", en: "Panel Installation", accept: "photo", required: true, group: "pverp" },
  { slot: "EXTRA_EARTHING_INSTALLATION", label: "আর্থিং-এর জায়গা", en: "Earthing Installation", accept: "photo", required: true, group: "pverp" },
  { slot: "EXTRA_MAIN_SWITCH_AREA", label: "মেন সুইচের জায়গা", en: "Main Switch Area", accept: "photo", required: true, group: "pverp" },
  { slot: "EXTRA_LA_POSITION", label: "লাইটনিং অ্যারেস্টারের জায়গা", en: "LA Position", accept: "photo", required: true, group: "pverp" },
  { slot: "EXTRA_ADDITIONAL_1", label: "অতিরিক্ত ১", en: "Additional 1", accept: "photo", required: false, group: "pverp" },
  { slot: "EXTRA_ADDITIONAL_2", label: "অতিরিক্ত ২", en: "Additional 2", accept: "photo", required: false, group: "pverp" },
  { slot: "EXTRA_ADDITIONAL_3", label: "অতিরিক্ত ৩", en: "Additional 3", accept: "photo", required: false, group: "pverp" },
  { slot: "EXTRA_ADDITIONAL_4", label: "অতিরিক্ত ৪", en: "Additional 4", accept: "photo", required: false, group: "pverp" },
  { slot: "ROOF_CORNER_1", label: "ছাদের কোণা A থেকে", en: "Roof corner 1", accept: "photo", required: true, group: "roof", tip: "কোণা A-তে দাঁড়িয়ে পুরো ছাদ", tipEn: "Stand at corner A, whole roof in view" },
  { slot: "ROOF_CORNER_2", label: "ছাদের কোণা B থেকে", en: "Roof corner 2", accept: "photo", required: true, group: "roof" },
  { slot: "ROOF_CORNER_3", label: "ছাদের কোণা C থেকে", en: "Roof corner 3", accept: "photo", required: true, group: "roof" },
  { slot: "ROOF_CORNER_4", label: "ছাদের কোণা D থেকে", en: "Roof corner 4", accept: "photo", required: true, group: "roof" },
  { slot: "HORIZON_NORTH", label: "উত্তর দিকের আকাশ", en: "Horizon — north", accept: "photo", required: true, group: "roof", tip: "ছায়া দেখার জন্য: দিগন্ত পর্যন্ত", tipEn: "For shade: show up to the horizon" },
  { slot: "HORIZON_EAST", label: "পূর্ব দিকের আকাশ", en: "Horizon — east", accept: "photo", required: true, group: "roof" },
  { slot: "HORIZON_SOUTH", label: "দক্ষিণ দিকের আকাশ", en: "Horizon — south", accept: "photo", required: true, group: "roof" },
  { slot: "HORIZON_WEST", label: "পশ্চিম দিকের আকাশ", en: "Horizon — west", accept: "photo", required: true, group: "roof" },
  { slot: "COMPASS", label: "কম্পাস (A–B বরাবর)", en: "Compass", accept: "photo", required: true, group: "roof", tip: "ফোনের কম্পাস অ্যাপ, দেওয়াল A–B বরাবর ধরে", tipEn: "Phone compass app held along wall A–B" },
  { slot: "DB_METER", label: "ডিবি / মিটার", en: "DB / meter", accept: "photo", required: true, group: "roof" },
  { slot: "ELECTRICITY_BILL", label: "ইলেকট্রিক বিল", en: "Electricity Bill", accept: "document", required: true, group: "doc", tip: "ছবি বা PDF", tipEn: "Photo or PDF" },
  { slot: "EXTRA_VIDEO_1", label: "ভিডিও ১", en: "Video 1", accept: "video", required: false, group: "video" },
  { slot: "EXTRA_VIDEO_2", label: "ভিডিও ২", en: "Video 2", accept: "video", required: false, group: "video" },
  { slot: "EXTRA_VIDEO_3", label: "ভিডিও ৩", en: "Video 3", accept: "video", required: false, group: "video" },
  { slot: "WALKAROUND", label: "পুরো ছাদ ঘুরে ভিডিও", en: "Walk-around video", accept: "video", required: false, group: "video" },
];

export const OB_BN: Record<string, string> = { STAIR: "সিঁড়িঘর", TANK: "জলের ট্যাঙ্ক", PILLAR: "পিলার", VENT: "ভেন্ট", SKYLIGHT: "স্কাইলাইট", NEIGHBOUR: "পাশের দেওয়াল", TREE: "গাছ", BOX: "বাক্স", OTHER: "অন্য" };
export const OB_NAME: Record<string, string> = { STAIR: "Stair room", TANK: "Water tank", PILLAR: "Pillar", VENT: "Vent", SKYLIGHT: "Skylight", NEIGHBOUR: "Neighbour wall", TREE: "Tree", BOX: "Box", OTHER: "Other" };

/**
 * The slots in force on this phone: the admin's list from the portal (lib/survey/slot-config.ts), set once when the
 * app loads; the built-in list until then (and in tests).
 */
let active: { slots: SlotDef[]; obstaclePhoto: "required" | "optional" | "off" } = { slots: SLOTS, obstaclePhoto: "required" };
export function setActiveSlots(slots: SlotDef[], obstaclePhoto: "required" | "optional" | "off") { active = { slots, obstaclePhoto }; }

/** Every slot for this form: the admin's ones plus one photo per obstacle on the sketch (unless switched off). */
export function slotsFor(f: SurveyForm): SlotDef[] {
  const ob = active.obstaclePhoto === "off" ? [] : f.sketch.obstacles.map((o, i): SlotDef => ({ slot: `OBSTACLE_${i + 1}`, label: `বাধা ${i + 1}: ${OB_BN[o.kind] ?? o.kind}`, en: `Obstacle ${i + 1}: ${OB_NAME[o.kind] ?? o.kind}`, accept: "photo", required: active.obstaclePhoto === "required", group: "obstacle" }));
  // a file already taken for a slot the admin has since switched off still goes with the survey
  const gone = Object.keys(f.files).filter((k) => !active.slots.some((s) => s.slot === k) && !ob.some((s) => s.slot === k)).map((k) => SLOTS.find((s) => s.slot === k)).filter((s): s is SlotDef => !!s).map((s) => ({ ...s, required: false }));
  // tape photos from the guided measuring: kept with the survey as proof of each wall's length
  const tape = Object.keys(f.files).filter((k) => TAPE_RE.test(k)).sort((a, b) => Number(a.slice(11)) - Number(b.slice(11))).map((k): SlotDef => {
    const i = Number(k.slice(11)) - 1, last = f.sketch.closed && i === f.sketch.legs.length;
    const wall = `${letter(i)}–${last ? "A" : letter(i + 1)}`;
    return { slot: k, label: `ফিতের ছবি: দেওয়াল ${wall}`, en: `Tape photo: wall ${wall}`, accept: "photo", required: false, group: "roof" };
  });
  return [...active.slots, ...gone, ...ob, ...tape];
}
/** File slot of the tape photo of wall k (0 = A–B). */
export const tapeSlot = (k: number) => `EXTRA_TAPE_${k + 1}`;
const TAPE_RE = /^EXTRA_TAPE_\d{1,2}$/;

// ------------------------------------------------------------------ checks

/** One thing missing or doubtful, in both languages. */
export interface Issue { step: StepKey; text: string; en: string }
export const STEPS = [
  ["request", "অনুরোধ", "Request"], ["customer", "গ্রাহক ও সংযোগ", "Customer"], ["building", "বাড়ি ও ছাদ", "Building & roof"], ["sketch", "ছাদের নকশা", "Roof sketch"],
  ["site", "বাধা ও ছায়া", "Obstacles & shade"], ["electrical", "ইলেকট্রিক্যাল", "Electrical"], ["wants", "গ্রাহকের চাহিদা", "Customer wants"],
  ["files", "ছবি ও ভিডিও", "Photos & videos"], ["check", "যাচাই", "Check"],
] as const;
export type StepKey = (typeof STEPS)[number][0];

export const buildingHeightM = (f: SurveyForm) => (f.building.floors && f.building.floorHeightM ? f.building.floors * f.building.floorHeightM : null);
const mobileOk = (m: string) => /^(?:\+?91)?[6-9]\d{9}$/.test(m.replace(/[\s-]/g, ""));

/** Red = must be fixed before sending; orange = doubtful, worth a second look. */
export function check(f: SurveyForm): { red: Issue[]; orange: Issue[] } {
  const red: Issue[] = [], orange: Issue[] = [];
  const R = (step: StepKey, text: string, en: string) => red.push({ step, text, en });
  const O = (step: StepKey, text: string, en: string) => orange.push({ step, text, en });
  const c = f.customer, b = f.building, e = f.electrical;

  if (!c.name.trim()) R("customer", "গ্রাহকের নাম", "Customer name");
  if (!mobileOk(c.mobile)) R("customer", "গ্রাহকের ১০ সংখ্যার মোবাইল", "Customer's 10-digit mobile");
  if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) O("customer", "ইমেল ঠিক দেখাচ্ছে না", "Email does not look right");
  if (!c.address.trim()) R("customer", "ঠিকানা", "Address");
  if (c.lat == null || c.lng == null) R("customer", "GPS লোকেশন", "GPS location");
  else if (c.gpsAccuracyM != null && c.gpsAccuracyM > 30) O("customer", `GPS ঠিক নয় (±${Math.round(c.gpsAccuracyM)} m): ছাদে উঠে আবার নিন`, `GPS is rough (±${Math.round(c.gpsAccuracyM)} m): take it again on the roof`);
  if (!f.connection.phase) O("customer", "সিঙ্গেল না থ্রি ফেজ", "Single or three phase");

  if (!b.systemType) R("building", "সিস্টেমের ধরন", "System type");
  if (!(b.capacityKw && b.capacityKw > 0)) R("building", "কত kW চাই", "Capacity wanted (kW)");
  if (!b.roofType) R("building", "ছাদের ধরন", "Roof type");
  if (b.roofType === "RCC" && b.rccThicknessM == null) O("building", "ঢালাইয়ের পুরুত্ব", "Roof thickness");
  if (b.roofType && b.roofType !== "RCC" && b.roofDegree == null) R("building", "ছাদের ঢাল (ডিগ্রি)", "Roof slope (degrees)");
  if (!(b.floors && b.floors >= 1)) R("building", "কত তলা", "Number of floors");
  if (!(b.floorHeightM && b.floorHeightM > 0)) R("building", "এক তলার উচ্চতা", "Floor height");
  else if (b.floorHeightM < 2.4 || b.floorHeightM > 6) O("building", `এক তলার উচ্চতা ${b.floorHeightM} m: ঠিক তো?`, `Floor height ${b.floorHeightM} m: is that right?`);
  if (f.parapet.has == null) R("building", "প্যারাপেট আছে কি না", "Is there a parapet");
  if (f.parapet.has && !(f.parapet.heightM && f.parapet.heightM > 0)) R("building", "প্যারাপেটের উচ্চতা", "Parapet height");
  if (f.parapet.has && f.parapet.heightM && (f.parapet.heightM < 0.15 || f.parapet.heightM > 2.5)) O("building", `প্যারাপেট ${f.parapet.heightM} m উঁচু: মিটার না মিলিমিটার?`, `Parapet ${f.parapet.heightM} m high: metres or millimetres?`);

  const cl = closure(f.sketch);
  if (!f.sketch.closed || f.sketch.legs.length < 2) R("sketch", "ছাদের নকশা (বন্ধ আকার)", "Roof sketch (closed shape)");
  else if (f.sketch.legs.some((l) => !l.measured)) R("sketch", "নকশার সব দেওয়ালের মাপ", "Lengths of every wall in the sketch");
  else if (cl?.ok === false) O("sketch", "নকশার মাপ মিলছে না: একটা কর্ণ মাপুন", "Sketch does not close: measure a diagonal");
  else if (cl?.ok == null) O("sketch", "শেষ দেওয়ালটা মাপা হয়নি", "Last wall not measured");
  if (f.sketch.closed && f.sketch.north == null) O("sketch", "উত্তর দিক ঠিক করা হয়নি (নকশায় 🧭)", "North not set on the sketch (🧭 in the sketch)");

  if (!f.site.shadowDetails.trim() && !f.site.shade.length) O("site", "ছায়ার কথা (না থাকলে লিখুন \"ছায়া নেই\")", "Shade (if none, write \"no shadow\")");

  if (!e.earthingSurface) R("electrical", "আর্থিং-এর মাটি", "Earthing surface");
  if (!e.lightningArrester) R("electrical", "লাইটনিং অ্যারেস্টার", "Lightning arrester");
  if (!(e.dbToRoofDistanceM && e.dbToRoofDistanceM > 0)) R("electrical", "ডিবি থেকে ছাদের দূরত্ব", "DB to roof distance");
  if (e.acCableM == null) O("electrical", "AC কেবল কত লম্বা", "AC cable length");
  const bh = buildingHeightM(f);
  if (bh && e.acCableM != null && e.acCableM < bh) O("electrical", `AC কেবল (${e.acCableM} m) বাড়ির উচ্চতার (${bh.toFixed(1)} m) চেয়ে ছোট`, `AC cable (${e.acCableM} m) is shorter than the building (${bh.toFixed(1)} m)`);

  if (!f.wants.structure) R("wants", "কী স্ট্রাকচার লাগবে", "Structure required");

  for (const s of slotsFor(f)) if (s.required && !f.files[s.slot]) R("files", s.label, s.en);
  return { red, orange };
}

// ------------------------------------------------------------------ the API body

const iso = (d?: string) => (d && !Number.isNaN(Date.parse(d)) ? new Date(d).toISOString().replace("Z", "+00:00") : undefined);
const label = (list: readonly Opt[], v: string | null) => optLabel(list, v, "en");

export function mimeFor(type: string, accept: Accept) { return type || (accept === "video" ? "video/mp4" : accept === "document" ? "application/pdf" : "image/jpeg"); }

/** API 1 body (lib/erp/schema.ts surveySchema). Files carry no url: in the real app they are uploaded first. */
export function toPayload(f: SurveyForm, engineer: { id: string; name: string; mobile: string }) {
  const sk = toSurvey(f.sketch);
  const b = f.building, e = f.electrical, s = f.site;
  const slots = slotsFor(f);
  const roofTypeOut = b.roofType ?? "OTHER";
  const structure = f.wants.structure === "MAN_HEIGHT" ? "ELEVATED" : f.wants.structure ?? "STANDARD";
  const extra: Record<string, string | number | boolean | null> = {
    "Survey type": f.request.surveyType,
    "Enquiry": f.request.enquiryNo,
    "Preferred date": f.request.preferredDate ?? null,
    "Scheduled date": f.request.scheduledDate ?? null,
    "Requested by (sales)": f.request.requestedBy?.name ?? null,
    "Project coordinator": f.request.coordinator?.name ?? null,
    "Roof thickness (m)": b.rccThicknessM,
    "Roof degree": b.roofDegree,
    "Roof access": label(ACCESS, b.roofAccess),
    "Roof condition": label(CONDITION, b.roofCondition),
    "Total building height (m)": buildingHeightM(f),
    "Parapet wall width (m)": f.parapet.widthM,
    "Water tank height (m)": s.waterTankHeightM,
    "Water tank width (m)": s.waterTankWidthM,
    "Staircase height (m)": s.staircaseHeightM,
    "Staircase width (m)": s.staircaseWidthM,
    "Shadow details": s.shadowDetails || null,
    "Structure required": label(STRUCTURES, f.wants.structure),
    "Preferred structure height (m)": f.wants.structureHeightM,
    "PM Surya Ghar subsidy": f.wants.pmSuryaGhar,
    "Earthing pit distance (m)": e.earthingPitDistanceM,
    "DC cable length (m)": e.dcCableM,
    "DB / meter location": e.dbLocation || null,
    "GPS accuracy (m)": f.customer.gpsAccuracyM,
    "North set on the sketch": f.sketch.north != null,
  };
  const shade = Object.fromEntries(s.shade.map((x, i) => [`Shade ${i + 1}`, [x.what, optLabel(SHADE_DIRS, x.dir, "en") ?? x.dir, x.distanceM, x.heightM]]));
  const additional = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== null && v !== ""));
  return {
    erpSurveyId: (f.request.enquiryNo || f.id).replace(/[^\w.\-:]/g, "-"),
    customer: { name: f.customer.name, mobile: f.customer.mobile, email: f.customer.email || null, address: f.customer.address, lat: f.customer.lat ?? 0, lng: f.customer.lng ?? 0 },
    system: { type: b.systemType ?? "ON_GRID", capacityKw: b.capacityKw ?? 0, structureRequired: structure },
    roof: {
      type: roofTypeOut, floors: b.floors ?? 0, floorHeightM: b.floorHeightM ?? 0,
      parapetHeightM: f.parapet.has ? f.parapet.heightM : null,
      slopeDeg: b.roofDegree ?? 0, northBearingDeg: f.sketch.north != null ? Math.round(f.sketch.north * 10) / 10 % 360 : 0, multiLevel: b.multiLevel ?? undefined,
      edges: sk.edges, diagonals: sk.diagonals,
    },
    obstacles: sk.obstacles.map((o) => ({
      kind: o.kind, name: OB_NAME[o.kind] ?? o.kind, widthM: o.widthM, depthM: o.depthM, heightM: o.heightM, heightSource: "MEASURED" as const,
      distanceFromCornerM: o.distanceFromCornerM ?? null, onRoof: !["NEIGHBOUR", "TREE"].includes(o.kind),
    })),
    survey: {
      scheduledAt: iso(f.request.scheduledDate) ?? null, completedAt: new Date().toISOString().replace("Z", "+00:00"),
      engineer: { erpUserId: engineer.id, name: engineer.name, mobile: engineer.mobile },
    },
    electrical: {
      earthingSurface: e.earthingSurface ?? "OTHER", lightningArrester: e.lightningArrester ?? "STANDARD", dbToRoofDistanceM: e.dbToRoofDistanceM ?? 0,
      discom: f.connection.discom || null, consumerNumber: f.connection.consumerNumber || null, sanctionedLoadKw: f.connection.sanctionedLoadKw,
      connectionPhase: f.connection.phase, meterType: f.connection.meterType || null, averageMonthlyUnitsKwh: f.connection.avgMonthlyUnits,
      inverterLocation: e.inverterLocation || null, acCableRunM: e.acCableM,
    },
    notes: f.wants.notes || null,
    additional: { ...additional, ...(Object.keys(shade).length ? { Shade: shade } : {}) },
    /** ★ New: the roof as drawn (corners in metres, walls, diagonals, obstacles). Not in API 1 yet: ignored there. */
    roofSketch: sk.sketch,
    files: slots.filter((d) => f.files[d.slot]).map((d) => {
      const x = f.files[d.slot];
      return { slot: d.slot, type: d.accept === "video" ? "VIDEO" : d.accept === "document" ? "DOCUMENT" : "PHOTO", mimeType: mimeFor(x.type, d.accept), sizeBytes: x.size };
    }),
  };
}

/** A made-up request, like the ones PVERP sends when the coordinator assigns a survey (no real customer). */
export function demoRequest(engineer: Person): { request: RequestInfo; prefill: Parameters<typeof newForm>[1] } {
  const today = new Date().toISOString().slice(0, 10);
  return {
    request: {
      enquiryNo: "DEMO-13900", surveyType: "FREE", status: "ASSIGNED", preferredDate: today, scheduledDate: today, requestedOn: today, feeText: "Free",
      requestedBy: { name: "Sample Sales", email: "sales@example.com" }, coordinator: { name: "Sample Coordinator", email: "pc@example.com" },
      engineer, siteIncharge: engineer, source: "demo",
    },
    prefill: { name: "SAMPLE CUSTOMER", mobile: "9000000001", email: "", address: "Amta, Howrah, West Bengal", lat: 22.5878, lng: 88.0138, capacityKw: 3.72, roofType: "RCC", systemType: "ON_GRID" },
  };
}
