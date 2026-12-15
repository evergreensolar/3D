// Paint bucket, Scale and Follow Me (SketchUp's tools) on a design. The plan and the 3D view both pick a target
// and call these, so the two views do exactly the same thing. Pure functions: they change the design passed in.
import type { Design, Pt } from "./types";
import { newId, offsetPolygon, rp, signedArea } from "./sketch";
import { solidBottom } from "./layout";

/** What a click with Paint / Scale / Follow Me landed on. */
export type EditTarget =
  | { kind: "obstacle" | "solid" | "struct" | "object"; id: string }
  | { kind: "roof" | "wall" | "parapet" }
  | { kind: "face"; outline: Pt[]; holes: Pt[][]; onRoof: boolean; base?: number };

export const targetName = (d: Design, t: EditTarget): string => {
  if (t.kind === "obstacle") return d.obstacles.find((o) => o.id === t.id)?.name ?? d.objects?.find((o) => o.id === t.id)?.name ?? "the object";
  if (t.kind === "solid") return d.sketch?.solids.find((s) => s.id === t.id)?.name ?? "the block";
  if (t.kind === "object") return d.objects?.find((o) => o.id === t.id)?.name ?? "the object";
  if (t.kind === "struct") return "the structure";
  if (t.kind === "face") return "the drawn face";
  return t.kind === "roof" ? "the roof" : t.kind === "wall" ? "the building walls" : "the parapet";
};

const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s);

/** A library object picked where the plan only knows "an object": treated as the library object it is. */
const asObject = (d: Design, t: EditTarget): EditTarget =>
  t.kind === "obstacle" && !d.obstacles.some((o) => o.id === t.id) && d.objects?.some((o) => o.id === t.id) ? { kind: "object", id: t.id } : t;

/** Paints the target. Returns why it could not be painted, or null. */
export function paintTarget(d: Design, t0: EditTarget, hex: string): string | null {
  const t = asObject(d, t0);
  if (!isHex(hex)) return "Pick a colour first.";
  if (t.kind === "struct") return "Structures and panels keep their real colours (GI steel, blue glass).";
  if (t.kind === "obstacle") { const o = d.obstacles.find((x) => x.id === t.id); if (!o) return "Not found."; o.color = hex; return null; }
  if (t.kind === "object") { const o = d.objects?.find((x) => x.id === t.id); if (!o) return "Not found."; o.color = hex; return null; }
  if (t.kind === "solid" || t.kind === "face") {
    const s = solidFor(d, t);
    if (!s) return "Pull the face up into a block first (Push/Pull), then paint it.";
    s.color = hex; return null;
  }
  d.building.colors = { ...(d.building.colors ?? {}), [t.kind]: hex };
  return null;
}

/** The drawn block a target is (or the block pulled from a face). */
const solidFor = (d: Design, t: EditTarget) =>
  t.kind === "solid" ? d.sketch?.solids.find((x) => x.id === t.id) : t.kind === "face" ? d.sketch?.solids.find((x) => sameLoop(x.outline, t.outline) && x.holes.length === t.holes.length) : undefined;
const sameLoop = (a: Pt[], b: Pt[]) => a.length === b.length && a.every((p) => b.some((q) => Math.abs(p[0] - q[0]) < 1e-3 && Math.abs(p[1] - q[1]) < 1e-3));
const centroid = (pts: Pt[]): Pt => {
  const a = signedArea(pts);
  if (Math.abs(a) < 1e-9) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let cx = 0, cz = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length], f = x1 * z2 - x2 * z1;
    cx += (x1 + x2) * f; cz += (z1 + z2) * f;
  }
  return [cx / (6 * a), cz / (6 * a)];
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Scales the target about its centre: `f` in plan (east–west and north–south), `fh` in height.
 * Works on a design copy made when the scale started (so moving the mouse back and forth never drifts).
 * Returns why it can't be scaled, or null.
 */
export function scaleTarget(d: Design, t0: EditTarget, f: number, fh = f): string | null {
  const t = asObject(d, t0);
  if (!(f > 0.01 && f < 100 && fh > 0.01 && fh < 100)) return "Scale between 0.01 and 100.";
  if (t.kind === "struct") return "A structure's panels have a real size — change its rows / columns (or the library model) instead.";
  if (t.kind === "obstacle") {
    const o = d.obstacles.find((x) => x.id === t.id);
    if (!o) return "Not found.";
    o.w = Math.max(0.05, r2(o.w * f)); o.d = Math.max(0.05, r2(o.d * f)); o.h = Math.max(0.05, r2(o.h * fh));
    return null;
  }
  if (t.kind === "object") {
    const o = d.objects?.find((x) => x.id === t.id);
    if (!o) return "Not found.";
    o.scale = [r3(o.scale[0] * f), r3(o.scale[1] * fh), r3(o.scale[2] * f)];
    return null;
  }
  const s = solidFor(d, t);
  if (s) {
    const c = centroid(s.outline);
    const sc = (p: Pt): Pt => rp([c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]);
    const was = [...s.outline, ...s.holes.flat()];
    s.outline = s.outline.map(sc); s.holes = s.holes.map((h) => h.map(sc)); s.h = r3(s.h * fh);
    // the lines it was drawn from go with it, so the face and the block stay one
    if (d.sketch) d.sketch.lines = d.sketch.lines.map((l) => (onPts(l.a, was) && onPts(l.b, was) ? { ...l, a: sc(l.a), b: sc(l.b) } : l));
    return null;
  }
  if (t.kind === "face") return "Pull the face up into a block first (Push/Pull), then scale it.";
  // the roof / the building: its outline grows or shrinks about its centre; the height goes with it
  if (d.building.joined) return "The building is joined — unjoin it first (🔗 Joined at the top).";
  if (d.building.ghost) return "The building is the uploaded model's — it is scaled when the model is.";
  const ol = d.building.outline;
  if (ol.length < 3) return "Draw the roof first.";
  const c = centroid(ol);
  d.building.outline = ol.map((p) => rp([c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]));
  if (Math.abs(fh - 1) > 1e-6) d.building.floorHeight = Math.max(1.5, r3(d.building.floorHeight * fh));
  return null;
}
const onPts = (p: Pt, pts: Pt[]) => pts.some((q) => Math.abs(p[0] - q[0]) < 1e-3 && Math.abs(p[1] - q[1]) < 1e-3);

/**
 * Follow Me: a wall of `width` × `height` runs along the whole edge of the roof, a block or a drawn face, on its
 * inside (a parapet, a boundary wall, a kerb round a tank). Returns why not, or null.
 */
export function followMe(d: Design, t: EditTarget, width: number, height: number): string | null {
  if (!(width >= 0.01 && width <= 5)) return "Width between 10 mm and 5 m.";
  if (!(Math.abs(height) >= 0.01 && Math.abs(height) <= 30)) return "Height between 10 mm and 30 m.";
  let path: Pt[] | null = null, onRoof = true, base: number | undefined, name = "Wall";
  if (t.kind === "roof" || t.kind === "wall" || t.kind === "parapet") {
    if (d.building.joined) return "The building is joined — unjoin it first (🔗 Joined at the top).";
    path = d.building.outline; name = "Parapet wall";
    if (path.length < 3) return "Draw the roof first.";
  } else if (t.kind === "solid" || t.kind === "face") {
    const s = solidFor(d, t);
    if (s) { path = s.outline; onRoof = s.onRoof; base = r3(solidBottom(d, s) + s.h); name = `Wall on ${s.name || "block"}`; }
    else if (t.kind === "face") { path = t.outline; onRoof = t.onRoof; base = t.base; name = "Wall"; }
  } else return "Follow Me works along the roof, a block or a drawn face.";
  if (!path || path.length < 3) return "Nothing to follow.";
  const inner = offsetPolygon(path, width);
  if (!inner) return "The wall is wider than the shape.";
  d.sketch = d.sketch ?? { lines: [], solids: [] };
  d.sketch.solids.push({ id: newId(), name, outline: path.map(rp), holes: [inner], h: r3(height), onRoof, ...(base != null ? { base } : {}) });
  return null;
}

/** "1.5" → [1.5, 1.5]; "2,1" → plan 2, height 1; "150%" → 1.5. */
export function parseScale(s: string): [number, number] | null {
  const parts = s.split(/[,;x×]/).map((q) => q.trim()).filter(Boolean).slice(0, 2).map((q) => (q.endsWith("%") ? Number(q.slice(0, -1)) / 100 : Number(q)));
  if (!parts.length || parts.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  return [parts[0], parts[1] ?? parts[0]];
}


/** A short key for a target (the same thing picked in the plan and the 3D gives the same key). */
export function editKey(t: EditTarget): string {
  if (t.kind === "face") return `face:${t.outline.map((p) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`).sort().join(";")}:${t.holes.length}`;
  if (t.kind === "roof" || t.kind === "wall" || t.kind === "parapet") return "building";
  return `${t.kind === "object" ? "obstacle" : t.kind}:${(t as { id: string }).id}`;
}

/** Deletes the targets (Delete key / Eraser with a selection). The roof is never deleted this way. */
export function deleteTargets(d: Design, ts: EditTarget[]): number {
  let n = 0;
  for (const t0 of ts) {
    const t = asObject(d, t0);
    if (t.kind === "obstacle") { const b = d.obstacles.length; d.obstacles = d.obstacles.filter((o) => o.id !== t.id); n += b - d.obstacles.length; }
    else if (t.kind === "object") { const b = d.objects?.length ?? 0; d.objects = (d.objects ?? []).filter((o) => o.id !== t.id); n += b - d.objects.length; }
    else if (t.kind === "struct") { const b = d.blocks.length; d.blocks = d.blocks.filter((o) => o.id !== t.id); n += b - d.blocks.length; }
    else if ((t.kind === "solid" || t.kind === "face") && d.sketch) {
      const s = solidFor(d, t);
      if (s) { d.sketch.solids = d.sketch.solids.filter((x) => x.id !== s.id); n++; }
    }
  }
  return n;
}
