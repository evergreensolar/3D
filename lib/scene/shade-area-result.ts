// Shade-free area of a design (worked out by shade-area.ts): the stored shape, its check, the type of each roof
// surface (RCC roof, tin shed …) and the numbers as shown. No three.js here, so the server and every page can use it.

/** Bump when the method changes: a result stored by an older one is worked out again in the viewer (never written back). */
export const SHADE_AREA_REV = 1;

/** "At least this share (%) of the year's direct sun". Cumulative: what counts for 95 also counts for 90. */
export const SHADE_CLASSES = [100, 95, 90, 85, 80, 75] as const;

/** 100 % = the loss rounds to 0 %: less than half a percent of the year's direct sun is lost. */
export const FULL_SUN_LOSS = 0.005;

/** Whether a spot that loses this share (0..1) of the year's direct sun is in a class. */
export const inShadeClass = (loss: number, pct: number) => (pct === 100 ? loss < FULL_SUN_LOSS : loss <= (100 - pct) / 100 + 1e-9);

export interface ShadeClassArea { pct: number; m2: number }

/** What a surface is: "roof" when it cannot be told for sure. Asbestos and tiles only by a name in the model or the survey. */
export const ROOF_KINDS = ["rcc", "tin", "asbestos", "tiled", "roof", "ground"] as const;
export type RoofKind = (typeof ROOF_KINDS)[number];
export const ROOF_LABEL: Record<RoofKind, string> = { rcc: "RCC roof", tin: "Tin shed", asbestos: "Asbestos roof", tiled: "Tiled roof", roof: "Roof", ground: "Ground" };

/** One surface the area was measured on. */
export interface ShadeSurface {
  type: RoofKind;
  /** What told the type: the Design Studio drawing, names in the model, the shape; null when nothing did. */
  by: "design" | "name" | "shape" | null;
  /** Panels standing on it (0 = the other slope of the same shed, the terrace beside it …). */
  panels: number;
  /** A point on it, m in the model: how a correction by the team finds it again. */
  at: [number, number, number];
  slopeDeg: number;
  /** The sheet's corrugation is modelled. */
  waves: boolean;
  /** The panels lie on it, not on a raised structure; null without panels. */
  flush: boolean | null;
  /** Free area measured, m² (without tanks, stair room, parapet …), whatever its shade. */
  totalM2: number;
  classes: ShadeClassArea[];
  /** Height above it the shade was measured at (where the panels stand), m. */
  atM: number;
}

/** The height one surface is looked at from; the one with the most panels comes first. */
export type SurfaceHeight = Pick<ShadeSurface, "at" | "atM" | "panels">;

export interface ShadeArea {
  rev: number;
  kind: "area";
  /** The roof(s) of the site, those with the most panels first; for panels on the ground the open area close around them. */
  surfaces: ShadeSurface[];
  /** The panels' own surface, everything casting shade (also the other panel rows). */
  panels: { totalM2: number; classes: ShadeClassArea[] } | null;
}

/** No surface could be found that the panels surely stand on: nothing is shown rather than a wrong figure. */
export interface NoShadeArea { rev: number; kind: "none" }

export type ShadeAreaResult = ShadeArea | NoShadeArea;

// ---------------------------------------------------------------- checking a stored result

const num = (x: unknown, max: number): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max;
const coord = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e5;
const MAX_SURFACES = 80;

function readClasses(x: unknown, total: number): ShadeClassArea[] | null {
  if (!Array.isArray(x) || x.length !== SHADE_CLASSES.length) return null;
  const out: ShadeClassArea[] = [];
  for (let i = 0; i < SHADE_CLASSES.length; i++) {
    const c = x[i] as { pct?: unknown; m2?: unknown } | null, pct = SHADE_CLASSES[i];
    if (!c || c.pct !== pct || !num(c.m2, total + 0.051)) return null;
    if (i && c.m2 < out[i - 1].m2) return null; // each class includes the ones before it
    out.push({ pct, m2: c.m2 });
  }
  return out;
}

function readSurface(x: unknown): ShadeSurface | null {
  if (!x || typeof x !== "object") return null;
  const s = x as Record<string, unknown>;
  if (!ROOF_KINDS.includes(s.type as RoofKind) || !(s.by === null || s.by === "design" || s.by === "name" || s.by === "shape")) return null;
  if (!Number.isInteger(s.panels) || !num(s.panels, 1e6) || !num(s.slopeDeg, 90) || !num(s.totalM2, 1e7) || !num(s.atM, 200)) return null;
  if (typeof s.waves !== "boolean" || !(s.flush === null || typeof s.flush === "boolean")) return null;
  if (!Array.isArray(s.at) || s.at.length !== 3 || !s.at.every(coord)) return null;
  const classes = readClasses(s.classes, s.totalM2);
  if (!classes) return null;
  return { type: s.type as RoofKind, by: s.by, panels: s.panels, at: [s.at[0], s.at[1], s.at[2]], slopeDeg: s.slopeDeg, waves: s.waves, flush: s.flush, totalM2: s.totalM2, classes, atM: s.atM };
}

/** Reads a result that came from a browser or the database: only the known fields, null when it is not in order. */
export function readShadeArea(x: unknown): ShadeAreaResult | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (!Number.isInteger(o.rev) || !num(o.rev, 1000)) return null;
  if (o.kind === "none") return { rev: o.rev, kind: "none" };
  if (o.kind !== "area" || !Array.isArray(o.surfaces) || !o.surfaces.length || o.surfaces.length > MAX_SURFACES) return null;
  const surfaces: ShadeSurface[] = [];
  for (const s of o.surfaces) { const r = readSurface(s); if (!r) return null; surfaces.push(r); }
  let panels: ShadeArea["panels"] = null;
  if (o.panels != null) {
    const p = o.panels as Record<string, unknown>;
    if (typeof p !== "object" || !num(p.totalM2, 1e7)) return null;
    const c = readClasses(p.classes, p.totalM2);
    if (!c) return null;
    panels = { totalM2: p.totalM2, classes: c };
  }
  return { rev: o.rev, kind: "area", surfaces, panels };
}

/** A shading summary as it may be stored: a shade-free area that is not in order is left out, the rest is untouched. */
export function withCheckedShadeArea<T>(summary: T): T {
  if (!summary || typeof summary !== "object" || !("shadeArea" in summary)) return summary;
  const { shadeArea, ...rest } = summary as Record<string, unknown>;
  const ok = readShadeArea(shadeArea);
  return (ok ? { ...rest, shadeArea: ok } : rest) as T;
}

/** The result kept with the design, when it was made with today's method. */
export function storedShadeArea(summary: { shadeArea?: unknown } | null | undefined): ShadeAreaResult | null {
  const r = readShadeArea(summary?.shadeArea);
  return r && r.rev === SHADE_AREA_REV ? r : null;
}

// ---------------------------------------------------------------- what kind of roof a surface is

type Shape = Pick<ShadeSurface, "slopeDeg" | "waves" | "flush">;

/**
 * What the shape alone says. Tin shed: a slope of 4° or more, modelled corrugation, or panels lying on a slight slope.
 * RCC: level (the slight fall to a drain included) and not panels lying flat on it. Null when that is not clear.
 */
export function shapeSays(s: Shape): "rcc" | "tin" | null {
  if (s.waves || s.slopeDeg >= 4) return "tin";
  if (s.slopeDeg <= 2.5) return s.flush ? null : "rcc";
  return s.flush ? "tin" : null;
}

/**
 * The type of a surface from what the drawing, the names and the shape say; "roof" when they disagree or say nothing.
 * `doubt`: names that may belong to another part of the model (roof-names.ts namesMerged): they can speak against the
 * shape, but not name a roof on their own.
 */
export function surfaceType(s: Shape, said: { design?: "rcc" | "tin" | null; name?: RoofKind | "mixed" | null; doubt?: (RoofKind | "mixed")[] }): Pick<ShadeSurface, "type" | "by"> {
  if (said.design) return { type: said.design, by: "design" };
  const shape = shapeSays(s), name = said.name;
  if (name === "mixed") return { type: "roof", by: null };
  if (name) {
    // a sheet or tiles can lie at any slope, but not on something level with structures standing on it, and RCC is no slope
    const fits = !shape || (name === "rcc") === (shape === "rcc");
    return fits ? { type: name, by: "name" } : { type: "roof", by: null };
  }
  return shape && (said.doubt ?? []).every((k) => k === shape) ? { type: shape, by: "shape" } : { type: "roof", by: null };
}

/** A type set by the team for the surface at a point (lib/shade-area-types.ts). */
export interface RoofFix { at: [number, number, number]; type: "rcc" | "tin" }

/** The surface a correction belongs to: the nearest one, if it is near at all. */
function fixesOf(surfaces: ShadeSurface[], fixes: readonly RoofFix[]): Map<number, RoofFix["type"]> {
  const out = new Map<number, RoofFix["type"]>();
  for (const f of fixes) {
    let best = -1, far = 3;
    surfaces.forEach((s, i) => {
      if (s.type === "ground" || Math.abs(s.at[1] - f.at[1]) > 1) return;
      const d = Math.hypot(s.at[0] - f.at[0], s.at[2] - f.at[2]);
      if (d < far) { far = d; best = i; }
    });
    if (best >= 0) out.set(best, f.type);
  }
  return out;
}

/** The survey's roof type in words of ours; null when it does not name one (Other, or not known). */
export function surveyKind(roofType: string | null | undefined): Exclude<RoofKind, "roof" | "ground"> | null {
  const t = (roofType ?? "").toUpperCase();
  const said = ([["tin", /TIN|SHEET|METAL/], ["asbestos", /ASBESTOS/], ["tiled", /TILE/], ["rcc", /RCC|CONCRETE/]] as const).filter(([, re]) => re.test(t));
  return said.length === 1 ? said[0][0] : null;
}

/**
 * The type of every surface as shown: a correction by the team first, then what the design says, then the survey's
 * word: only for a site with one type of roof, and only when the shape does not say otherwise.
 */
export function shownTypes(surfaces: ShadeSurface[], o: { fixes?: readonly RoofFix[]; survey?: string | null } = {}): { type: RoofKind; fixed: boolean }[] {
  const auto: RoofKind[] = surfaces.map((s) => s.type);
  const word = surveyKind(o.survey);
  if (word && auto.every((t) => t === auto[0]) && auto[0] !== "ground") {
    surfaces.forEach((s, i) => {
      const shape = shapeSays(s);
      if (s.type === "roof") {
        if (!shape || (word === "rcc") === (shape === "rcc")) auto[i] = word;
      } else if (s.type === "tin" && (word === "asbestos" || word === "tiled") && s.by !== "name") auto[i] = word; // sloped, but not of tin
      else if (s.by === "shape" && word !== s.type) auto[i] = "roof"; // the survey and the shape disagree
    });
  }
  const fixed = fixesOf(surfaces, o.fixes ?? []);
  return surfaces.map((_, i) => ({ type: fixed.get(i) ?? auto[i], fixed: fixed.has(i) }));
}

export interface RoofArea { type: RoofKind; label: string; totalM2: number; classes: ShadeClassArea[] }

/** The figures as shown: all surfaces of one type together, the bigger type first; and all of them. */
export function areaByType(r: ShadeArea, types: { type: RoofKind }[]): { roofs: RoofArea[]; all: RoofArea } {
  const roofs: RoofArea[] = [];
  r.surfaces.forEach((s, i) => {
    const type = types[i].type;
    let g = roofs.find((x) => x.type === type);
    if (!g) roofs.push((g = { type, label: ROOF_LABEL[type], totalM2: 0, classes: SHADE_CLASSES.map((pct) => ({ pct, m2: 0 })) }));
    g.totalM2 += s.totalM2;
    s.classes.forEach((c, k) => { g!.classes[k].m2 += c.m2; });
  });
  roofs.sort((a, b) => b.totalM2 - a.totalM2);
  for (const g of roofs) if (g.type === "roof" && roofs.length > 1) g.label = "Other roof"; // beside a named kind
  // rounded first, then added: the total is the sum of the figures shown above it
  for (const g of roofs) { g.totalM2 = roundM2(g.totalM2); g.classes.forEach((c) => { c.m2 = roundM2(c.m2); }); }
  const sum = (f: (g: RoofArea) => number) => roundM2(roofs.reduce((t, g) => t + f(g), 0));
  const type: RoofKind = roofs.length === 1 ? roofs[0].type : "roof";
  return { roofs, all: { type, label: ROOF_LABEL[type], totalM2: sum((g) => g.totalM2), classes: SHADE_CLASSES.map((pct, k) => ({ pct, m2: sum((g) => g.classes[k].m2) })) } };
}

// ---------------------------------------------------------------- the figures as text

/** Whole m² (one decimal under 10): the measurement is good to a percent or two, not to the decimal. */
export const roundM2 = (m2: number) => (m2 < 9.95 ? Math.round(m2 * 10) / 10 : Math.round(m2));
/** The same area in ft², from the m² shown and no finer than it. */
export function ft2Of(m2: number): number {
  const ft = roundM2(m2) * 10.7639;
  return ft < 100 ? Math.round(ft) : ft < 10_000 ? Math.round(ft / 5) * 5 : Math.round(ft / 50) * 50;
}
export const m2Text = (m2: number) => roundM2(m2).toLocaleString("en-IN");
export const ft2Text = (m2: number) => ft2Of(m2).toLocaleString("en-IN");
