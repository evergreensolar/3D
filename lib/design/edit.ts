// Editing helpers for the Design Studio's speed tools: copy / paste, repeat (R), mirror (M).
import type { Block, Design, Obstacle, Pt, TemplateMeta } from "./types";
import { uid } from "./types";
import { blockCorners, obstacleCorners } from "./layout";

export type Item = { kind: "block"; b: Block } | { kind: "obstacle"; o: Obstacle };
export type Dir = "E" | "W" | "N" | "S";
const STEP: Record<Dir, Pt> = { E: [1, 0], W: [-1, 0], N: [0, -1], S: [0, 1] };

export function getItem(d: Design, sel: { kind: "block" | "obstacle"; id: string } | null): Item | null {
  if (!sel) return null;
  if (sel.kind === "block") { const b = d.blocks.find((x) => x.id === sel.id); return b ? { kind: "block", b } : null; }
  const o = d.obstacles.find((x) => x.id === sel.id);
  return o ? { kind: "obstacle", o } : null;
}

function corners(it: Item, metas: Record<string, TemplateMeta>): Pt[] {
  return it.kind === "block" ? blockCorners(it.b, metas) : obstacleCorners(it.o);
}

/** Size of the item along a direction (m). */
export function extent(it: Item, dir: Dir, metas: Record<string, TemplateMeta>) {
  const c = corners(it, metas);
  const k = dir === "E" || dir === "W" ? 0 : 1;
  return Math.max(...c.map((p) => p[k])) - Math.min(...c.map((p) => p[k]));
}

/** Default centre-to-centre spacing for repeating along a direction. */
export function defaultSpacing(it: Item, dir: Dir, metas: Record<string, TemplateMeta>) {
  const size = extent(it, dir, metas);
  if (it.kind === "obstacle") return +(size + 1).toFixed(2);
  const ns = dir === "N" || dir === "S";
  const gap = it.b.kind === "param" ? (ns ? Math.max(0.3, it.b.rowGap) : 0.05) : ns ? 0.5 : 0.05;
  return +(size + gap).toFixed(2);
}

const moved = (it: Item, dx: number, dz: number): Item =>
  it.kind === "block"
    ? { kind: "block", b: { ...structuredClone(it.b), id: uid(), x: +(it.b.x + dx).toFixed(3), z: +(it.b.z + dz).toFixed(3) } }
    : { kind: "obstacle", o: { ...structuredClone(it.o), id: uid(), x: +(it.o.x + dx).toFixed(3), z: +(it.o.z + dz).toFixed(3) } };

export function addItems(d: Design, items: Item[]) {
  for (const it of items) { if (it.kind === "block") d.blocks.push(it.b); else d.obstacles.push(it.o); }
  return d;
}

/** A copy shifted by (dx, dz). */
export const copyOf = (it: Item, dx = 1, dz = 1) => moved(it, dx, dz);

/** `n` more copies at `spacing` metres along `dir`. */
export function repeated(it: Item, n: number, dir: Dir, spacing: number): Item[] {
  const [sx, sz] = STEP[dir];
  return Array.from({ length: n }, (_, i) => moved(it, sx * spacing * (i + 1), sz * spacing * (i + 1)));
}

/**
 * Mirror image placed next to the item on side `dir` (e.g. the other slope of a shed or the opposite
 * half of a roof): the copy faces the mirrored direction.
 */
export function mirrored(it: Item, dir: Dir, metas: Record<string, TemplateMeta>, gap = 0.05): Item {
  const [sx, sz] = STEP[dir];
  const s = extent(it, dir, metas) + gap;
  const c = moved(it, sx * s, sz * s);
  const ew = dir === "E" || dir === "W";
  if (c.kind === "block") {
    if (c.b.kind === "param") c.b.facing = ew ? (360 - c.b.facing) % 360 : (540 - c.b.facing) % 360;
    else c.b.rot = (360 - c.b.rot) % 360;
  } else c.o.rot = -c.o.rot;
  return c;
}
