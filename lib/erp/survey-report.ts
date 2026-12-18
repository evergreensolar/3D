// PVERP's site survey read leniently into a report laid out like PVERP's own "Site survey report" PDF: survey
// (dates, people, location), system, roof, measurements and obstacles, earthing and lightning protection,
// electrical connection, cabling, PVERP's quotation, then photos, drawings, videos, voice remarks and documents.
//
// Used on the design-request page when PVERP's answer is neither in the agreed format (lib/erp/schema.ts) nor in
// PVERP's native siteSurvey.report layout (lib/erp/pverp-view.ts). Keys are matched without regard to case, "_" or
// "-" (salesPerson = sales_person = SalesPerson), with a few synonyms, wherever they sit (top level, survey,
// additional, …). Every key read is recorded in `consumed`; everything else is returned in `other`, so nothing PVERP
// sent is hidden. Values are never changed: unit checks only add notes for the designer and PVERP's developer.
import { formatIST } from "@/lib/time";
import { SLOT_RE, slotLabel } from "./schema";

type O = Record<string, unknown>;
type P = (string | number)[];

export interface ReportRow { label: string; value: string; path: string; flag?: string; href?: string; /** a quiet remark under the value */ note?: string }
export interface ReportPerson {
  name: string | null; mobile: string | null; email: string | null; erpUserId: string | null; roles: string[];
  /** The name (and mobile, when PVERP sent none) came from the portal's synced team, matched by erpUserId. */
  fromTeam?: boolean;
  /** PVERP sent the name but no mobile: the mobile is the synced team member's with that erpUserId. */
  mobileFromTeam?: boolean;
}

/**
 * People PVERP sent with only an id, named from the portal's users (a map by PVERP user id the page looks up in one
 * query). Pure: returns new objects; a person PVERP named keeps PVERP's name and mobile.
 */
export function withTeamNames(people: ReportPerson[], team: ReadonlyMap<string, { name: string; phone: string | null }>): ReportPerson[] {
  return people.map((p) => {
    const u = p.erpUserId ? team.get(p.erpUserId) : undefined;
    if (!u) return p;
    if (!p.name) return { ...p, name: u.name, mobile: p.mobile ?? u.phone, fromTeam: true };
    // named by PVERP without a mobile (the sales person on the request): the team's mobile, said so
    return !p.mobile && u.phone ? { ...p, mobile: u.phone, mobileFromTeam: true } : p;
  });
}
/** PVERP user ids the page looks up in the synced team: people sent without a name or without a mobile. */
export const teamLookupIds = (people: ReportPerson[]) => people.filter((p) => p.erpUserId && (!p.name || !p.mobile)).map((p) => p.erpUserId!);
export interface ReportMedia { label: string; url: string; kind: "image" | "video" | "audio" | "file"; path: string }
export type MediaGroupKey = "photos" | "drawings" | "videos" | "voice" | "documents";
export interface ReportSection { key: string; title: string; rows: ReportRow[]; notes: string[] }
export interface ReportFlag { label: string; message: string; path: string }
/** One line of PVERP's quotation. Specification and description are long: the page shows them on demand. */
export interface QuoteItem { name: string | null; category: string | null; quantity: string | null; warranty: string | null; specification: string | null; description: string | null; path: string }
/** PVERP's quotation for this customer, as sent, with a computed reading of the panels and inverter. */
export interface ReportQuotation {
  rows: ReportRow[];
  items: QuoteItem[];
  /** "Panels: 6 × 620 Wp = 3.72 kWp · Inverter: 3.6 kW" when the lines can be read with certainty; else null. */
  hint: string | null;
  /** Neutral notes, e.g. the panels add up to a capacity other than the survey's. */
  notes: string[];
  path: string;
}
export interface SurveyReport {
  head: { name: string | null; address: string | null; reference: string | null; status: string | null; rows: ReportRow[] };
  survey: ReportRow[];
  people: ReportPerson[];
  location: { text: string | null; lat: number | null; lng: number | null; mapUrl: string | null } | null;
  sections: ReportSection[];
  /** PVERP's quotation (after cabling, before the photos), or null when none was sent. */
  quotation: ReportQuotation | null;
  media: { key: MediaGroupKey; title: string; items: ReportMedia[] }[];
  flags: ReportFlag[];
  /** Key paths read into the report ("roof.parapetHeightM", "files[3]"); everything under them counts as read. */
  consumed: string[];
  /** What PVERP sent that the report does not show, in its own layout (undefined when everything was used). */
  other: unknown;
}

// ------------------------------------------------------------------ small helpers

const isObj = (v: unknown): v is O => !!v && typeof v === "object" && !Array.isArray(v);
const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
export const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");
export const pathText = (p: P) => p.reduce<string>((a, k) => (typeof k === "number" ? `${a}[${k}]` : a ? `${a}.${k}` : k), "");
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const txt = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const round = (n: number) => String(Math.round(n * 100) / 100);
const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);

/** Unit from a key's ending: floorHeightM → m, capacityKw → kW, slopeDeg → °. */
export function unitOf(key: string): string | null {
  const said = key.match(/\(\s*(m|mm|cm|ft|feet|kw|kwh|°|deg|degrees|sq ?ft|₹|rs|inr)\s*\)\s*$/i)?.[1].toLowerCase(); // "Parapet thickness (m)"
  if (said) return ({ feet: "ft", kw: "kW", kwh: "kWh", deg: "°", degrees: "°", "sq ft": "sq ft", sqft: "sq ft", rs: "₹", inr: "₹" } as Record<string, string>)[said] ?? said;
  if (/(sq_?ft|SqFt|Sqft)$/.test(key)) return "sq ft";
  if (/(Kwh|KWh|_kwh)$/i.test(key)) return "kWh";
  if (/(Kw|KW|_kw)$/.test(key)) return "kW";
  if (/(Deg|Degrees|_deg|_degrees)$/.test(key)) return "°";
  if (/(Mm|_mm)$/.test(key)) return "mm";
  if (/(Ft|Feet|_ft|_feet)$/.test(key)) return "ft";
  if (/([a-z]M|_m)$/.test(key)) return "m";
  if (/(Rupees|Inr|_inr|_rupees)$/.test(key)) return "₹";
  return null;
}

const ENUM_KEEP = /^(RCC|ESE|AC|DC|LA|DB|GI|MS|PV|UPS)$/; // abbreviations kept as they are
/** UPPER_SNAKE enum values in words: ON_GRID → On grid, TIN_SHED → Tin shed (RCC stays RCC). */
export const words = (s: string) => (/^[A-Z][A-Z0-9_]*$/.test(s) && !ENUM_KEEP.test(s) ? (s.charAt(0) + s.slice(1).toLowerCase()).replace(/_/g, " ") : s);

/** An ISO date or date-time as Indian time; anything else as it is. */
export function whenText(s: string): string {
  // a date picked without a time, stored as midnight UTC ("2026-12-15T00:00:00.000Z"): the date, not "5:30 am IST"
  const dateOnly = s.match(/^(\d{4}-\d{2}-\d{2})T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/);
  if (dateOnly) s = dateOnly[1];
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T12:00:00+05:30`);
    return Number.isNaN(d.getTime()) ? s : formatIST(d, { day: "numeric", month: "short", year: "numeric" });
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) && !Number.isNaN(Date.parse(s)))
    return `${formatIST(s, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} IST`;
  return s;
}

function valueText(v: unknown, unit: string | null, o: { enum?: boolean; date?: boolean } = {}): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return unit === "₹" ? `₹${v.toLocaleString("en-IN")}` : unit ? `${v}${unit === "°" ? "°" : ` ${unit}`}` : String(v); // as sent, not rounded
  if (Array.isArray(v)) return v.map((x) => valueText(x, unit, o)).join(", ");
  const s = String(v).trim();
  if (o.date || /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}|$)/.test(s)) return whenText(s);
  return o.enum ? words(s) : s;
}

// ------------------------------------------------------------------ unit checks

export interface Limit { min?: number; max: number; plausible: [number, number] }
export const LIMITS = {
  parapet: { max: 3, plausible: [0.1, 2.5] },
  floorHeight: { min: 2, max: 6, plausible: [2.2, 6] },
  tankOrStair: { max: 10, plausible: [0.3, 10] },
  stair: { max: 10, plausible: [0.3, 10] },
  /** A stair room (mumty) is at least head height. */
  stairHeight: { min: 1.8, max: 10, plausible: [1.8, 10] },
  obstacle: { max: 60, plausible: [0.1, 60] },
  edge: { max: 200, plausible: [0.5, 200] },
  run: { max: 300, plausible: [0.5, 300] },
  wallThickness: { max: 1, plausible: [0.05, 1] },
} satisfies Record<string, Limit>;
const inside = (v: number, [lo, hi]: [number, number]) => v >= lo && v <= hi;

/**
 * A note when a length is outside what is usual for it, with the likely mistake: a value entered as millimetres but
 * converted as feet (800 → 243.84 m), feet sent as metres, or millimetres sent as metres. `m` is the length in metres;
 * `sent` is the number and unit as PVERP sent them when that was not metres ("800 ft high"). Never changes the value.
 */
export function unitFlag(label: string, m: number, lim: Limit, sent?: { n: number; unit: string }): string | null {
  if (!Number.isFinite(m) || (m <= lim.max && (lim.min == null || m >= lim.min))) return null;
  const inFeet = sent?.unit === "ft";
  const said = sent && sent.unit !== "m" ? `${label}: ${round(sent.n)} ${sent.unit} (= ${round(m)} m)` : `${label}: ${round(m)} m`;
  // the number typed, before PVERP turned feet into metres (or as sent, in feet)
  const n = inFeet ? sent!.n : m / 0.3048, N = Math.round(n);
  if ((inFeet || !sent || sent.unit === "m") && N >= 1 && Math.abs(n - N) <= 0.02 && inside(N / 1000, lim.plausible))
    return inFeet
      ? `${said} looks like ${N} mm written as feet; ${N} mm = ${(N / 1000).toFixed(2)} m is likely — check with PVERP`
      : `${said} looks like ${N} entered as feet; ${N} mm = ${(N / 1000).toFixed(2)} m is likely — check with PVERP`;
  if (!sent || sent.unit === "m") {
    if (m > lim.max && inside(m * 0.3048, lim.plausible)) return `${said} may be ${round(m)} ft (= ${(m * 0.3048).toFixed(2)} m) sent as metres — check with PVERP`;
    if (m > lim.max && inside(m / 1000, lim.plausible)) return `${said} may be ${round(m)} mm (= ${(m / 1000).toFixed(2)} m) sent as metres — check with PVERP`;
    if (m > lim.max && inside(m / 100, lim.plausible)) return `${said} may be ${round(m)} cm (= ${(m / 100).toFixed(2)} m) sent as metres — check with PVERP`;
  }
  if (m > lim.max) return `${said} is more than the usual ${lim.max} m — check with PVERP`;
  // "2.5 ft" for a stair room: perhaps 2.5 m was typed into a feet box
  return inFeet && inside(sent!.n, lim.plausible)
    ? `${said} is less than the usual ${lim.min} m; ${round(sent!.n)} m may have been meant — check with PVERP`
    : `${said} is less than the usual ${lim.min} m — check with PVERP`;
}
/**
 * The feet a metre value most likely came from. PVERP's surveyors enter feet and PVERP sends metres rounded to the
 * centimetre (8 ft → 2.44 m, 1.5 ft → 0.46 m), so the simplest number of feet that rounds to the same centimetre is
 * the one they typed: whole feet first, then halves, quarters and tenths (a length that is none of these was not typed in feet:
 * it stays in metres).
 */
export function feetOf(m: number): number | null {
  if (!Number.isFinite(m) || m <= 0) return null;
  const lo = (m - 0.0051) / 0.3048, hi = (m + 0.0051) / 0.3048;
  for (const step of [1, 0.5, 0.25, 0.1]) {
    const n = Math.ceil(lo / step - 1e-9) * step;
    if (n <= hi + 1e-9 && n > 0) return Math.round(n * 100) / 100;
  }
  return null;
}
/** A length sent in metres, written the way PVERP's own report shows it: "8 ft (2.44 m)". */
export const feetAndMetres = (m: number) => { const f = feetOf(m); return f == null ? `${m} m` : `${round(f)} ft (${m} m)`; }; // metres as sent, not rounded

/**
 * PVERP's parapet boxes (height, wall width) are in millimetres although PVERP labels them feet and converts them as
 * feet: 800 (mm) arrives as 243.84 m, 150 (mm) as 45.72 m. When a parapet value is out of range in metres and the
 * number typed is a plausible size in mm, it is that many mm. Confirmed with the team for PVERP's parapet fields only.
 */
export function parapetMm(m: number, lim: Limit = LIMITS.parapet): { mm: number; m: number; note: string } | null {
  if (!Number.isFinite(m) || m <= lim.max) return null;
  const typed = feetOf(m);
  if (typed == null || !Number.isInteger(typed) || !inside(typed / 1000, lim.plausible)) return null;
  return { mm: typed, m: typed / 1000, note: `PVERP sent ${m} m (${typed} read as feet); PVERP's parapet box is in mm, so shown as ${typed} mm` };
}
/** A parapet length from PVERP as it is meant: "800 mm (0.8 m)" when it came as mm read as feet, else in ft and m. */
export const parapetText = (m: number, lim: Limit = LIMITS.parapet) => { const x = parapetMm(m, lim); return x ? `${x.mm} mm (${x.m} m)` : feetAndMetres(m); };

const toMetres = (v: number, unit: string | null): number | null => (unit === "m" ? v : unit === "ft" ? v * 0.3048 : unit === "mm" ? v / 1000 : unit === "cm" ? v / 100 : null);

// ------------------------------------------------------------------ the reader

class Reader {
  used = new Set<string>();
  /** Paths of numbers shown without a unit (no unit in the key or the label). */
  noUnit = new Set<string>();
  flags: ReportFlag[] = [];
  constructor(readonly root: unknown) {}
  get(p: P): unknown {
    let v: unknown = this.root;
    for (const k of p) { if (!v || typeof v !== "object") return undefined; v = (v as O)[k as string]; }
    return v;
  }
  isUsed(p: P | string): boolean {
    const s = typeof p === "string" ? p : pathText(p);
    for (const u of this.used) if (s === u || s.startsWith(`${u}.`) || s.startsWith(`${u}[`)) return true;
    return false;
  }
  use(p: P) { this.used.add(pathText(p)); }
  /** The key in the object at `at` matching one of `names` (in the order given), not read yet. */
  key(at: P, names: string[]): P | null {
    const o = this.get(at);
    if (!isObj(o)) return null;
    const keys = Object.keys(o);
    for (const n of names.map(normKey)) for (const k of keys) if (normKey(k) === n && o[k] !== undefined && !this.isUsed([...at, k])) return [...at, k];
    return null;
  }
  find(containers: P[], names: string[]): P | null {
    for (const c of containers) { const p = this.key(c, names); if (p) return p; }
    return null;
  }
  /** Anywhere below `from` (objects only, nearest first, up to 4 levels). */
  deep(names: string[], from: P): P | null {
    let level: P[] = [from];
    for (let d = 0; d < 5 && level.length; d++) {
      for (const at of level) { const p = this.key(at, names); if (p) return p; }
      const next: P[] = [];
      for (const at of level) {
        const o = this.get(at);
        if (isObj(o)) for (const k of Object.keys(o)) if (isObj(o[k]) && !this.isUsed([...at, k])) next.push([...at, k]);
      }
      level = next;
    }
    return null;
  }
  /** Every match below `from` that is not read yet (nearest first). */
  deepAll(names: string[], from: P): P[] {
    const out: P[] = [];
    let level: P[] = [from];
    const want = new Set(names.map(normKey));
    for (let d = 0; d < 5 && level.length; d++) {
      const next: P[] = [];
      for (const at of level) {
        const o = this.get(at);
        if (!isObj(o)) continue;
        for (const k of Object.keys(o)) {
          if (this.isUsed([...at, k]) || o[k] === undefined) continue;
          if (want.has(normKey(k))) out.push([...at, k]);
          else if (isObj(o[k])) next.push([...at, k]);
        }
      }
      level = next;
    }
    return out;
  }
  /** A label / value row for a plain value (or a list of plain values); null when not there or not plain. */
  row(label: string, p: P | null, o: { enum?: boolean; date?: boolean; unit?: string; limit?: Limit; maxDeg?: number; parapet?: boolean } = {}): ReportRow | null {
    if (!p) return null;
    const v = this.get(p);
    if (!(scalar(v) || (Array.isArray(v) && v.every(scalar)))) return null;
    this.use(p);
    const unit = o.unit ?? unitOf(String(p[p.length - 1]));
    const n = num(v);
    if (n != null && !unit) this.noUnit.add(pathText(p));
    // lengths in metres also in feet, as PVERP's report shows them
    const r: ReportRow = { label, value: n != null && o.limit && unit === "m" && typeof v !== "string" ? feetAndMetres(n) : valueText(v, unit, o), path: pathText(p) };
    const mmFix = n != null && o.parapet && o.limit && unit === "m" ? parapetMm(n, o.limit) : null;
    if (mmFix) { r.value = `${mmFix.mm} mm (${mmFix.m} m)`; r.note = mmFix.note; return r; } // mm, as PVERP's surveyor typed it
    if (n != null && o.limit) {
      const m = toMetres(n, unit);
      const ft = unit === "m" ? feetOf(n) : null;
      const f = m != null ? unitFlag(label, m, o.limit, unit && unit !== "m" ? { n, unit } : ft != null ? { n: ft, unit: "ft" } : undefined) : null;
      if (f) { r.flag = f; this.flags.push({ label, message: f, path: r.path }); }
    }
    if (n != null && o.maxDeg != null && n > o.maxDeg) {
      r.flag = `${label}: ${n}° is more than the usual ${o.maxDeg}° — check with PVERP`;
      this.flags.push({ label, message: r.flag, path: r.path });
    }
    return r;
  }
}

const rows = (xs: (ReportRow | null)[]) => xs.filter((x): x is ReportRow => !!x);

// ------------------------------------------------------------------ people

const NAME_KEYS = ["name", "fullName", "displayName", "userName", "employeeName"];
const MOBILE_KEYS = ["mobile", "phone", "mobileNumber", "phoneNumber", "contactNumber", "contact"];
const ID_KEYS = ["erpUserId", "userId", "employeeId", "empId", "id", "code"];
const ROLE_KEYS = ["role", "roles", "designation", "title"];

/** A person read from text or an object, with the object keys that were shown (the rest stays in "other"). */
function personOf(v: unknown): (ReportPerson & { keys: string[] }) | null {
  if (typeof v === "string" && v.trim()) return { name: v.trim(), mobile: null, email: null, erpUserId: null, roles: [], keys: [] };
  if (!isObj(v)) return null;
  const keys: string[] = [];
  const pick = (names: string[]) => {
    for (const n of names) for (const k of Object.keys(v)) if (normKey(k) === normKey(n) && (typeof v[k] === "number" || (typeof v[k] === "string" && (v[k] as string).trim()))) { keys.push(k); return v[k]; }
    return null;
  };
  // "name" first; else first + last name together
  const name = txt(pick(NAME_KEYS)) ?? ([txt(pick(["firstName"])), txt(pick(["lastName"]))].filter(Boolean).join(" ") || null);
  const mobile = txt(pick(MOBILE_KEYS));
  const email = txt(pick(["email", "emailId", "mail"]));
  if (!name && !mobile && !email) return null;
  const roles: string[] = [];
  for (const n of ROLE_KEYS) for (const k of Object.keys(v)) {
    if (normKey(k) !== normKey(n)) continue;
    const x = v[k];
    if (typeof x === "string") { roles.push(...x.split(/\s*[,/]\s*/)); keys.push(k); }
    else if (Array.isArray(x) && x.every((y) => typeof y === "string")) { roles.push(...(x as string[])); keys.push(k); }
  }
  return { name, mobile, email, erpUserId: txt(pick(ID_KEYS)), roles: roles.map((x) => words(x).trim()).filter(Boolean), keys };
}

const PEOPLE: [string, string[]][] = [
  ["Site engineer", ["engineer", "siteEngineer", "surveyEngineer", "surveyor", "surveyedBy"]],
  ["Site incharge", ["siteIncharge", "siteInCharge", "incharge", "inCharge", "siteInchargeName"]],
  ["Survey team", ["surveyTeam", "team", "surveyors", "teamMembers"]],
  ["Report submitted by", ["reportSubmittedBy", "submittedBy", "reportBy", "reportedBy"]],
  ["Sales person", ["salesPerson", "salesperson", "salesExecutive", "salesExec", "assignedSales", "salesRep", "salesUser", "salesOwner", "salesman", "salesOfficer", "salesManager", "leadOwner", "sales"]],
  ["Requested by", ["requestedBy", "createdBy", "requester", "raisedBy"]],
];

// ------------------------------------------------------------------ media

const MEDIA_GROUPS: { key: MediaGroupKey; title: string; one: string; names: string[] }[] = [
  { key: "photos", title: "Site photos", one: "Photo", names: ["sitePhotos", "photos", "images", "pictures", "requestPhotos", "photo"] },
  { key: "drawings", title: "Drawings", one: "Drawing", names: ["drawings", "sketches", "drawing", "sketch", "layouts"] },
  { key: "videos", title: "Videos", one: "Video", names: ["videos", "video", "walkaround"] },
  { key: "voice", title: "Voice remarks", one: "Voice remark", names: ["voiceRemarks", "voiceNotes", "voice", "audio", "audios", "voiceRemark", "recordings"] },
  { key: "documents", title: "Documents", one: "Document", names: ["documents", "docs", "document", "bills", "electricityBill", "attachments"] },
];
const FILE_LISTS = ["files", "media", "mediaFiles", "uploads", "attachments"];
const URL_KEYS = ["url", "fileUrl", "downloadUrl", "signedUrl", "link", "href", "src", "path"];

const extKind = (url: string): ReportMedia["kind"] | null => {
  const e = url.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  return ["jpg", "jpeg", "png", "webp", "gif", "heic"].includes(e) ? "image" : ["mp4", "mov", "webm", "m4v"].includes(e) ? "video" : ["mp3", "m4a", "aac", "wav", "ogg", "opus"].includes(e) ? "audio" : e === "pdf" ? "file" : null;
};
/** A link, or a file object ({ url, label, slot, type, mimeType, … }) with the keys that were used for it. */
function mediaOf(x: unknown): { url: string; label: string | null; slot: string | null; hint: string; keys: string[] } | null {
  if (isLink(x)) return { url: x, label: null, slot: null, hint: "", keys: [] };
  if (!isObj(x)) return null;
  const k = URL_KEYS.find((kk) => isLink(x[kk]));
  if (!k) return null;
  const keys = [k];
  const first = (names: string[]) => { for (const n of names) { const t = txt(x[n]); if (t) { keys.push(n); return t; } } return null; };
  const label = first(["label", "name", "title", "caption"]);
  const slot = first(["slot", "key"]);
  // what it is (for the group and the viewer) and its size: read, not shown on their own
  const hintKeys = ["type", "category", "mimeType", "mime", "kind"].filter((n) => scalar(x[n]) && x[n] != null);
  keys.push(...hintKeys, ...["sizeBytes", "size"].filter((n) => typeof x[n] === "number"));
  return { url: x[k] as string, label, slot, hint: hintKeys.map((n) => String(x[n])).join(" ").toLowerCase(), keys };
}
const kindOf = (url: string, hint: string): ReportMedia["kind"] =>
  /video/.test(hint) ? "video" : /audio|voice/.test(hint) ? "audio" : /image|photo|sketch|drawing/.test(hint) ? "image" : /pdf|document/.test(hint) ? (extKind(url) === "image" ? "image" : "file") : extKind(url) ?? "image";
function groupOf(list: MediaGroupKey | null, m: { url: string; slot: string | null; label: string | null; hint: string }, kind: ReportMedia["kind"]): MediaGroupKey {
  if (list) return list;
  const s = `${m.slot ?? ""} ${m.label ?? ""} ${m.hint}`.toLowerCase();
  if (kind === "audio" || /voice|audio/.test(s)) return "voice";
  if (kind === "video" || /video|walkaround/.test(s)) return "videos";
  if (/sketch|drawing/.test(s)) return "drawings";
  if (/bill|document|invoice|\bpdf\b/.test(s) || kind === "file") return "documents";
  return "photos";
}
const slotWords = (slot: string) => slot.replace(/^EXTRA_/, "").replace(/[_-]+/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** Where a slot comes in PVERP's report: panel area, inverter, main switch, earthing, LA, then the rest. */
const SLOT_ORDER: RegExp[] = [
  /^EXTRA_PANEL_(INSTALLATION_)?AREA$/, /^ROOF_CORNER_/, /^EXTRA_INVERTER_POSITION$/, /^(DB_METER|EXTRA_MAIN_SWITCH(_AREA)?)$/, /^EXTRA_EARTHING(_INSTALLATION)?$/,
  /^EXTRA_LA_POSITION$/, /^COMPASS$/, /^HORIZON_/, /^OBSTACLE_/, /^EXTRA_(SITE|ADDITIONAL)_\d+$/,
  /^SKETCH$/, /^EXTRA_(SKETCH|DRAWING)_\d+$/, /^WALKAROUND$/, /^EXTRA_VIDEO_\d+$/, /^EXTRA_VOICE_\d+$/, /^ELECTRICITY_BILL$/,
];
function slotRank(slot: string | null): number {
  if (!slot) return 1000;
  const i = SLOT_ORDER.findIndex((re) => re.test(slot));
  if (i < 0) return 1000;
  const n = Number(slot.match(/_(\d+)$/)?.[1] ?? 0); // Additional photo 2 before 10
  return i * 100 + Math.min(n, 99);
}

// ------------------------------------------------------------------ quotation

/** The one number before "Wp" in a line's text (620 in "620 WP … 620Wp"); null when none, or more than one value. */
function wattPeak(text: string): number | null {
  if (/\d\s*(?:\/|-|–|\bor\b|\bto\b)\s*\d{2,4}\s*-?\s*wp\b/i.test(text)) return null; // "540/550 Wp": a range, not one module
  const all = [...new Set([...text.matchAll(/(?<![\d.])(\d{2,4}(?:\.\d+)?)\s*-?\s*wp\b/gi)].map((m) => Number(m[1])))];
  return all.length === 1 && all[0] >= 100 && all[0] <= 800 ? all[0] : null;
}
/** The one number before "kW" / "kWp" in an inverter line's text; null when none, several, or a kVA rating (not kW). */
function inverterKw(text: string): number | null {
  if (/\d\s*-?\s*kva\b/i.test(text)) return null;
  const all = [...new Set([...text.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*-?\s*kwp?\b/gi)].map((m) => Number(m[1])))];
  return all.length === 1 && all[0] >= 0.3 && all[0] <= 500 ? all[0] : null;
}
// counted one by one ("1 SET" of modules may be the whole array: not read)
const COUNTED = /^(nos?|numbers?|pcs?|pieces?|units?|ea|each)\.?$/i;
const k3 = (n: number) => String(Math.round(n * 1000) / 1000);

/**
 * "Panels: 6 × 620 Wp = 3.72 kWp · Inverter: 3.6 kW" from the quotation's lines, read conservatively: a part is left out
 * when any module (or inverter) line cannot be read with certainty. A note when the panels add up to a capacity other
 * than the survey's required capacity.
 */
export function quotationHint(lines: { name: string; text: string; category: string; qty: number | null; uom: string | null }[], systemKw: number | null, quoteKw: number | null = null): { hint: string | null; notes: string[] } {
  const what = (l: (typeof lines)[number]) => `${l.category} ${l.name}`;
  const counted = (l: (typeof lines)[number]) => l.qty != null && l.qty > 0 && Number.isInteger(l.qty) && (!l.uom || COUNTED.test(l.uom));
  // lines that only go with a module or inverter (structure, cable, ACDB "for 3.6 kW inverter", "ACDB panel", …)
  const accessory = /mount|structure|cable|clamp|rail|stand|wire|connector|clean|battery|acdb|dcdb|\bdb\b|\bbox\b|distribution|board|junction|\bajb\b|switch|\bspd\b|\bmcc?b\b|isolator|protect|earthing|\brod\b|\blugs?\b|accessor|\bkit\b|\bbos\b|monitor|wifi|dongle|meter/i;
  // a module line: "module", or a solar / PV panel (not an electrical panel)
  const modules = lines.filter((l) => /\bmodules?\b|\b(solar|s?pv)\b[^|]*\bpanels?\b/i.test(what(l)) && !accessory.test(what(l)));
  const inverters = lines.filter((l) => /\binverters?\b/i.test(what(l)) && !accessory.test(what(l)));
  const parts: string[] = [];
  const notes: string[] = [];
  let panelKw: number | null = null;
  // a module line that also gives a kW / kWp figure describes the whole array ("3.72 kWp (6 × 620 Wp)"): not read
  const mods = modules.map((l) => ({ l, wp: /\d\s*-?\s*kwp?\b/i.test(l.text) ? null : wattPeak(l.text) }));
  if (mods.length && mods.every((m) => m.wp != null && counted(m.l))) {
    panelKw = mods.reduce((a, m) => a + (m.l.qty! * m.wp!) / 1000, 0);
    parts.push(`Panels: ${mods.map((m) => `${m.l.qty} × ${m.wp} Wp`).join(" + ")} = ${k3(panelKw)} kWp`);
  }
  const invs = inverters.map((l) => ({ l, kw: inverterKw(l.text) }));
  if (invs.length && invs.every((m) => m.kw != null && counted(m.l))) {
    const total = invs.reduce((a, m) => a + m.l.qty! * m.kw!, 0);
    const one = invs.length === 1 && invs[0].l.qty === 1;
    parts.push(one ? `Inverter: ${invs[0].kw} kW` : `Inverters: ${invs.map((m) => `${m.l.qty} × ${m.kw} kW`).join(" + ")} = ${k3(total)} kW`);
  }
  if (panelKw != null && systemKw != null && Math.abs(panelKw - systemKw) > 0.005)
    notes.push(`The quotation's panels add up to ${k3(panelKw)} kWp; the survey's required capacity is ${systemKw} kW.`);
  if (panelKw != null && quoteKw != null && Math.abs(panelKw - quoteKw) > 0.005)
    notes.push(`The quotation's panels add up to ${k3(panelKw)} kWp; the quotation itself says ${quoteKw} kW.`);
  return { hint: parts.length ? parts.join(" · ") : null, notes };
}

// ------------------------------------------------------------------ "other fields"

/** What is left of `v` once the read paths are taken out (empty objects and lists that lost all entries dropped; a list
 * that lost some entries becomes { "#n": entry } so each keeps its place). */
function leftover(r: Reader, v: unknown, p: P): unknown {
  if (r.isUsed(p)) return undefined;
  if (Array.isArray(v)) {
    if (!v.length) return v;
    const all = v.map((x, i) => leftover(r, x, [...p, i]));
    const out = all.filter((x) => x !== undefined);
    if (!out.length) return undefined;
    if (out.length === v.length) return out;
    // some entries were shown above: keep each one's place in PVERP's list ("#3" = the third file)
    const byPlace: O = {};
    all.forEach((x, i) => { if (x !== undefined) byPlace[`#${i + 1}`] = x; });
    return byPlace;
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (!keys.length) return v;
    const out: O = {};
    for (const k of keys) { const x = leftover(r, v[k], [...p, k]); if (x !== undefined) out[k] = x; }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}

/** Every leaf's path (for checks: each is either read or left in `other`). */
export function leafPaths(v: unknown, p: P = []): string[] {
  if (Array.isArray(v)) return v.length ? v.flatMap((x, i) => leafPaths(x, [...p, i])) : [pathText(p)];
  if (isObj(v)) return Object.keys(v).length ? Object.keys(v).flatMap((k) => leafPaths(v[k], [...p, k])) : [pathText(p)];
  return [pathText(p)];
}

// ------------------------------------------------------------------ the report

/** Where the survey sits in PVERP's answer: at the top, or under data / survey / siteSurvey. */
function basePath(raw: unknown): P {
  const has = (v: unknown) => isObj(v) && ["customer", "roof", "system", "electrical", "erpSurveyId", "obstacles"].some((k) => k in v);
  for (const p of [[], ["data"], ["survey"], ["siteSurvey"], ["data", "survey"], ["data", "siteSurvey"]] as P[]) {
    const r = new Reader(raw);
    if (has(r.get(p))) return p;
  }
  return [];
}

export function surveyReport(raw: unknown): SurveyReport {
  const r = new Reader(raw);
  const B = basePath(raw);
  const at = (...k: string[]): P[] => {
    // B.<k> for each name that exists (case / underscore tolerant)
    const out: P[] = [];
    for (const n of k) { const p = r.key(B, [n]); if (p && isObj(r.get(p))) out.push(p); }
    return out;
  };
  const deep = (names: string[]) => r.deep(names, B);
  /** `generic` names ("type") only inside the named blocks; `specific` ones ("roofType") there, at the top, then anywhere. */
  const pick = (blocks: P[], generic: string[], specific: string[]) => r.find(blocks, [...specific, ...generic]) ?? r.key(B, specific) ?? deep(specific);

  // ---- people: every role, then one list with each person's roles together (like PVERP's "Survey contacts")
  const people: ReportPerson[] = [];
  const addPerson = (p: ReturnType<typeof personOf>, role: string | null) => {
    if (!p) return;
    const tel = (m: string | null) => (m ? m.replace(/\D/g, "").slice(-10) : null);
    const differ = (a: string | null, b: string | null) => !!a && !!b && a !== b;
    // the same person: same name, mobile or id, and nothing that says otherwise (two "R. Das" with different mobiles stay two)
    const same = people.find((x) => !differ(tel(x.mobile), tel(p.mobile)) && !differ(x.erpUserId, p.erpUserId) && !differ(x.email?.toLowerCase() ?? null, p.email?.toLowerCase() ?? null)
      && ((!!p.name && !!x.name && normKey(x.name) === normKey(p.name)) || (!!p.mobile && tel(x.mobile) === tel(p.mobile)) || (!!p.erpUserId && x.erpUserId === p.erpUserId)));
    const roles = [...p.roles, ...(role ? [role] : [])];
    if (same) {
      same.name ??= p.name; same.mobile ??= p.mobile; same.email ??= p.email; same.erpUserId ??= p.erpUserId;
      for (const x of roles) if (!same.roles.some((y) => normKey(y) === normKey(x))) same.roles.push(x);
    } else people.push({ name: p.name, mobile: p.mobile, email: p.email, erpUserId: p.erpUserId, roles: roles.filter((x, i) => roles.findIndex((y) => normKey(y) === normKey(x)) === i) });
  };
  /** A person (text or object) or a list of them at p; marks read only the keys that are shown. */
  const readOne = (x: unknown, p: P, role: string | null) => {
    if (typeof x === "string") { if (!x.trim()) return; for (const n of x.split(/\s*[,;\n]\s*/).filter(Boolean)) addPerson(personOf(n), role); r.use(p); return; }
    const pp = personOf(x);
    if (!pp) return;
    addPerson(pp, role);
    if (Object.keys(x as O).every((k) => pp.keys.includes(k))) r.use(p);
    else for (const k of pp.keys) r.use([...p, k]);
  };
  const readPeople = (p: P, role: string | null) => {
    const v = r.get(p);
    if (Array.isArray(v)) v.forEach((x, i) => readOne(x, [...p, i], role));
    else readOne(v, p, role);
  };
  // ---- head: customer and reference
  const cust = at("customer", "client");
  const custC = [...cust, B];
  const addrP = r.find(cust, ["address", "siteAddress", "address1"]);
  let address: string | null = null;
  if (addrP) {
    const a = r.get(addrP);
    if (typeof a === "string") { address = a; r.use(addrP); }
    else if (isObj(a)) {
      const s = r.key(addrP, ["site", "siteAddress", "installation", "full", "text"]);
      if (s && typeof r.get(s) === "string") { address = r.get(s) as string; r.use(s); }
      else {
        // { line1, city, pin, … }: its plain parts in the order sent
        const parts = Object.keys(a).filter((k) => typeof a[k] === "string" || typeof a[k] === "number").filter((k) => txt(a[k]));
        if (parts.length) { address = parts.map((k) => txt(a[k])).join(", "); for (const k of parts) r.use([...addrP, k]); }
      }
    }
  }
  const nameP = r.find(cust, ["name", "customerName", "fullName"]) ?? r.key(B, ["customerName"]);
  const name = nameP ? txt(r.get(nameP)) : null;
  if (nameP && name) r.use(nameP);
  const refRow = r.row("PVERP survey", r.key(B, ["erpSurveyId", "surveyId", "reference", "surveyReference"]));
  const statusRow = r.row("Status", r.find([...at("survey", "siteSurvey"), B], ["status", "surveyStatus"]) ?? deep(["surveyStatus"]), { enum: true });
  const head = {
    name, address, reference: refRow?.value ?? null, status: statusRow?.value ?? null,
    rows: rows([
      r.row("Mobile", pick(cust, ["mobile", "phone"], ["customerMobile"])),
      r.row("Email", pick(cust, ["email"], ["customerEmail"])),
      r.row("Design id", r.key(B, ["designId", "designRequestId"])),
      r.row("PVERP project", r.key(B, ["erpProjectId", "projectId", "inquiryId", "enquiryId"])),
      r.row("Report made", r.key(B, ["generatedAt", "generatedOn", "reportGeneratedAt"]), { date: true }),
    ]),
  };

  // ---- customer & request: what PVERP's report has on the customer, and the design request PVERP sent us
  const nullOk = (label: string, p: P | null, o: Parameters<Reader["row"]>[2] = {}) => {
    // a value PVERP left empty (null) is read but not shown as a row
    if (p && r.get(p) === null) { r.use(p); return null; }
    return r.row(label, p, o);
  };
  const customer: ReportSection = {
    key: "customer", title: "Customer & request", notes: [], rows: rows([
      r.row("Customer type", pick(cust, ["type", "category"], ["customerType", "consumerType", "customerCategory"]), { enum: true }),
      r.row("Monthly electricity bill", pick(cust, [], ["monthlyElectricityBillInr", "monthlyElectricityBill", "monthlyElectricityBillRupees", "electricityBillInr"]), { unit: "₹" }),
      r.row("Subsidy applied", pick(cust, [], ["subsidyApplied", "subsidy", "subsidyApplicable"])),
      r.row("Site address (as surveyed)", pick(cust, [], ["siteAddressSurvey", "siteAddressAsSurveyed", "surveyAddress", "surveySiteAddress"])),
    ]),
  };
  {
    // PVERP's own survey reference: shown only when it is not the reference already shown
    const p = r.key(B, ["surveyReferenceInPverp", "pverpSurveyReference"]) ?? deep(["surveyReferenceInPverp", "pverpSurveyReference"]);
    if (p && refRow && scalar(r.get(p)) && txt(r.get(p)) === refRow.value) r.use(p);
    else { const x = r.row("Survey reference in PVERP", p); if (x) customer.rows.push(x); }
  }
  // the request block: { reference, status, requestedAt, note, requestedBy: "<sales person's name>", requested: { …as PVERP sent it… } }
  let requestPerson: (ReportPerson & { keys: string[] }) | null = null;
  /** The request's requestedBy (and the original request's), read as the sales person: not read again as "Requested by". */
  const requestPeople = new Set<string>();
  for (const q of at("request", "designRequest")) {
    customer.rows.push(...rows([
      r.row("Request reference", r.key(q, ["reference", "ref", "requestReference", "enquiryReference"])),
      r.row("Request status", r.key(q, ["status"]), { enum: true }),
      r.row("Design requested on", r.key(q, ["requestedAt", "requestedOn", "createdAt"]), { date: true }),
      r.row("Note with the request", r.key(q, ["note", "notes"])),
    ]));
    const origP = r.key(q, ["requested", "original", "originalRequest", "requestBody", "payload"]);
    const orig = origP ? r.get(origP) : null;
    // who asked: PVERP sends the sales person's name here and their PVERP user id in the original request
    const byP = r.key(q, ["requestedBy", "salesPerson"]);
    const idByP = origP && isObj(orig) ? r.key(origP, ["requestedBy", "salesPerson"]) : null;
    for (const x of [byP, idByP]) if (x) requestPeople.add(pathText(x));
    const by = byP ? personOf(r.get(byP)) : null;
    if (byP && by) { if (typeof r.get(byP) === "string" || Object.keys(r.get(byP) as O).every((k) => by.keys.includes(k))) r.use(byP); else for (const k of by.keys) r.use([...byP, k]); }
    // { erpUserId } (maybe with a name or mobile) in the original request
    const idBy = idByP ? r.get(idByP) : null;
    const part = (names: string[]) => { const k = idByP && isObj(idBy) ? r.key(idByP, names) : null; const v = k ? txt(r.get(k)) : null; if (k && v) r.use(k); return v; };
    const fromOrig = isObj(idBy)
      ? { erpUserId: part(ID_KEYS), name: part(NAME_KEYS), mobile: part(MOBILE_KEYS) }
      : { erpUserId: null, name: idByP && typeof idBy === "string" && idBy.trim() ? (r.use(idByP), idBy.trim()) : null, mobile: null };
    if (idByP && isObj(idBy) && Object.keys(idBy).every((k) => r.isUsed([...idByP, k]))) r.use(idByP);
    if (by || fromOrig.erpUserId || fromOrig.name) {
      requestPerson = {
        name: by?.name ?? fromOrig.name, mobile: by?.mobile ?? fromOrig.mobile, email: by?.email ?? null,
        erpUserId: by?.erpUserId ?? fromOrig.erpUserId, roles: [], keys: [],
      };
    }
    if (origP && isObj(orig)) {
      // the original request, compared with the survey: what matches is read; what differs is shown
      const leaves: P[] = [];
      const walk = (p: P) => { const v = r.get(p); if (isObj(v) && Object.keys(v).length) for (const k of Object.keys(v)) walk([...p, k]); else leaves.push(p); };
      walk(origP);
      const rel = (p: P) => p.slice(origP.length);
      const same = (a: unknown, b: unknown) => a === b || (num(a) != null && num(a) === num(b)) || (typeof a === "string" && typeof b === "string" && a.trim().toLowerCase() === b.trim().toLowerCase());
      const g = (...k: string[]) => { const v = r.get([...origP, ...k]); return scalar(v) && v != null ? v : null; };
      const sysT = g("system", "type"), cap = g("system", "capacityKw"), roofT = g("roof", "type"), floors = g("roof", "floors");
      const parts = [sysT != null ? words(String(sysT)) : null, cap != null ? `${cap} kW` : null, roofT != null ? words(String(roofT)) : null, floors != null ? `${floors} floor${Number(floors) === 1 ? "" : "s"}` : null].filter(Boolean);
      const diffs: ReportRow[] = [];
      for (const p of leaves) {
        if (r.isUsed(p)) continue;
        const v = r.get(p);
        if (!scalar(v) && !(Array.isArray(v) && v.every(scalar))) continue; // left for "Other fields"
        if (same(v, r.get([...B, ...rel(p)]))) { r.use(p); continue; }
        // "system capacityKw" → "System capacity" (the unit goes with the value)
        const lab = rel(p).map((k) => String(k).replace(/([a-z])(Kw|Kwh|M|Mm|Deg|Ft)$/, "$1").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).join(" ").replace(/^\w/, (c) => c.toUpperCase());
        const x = r.row(`${lab} (in the request)`, p, { enum: /type$/i.test(String(p[p.length - 1])) });
        if (x) diffs.push(x);
      }
      customer.rows.push({ label: "Original request", path: pathText(origP), value: `${parts.join(" · ") || "Sent"} — ${diffs.length ? `${diffs.length > 1 ? `${diffs.length} values differ` : "1 value differs"} from the survey (below)` : "the same as the survey"}` }, ...diffs);
    }
  }

  // ---- survey: dates
  const sv = at("survey", "siteSurvey", "surveyDetails", "meta");
  const svC = [...sv, B];
  const svFind = (names: string[]) => r.find(svC, names) ?? deep(names);
  const survey = rows([
    r.row("Requested on", svFind(["requestedAt", "requestedOn", "requestDate", "requestedDate", "enquiryDate", "inquiryDate"]), { date: true }),
    r.row("Preferred date", svFind(["preferredDate", "preferredOn", "preferredSurveyDate", "preferredAt"]), { date: true }),
    r.row("Scheduled for", svFind(["scheduledAt", "scheduledDate", "scheduledFor", "scheduledOn", "surveyDate"]), { date: true }),
    r.row("Completed on", svFind(["completedAt", "completedOn", "completedDate", "surveyCompletedAt", "submittedAt"]), { date: true }),
    r.row("Survey type", r.find(sv, ["type", "surveyType"]), { enum: true }),
    r.row("Survey reference", r.find(sv, ["reference", "surveyReference", "ref"])),
  ]);
  if (refRow) survey.unshift(refRow);
  if (statusRow) survey.push(statusRow);

  // every key for a role, wherever it is (a role may be sent twice, e.g. survey.engineer and additional["Engineer"])
  for (const [role, names] of PEOPLE) for (const p of r.deepAll(names, B)) if (!requestPeople.has(pathText(p))) readPeople(p, role);
  if (requestPerson) addPerson(requestPerson, "Sales person (requested by)");
  for (const p of r.deepAll(["contacts", "surveyContacts", "siteContacts", "people"], B)) readPeople(p, null);

  // ---- location
  const locP = deep(["surveyLocation", "location", "siteLocation", "geoLocation", "gps"]);
  const loc = locP ? r.get(locP) : null;
  let text: string | null = null, lat: number | null = null, lng: number | null = null;
  if (isObj(loc) && locP) {
    const t = r.key(locP, ["text", "address", "label", "place", "name", "description"]);
    const pc = r.key(locP, ["plusCode", "plus_code", "pluscode"]);
    const la = r.key(locP, ["lat", "latitude"]), ln = r.key(locP, ["lng", "lon", "long", "longitude"]);
    text = [t && txt(r.get(t)), pc && txt(r.get(pc))].filter(Boolean).join(" · ") || null;
    lat = la ? num(r.get(la)) : null; lng = ln ? num(r.get(ln)) : null;
    for (const p of [t, pc, la, ln]) if (p) r.use(p);
  } else if (locP && typeof loc === "string") { text = loc; r.use(locP); }
  if (!text) { const pc = deep(["plusCode", "locationText", "surveyLocationText"]); if (pc && txt(r.get(pc))) { text = txt(r.get(pc)); r.use(pc); } }
  if (lat == null || lng == null) {
    const la = r.find(custC, ["lat", "latitude"]), ln = r.find(custC, ["lng", "lon", "longitude"]);
    if (la && ln && num(r.get(la)) != null && num(r.get(ln)) != null) { lat = num(r.get(la)); lng = num(r.get(ln)); r.use(la); r.use(ln); }
  }
  {
    // the customer's own pin, when the survey location came from elsewhere
    const la = r.find(cust, ["lat", "latitude"]), ln = r.find(cust, ["lng", "lon", "longitude"]);
    const a = la ? num(r.get(la)) : null, o = ln ? num(r.get(ln)) : null;
    if (la && ln && a != null && o != null) {
      r.use(la); r.use(ln);
      head.rows.push({ label: a === lat && o === lng ? "Site pin" : "Customer's pin", value: `${a}, ${o}`, path: pathText(la.slice(0, -1)), href: `https://www.google.com/maps?q=${a},${o}` });
    }
  }
  const location = text || (lat != null && lng != null) ? { text, lat, lng, mapUrl: lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : null } : null;

  // ---- system requirement
  const sy = at("system", "systemRequirement", "requirement");
  let capP: P | null = null;
  const system: ReportSection = {
    key: "system", title: "System requirement", notes: [], rows: rows([
      r.row("System type", pick(sy, ["type"], ["systemType"]), { enum: true }),
      r.row("Required capacity", (capP = pick(sy, ["capacityKw", "capacity"], ["requiredCapacityKw", "requiredCapacity", "systemCapacityKw"])), { unit: "kW" }),
      r.row("Capacity in enquiry", pick(sy, [], ["enquiryCapacityKw", "capacityInEnquiry", "capacityInEnquiryKw", "inquiryCapacityKw", "requestedCapacityKw", "enquiryCapacity"]), { unit: "kW" }),
      r.row("Structure required", pick(sy, ["structure"], ["structureRequired", "structureType"]), { enum: true }),
      r.row("Structure required (as surveyed)", pick(sy, [], ["structureRequiredAsSurveyed", "structureAsSurveyed"])),
      r.row("Structure (as in PVERP)", pick(sy, [], ["structureAsInPverp", "structureLabel", "structureRequiredText"])),
      r.row("Connection", pick(sy, ["connection"], ["customerConnection", "connectionType"]), { enum: true }),
    ]),
  };

  // ---- roof & building
  const rf = at("roof", "building", "report", "roofDetails");
  const rfFind = (names: string[]) => r.find(rf, names);
  const roof: ReportSection = {
    key: "roof", title: "Roof & building", notes: [], rows: rows([
      r.row("Roof type", pick(rf, ["type"], ["roofType"]), { enum: true }),
      r.row("Roof type (as surveyed)", pick(rf, [], ["roofTypeAsSurveyed", "roofTypeSurveyed"])),
      r.row("Roof type (as in PVERP)", pick(rf, ["typeDetail", "typeLabel"], ["roofTypeDetail", "roofTypeLabel", "roofTypeName", "roofTypeText", "roofTypeAsInPverp", "roofType"])),
      r.row("Roof slope", pick(rf, ["slopeDeg", "slope"], ["roofSlopeDegrees", "roofSlopeDeg", "roofSlope"]), { unit: "°", maxDeg: 60 }),
      r.row("Number of floors", pick(rf, ["floors"], ["numberOfFloors", "floorCount", "noOfFloors"])),
      r.row("Floor height", pick(rf, [], ["floorHeightM", "floorHeight", "floorHeightFt"]), { limit: LIMITS.floorHeight }),
      r.row("Parapet height", pick(rf, [], ["parapetHeightM", "parapetHeight", "parapetHeightFt", "parapetHeightMm"]), { limit: LIMITS.parapet, parapet: true }),
      r.row("Parapet thickness", pick(rf, [], ["parapetThicknessM", "parapetThickness", "parapetThicknessMm"]), { limit: LIMITS.wallThickness, parapet: true }),
      r.row("North bearing", pick(rf, [], ["northBearingDeg", "northBearing"]), { unit: "°" }),
      r.row("More than one level", pick(rf, [], ["multiLevel", "multipleLevels"])),
      r.row("Shadow-free area", pick(rf, [], ["shadowFreeArea", "shadowFreeAreaSqFt", "shadowFreeAreaSqM"])),
      r.row("Shade from neighbour or tree", pick(rf, [], ["shadeFromNeighbourOrTree"])),
      r.row("Shadow notes", pick(rf, ["shadow", "shade", "shading"], ["shadowDetails", "shadowNotes", "shadeNotes"])),
    ]),
  };
  // edges and diagonals: lengths in metres
  for (const [label, names] of [["Roof edges", ["edges"]], ["Diagonals", ["diagonals"]]] as const) {
    const p = rfFind([...names]);
    const v = p ? r.get(p) : undefined;
    if (!p || !Array.isArray(v)) continue;
    const parts = v.map((e, i) => {
      if (!isObj(e)) return null;
      const len = num(e.lengthM);
      if (len == null || !Object.keys(e).every((k) => ["label", "from", "to", "lengthM"].includes(k))) return null;
      const f = unitFlag(`${label} ${txt(e.label) ?? `${txt(e.from) ?? ""}→${txt(e.to) ?? ""}`}`, len, LIMITS.edge);
      if (f) r.flags.push({ label, message: f, path: pathText([...p, i]) });
      r.use([...p, i]);
      return `${txt(e.label) ?? `${txt(e.from) ?? "?"}→${txt(e.to) ?? "?"}`} ${len} m`;
    }).filter(Boolean);
    if (!v.length) { r.use(p); roof.rows.push({ label, value: "None sent", path: pathText(p) }); }
    else if (parts.length) roof.rows.push({ label, value: parts.join(" · "), path: pathText(p) });
  }

  // ---- measurements and obstacles
  const measurements: ReportSection = { key: "measurements", title: "Measurements & obstacles", rows: [], notes: [] };
  const measure = (label: string, p: P, lim: Limit) => {
    const v = r.get(p);
    if (typeof v === "string" || typeof v === "number") {
      // "800 ft high x 150 ft wide": each part checked in the unit written next to it
      const parts = typeof v === "string" ? [...v.matchAll(/(\d+(?:\.\d+)?)\s*(mm|cm|m|ft|feet|')?\s*(high|height|tall|wide|width|thick|thickness|long|length|deep|depth)\b/gi)] : [];
      const flags: string[] = [];
      const check = (what: string, n: number, unit: string | null, l: Limit) => {
        const metres = toMetres(n, unit);
        const f = metres != null ? unitFlag(`${label} ${what}`, metres, l, unit && unit !== "m" ? { n, unit } : undefined) : null;
        if (f) { flags.push(f); r.flags.push({ label, message: f, path: pathText(p) }); }
      };
      const parapet = lim === LIMITS.parapet;
      for (const x of parts) {
        const unit = x[2] ? (/^(feet|')$/i.test(x[2]) ? "ft" : x[2].toLowerCase()) : unitOf(String(p[p.length - 1]));
        const w = x[3].toLowerCase();
        const what = /^(high|height|tall)$/.test(w) ? "height" : /^(wide|width|thick)/.test(w) ? (parapet ? "thickness" : "width") : "length";
        if (parapet && what === "length") continue; // a parapet's length is the roof's edge
        check(what, Number(x[1]), unit, parapet && what === "thickness" ? LIMITS.wallThickness : lim);
      }
      if (!parts.length && typeof v === "number") check("height", v, unitOf(String(p[p.length - 1])), lim);
      r.use(p);
      measurements.rows.push({ label, value: valueText(v, unitOf(String(p[p.length - 1]))), path: pathText(p), flag: flags.join(". ") || undefined });
      return true;
    }
    if (!isObj(v)) return false;
    const unitK = r.key(p, ["unit", "units"]);
    const given = unitK ? txt(r.get(unitK))?.toLowerCase().replace(/^feet$/, "ft").replace(/^metres?$|^meters?$/, "m") ?? null : null;
    const dims: [string, string[]][] = [["high", ["heightM", "height", "heightFt", "heightMm", "h"]], ["wide", ["widthM", "width", "widthFt", "widthMm", "thickness", "w"]], ["long", ["lengthM", "length", "lengthFt", "depthM", "depth", "l", "d"]]];
    const parts: string[] = [];
    const inM: string[] = []; // the same sizes in metres, when they were sent in metres and shown in feet
    let flag: string | undefined;
    for (const [word, names] of dims) {
      const dp = r.key(p, names);
      const n = dp ? num(r.get(dp)) : null;
      if (!dp || n == null) continue;
      const unit = unitOf(String(dp[dp.length - 1])) ?? given;
      const ft = unit === "m" ? feetOf(n) : null;
      parts.push(ft != null ? `${round(ft)} ft ${word}` : `${round(n)}${unit ? ` ${unit}` : ""} ${word}`);
      if (ft != null) inM.push(round(n));
      r.use(dp);
      const metres = toMetres(n, unit);
      // a parapet's "width" is its thickness; its length is the roof's edge, not checked here
      const parapet = lim === LIMITS.parapet;
      const what = word === "high" ? "height" : word === "wide" ? (parapet ? "thickness" : "width") : "length";
      const dimLim = parapet && word === "wide" ? LIMITS.wallThickness : lim === LIMITS.stair && word === "high" ? LIMITS.stairHeight : lim;
      // sent in metres but typed in feet: say it in feet, as PVERP's report does
      const sent = unit && unit !== "m" ? { n, unit } : ft != null ? { n: ft, unit: "ft" } : undefined;
      const f = metres == null || (parapet && word === "long") ? null : unitFlag(`${label} ${what}`, metres, dimLim, sent);
      if (f) { flag = flag ? `${flag}. ${f}` : f; r.flags.push({ label, message: f, path: pathText(dp) }); }
    }
    if (!parts.length) return false;
    if (unitK) r.use(unitK);
    measurements.rows.push({ label, value: `${parts.join(" × ")}${inM.length === parts.length ? ` (${inM.join(" × ")} m)` : ""}${!given && parts.every((x) => !/ (m|ft|mm|cm) /.test(x)) ? " (unit not sent)" : ""}`, path: pathText(p), flag });
    return true;
  };
  const measBlock = deep(["measurements", "measurement", "dimensions"]);
  const measC = [...at("measurements", "measurement", "report", "dimensions"), ...(measBlock && isObj(r.get(measBlock)) && !at("measurements", "measurement", "dimensions").length ? [measBlock] : [])];
  {
    // the parapet wall's width as PVERP sends it ("Parapet wall width (m)"): its thickness, checked as a wall
    const p = deep(["parapetWallWidthM", "parapetWallWidth", "parapetWallThicknessM", "parapetWallThickness", "parapetWallWidthMm", "parapetWallThicknessMm", "parapetWidthM", "parapetWidth"]);
    const n = p ? num(r.get(p)) : null;
    if (p && n != null && typeof r.get(p) === "number") {
      const unit = unitOf(String(p[p.length - 1]));
      const mmFix = unit === "m" ? parapetMm(n, LIMITS.wallThickness) : null;
      if (mmFix) {
        r.use(p);
        measurements.rows.push({ label: "Parapet wall", value: `${mmFix.mm} mm thick (${mmFix.m} m)`, path: pathText(p), note: mmFix.note });
      } else {
      const ft = unit === "m" ? feetOf(n) : null;
      const metres = toMetres(n, unit);
      const f = metres == null ? null : unitFlag("Parapet wall thickness", metres, LIMITS.wallThickness, unit && unit !== "m" ? { n, unit } : ft != null ? { n: ft, unit: "ft" } : undefined);
      r.use(p);
      if (f) r.flags.push({ label: "Parapet wall", message: f, path: pathText(p) });
      measurements.rows.push({ label: "Parapet wall", value: ft != null ? `${round(ft)} ft thick (${n} m)` : `${n}${unit ? ` ${unit}` : ""} thick${unit ? "" : " (unit not sent)"}`, path: pathText(p), flag: f ?? undefined });
    }
    }
  }
  for (const [label, names, lim] of [
    ["Parapet wall", ["parapetWall", "parapet"], LIMITS.parapet],
    ["Water tank", ["waterTank", "tank", "overheadTank"], LIMITS.tankOrStair],
    ["Staircase", ["staircase", "stairCase", "stairRoom", "staircaseRoom", "stair", "stairs", "mumty"], LIMITS.stair],
  ] as const) {
    const p = r.find(measC, [...names]) ?? deep([...names]);
    if (p) measure(label, p, lim);
  }
  // anything else under a "measurements" block, as label / value rows
  for (const c of measC.filter((c) => /measure|dimension/i.test(String(c[c.length - 1])))) {
    const o = r.get(c) as O;
    for (const k of Object.keys(o)) if (!r.isUsed([...c, k])) {
      const lab = k.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^\w/, (x) => x.toUpperCase());
      if (!measure(lab, [...c, k], LIMITS.obstacle)) { const rr = r.row(lab, [...c, k]); if (rr) measurements.rows.push(rr); }
    }
  }
  const obsP = r.key(B, ["obstacles", "obstructions"]);
  const obs = obsP ? r.get(obsP) : undefined;
  if (obsP && Array.isArray(obs)) {
    if (!obs.length) { r.use(obsP); measurements.rows.push({ label: "Obstacles", value: "None sent (obstacles is empty)", path: pathText(obsP) }); }
    obs.forEach((o, i) => {
      if (!isObj(o)) return;
      const known = ["kind", "name", "widthM", "depthM", "heightM", "heightSource", "distanceFromCornerM", "onRoof", "notes"];
      const kind = txt(o.kind), nm = txt(o.name);
      const w = num(o.widthM), d = num(o.depthM), h = num(o.heightM);
      if (!kind && !nm) return;
      const tankOrStair = /^(TANK|STAIR)/i.test(kind ?? "") || /tank|stair/i.test(nm ?? "");
      const lim = tankOrStair ? LIMITS.tankOrStair : LIMITS.obstacle;
      const flags = ([["width", w], ["depth", d], ["height", h]] as const).map(([k, v]) => (v != null ? unitFlag(`Obstacle ${i + 1} ${k}`, v, lim) : null)).filter((x): x is string => !!x);
      const dist = isObj(o.distanceFromCornerM) ? o.distanceFromCornerM : null;
      const value = [
        `${nm ?? "—"}${kind ? ` (${words(kind).toLowerCase()})` : ""}`,
        w != null || d != null ? `${w ?? "?"} × ${d ?? "?"} m` : null,
        h != null ? `h ${h} m` : null,
        txt(o.heightSource) ? `height ${words(txt(o.heightSource)!).toLowerCase()}` : null,
        dist ? `from corner ${txt(dist.corner) ?? "?"}: ${txt(dist.alongEdgeM) ?? "?"} m along, ${txt(dist.inwardM) ?? "?"} m in` : null,
        o.onRoof === false ? "on the ground" : null,
        txt(o.notes),
      ].filter(Boolean).join(" · ");
      for (const k of Object.keys(o)) if (known.includes(k) && scalar(o[k])) r.use([...obsP, i, k]);
      if (dist) for (const k of ["corner", "alongEdgeM", "inwardM"]) if (k in dist && scalar(dist[k])) r.use([...obsP, i, "distanceFromCornerM", k]);
      if (dist && Object.keys(dist).every((k) => r.isUsed([...obsP, i, "distanceFromCornerM", k]))) r.use([...obsP, i, "distanceFromCornerM"]);
      if (Object.keys(o).every((k) => r.isUsed([...obsP, i, k]))) r.use([...obsP, i]);
      const f = flags.join(". ") || undefined;
      for (const x of flags) r.flags.push({ label: `Obstacle ${i + 1}`, message: x, path: pathText([...obsP, i]) });
      measurements.rows.push({ label: `Obstacle ${i + 1}`, value, path: pathText([...obsP, i]), flag: f });
    });
  }
  {
    // a water tank or staircase in PVERP's measurements, but not sent as an obstacle (or no obstacles[] at all)
    const asObstacle = (Array.isArray(obs) ? obs : []).filter(isObj).map((o) => `${txt(o.kind) ?? ""} ${txt(o.name) ?? ""}`.toLowerCase());
    const inMeasure = (["water tank", "staircase"] as const).filter((w) => measurements.rows.some((x) => x.label.toLowerCase().startsWith(w)));
    const lost = inMeasure.filter((l) => !asObstacle.some((a) => (l === "water tank" ? /tank/.test(a) : /stair/.test(a))));
    if (lost.length) {
      const msg = `The ${lost.join(" and ")} ${lost.length > 1 ? "are" : "is"} in PVERP's measurements but not in obstacles[] (as TANK / STAIR with width, depth and height in metres), so the 3D model, shade and AI do not see ${lost.length > 1 ? "them" : "it"} — ask PVERP to send ${lost.length > 1 ? "them" : "it"} as obstacles`;
      measurements.notes.push(msg);
      r.flags.push({ label: "Obstacles", message: msg, path: obsP ? pathText(obsP) : "obstacles" });
    }
  }

  // ---- earthing & lightning protection
  const el = at("electrical", "electricals", "electricalDetails");
  const earthAny = r.key(B, ["earthing"]) ?? el.map((p) => r.key(p, ["earthing"])).find(Boolean) ?? deep(["earthing"]);
  const earthObj = earthAny && isObj(r.get(earthAny)) ? earthAny : null;
  const eC: P[] = earthObj ? [earthObj] : [];
  const laObjP = r.find([...el, B], ["lightningArrester", "la", "lightningArrestor"]) ?? deep(["lightningArrester", "lightningArrestor"]);
  const laObj = laObjP && isObj(r.get(laObjP)) ? laObjP : null;
  const earthing: ReportSection = {
    key: "earthing", title: "Earthing & lightning protection", notes: [], rows: rows([
      r.row("Earthing surface", r.find(eC, ["surface"]) ?? pick(el, [], ["earthingSurface", "earthingSurfaceType"]), { enum: true }),
      r.row("Earthing type", r.find(eC, ["type"]) ?? pick(el, [], ["earthingType"]) ?? (earthAny && !earthObj ? earthAny : null), { enum: true }),
      r.row("Earth strip", r.find(eC, ["strip"]) ?? pick(el, [], ["stripMeasurement", "earthStrip", "earthingStrip"])),
      laObj
        ? r.row("Lightning arrester", r.key(laObj, ["required", "type", "value", "status"]), { enum: true })
        : r.row("Lightning arrester", laObjP, { enum: true }),
      r.row("Extend lightning arrester", (laObj && r.key(laObj, ["needToExtend", "extend", "extension"])) ?? deep(["needToExtend", "laExtend", "extendLa", "laExtension"]), { enum: true }),
    ]),
  };

  // ---- electrical connection
  const elC = [...el, ...cust, B];
  const electrical: ReportSection = {
    key: "electrical", title: "Electrical connection", notes: [], rows: rows([
      r.row("DISCOM", r.find(elC, ["discom", "electricitySupplier", "utility"])),
      r.row("Consumer no.", r.find(elC, ["consumerNumber", "consumerNo", "consumerId"])),
      r.row("Sanctioned load", r.find(elC, ["sanctionedLoadKw", "sanctionedLoad", "contractLoadKw"]), { unit: "kW" }),
      r.row("Phase", r.find(elC, ["connectionPhase", "phase", "supplyPhase"]), { enum: true }),
      r.row("Meter", r.find(elC, ["meterType", "meter"])),
      r.row("Monthly units", r.find(elC, ["averageMonthlyUnitsKwh", "monthlyUnits", "monthlyUnitsKwh", "averageMonthlyUnits"]), { unit: "kWh" }),
      r.row("Monthly bill", r.find(elC, ["monthlyBillRupees", "monthlyBill", "averageMonthlyBill"]), { unit: "₹" }),
      r.row("Inverter position", r.find(elC, ["inverterLocation", "inverterPosition", "inverterPlace"]) ?? deep(["inverterLocation", "inverterPosition"])),
      r.row("Main switch / DB", r.find(elC, ["mainSwitchLocation", "dbLocation", "mainSwitchArea"])),
      r.row("DB to roof", r.find(elC, ["dbToRoofDistanceM", "dbToRoofDistance", "dbToRoof"]), { limit: LIMITS.run }),
    ]),
  };

  // ---- cabling
  const cab = [...at("cable", "cabling", "cables"), ...el];
  const cabFind = (names: string[]) => r.find(cab, names) ?? deep(names);
  /** A length, and the same length sent again under another key (electrical.acCableRunM and "AC cable length (m)"): one row when equal. */
  const cabRows = (label: string, names: string[], also: (() => P | null) | null = null): ReportRow[] => {
    const first = cabFind(names) ?? also?.() ?? null;
    const x = r.row(label, first, { limit: LIMITS.run });
    if (!x || !first) return [];
    const out = [x];
    for (let p = cabFind(names); p; p = cabFind(names)) {
      if (num(r.get(p)) != null && num(r.get(p)) === num(r.get(first))) { r.use(p); continue; }
      const y = r.row(`${label} (also sent)`, p, { limit: LIMITS.run });
      if (!y) break;
      out.push(y);
    }
    return out;
  };
  const cabling: ReportSection = {
    key: "cabling", title: "Cabling", notes: [], rows: [
      ...cabRows("AC cable length", ["acCableRunM", "acCableLengthM", "acCableLength", "acLength", "acCable", "acCableRun"]),
      ...cabRows("DC cable length", ["dcCableRunM", "dcCableLengthM", "dcCableLength", "dcLength", "dcCable", "dcCableRun"]),
      ...cabRows("AC/DC earthing cable", ["acDcEarthingCable", "acDcEarthingCableM", "acDcEarthingLengthM", "acDcEarthingLength", "acDcEarthingCableLength", "acDcEarthingCableLengthM", "acdcEarthing"], () => (earthObj ? r.key(earthObj, ["acDcEarthingLength", "earthingCableLength", "cableLength", "length"]) : null)),
      ...cabRows("Lightning arrester earthing cable", ["laEarthingCable", "laEarthingCableM", "lightningArresterEarthingCable", "lightningArresterEarthingCableM", "laEarthingCableLength", "laEarthingLength", "laEarthingLengthM"], () => (laObj ? r.key(laObj, ["earthingCableLength", "cableLength"]) : null)),
      ...cabRows("Extra cable", ["extraCable", "extraCableM", "extraCableLength", "extraCableLengthM", "extraLengthSystem", "extraLength"], () => (laObj ? r.key(laObj, ["extraCableLength"]) : null)),
    ],
  };
  // only when a length came without a unit (no "M" / "(m)" in its key)
  if (cabling.rows.some((x) => r.noUnit.has(x.path))) cabling.notes.push("PVERP sent these lengths without a unit; PVERP's own report shows them the same way.");

  // ---- remarks
  const notes: ReportSection = {
    key: "notes", title: "Remarks", notes: [], rows: rows([
      r.row("Engineer's notes", r.find([...at("survey", "siteSurvey", "report"), B], ["notes", "remarks", "engineerNotes", "surveyorNotes", "surveyNotes"]) ?? deep(["engineerNotes", "surveyorNotes", "surveyNotes"])),
      r.row("Customer's remarks", deep(["customerRemarks", "additionalInfo"])),
    ]),
  };

  // ---- PVERP's quotation (after cabling, before the photos)
  let quotation: ReportQuotation | null = null;
  const qP = r.key(B, ["quotation", "quote"]);
  if (qP && isObj(r.get(qP))) {
    const qCapP = r.key(qP, ["capacityKw", "capacity"]);
    const qRows = rows([
      nullOk("Quotation no.", r.key(qP, ["number", "quotationNumber", "quoteNumber", "no", "reference"])),
      nullOk("Date", r.key(qP, ["createdAt", "date", "quotationDate", "quotedAt"]), { date: true }),
      (() => {
        // "5 years" from warrantyYears; a plain "warranty" is shown as sent (its unit is not known)
        const p = r.key(qP, ["warrantyYears", "warranty"]);
        const n = p && normKey(String(p[p.length - 1])) === "warrantyyears" ? num(r.get(p)) : null;
        return n != null && typeof r.get(p!) === "number" ? (r.use(p!), { label: "Warranty", value: `${n} year${n === 1 ? "" : "s"}`, path: pathText(p!) }) : nullOk("Warranty", p);
      })(),
      nullOk("System type", r.key(qP, ["systemType", "type"]), { enum: true }),
      nullOk("Capacity", qCapP, { unit: "kW" }),
    ]);
    const scopeP = r.key(qP, ["scopeOfWork", "scope"]);
    if (scopeP) {
      const v = r.get(scopeP);
      if (isObj(v)) {
        for (const k of Object.keys(v)) {
          const who = normKey(k) === "ours" || normKey(k) === "company" ? "ours" : k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
          const x = nullOk(`Scope of work: ${who}`, [...scopeP, k]);
          if (x) qRows.push(x);
        }
        if (Object.keys(v).every((k) => r.isUsed([...scopeP, k]))) r.use(scopeP);
      } else { const x = nullOk("Scope of work", scopeP); if (x) qRows.push(x); }
    }
    const items: QuoteItem[] = [];
    const itemsP = r.key(qP, ["items", "lines", "lineItems", "products"]);
    const list = itemsP ? r.get(itemsP) : null;
    const lines: { name: string; text: string; category: string; qty: number | null; uom: string | null }[] = [];
    if (itemsP && Array.isArray(list)) {
      if (!list.length) r.use(itemsP);
      list.forEach((it, i) => {
        if (!isObj(it)) return;
        const ip: P = [...itemsP, i];
        const get = (names: string[]) => { const k = r.key(ip, names); if (!k || !scalar(r.get(k))) return { k: null, v: null }; r.use(k); return { k, v: r.get(k) }; };
        const name = get(["name", "itemName", "productName", "item", "product"]), cat = get(["category", "itemCategory", "group"]);
        const spec = get(["specification", "spec", "specifications"]), desc = get(["description", "details"]);
        const qty = get(["quantity", "qty"]), uom = get(["uom", "unit", "units"]), wm = get(["warrantyMonths"]), wy = get(["warrantyYears", "warranty"]);
        if (Object.keys(it).every((k) => r.isUsed([...ip, k]))) r.use(ip);
        const q = num(qty.v), u = txt(uom.v);
        items.push({
          name: txt(name.v), category: txt(cat.v),
          quantity: q != null ? `${q}${u ? ` ${u}` : ""}` : txt(qty.v),
          warranty: num(wm.v) != null ? `${num(wm.v)} month${num(wm.v) === 1 ? "" : "s"}` : num(wy.v) != null && wy.k && normKey(String(wy.k[wy.k.length - 1])) === "warrantyyears" ? `${num(wy.v)} year${num(wy.v) === 1 ? "" : "s"}` : txt(wm.v) ?? txt(wy.v),
          specification: txt(spec.v), description: txt(desc.v), path: pathText(ip),
        });
        lines.push({ name: txt(name.v) ?? "", text: [txt(name.v), txt(spec.v), txt(desc.v)].filter(Boolean).join(" | "), category: txt(cat.v) ?? "", qty: q, uom: u });
      });
    }
    const sysCap = capP ? num(r.get(capP)) : null;
    const { hint, notes } = quotationHint(lines, sysCap, qCapP ? num(r.get(qCapP)) : null);
    quotation = { rows: qRows, items, hint, notes, path: pathText(qP) };
    if (Object.keys(r.get(qP) as O).every((k) => r.isUsed([...qP, k]))) r.use(qP);
  }

  // ---- media: files[] and media / photo / video lists anywhere
  const media = MEDIA_GROUPS.map((g) => ({ key: g.key, title: g.title, items: [] as ReportMedia[] }));
  const slotOf = new Map<string, string>();
  const addMedia = (list: MediaGroupKey | null, x: unknown, p: P) => {
    if (r.isUsed(p)) return;
    const m = mediaOf(x);
    if (!m) return;
    const kind = kindOf(m.url, m.hint);
    const g = media.find((y) => y.key === groupOf(list, m, kind))!;
    const one = MEDIA_GROUPS.find((y) => y.key === g.key)!.one;
    g.items.push({ url: m.url, kind: g.key === "voice" && kind === "image" ? "audio" : kind, label: m.label ?? (m.slot ? (SLOT_RE.test(m.slot) ? slotLabel(m.slot) : slotWords(m.slot)) : `${one} ${g.items.length + 1}`), path: pathText(p) });
    if (m.slot) slotOf.set(pathText(p), m.slot);
    // anything else on the file (taken at, notes, …) stays for "Other fields"
    if (!isObj(x) || Object.keys(x).every((k) => m.keys.includes(k))) r.use(p);
    else for (const k of m.keys) r.use([...p, k]);
  };
  const walkMedia = (p: P, depth: number) => {
    const v = r.get(p);
    if (depth > 5 || r.isUsed(p)) return;
    if (isObj(v)) { for (const k of Object.keys(v)) walkMedia([...p, k], depth + 1); return; }
    if (!Array.isArray(v)) return;
    const key = normKey(String(p[p.length - 1] ?? ""));
    const g = MEDIA_GROUPS.find((x) => x.names.some((n) => normKey(n) === key));
    if (g || FILE_LISTS.some((n) => normKey(n) === key)) v.forEach((x, i) => addMedia(g && !FILE_LISTS.some((n) => normKey(n) === key) ? g.key : null, x, [...p, i]));
  };
  walkMedia(B, 0);
  // a single link under a media-ish key (electricityBill: "https://…")
  for (const g of MEDIA_GROUPS) for (const p of r.deepAll(g.names, B)) if (isLink(r.get(p))) addMedia(g.key, r.get(p), p);

  // photos and videos in the order of PVERP's report (slots it does not name keep the order sent, after those it does)
  for (const g of media) {
    const rank = (x: ReportMedia) => slotRank(slotOf.get(x.path) ?? null);
    g.items = g.items.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map((y) => y.x);
  }

  const sections = [customer, system, roof, measurements, earthing, electrical, cabling, notes].filter((s) => s.rows.length || s.notes.length);
  const consumed = [...r.used];
  const other = leftover(r, raw, []);
  return { head, survey, people, location, sections, quotation, media: media.filter((g) => g.items.length), flags: r.flags, consumed, other };
}
