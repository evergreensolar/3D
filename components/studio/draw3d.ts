"use client";
// Drawing in the 3D view (no need to open the plan): Line, Rectangle, Circle, Tape-measure dimension, Eraser
// and Offset work on the roof, a block top or the ground under the mouse. Clicks give plan points (x, z);
// the lines go into the same sketch the plan draws, so both views stay the same drawing.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Design, Pt } from "@/lib/design/types";
import { addPolyline, arcPoints, polygonLoop, rotRectLoop, sideOf } from "@/lib/design/sketch";
import { addLine, addLoop, circleLoop, depthInside, dimId, emptySketch, endpoints, eraseLine, faceAt, faces as sketchFaces, lineAt, lineTo, newId, offsetPolygon, onSegment, rectLoop, rp, type Face } from "@/lib/design/sketch";
import { pointInPolygon } from "@/lib/design/layout";
import { fmtLen, parseLen } from "@/lib/design/units";
import type { Tool } from "./PlanView";

// (Measure has its own tool in the 3D: true distances with height, see MeasureTool in Scene3D.)
// (Protractor in the 3D measures the true angle between three points: see MeasureTool.)
export const DRAW3D_TOOLS = ["line", "rect", "circle", "dim", "erase", "offset", "outline", "polygon", "arc", "rrect", "text"] as const;
export type Draw3dTool = (typeof DRAW3D_TOOLS)[number];
export const isDraw3d = (t: Tool): t is Draw3dTool => (DRAW3D_TOOLS as readonly string[]).includes(t);

const SNAP = 0.25; // m: an end, a corner or a mid-point this close is taken

/** What the 3D says about the point under the mouse: its height, the surface's facing, and where the mouse meets
 *  the upright plane being drawn on (null when the mouse is not on it: then the drawing stays level). */
export interface Hit3 { y: number; normal: [number, number, number] | null; wall: [number, number, number] | null }
/** An upright plane to draw on: through `point`, facing `normal` (level). `free`: the whole plane counts (a
 *  rectangle started on a wall); otherwise only above `point` and in front of the level ground (a rotated
 *  rectangle whose first side lies on the ground and is pulled up). */
export interface WallPlane { point: [number, number, number]; normal: [number, number, number]; free?: boolean }

/** Thickness of an upright panel drawn on a wall (a half-brick wall). */
export const PANEL_T = 0.115;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * An upright panel (a piece of wall) from its bottom edge a → b on the plan, between heights y1 and y2:
 * `side` = which way its thickness goes (+1 left of a → b, −1 right, 0 centred on the line).
 */
export function uprightPanel(a: Pt, b: Pt, y1: number, y2: number, side: -1 | 0 | 1, thick = PANEL_T): { outline: Pt[]; base: number; h: number } | null {
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
  const h = Math.abs(y2 - y1);
  if (len < 0.01 || h < 0.01) return null;
  const nx = -dz / len, nz = dx / len; // left of a → b
  const s0 = side === 0 ? -thick / 2 : side < 0 ? -thick : 0;
  const s1 = s0 + thick;
  const at = (p: Pt, o: number): Pt => rp([p[0] + nx * o, p[1] + nz * o]);
  return { outline: [at(a, s0), at(b, s0), at(b, s1), at(a, s1)], base: r3(Math.min(y1, y2)), h: r3(h) };
}

export function useDraw3d({ d, tool, on, update, setTool }: { d: Design; tool: Tool; on: boolean; update: (fn: (x: Design) => Design) => void; setTool: (t: Tool) => void }) {
  const [chain, setChain] = useState<Pt | null>(null); // line start / rectangle corner / circle centre / dimension start
  const [face, setFace] = useState<(Face & { fromOutline?: boolean }) | null>(null); // offset: the face picked
  const [hover, setHover] = useState<Pt | null>(null);
  const [typed, setTyped] = useState("");
  const [pt2, setPt2] = useState<Pt | null>(null); // arc: other end · rotated rectangle: end of the first side
  const [polySides, setPolySides] = useState(6);
  const [hit3, setHit3] = useState<Hit3 | null>(null); // the 3D under the mouse (height, facing, the wall point)
  const [y0, setY0] = useState(0); // height of the first click
  const [face3, setFace3] = useState<WallPlane | null>(null); // a rectangle started on an upright face: drawn on it
  const sk = d.sketch ?? emptySketch();
  const fs = useMemo(() => sketchFaces(sk.lines), [sk.lines]);
  const active = on && isDraw3d(tool) && tool !== "dim"; // the Dimension tool picks true 3D points itself (Scene3D)
  useEffect(() => { setChain(null); setFace(null); setTyped(""); setPt2(null); setFace3(null); }, [tool, on]);
  const setSketch = (fn: (s: NonNullable<Design["sketch"]>) => void) => update((q) => { q.sketch = q.sketch ?? emptySketch(); fn(q.sketch); return q; });

  /** SketchUp-like inference: ends and corners, mid-points, then the red / green axis from the start point. */
  const snapPt = (raw: Pt, from: Pt | null): { p: Pt; label: string | null } => {
    const ends = [...endpoints(sk.lines), ...d.building.outline, ...sk.solids.flatMap((x) => x.outline)];
    const mids = sk.lines.map((l) => [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2] as Pt);
    let best: { p: Pt; dist: number; label: string } | null = null;
    for (const [list, label] of [[ends, "Endpoint"], [mids, "Midpoint"]] as const)
      for (const p of list) { const dist = Math.hypot(p[0] - raw[0], p[1] - raw[1]); if (dist < SNAP && (!best || dist < best.dist)) best = { p, dist, label }; }
    if (best) return { p: rp(best.p), label: best.label };
    if (from) {
      const dx = raw[0] - from[0], dz = raw[1] - from[1], len = Math.hypot(dx, dz);
      if (len > 0.2) {
        if (Math.abs(dz) / len < 0.06) return { p: rp([raw[0], from[1]]), label: "On red axis (east–west)" };
        if (Math.abs(dx) / len < 0.06) return { p: rp([from[0], raw[1]]), label: "On green axis (north–south)" };
      }
    }
    const edges = [...sk.lines.map((l) => [l.a, l.b] as [Pt, Pt])];
    for (const [a, b] of edges) { const o = onSegment(raw, a, b); if (o.dist < SNAP / 2) return { p: rp(o.q), label: "On edge" }; }
    return { p: rp(raw), label: null };
  };
  const typedLen = () => (typed ? parseLen(typed, d.units) : null);
  const roofFace: Face | null = d.building.outline.length >= 3 ? { key: "roof", outline: d.building.outline, holes: [], area: 0 } : null;
  const faceUnder = (p: Pt) => faceAt(fs, p) ?? (roofFace && pointInPolygon(p, roofFace.outline) ? { ...roofFace, fromOutline: true } : null);

  const from = tool === "outline" ? d.building.outline[d.building.outline.length - 1] ?? null : (tool === "arc" || tool === "rrect") && pt2 ? pt2 : chain;
  const cur = hover ? snapPt(hover, from) : null;
  /** Where the next click lands: a typed length wins over the mouse. */
  const target = (): Pt | null => {
    if (!cur) return null;
    const len = typedLen();
    if (!from || !len) return cur.p;
    if (tool === "line" || tool === "dim" || tool === "outline" || ((tool === "arc" || tool === "rrect") && !pt2)) return lineTo(from, cur.p, len);
    return cur.p;
  };
  const rectAB = (): [Pt, Pt] | null => {
    if (!chain || !cur) return null;
    const m = typed.match(/^\s*([^,;x*]+)\s*[,;x*]\s*([^,;x*]+)\s*$/i);
    if (m) {
      const w = parseLen(m[1], d.units), h = parseLen(m[2], d.units);
      if (w && h) return [chain, [chain[0] + Math.sign(cur.p[0] - chain[0] || 1) * w, chain[1] + Math.sign(cur.p[1] - chain[1] || 1) * h]];
    }
    return [chain, cur.p];
  };
  const radius = () => (chain ? (/s$/i.test(typed.trim()) ? null : typedLen()) ?? (cur ? Math.hypot(cur.p[0] - chain[0], cur.p[1] - chain[1]) : null) : null);
  /** Arc bulge / rotated-rectangle width: typed (on the mouse's side) or to the mouse. */
  const third = (): number | null => {
    if (!chain || !pt2 || !cur) return null;
    const side = sideOf(chain, pt2, cur.p);
    const len = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
    return len ? (side < 0 ? -len : len) : side;
  };
  // ---------- upright drawing (a panel on / in a wall)
  /** The upright plane the drawing can go up on now: the rotated rectangle's first side, or the wall a rectangle started on. */
  const wallPlane: WallPlane | null = !active ? null
    : tool === "rrect" && chain && pt2 ? (() => { const dx = pt2[0] - chain[0], dz = pt2[1] - chain[1], l = Math.hypot(dx, dz) || 1; return { point: [chain[0], y0, chain[1]] as [number, number, number], normal: [-dz / l, 0, dx / l] as [number, number, number] }; })()
    : tool === "rect" && chain && face3 ? face3 : null;
  /** The upright panel being drawn: its bottom edge on the plan and its two heights, or null while it lies level. */
  const upright = (): { a: Pt; b: Pt; y1: number; y2: number; side: -1 | 0 | 1 } | null => {
    if (!wallPlane || !chain) return null;
    const w = hit3?.wall;
    if (tool === "rrect" && pt2) {
      const th = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
      if (!w && !(th && uprightTyped.current)) return null;
      const top = th ?? (w ? w[1] - y0 : 0);
      return top > 0.01 ? { a: chain, b: pt2, y1: y0, y2: y0 + top, side: 0 } : null;
    }
    if (tool === "rect" && face3) {
      const [nx, , nz] = face3.normal, ux = -nz, uz = nx;
      const m = typed.match(/^\s*([^,;x*]+)\s*[,;x*]\s*([^,;x*]+)\s*$/i);
      const tw = m ? parseLen(m[1], d.units) : null, th = m ? parseLen(m[2], d.units) : null;
      const du0 = w ? (w[0] - face3.point[0]) * ux + (w[2] - face3.point[2]) * uz : 1, dy0 = w ? w[1] - face3.point[1] : 1;
      const du = tw ? Math.sign(du0 || 1) * tw : du0, dy = th ? Math.sign(dy0 || 1) * th : dy0;
      if (!w && !(tw && th)) return null;
      const a: Pt = [face3.point[0], face3.point[2]], b: Pt = [face3.point[0] + ux * du, face3.point[2] + uz * du];
      // the thickness goes out of the wall (along its facing); left of a → b is −facing when du > 0
      const side: -1 | 1 = du >= 0 ? -1 : 1;
      return { a, b: rp(b), y1: face3.point[1], y2: face3.point[1] + dy, side };
    }
    return null;
  };
  // a typed number after the mouse went up the wall stays a height (not a width) even if the mouse slips off
  const uprightTyped = useRef(false);
  const commitUpright = (): boolean => {
    const u = upright();
    if (!u) return false;
    const pnl = uprightPanel(u.a, u.b, u.y1, u.y2, u.side);
    if (!pnl) return false;
    setSketch((q) => { q.solids = [...q.solids, { id: newId(), name: "Wall panel", outline: pnl.outline, holes: [], h: pnl.h, base: pnl.base, onRoof: false }]; });
    setChain(null); setPt2(null); setFace3(null); setTyped(""); uprightTyped.current = false;
    return true;
  };

  const offsetDist = (): number | null => {
    if (!face) return null;
    const side = cur ? depthInside(cur.p, face.outline) : 1;
    const t = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
    if (t) return typed.startsWith("-") || side < 0 ? -t : t;
    return cur ? (side < 0 ? Math.min(-0.01, side) : Math.max(0.01, side)) : null;
  };

  const click = (raw: Pt, h?: Hit3) => {
    setHover(raw);
    if (h) setHit3(h);
    const k = snapPt(raw, chain);
    if (tool === "erase") {
      const l = lineAt(sk.lines, raw, SNAP);
      if (l) setSketch((q) => { q.lines = eraseLine(q.lines, l.id); });
      return;
    }
    if (tool === "offset") {
      if (!face) { const f = faceUnder(raw); if (f) { setFace(f); setTyped(""); } return; }
      commitOffset(); return;
    }
    if (tool === "outline") {
      // the roof outline: click its corners; back on the first corner closes it
      const o = d.building.outline, first = o[0];
      if (o.length >= 3 && first && Math.hypot(first[0] - raw[0], first[1] - raw[1]) < SNAP) { setTyped(""); setTool("select"); return; }
      const last = o[o.length - 1], len = typedLen();
      const p = len && last ? rp(lineTo(last, k.p, len)) : k.p;
      if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.02) return;
      update((q) => { q.building.outline.push([p[0], p[1]]); return q; });
      setTyped("");
      return;
    }
    if (tool === "text") {
      const txt = window.prompt("Text for the note on the drawing:");
      if (txt && txt.trim()) setSketch((q) => { q.labels = [...(q.labels ?? []), { id: dimId(), at: k.p, text: txt.trim().slice(0, 120) }]; });
      return;
    }
    if (!chain) {
      setChain(k.p); setTyped(""); setY0(h?.y ?? 0);
      // a rectangle started on a wall (an upright face of the model or a block) is drawn on that wall
      const n = h?.normal;
      if (tool === "rect" && n && Math.abs(n[1]) < 0.35 && h) {
        const l = Math.hypot(n[0], n[2]) || 1;
        setFace3({ point: [raw[0], h.y, raw[1]], normal: [n[0] / l, 0, n[2] / l], free: true });
      } else setFace3(null);
      return;
    }
    if ((tool === "arc" || tool === "rrect") && !pt2) { const q = target() ?? k.p; if (Math.hypot(q[0] - chain[0], q[1] - chain[1]) > 0.01) { setPt2(q); setTyped(""); } return; }
    commitAt(k.p);
  };
  const commitAt = (p0: Pt) => {
    if (!chain) return;
    if (commitUpright()) return;
    const len = typedLen();
    if (tool === "line") {
      const end = len ? lineTo(chain, p0, len) : p0;
      if (Math.hypot(end[0] - chain[0], end[1] - chain[1]) < 0.005) return;
      const closes = !len && endpoints(sk.lines).some((e) => Math.hypot(e[0] - end[0], e[1] - end[1]) < 1e-3);
      setSketch((q) => { q.lines = addLine(q.lines, chain, end); });
      setChain(closes ? null : end);
    } else if (tool === "rect") {
      const [ra, rb] = rectAB() ?? [chain, p0];
      if (Math.abs(rb[0] - ra[0]) > 1e-3 && Math.abs(rb[1] - ra[1]) > 1e-3) setSketch((q) => { q.lines = addLoop(q.lines, rectLoop(ra, rb)); });
      setChain(null);
    } else if (tool === "circle") {
      const r = len ?? Math.hypot(p0[0] - chain[0], p0[1] - chain[1]);
      if (r > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, circleLoop(chain, r)); });
      setChain(null);
    } else if (tool === "polygon") {
      const r = radius();
      if (r && r > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, polygonLoop(chain, p0, r, polySides)); });
      setChain(null);
    } else if (tool === "arc" && pt2) {
      const b = third();
      if (b != null) setSketch((q) => { q.lines = addPolyline(q.lines, arcPoints(chain, pt2, b)); });
      setChain(null); setPt2(null);
    } else if (tool === "rrect" && pt2) {
      const w = third();
      if (w != null && Math.abs(w) > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, rotRectLoop(chain, pt2, w)); });
      setChain(null); setPt2(null);
    } else if (tool === "dim") {
      const b = len ? lineTo(chain, p0, len) : p0;
      if (Math.hypot(b[0] - chain[0], b[1] - chain[1]) > 0.005) setSketch((q) => { q.dims = [...(q.dims ?? []), { id: dimId(), a: chain, b }]; });
      setChain(null);
    }
    setTyped("");
  };
  const commitOffset = () => {
    const dist = offsetDist();
    if (!face || !dist) return;
    const inner = offsetPolygon(face.outline, dist);
    if (!inner) return;
    setSketch((k) => { if (face.fromOutline) k.lines = addLoop(k.lines, face.outline); k.lines = addLoop(k.lines, inner); });
    setFace(null); setTyped("");
  };

  /** Keys while drawing in the 3D: a length typed + Enter, Backspace, Esc. True when the key was used. */
  const onKey = (e: KeyboardEvent): boolean => {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === "Escape") {
      if (!chain && !face && !typed) return false;
      setChain(null); setFace(null); setTyped(""); setPt2(null); setFace3(null); return true;
    }
    if (tool === "outline" && e.key === "Enter" && !typed) { setTool("select"); return true; }
    if (!chain && !face && !(tool === "outline" && from)) return false;
    if (e.key === "Enter") {
      if (tool === "polygon" && /^\s*\d+\s*s\s*$/i.test(typed)) { setPolySides(Math.max(3, Math.min(64, parseInt(typed, 10)))); setTyped(""); return true; }
      if ((tool === "arc" || tool === "rrect") && !pt2) { const t = target(); if (t) { setPt2(t); setTyped(""); } return true; }
      if (tool === "offset") commitOffset();
      else if (tool === "outline") { const t = target(); if (t) click(t); }
      else { const t = target(); if (t) commitAt(t); }
      return true;
    }
    if (e.key === "Backspace") { setTyped((t) => t.slice(0, -1)); return true; }
    if (/^[0-9.,'"x*;-]$/i.test(e.key) || (typed && /^[a-z ]$/i.test(e.key))) { if (!typed) uprightTyped.current = !!hit3?.wall; setTyped((t) => (t + e.key).slice(0, 20)); return true; }
    return false;
  };

  // what is shown in the 3D while drawing
  let ghost: { pts: Pt[]; closed?: boolean; dot?: Pt | null; pts3?: [number, number, number][] } | null = null;
  const up = active ? upright() : null;
  if (up) {
    ghost = { pts: [], pts3: [[up.a[0], up.y1, up.a[1]], [up.b[0], up.y1, up.b[1]], [up.b[0], up.y2, up.b[1]], [up.a[0], up.y2, up.a[1]]], closed: true };
  } else if (active) {
    const t = target();
    if (tool === "erase") { const l = hover ? lineAt(sk.lines, hover, SNAP) : null; ghost = l ? { pts: [l.a, l.b] } : null; }
    else if (tool === "offset") {
      const f = face ?? (hover ? faceUnder(hover) : null);
      const dist = offsetDist();
      const inner = face && dist ? offsetPolygon(face.outline, dist) : null;
      ghost = f ? { pts: inner ?? f.outline, closed: true } : null;
    } else if (tool === "outline") {
      const o = d.building.outline;
      ghost = { pts: t ? [...o, t] : o, dot: t, closed: o.length >= 2 };
    } else if (!chain) ghost = t ? { pts: [], dot: t } : null;
    else if (tool === "rect") { const ab = rectAB(); ghost = ab ? { pts: rectLoop(ab[0], ab[1]), closed: true } : { pts: [chain] }; }
    else if (tool === "circle") { const r = radius(); ghost = r && r > 0.01 ? { pts: circleLoop(chain, r), closed: true, dot: chain } : { pts: [chain] }; }
    else if (tool === "polygon") { const r = radius(); ghost = r && r > 0.01 && cur ? { pts: polygonLoop(chain, cur.p, r, polySides), closed: true, dot: chain } : { pts: [chain] }; }
    else if ((tool === "arc" || tool === "rrect") && pt2) { const v = third(); ghost = v == null ? { pts: [chain, pt2] } : tool === "arc" ? { pts: arcPoints(chain, pt2, v) } : { pts: rotRectLoop(chain, pt2, v), closed: true }; }
    else ghost = { pts: t ? [chain, t] : [chain], dot: t };
  }
  const u = d.units;
  const measure = up ? `${fmtLen(Math.hypot(up.b[0] - up.a[0], up.b[1] - up.a[1]), d.units)} wide × ${fmtLen(Math.abs(up.y2 - up.y1), d.units)} high`
    : !active || !from || !cur ? null
    : tool === "outline" ? (() => { const t = target(); return t ? fmtLen(Math.hypot(t[0] - from[0], t[1] - from[1]), u) : null; })()
    : tool === "rect" ? (() => { const ab = rectAB(); return ab ? `${fmtLen(Math.abs(ab[1][0] - ab[0][0]), u)} × ${fmtLen(Math.abs(ab[1][1] - ab[0][1]), u)}` : null; })()
    : tool === "circle" ? `radius ${fmtLen(radius() ?? 0, u)}`
    : tool === "polygon" ? `${polySides} sides · radius ${fmtLen(radius() ?? 0, u)}`
    : (tool === "arc" || tool === "rrect") && pt2 ? `${tool === "arc" ? "bulge" : "width"} ${fmtLen(Math.abs(third() ?? 0), u)}`
    : (() => { const t = target(); return t ? fmtLen(Math.hypot(t[0] - from[0], t[1] - from[1]), u) : null; })();
  const name = tool === "polygon" ? "Polygon" : tool === "arc" ? "Arc" : tool === "rrect" ? "Rotated rectangle" : tool === "outline" ? "Roof outline" : tool === "rect" ? "Rectangle" : tool === "circle" ? "Circle" : tool === "dim" ? "Tape measure" : tool === "erase" ? "Eraser" : tool === "offset" ? "Offset" : "Line";
  const hint = !active ? undefined
    : up ? `▯ ${name} upright on the wall: ${measure}${typed ? `  (typed ${typed})` : ""} — click to make the wall panel, or type the ${tool === "rect" ? "size (2,3)" : "height"} + Enter · move below the line to draw it flat · Esc cancels`
    : tool === "erase" ? "⌫ Eraser — click a line (it turns orange) to delete it · drag to turn the view"
    : tool === "offset" ? (face ? `Offset ${fmtLen(Math.abs(offsetDist() ?? 0), u)} ${(offsetDist() ?? 0) < 0 ? "outside" : "inside"}${typed ? ` (typed ${typed})` : ""} — mouse inside / outside, or type a distance + Enter · click to finish · Esc cancels` : "Offset — click a face or the roof first (then move in / out, or type 230mm + Enter)")
    : tool === "outline" ? `✎ Roof outline: click each corner of the roof${measure ? ` · ${measure}` : ""}${typed ? `  (typed ${typed})` : ""} — type a length + Enter for an exact side · click the first corner (or Enter) to close · drag to turn the view${cur?.label ? ` · ${cur.label}` : ""}`
    : tool === "text" ? "✎ Text — click where the note goes, then type it"
    : (tool === "arc" || tool === "rrect") && chain && !pt2 ? `✎ ${name}: ${measure ?? ""}${typed ? `  (typed ${typed})` : ""} — click the other end of the ${tool === "arc" ? "arc" : "first side"} (or type a length + Enter) · Esc cancels`
    : (tool === "arc" || tool === "rrect") && pt2 ? `✎ ${name}: ${measure ?? ""}${typed ? `  (typed ${typed})` : ""} — move to the side and click, or type the ${tool === "arc" ? "bulge" : "width"} + Enter${tool === "rrect" ? " · move UP (above the first side) to draw it upright, as a wall panel" : ""} · Esc cancels`
    : tool === "polygon" && chain ? `✎ Polygon: ${measure ?? ""}${typed ? `  (typed ${typed})` : ""} — click a corner or type the radius + Enter · type 8s + Enter for 8 sides · Esc cancels`
    : !chain ? `✎ ${name} — click on the roof, a block or the ground to start · drag to turn the view${cur?.label ? ` · ${cur.label}` : ""}`
    : `✎ ${name}: ${measure ?? ""}${typed ? `  (typed ${typed})` : ""} — click to ${tool === "line" ? "add the next point" : "finish"}, or type a ${tool === "rect" ? "size (4,3)" : tool === "circle" ? "radius" : "length"} + Enter · Esc = ${tool === "line" ? "stop" : "cancel"}${cur?.label ? ` · ${cur.label}` : ""}`;
  const busy = useRef(false); busy.current = !!(chain || face);
  const onHover = (p: Pt | null, h?: Hit3) => { setHover(p); setHit3(h ?? null); };
  return { active, onPlace: active ? click : undefined, onHover: active ? onHover : undefined, ghost, hint, onKey, busy, wallPlane };
}
