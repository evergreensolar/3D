"use client";
// Top-down plan on satellite imagery: roof outline with side lengths, obstructions, structure blocks
// (Move tool to move, drop from the palette, Eraser on a panel to take it out), roof tracing and a measure tool.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { OBSTACLE_PRESETS, ROUND_KINDS, roofHeight, type Block, type Design, type ObstacleKind, type Pt, type TemplateMeta, uid } from "@/lib/design/types";
import { blockCorners, blockIssues, faceStand, canRemoveModules, libraryModuleList, paramLegs, libraryModules, obstacleCorners, paramPanels, roofTopAt, solidBottom } from "@/lib/design/layout";
import { edgesOf } from "@/lib/design/outline";
import { bearingName, fmtLen, parseLen, type Units } from "@/lib/design/units";
import { atLength, inferPoint, type SnapResult } from "@/lib/design/snap";
import type { SkSel } from "./Scene3D";
import type { EditTarget } from "@/lib/design/tools3";
import { heatColor, type HeatMap } from "@/lib/scene/heatmap";
import { speciesOf } from "@/lib/design/trees";
import { addPolyline, angleAt, arcPoints, guideId, onGuide, polygonLoop, protractorPoint, rotRectLoop, sideOf } from "@/lib/design/sketch";
import { addLine, addLoop, copyCorners, faceKey, depthInside, dimId, dimLen, emptySketch, endpoints, eraseLine, faceAt, faces as sketchFaces, inFace, lineAt, lineTo, moveCorners, offsetPolygon, onSegment, pushPull, solidOf, rectLoop, rotateAbout, rp, circleLoop, connectedShape, type Face, type SketchLine } from "@/lib/design/sketch";
import { pointInPolygon } from "@/lib/design/layout";
import { drawnReach, minPlanScale } from "@/lib/design/map-area";
import { maxImageryZoom } from "@/lib/design/imagery";

const GUIDE = { ew: "#ef4444", ns: "#22c55e", edge: "#d946ef", align: "#38bdf8" } as const;

export type Tool = "select" | "outline" | "measure" | DrawTool | `place:obstacle:${ObstacleKind}` | `place:obstacle:tree:${string}` | `place:block:${string}` | `place:asset:${string}`;
/** SketchUp-style drawing tools (they take typed lengths, so single keys do not trigger shortcuts while active). */
export type DrawTool = "line" | "rect" | "circle" | "offset" | "pushpull" | "erase" | "move" | "rotate" | "dim" | "arc" | "polygon" | "rrect" | "protractor" | "text" | "scale" | "followme" | "paint";
export const DRAW_TOOLS: Tool[] = ["line", "rect", "circle", "offset", "pushpull", "erase", "move", "rotate", "dim", "arc", "polygon", "rrect", "protractor", "text", "scale", "followme", "paint", "outline"];
const isDraw = (t: Tool): t is DrawTool => t !== "outline" && DRAW_TOOLS.includes(t);
/** Toolbar: tool, name, shortcut, and what it does (shown at once when the mouse is over it). */
export const SKETCH_TOOLBAR: { tool: Tool; name: string; key: string; tip: string }[] = [
  { tool: "select", name: "Mouse (select)", key: "Space", tip: "Only selects: click a line, face, structure, object or the roof to pick it; then the tool you choose works on it. Drag pans the view. Click empty space to let go." },
  { tool: "line", name: "Line", key: "L", tip: "Click point to point; type a length + Enter." },
  { tool: "rect", name: "Rectangle / square", key: "R", tip: "Two corners, or type 5,3 + Enter. Tap Ctrl to draw from the centre." },
  { tool: "rrect", name: "Rotated rectangle", key: "K", tip: "Click two points for one side (any direction), then the width — or type it + Enter. For roofs that are not square to north." },
  { tool: "circle", name: "Circle", key: "C", tip: "Click the centre, then type the radius." },
  { tool: "polygon", name: "Polygon", key: "G", tip: "Click the centre, then a corner (or type the radius). Type 8s + Enter for 8 sides (default 6)." },
  { tool: "arc", name: "Arc (2-point)", key: "A", tip: "Click both ends, then how far it bulges — or type the bulge + Enter." },
  { tool: "move", name: "Move", key: "M", tip: "Pick a line or face, then where it goes. Tap Ctrl to copy." },
  { tool: "rotate", name: "Rotate", key: "Q", tip: "Turn a line or face; type the degrees + Enter." },
  { tool: "scale", name: "Scale", key: "S", tip: "Click a structure, object, block or drawn face, then move out / in or type a factor (1.5) + Enter. Bigger or smaller trees, tanks, ladders …" },
  { tool: "offset", name: "Offset", key: "F", tip: "A face or the roof, in or out (parapet: 230mm)." },
  { tool: "followme", name: "Follow Me", key: "J", tip: "Click the roof or a drawn face: a wall of the size you type (e.g. 230mm,1m) follows its whole edge — parapet, boundary wall, kerb." },
  { tool: "paint", name: "Paint bucket", key: "B", tip: "Pick a colour, then click a block, the building or the roof to paint it." },
  { tool: "pushpull", name: "Push/Pull", key: "P", tip: "Raise or lower a face or block; type how far." },
  { tool: "erase", name: "Eraser", key: "E", tip: "Click a line, block or dimension to remove it." },
  { tool: "measure", name: "Tape measure", key: "T", tip: "Click two points to measure." },
  { tool: "dim", name: "Dimension", key: "D", tip: "Click two points; the length stays on the drawing. In the 3D: click or press-and-drag between true points anywhere (a pillar top, a corner); ✕ on its label deletes it." },
  { tool: "protractor", name: "Protractor", key: "U", tip: "Click the corner, then along one side: it shows the angle to the mouse. Click (or type degrees + Enter) to leave a guide line at that angle. Snaps every 15°." },
  { tool: "text", name: "Text", key: "W", tip: "Click where the note goes and type it (e.g. \"water tank 500 L\"). The Eraser removes it." },
];
const TOOL_KEYS: Record<string, Tool> = { s: "scale", j: "followme", b: "paint", l: "line", r: "rect", c: "circle", m: "move", q: "rotate", f: "offset", p: "pushpull", e: "erase", t: "measure", d: "dim", a: "arc", g: "polygon", k: "rrect", u: "protractor", w: "text", " ": "select" };
/** The character typed into a length, whatever the keyboard layout (a Bengali layout gives ১ for 1). */
export function typedChar(e: KeyboardEvent): string | null {
  const c = e.code ?? "";
  if (/^(Digit|Numpad)[0-9]$/.test(c)) return c.slice(-1);
  if (/^Key[A-Z]$/.test(c)) return c.slice(3).toLowerCase();
  const map: Record<string, string> = { Period: ".", NumpadDecimal: ".", Comma: ",", Semicolon: ";", Minus: "-", NumpadSubtract: "-", Space: " " };
  if (c === "Quote") return e.shiftKey ? '"' : "'";
  if (map[c]) return map[c];
  return e.key.length === 1 ? e.key : null;
}
/** The letter of a key whatever the keyboard layout (Bengali, Hindi …): "KeyZ" → "z". */
export const keyLetter = (e: KeyboardEvent) => (e.code?.startsWith("Key") ? e.code.slice(3).toLowerCase() : e.code === "Space" ? " " : e.key.toLowerCase());
type Pick = { p: Pt; kind: "end" | "mid" | "centre" | "edge" | "axis" | "free"; label?: string };
type Op = { face: Face; sy: number; h0: number; fromOutline?: boolean } | null;
/** Move / Rotate in progress: the corners that go, the base point (move) or pivot and reference (rotate). */
type Xf = {
  corners: Pt[]; lines: string[]; base: Pt | null; ref: Pt | null;
  /** A face was clicked inside a bigger drawn shape: the other choice (just that face, or the whole shape) and which is in use. */
  other?: { corners: Pt[]; lines: string[] }; whole?: boolean;
} | null;
export type Selection = { kind: "block" | "obstacle"; id: string } | null;

const R = 6378137;
function mercator(lat: number, lng: number, z: number) {
  const n = 256 * 2 ** z;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}
const metersPerPixel = (lat: number, z: number) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** z);
const r2 = (v: number) => Math.round(v * 100) / 100;
const poly = (pts: Pt[]) => pts.map((q) => q.join(",")).join(" ");
/** SVG path of a face with holes (even-odd fill). */
const facePath = (f: { outline: Pt[]; holes: Pt[][] }) => [f.outline, ...f.holes].map((r) => `M${r.map((q) => q.join(",")).join("L")}Z`).join("");
const PICK_COLOR = { end: "#16a34a", mid: "#06b6d4", centre: "#7c3aed", edge: "#dc2626", axis: "#2563eb", free: "#111827" } as const;

/** Place what a "place:" tool carries at a point (the plan and the 3D both use this). */
export function placeWithTool(tool: string, p: Pt, update: (f: (d: Design) => Design) => void, setSel: (s: Selection) => void, onPlace: (what: string, at: Pt) => void) {
  const [, what, which, kind] = tool.split(":");
  if (what === "obstacle") {
    const id = uid();
    // a tree of a chosen kind comes with its usual height and spread
    const sp = which === "tree" ? speciesOf(kind) : null;
    const extra = sp ? { species: sp.key, name: `${sp.name} (${sp.bn})`, h: sp.h, w: sp.w, d: sp.w, onRoof: !!sp.onRoof, ...(sp.onRoof ? { clearance: 0.2 } : {}) } : {};
    update((q) => { q.obstacles.push({ ...OBSTACLE_PRESETS[which as ObstacleKind], ...extra, id, x: r2(p[0]), z: r2(p[1]) }); return q; });
    setSel({ kind: "obstacle", id });
  } else if (what === "asset") onPlace(`asset:${which}`, p);
  else onPlace(which, p);
}

export function PlanView({ d, metas, tool, setTool, sel, setSel, update, tileUrl, snap, satellite, onPlace, underlay = null, heat = null, skSel = null, setSkSel = () => {}, locked = false, onPick, picks = [], half = Infinity }: {
  /** Only a square piece of map is shown, ±half metres around the site; the view can't be zoomed or moved past it. */
  half?: number;
  /** Everything picked with the pointer (Ctrl + click for more): drawn orange. */
  picks?: EditTarget[];
  /** Paint bucket / Scale / Follow Me chosen: a click picks what it works on (the 3D view does the same). */
  onPick?: (t: EditTarget | null, at: Pt) => void;
  d: Design; metas: Record<string, TemplateMeta>; tool: Tool; setTool: (t: Tool) => void;
  sel: Selection; setSel: (s: Selection) => void; update: (fn: (x: Design) => Design) => void;
  tileUrl: string; snap: boolean; satellite: number; onPlace: (what: string, at: Pt) => void;
  /** Top-down picture of the uploaded model, with its extent (m). */
  underlay?: { url: string; x0: number; z0: number; x1: number; z1: number; site: { x0: number; z0: number; x1: number; z1: number } } | null;
  /** Select tool: the line / face / block / roof picked (here or in 3D); the next tool works on it. */
  skSel?: SkSel; setSkSel?: (s: SkSel) => void;
  /** Shade heat map of the roof (Panel layout step). */
  heat?: HeatMap | null;
  /** View only: pan and zoom work; no tool, no picking, no moving. */
  locked?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [cam, setCam] = useState({ cx: 0, cz: 0, scale: 12 });
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt | null } | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const selectedOnDown = useRef(false); // Select: this press picked a corner / object / structure (the click keeps it)
  const drag = useRef<{ kind: "pan" | "vertex" | "block" | "obstacle"; id?: string | number; sx: number; sz: number; ox: number; oz: number; moved: boolean; panel?: string } | null>(null);
  const [snapInfo, setSnapInfo] = useState<SnapResult | null>(null);
  const [typed, setTyped] = useState(""); // length typed while drawing (like SketchUp's measurements box)
  const [selV, setSelV] = useState<number | null>(null); // selected roof corner
  const others = () => d.obstacles.flatMap((o) => obstacleCorners(o));
  // SketchUp-style drawing state
  const sk = d.sketch ?? emptySketch();
  const [chain, setChain] = useState<Pt | null>(null); // line start / rectangle first corner
  const [op, setOp] = useState<Op>(null); // offset / push-pull in progress
  const [lock, setLock] = useState<"ew" | "ns" | null>(null); // arrow-key axis lock
  const [pick, setPick] = useState<Pick | null>(null);
  const [clientY, setClientY] = useState(0);
  const fs = useMemo(() => sketchFaces(sk.lines), [sk.lines]);
  // the selected face (a drawn face, or the footprint of a selected block)
  const selFace: Face | null = useMemo(() => {
    const t = skSel?.t;
    if (!t || t.kind === "roof" || t.kind === "struct" || t.kind === "obstacle") return null;
    const o = t.kind === "solid" ? sk.solids.find((s) => s.id === t.id) : t;
    if (!o) return null;
    const k = faceKey(o.outline);
    return fs.find((f) => f.key === k && f.holes.length === o.holes.length) ?? null;
  }, [skSel, fs, sk.solids]);
  const selLine = skSel?.line ? sk.lines.find((l) => l.id === skSel.line) ?? null : null;
  // the roof outline counts as a face too (offset it inward for the parapet)
  const roofFace: Face | null = d.building.outline.length >= 3 ? { key: "roof", outline: d.building.outline, holes: [], area: 0 } : null;
  const faceUnder = (p: Pt): (Face & { fromOutline?: boolean }) | null => faceAt(fs, p) ?? (roofFace && pointInPolygon(p, roofFace.outline) ? { ...roofFace, fromOutline: true } : null);
  const setSketch = (fn: (s: NonNullable<Design["sketch"]>) => void) => update((q) => { q.sketch = q.sketch ?? emptySketch(); fn(q.sketch); return q; });
  const pendingOp = useRef<Op>(null); // "Push/Pull…" on a selected face starts the tool on that face
  const [xf, setXf] = useState<Xf>(null); // move / rotate
  // Move on a solar structure or an object (tank, stair room, tree …): picked up with a click, follows the mouse,
  // put down with the next click (or a typed distance + Enter); Esc puts it back
  const [itemMv, setItemMv] = useState<{ kind: "block" | "obstacle"; id: string; base: Pt; ox: number; oz: number } | null>(null);
  useEffect(() => { if (tool !== "move") setItemMv(null); }, [tool]);
  const itemTo = (p: Pt): Pt => {
    if (!itemMv) return p;
    const len = typed ? parseLen(typed, d.units) : null;
    const q = lock === "ew" ? [p[0], itemMv.base[1]] as Pt : lock === "ns" ? [itemMv.base[0], p[1]] as Pt : p;
    return len && len > 0 ? lineTo(itemMv.base, q, len) : q;
  };
  const putItem = (mv: NonNullable<typeof itemMv>, at: Pt) => {
    const dx = at[0] - mv.base[0], dz = at[1] - mv.base[1];
    update((q) => {
      if (mv.kind === "block") q.blocks = q.blocks.map((b) => (b.id === mv.id ? { ...b, x: r2(mv.ox + dx), z: r2(mv.oz + dz) } : b));
      else {
        q.obstacles = q.obstacles.map((o) => (o.id === mv.id ? { ...o, x: r2(mv.ox + dx), z: r2(mv.oz + dz) } : o));
        if (q.objects) q.objects = q.objects.map((o) => (o.id === mv.id ? { ...o, x: r2(mv.ox + dx), z: r2(mv.oz + dz) } : o));
      }
      return q;
    });
  };
  const [copyMode, setCopyMode] = useState(false); // Move / Rotate + Ctrl: leave the original, place a copy
  const [rectCentre, setRectCentre] = useState(false); // Rectangle + Ctrl: draw from the centre
  const [dimA, setDimA] = useState<Pt | null>(null); // Dimension: first point
  const [pt2, setPt2] = useState<Pt | null>(null); // Arc: the other end · Rotated rectangle: end of the first side · Protractor: the base arm
  const [polySides, setPolySides] = useState(6); // Polygon: sides (type 8s + Enter)
  useEffect(() => { setPt2(null); }, [tool]);
  const lastCopy = useRef<{ corners: Pt[]; step: (p: Pt, k: number) => Pt; n: number } | null>(null); // for "3x"
  useEffect(() => {
    // a tool chosen with something selected works on it straight away
    let nextOp = pendingOp.current;
    let nextXf: Xf = null;
    if (skSel && !nextOp && tool !== "select") {
      const roofSel = skSel.t?.kind === "roof" && roofFace;
      if (tool === "pushpull" && skSel.from === "plan") {
        if (roofSel && !d.building.ghost) nextOp = { face: { ...roofFace!, fromOutline: true } as Face, sy: clientY, h0: roofHeight(d), fromOutline: true };
        else if (selFace) nextOp = { face: selFace, sy: clientY, h0: solidOf(sk.solids, selFace)?.h ?? 0 };
      } else if (tool === "offset") {
        if (roofSel) nextOp = { face: roofFace!, sy: clientY, h0: 0, fromOutline: true };
        else if (selFace) nextOp = { face: selFace, sy: clientY, h0: 0 };
      } else if (tool === "move" || tool === "rotate") {
        if (selLine) nextXf = { corners: [selLine.a, selLine.b], lines: [selLine.id], base: null, ref: null };
        else if (selFace) nextXf = { ...pickFace(selFace), base: null, ref: null };
      }
    }
    setChain(null); setOp(nextOp); pendingOp.current = null; setLock(null); setPick(null); setXf(nextXf); setCopyMode(false); setRectCentre(false); setDimA(null); lastCopy.current = null;
  }, [tool]); // eslint-disable-line react-hooks/exhaustive-deps
  /** What a click picks for Move / Rotate: a line (near p) or a drawn face (p inside it). */
  const grabAt = (p: Pt): { line: SketchLine | null; face: Face | null } => {
    const line = lineAt(sk.lines, p, 8 / cam.scale);
    return { line, face: line ? null : faceAt(fs, p) };
  };
  /** Select tool: what a click picks — a line, a block, a drawn face, the roof, or nothing. */
  const selectAt = (p: Pt): SkSel => {
    const line = lineAt(sk.lines, p, 8 / cam.scale);
    if (line) return { from: "plan", t: null, line: line.id };
    const f = faceAt(fs, p);
    if (f) {
      const s = solidOf(sk.solids, f);
      if (s) return { from: "plan", t: { kind: "solid", id: s.id } };
      const st = faceStand(d, f);
      return { from: "plan", t: { kind: "face", outline: f.outline, holes: f.holes, onRoof: st.onRoof, ...(st.base != null ? { base: st.base } : {}) } };
    }
    if (roofFace && pointInPolygon(p, roofFace.outline)) return { from: "plan", t: { kind: "roof" } };
    return null;
  };
  /** Move / Rotate: a face clicked → the whole shape it is part of (so it turns / moves as one piece); "Only this face" is one click away. */
  const pickFace = (face: { outline: Pt[]; holes: Pt[][] }): { corners: Pt[]; lines: string[]; other?: { corners: Pt[]; lines: string[] }; whole?: boolean } => {
    const own = [...face.outline, ...face.holes.flat()];
    const part = { corners: own, lines: linesOn(own) };
    const all = connectedShape(sk.lines, own);
    if (all.lineIds.length <= part.lines.length) return part;
    return { corners: all.corners, lines: all.lineIds, other: part, whole: true };
  };
  const linesOn = (corners: Pt[]) => { const k = new Set(corners.map((q) => `${q[0]},${q[1]}`)); return sk.lines.filter((l) => k.has(`${l.a[0]},${l.a[1]}`) || k.has(`${l.b[0]},${l.b[1]}`)).map((l) => l.id); };
  /** Move: where the base point goes — the snapped point, or the typed distance along the mouse direction. */
  const moveTo = (): Pt | null => {
    if (!xf?.base || !pick) return null;
    const len = typed ? parseLen(typed, d.units) : null;
    return len && len > 0 ? lineTo(xf.base, pick.p, len) : pick.p;
  };
  /** Rotate: the angle in degrees (+ = clockwise on the plan) — from the mouse (snaps every 15°), or typed. */
  const rotAngle = (): number | null => {
    if (!xf?.base || !xf.ref || !pick) return null;
    const ang = (a: Pt, b: Pt) => Math.atan2(b[1] - a[1], b[0] - a[0]);
    let a = ((ang(xf.base, pick.p) - ang(xf.base, xf.ref)) * 180) / Math.PI;
    a = ((a + 540) % 360) - 180;
    const t = typed ? parseFloat(typed.replace(/^-/, "")) : NaN;
    if (Number.isFinite(t)) return typed.startsWith("-") || a < 0 ? -t : t;
    if (snap) { const q = Math.round(a / 15) * 15; if (Math.abs(a - q) < 2.5) a = q; }
    return Math.round(a * 10) / 10;
  };
  const xfMap = (): ((p: Pt) => Pt) | null => {
    if (!xf?.base) return null;
    if (tool === "move") { const to = moveTo(); return to ? (p) => [p[0] + to[0] - xf.base![0], p[1] + to[1] - xf.base![1]] : null; }
    const a = rotAngle();
    return a == null ? null : (p) => rotateAbout(p, xf.base!, a);
  };
  const commitXf = () => {
    const f = xfMap();
    if (!xf || !f) return;
    const corners = xf.corners;
    if (copyMode) {
      update((q) => { q.sketch = copyCorners(q.sketch ?? emptySketch(), corners, f); return q; });
      // remember the step so "3x" + Enter makes more copies at the same spacing / angle
      const base = xf.base!;
      if (tool === "move") { const to = f(base), v: Pt = [to[0] - base[0], to[1] - base[1]]; lastCopy.current = { corners, n: 1, step: (p, k) => [p[0] + v[0] * k, p[1] + v[1] * k] }; }
      else { const a = rotAngle() ?? 0; lastCopy.current = { corners, n: 1, step: (p, k) => rotateAbout(p, base, a * k) }; }
    } else {
      update((q) => { q.sketch = moveCorners(q.sketch ?? emptySketch(), corners, f); return q; });
      lastCopy.current = null;
    }
    setXf(null); setTyped("");
  };
  /** After a copy: "3x" (or "x3") + Enter makes that many copies in all, each one step further. */
  const arrayCopies = (): boolean => {
    const c = lastCopy.current, m = typed.trim().match(/^(\d+)\s*x$|^x\s*(\d+)$/i);
    if (!c || !m) return false;
    const n = Math.min(100, Number(m[1] ?? m[2]));
    update((q) => { let k2 = q.sketch ?? emptySketch(); for (let k = c.n + 1; k <= n; k++) k2 = copyCorners(k2, c.corners, (p) => c.step(p, k)); q.sketch = k2; return q; });
    c.n = Math.max(c.n, n); setTyped("");
    return true;
  };

  /** Snap like SketchUp: endpoints and midpoints first, then a point on an edge, then the axes. */
  const snapPoint = (raw: Pt, from: Pt | null): Pick => {
    const tol = 10 / cam.scale;
    const pts: { p: Pt; kind: "end" | "mid" | "centre" }[] = [
      ...endpoints(sk.lines).map((p) => ({ p, kind: "end" as const })),
      ...d.building.outline.map((p) => ({ p, kind: "end" as const })),
      ...sk.solids.flatMap((x) => x.outline).map((p) => ({ p, kind: "end" as const })),
      ...others().map((p) => ({ p, kind: "end" as const })),
      ...sk.lines.map((l) => ({ p: [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2] as Pt, kind: "mid" as const })),
      ...edgesOf(d.building.outline).map((e) => ({ p: [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2] as Pt, kind: "mid" as const })),
      // the centre of a drawn face or block (no need to draw diagonals to find it)
      ...[...fs.filter((f) => !f.holes.length), ...sk.solids.filter((x) => !x.holes.length)].map((f) => ({ p: [f.outline.reduce((t, q) => t + q[0], 0) / f.outline.length, f.outline.reduce((t, q) => t + q[1], 0) / f.outline.length] as Pt, kind: "centre" as const })),
    ];
    const axis = (p: Pt): Pt => (!from || !lock ? p : lock === "ew" ? [p[0], from[1]] : [from[0], p[1]]);
    let best: { p: Pt; kind: "end" | "mid" | "centre"; dist: number } | null = null;
    if (snap) for (const c of pts) { const dist = Math.hypot(c.p[0] - raw[0], c.p[1] - raw[1]); if (dist < tol && (!best || dist < best.dist - 1e-9 || (c.kind === "end" && best.kind === "mid" && dist < best.dist + tol / 3))) best = { ...c, dist }; }
    if (best) return { p: axis(rp(best.p)), kind: best.kind, label: best.kind === "end" ? "Endpoint" : best.kind === "mid" ? "Midpoint" : "Centre of face" };
    if (from && lock) return { p: rp(axis(raw)), kind: "axis", label: lock === "ew" ? "On red axis (east–west) · locked" : "On green axis (north–south) · locked" };
    if (snap) {
      const edges = [...sk.lines.map((l) => [l.a, l.b] as [Pt, Pt]), ...edgesOf(d.building.outline).map((e) => [e.a, e.b] as [Pt, Pt])];
      let e: { q: Pt; dist: number } | null = null;
      for (const [a, b] of edges) { const o = onSegment(raw, a, b); if (o.dist < tol && (!e || o.dist < e.dist)) e = { q: o.q, dist: o.dist }; }
      if (from) {
        const s2 = inferPoint([from], raw, cam.scale, true, pts.map((x) => x.p));
        if (s2.guides.length && !e) {
          setSnapInfo(s2);
          // why it snapped: the direction, and/or lined up with another point (a dotted guide runs to it)
          const dir = s2.guides.find((g) => g.kind !== "align"), al = s2.guides.filter((g) => g.kind === "align");
          const words = [
            dir && (dir.kind === "ew" ? "On red axis (east–west)" : dir.kind === "ns" ? "On green axis (north–south)" : "45°"),
            ...al.map((g) => (Math.abs(g.from[1] - g.to[1]) < 1e-6 ? "Level with point (same north–south)" : "In line with point (same east–west)")),
          ].filter(Boolean);
          return { p: s2.p, kind: "axis", label: words.join(" · ") };
        }
        setSnapInfo(null);
      }
      if (e) return { p: rp(e.q), kind: "edge", label: "On edge" };
      for (const g of sk.guides ?? []) { const o = onGuide(raw, g); if (o.dist < tol) return { p: rp(o.q), kind: "edge", label: "On guide" }; }
    }
    return { p: rp(raw), kind: "free" };
  };
  /** End of the line being drawn: the snapped point, or the typed length along the cursor direction. */
  const lineEnd = (): Pt | null => {
    if (!chain || !pick) return null;
    const len = typed ? parseLen(typed, d.units) : null;
    return len && len > 0 ? lineTo(chain, pick.p, len) : pick.p;
  };
  /** Opposite rectangle corner: snapped point or typed "width,depth". */
  const rectEnd = (): Pt | null => {
    if (!chain || !pick) return null;
    const parts = typed.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    const sx = pick.p[0] >= chain[0] ? 1 : -1, sz = pick.p[1] >= chain[1] ? 1 : -1;
    if (parts.length === 2) {
      const w = parseLen(parts[0], d.units), h = parseLen(parts[1], d.units);
      if (w && h) return rp([chain[0] + sx * w, chain[1] + sz * h]);
    }
    if (parts.length === 1) { const w = parseLen(parts[0], d.units); if (w) return rp([chain[0] + sx * w, chain[1] + sz * w]); } // one size: a square
    // square: snaps when the two sides are nearly equal (SketchUp's "Square" inference)
    const w = Math.abs(pick.p[0] - chain[0]), h = Math.abs(pick.p[1] - chain[1]);
    if (snap && w > 0.05 && Math.abs(w - h) * cam.scale < 10) { const m = (w + h) / 2; return rp([chain[0] + sx * m, chain[1] + sz * m]); }
    return pick.p;
  };
  /** The rectangle's two opposite corners: from a corner, or (Ctrl) from its centre outwards. */
  const rectAB = (): [Pt, Pt] | null => {
    const e = rectEnd();
    if (!chain || !e) return null;
    if (!rectCentre) return [chain, e];
    const half: Pt = typed ? [(e[0] - chain[0]) / 2, (e[1] - chain[1]) / 2] : [e[0] - chain[0], e[1] - chain[1]];
    return [rp([chain[0] - half[0], chain[1] - half[1]]), rp([chain[0] + half[0], chain[1] + half[1]])];
  };
  const isSquare = (a: Pt, b: Pt) => Math.abs(Math.abs(b[0] - a[0]) - Math.abs(b[1] - a[1])) < 1e-3 && Math.abs(b[0] - a[0]) > 1e-3;
  /** Circle radius: to the cursor, or typed. */
  const circleR = (): number | null => {
    if (!chain || !pick) return null;
    const t = typed ? parseLen(typed, d.units) : null;
    return t && t > 0 ? t : Math.hypot(pick.p[0] - chain[0], pick.p[1] - chain[1]);
  };  /** Polygon: radius typed (not "8s") or to the mouse. */
  const polyR = (): number | null => {
    if (!chain || !pick) return null;
    const len = typed && !/s$/i.test(typed.trim()) ? parseLen(typed, d.units) : null;
    return len ?? Math.hypot(pick.p[0] - chain[0], pick.p[1] - chain[1]);
  };
  /** Arc bulge / rotated-rectangle width: typed (on the mouse's side) or to the mouse. */
  const third = (): number | null => {
    if (!chain || !pt2 || !pick) return null;
    const side = sideOf(chain, pt2, pick.p);
    const len = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
    return len ? (side < 0 ? -len : len) : side;
  };
  /** Protractor: degrees typed, or to the mouse (snapping every 15° when close). */
  const protDeg = (): number | null => {
    if (!chain || !pt2 || !pick) return null;
    const t = typed ? Number(typed.replace(",", ".")) : NaN;
    if (Number.isFinite(t) && typed) return Math.max(0, Math.min(180, t));
    const a = angleAt(chain, pt2, pick.p), r = Math.round(a / 15) * 15;
    return snap && Math.abs(a - r) < 1.5 ? r : a;
  };
  /** Second point of arc / rotated rectangle / protractor: snapped, or a typed length along the mouse. */
  const secondAt = (p0: Pt): Pt => {
    const len = typed && tool !== "protractor" ? parseLen(typed, d.units) : null;
    return chain && len ? rp(lineTo(chain, p0, len)) : p0;
  };
  const commit3 = () => {
    if (!chain || !pt2 || !pick) return;
    if (tool === "arc") { const b = third(); if (b != null) setSketch((q) => { q.lines = addPolyline(q.lines, arcPoints(chain, pt2, b)); }); }
    else if (tool === "rrect") { const w = third(); if (w != null && Math.abs(w) > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, rotRectLoop(chain, pt2, w)); }); }
    else if (tool === "protractor") {
      const deg = protDeg();
      if (deg != null) { const b = protractorPoint(chain, pt2, pick.p, deg); setSketch((q) => { q.guides = [...(q.guides ?? []), { id: guideId(), a: chain, b }]; }); }
    }
    setChain(null); setPt2(null); setTyped("");
  };

  /** Offset distance: positive = inward, negative = outward (the side the mouse is on, like SketchUp; "-" typed = outward). */
  const offsetDist = (): number | null => {
    if (!op) return null;
    const side = hover ? depthInside(hover, op.face.outline) : 1;
    const t = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
    if (t) return typed.startsWith("-") || side < 0 ? -t : t;
    return hover ? (side < 0 ? Math.min(-0.01, side) : Math.max(0.01, side)) : null;
  };
  /**
   * SketchUp's height inference: while pulling, point at another block (or the building) and the pull takes its
   * height — the tops line up.
   */
  const pullSnap = (): { h: number; name: string } | null => {
    if (!op || typed || !hover || inFace(hover, op.face)) return null;
    const own = op.fromOutline ? null : solidOf(sk.solids, op.face);
    let best: { top: number; name: string } | null = null;
    for (const s of sk.solids) {
      if (s === own || s.h <= 0.005 || !inFace(hover, s)) continue;
      const top = solidBottom(d, s) + s.h;
      if (!best || top > best.top) best = { top, name: s.name || "the block" };
    }
    const ol = d.building.outline;
    if (!best && !op.fromOutline && ol.length >= 3 && !d.building.ghost && pointInPolygon(hover, ol)) best = { top: roofTopAt(d, hover), name: "the roof" };
    if (!best) return null;
    const h = Math.round((best.top - (op.fromOutline ? 0 : faceStand(d, op.face).y)) * 1000) / 1000;
    return Math.abs(h) < 0.005 ? null : { h, name: best.name };
  };
  /** New height: where the mouse has pulled it, or the typed distance in the direction pulled (like SketchUp). */
  const pullHeight = (): number | null => {
    if (!op) return null;
    const moved = (op.sy - clientY) / cam.scale;
    const t = typed ? parseLen(typed.replace(/^-/, ""), d.units) : null;
    if (t != null) return Math.round((op.h0 + (typed.startsWith("-") || moved < -1e-6 ? -t : t)) * 1000) / 1000;
    const sn = pullSnap();
    if (sn) return sn.h;
    return Math.round((op.h0 + moved) * 100) / 100;
  };
  const commitOffset = () => {
    const dist = offsetDist();
    if (!op || !dist) return;
    const inner = offsetPolygon(op.face.outline, dist);
    if (!inner) return;
    setSketch((k) => {
      if (op.fromOutline) k.lines = addLoop(k.lines, op.face.outline);
      k.lines = addLoop(k.lines, inner);
    });
    setOp(null); setTyped("");
  };
  const commitPull = () => {
    const h = pullHeight();
    if (!op || h == null) return;
    const f = op.fromOutline ? null : op.face;
    if (f) { const st = faceStand(d, f); setSketch((k) => { k.solids = pushPull(k.solids, f, h, st.onRoof, "Wall / block", st.base); }); }
    // the roof itself: the building gets taller or lower
    else if (!d.building.ghost) update((q) => { q.building.floorHeight = Math.max(0.3, Math.round((h / Math.max(1, q.building.floors)) * 1000) / 1000); return q; });
    setOp(null); setTyped("");
  };
  useEffect(() => { setTyped(""); setSnapInfo(null); if (tool !== "select") setSelV(null); }, [tool]);
  const finishOutline = () => { setTyped(""); setSnapInfo(null); setTool("select"); };

  // drawing keys: type a length + Enter, Backspace = undo last corner, Enter / Esc = finish; Delete removes a selected corner
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (locked || (e.target as HTMLElement).closest("input,textarea,select")) return;
      // Move / Rotate: tap Ctrl (Option / Alt on a Mac) to copy instead of moving, as in SketchUp
      if ((tool === "move" || tool === "rotate") && (e.key === "Control" || e.key === "Alt") && !e.repeat) { e.preventDefault(); setCopyMode((c) => !c); return; }
      // Rectangle: tap Ctrl to draw it from its centre
      if (tool === "rect" && (e.key === "Control" || e.key === "Alt") && !e.repeat) { e.preventDefault(); setRectCentre((c) => !c); return; }
      if (e.ctrlKey || e.metaKey) return;
      const o = d.building.outline;
      if (isDraw(tool)) {
        const k = e.key;
        const kl = keyLetter(e);
        if (!typed && TOOL_KEYS[kl] && !(kl === " " && (chain || op || xf))) { e.preventDefault(); setTool(TOOL_KEYS[kl]); return; }
        if (k === "ArrowRight") { e.preventDefault(); setLock((x) => (x === "ew" ? null : "ew")); return; }
        if (k === "ArrowLeft") { e.preventDefault(); setLock((x) => (x === "ns" ? null : "ns")); return; }
        if (k === "ArrowUp" || k === "ArrowDown") { e.preventDefault(); setLock(null); return; }
        const ch = typedChar(e);
        if (ch && (/^[0-9.,;'"\-]$/.test(ch) || (typed && /^[a-z ]$/i.test(ch)) || (!typed && ch === "x" && lastCopy.current && !xf))) { e.preventDefault(); setTyped((t) => (t + ch).slice(0, 20)); return; }
        if (k === "Backspace") { e.preventDefault(); setTyped((t) => t.slice(0, -1)); return; }
        if (k === "Escape" && itemMv) { e.preventDefault(); putItem(itemMv, itemMv.base); setItemMv(null); setTyped(""); setLock(null); return; }
        if (k === "Escape") { e.preventDefault(); if (chain || op || xf || dimA || pt2 || typed) { setChain(null); setOp(null); setXf(null); setDimA(null); setPt2(null); setTyped(""); setLock(null); } else setTool("select"); return; }
        if (k === "Enter") {
          e.preventDefault();
          if (tool === "line" && chain) { const end = lineEnd(); if (end && typed) { setSketch((q) => { q.lines = addLine(q.lines, chain, end); }); setChain(end); setTyped(""); } else { setChain(null); setTyped(""); } }
          else if (tool === "rect" && chain) { const ab = rectAB(); if (ab && Math.abs(ab[1][0] - ab[0][0]) > 1e-3 && Math.abs(ab[1][1] - ab[0][1]) > 1e-3) setSketch((q) => { q.lines = addLoop(q.lines, rectLoop(ab[0], ab[1])); }); setChain(null); setTyped(""); }
          else if (tool === "polygon" && /^\s*\d+\s*s\s*$/i.test(typed)) { setPolySides(Math.max(3, Math.min(64, parseInt(typed, 10)))); setTyped(""); }
          else if (tool === "polygon" && chain) { const r = polyR(); if (r && r > 0.01 && pick) setSketch((q) => { q.lines = addLoop(q.lines, polygonLoop(chain, pick.p, r, polySides)); }); setChain(null); setTyped(""); }
          else if ((tool === "arc" || tool === "rrect" || tool === "protractor") && chain && !pt2 && pick && typed) { setPt2(secondAt(pick.p)); setTyped(""); }
          else if ((tool === "arc" || tool === "rrect" || tool === "protractor") && chain && pt2) commit3();
          else if (tool === "circle" && chain) { const r = circleR(); if (r && r > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, circleLoop(chain, r)); }); setChain(null); setTyped(""); }
          else if (tool === "offset" && op) commitOffset();
          else if (tool === "pushpull" && op) commitPull();
          else if (tool === "move" && itemMv) { if (hover) putItem(itemMv, itemTo(hover)); setItemMv(null); setTyped(""); setLock(null); }
          else if ((tool === "move" || tool === "rotate") && xf) commitXf();
          else if ((tool === "move" || tool === "rotate") && !xf) arrayCopies();
        }
        return;
      }
      if (tool === "select" && skSel && e.key === "Escape") { setSkSel(null); return; }
      if (tool === "outline") {
        const ch = typedChar(e);
        if (ch && (/^[0-9.'"\s]$/.test(ch) || (typed && /^[a-z]$/i.test(ch)))) { e.preventDefault(); setTyped((t) => (t + ch).slice(0, 14)); return; }
        if (e.key === "Backspace") {
          e.preventDefault();
          if (typed) setTyped((t) => t.slice(0, -1));
          else if (o.length) update((q) => { q.building.outline.pop(); return q; });
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const len = typed ? parseLen(typed, d.units) : null;
          if (len && o.length && hover) { const q2 = atLength(o[o.length - 1], hover, len); update((q) => { q.building.outline.push(q2); return q; }); setTyped(""); }
          else if (o.length >= 3) finishOutline();
          return;
        }
        if (e.key === "Escape") { if (o.length < 3) update((q) => { q.building.outline = []; return q; }); finishOutline(); }
        return;
      }
      if (tool === "select" && selV !== null && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        if (o.length > 3) update((q) => { q.building.outline.splice(selV, 1); return q; });
        setSelV(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Zoom to fit the roof when the page opens and whenever a new roof is drawn.
  const fit = useCallback(() => {
    const o: Pt[] = d.building.outline.length >= 2 ? d.building.outline : underlay ? [[underlay.site.x0, underlay.site.z0], [underlay.site.x1, underlay.site.z1]] : [];
    if (o.length < 2 || !box.current) return;
    const xs = o.map((q) => q[0]), zs = o.map((q) => q[1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...zs) - Math.min(...zs);
    const scale = Math.min(120, Math.max(1, Math.min(box.current.clientWidth / (w * 1.8 || 1), box.current.clientHeight / (h * 1.8 || 1))));
    setCam({ cx: (Math.max(...xs) + Math.min(...xs)) / 2, cz: (Math.max(...zs) + Math.min(...zs)) / 2, scale });
  }, [d.building.outline, underlay]);
  const fittedUnderlay = useRef(false); // zoom to the uploaded model once, not after every removed part
  useEffect(() => { if (underlay && !fittedUnderlay.current && d.building.outline.length < 3) { fittedUnderlay.current = true; fit(); } }, [underlay]); // eslint-disable-line react-hooks/exhaustive-deps
  const prevCount = useRef(-1);
  useEffect(() => {
    const n = d.building.outline.length;
    if ((prevCount.current === -1 && n >= 3) || (prevCount.current >= 0 && prevCount.current < 3 && n >= 3 && tool !== "outline")) fit();
    prevCount.current = n;
  }, [d.building.outline.length, fit, tool]);
  useEffect(() => { if (tool !== "measure") setMeasure(null); }, [tool]);

  const toM = useCallback((clientX: number, clientY: number): Pt => {
    const r = box.current!.getBoundingClientRect();
    return [cam.cx + (clientX - r.left - size.w / 2) / cam.scale, cam.cz + (clientY - r.top - size.h / 2) / cam.scale];
  }, [cam, size]);
  const far = Math.max(half, drawnReach(d, underlay)); // the middle of the view stays on the map piece (or on what is drawn)
  const keep = (v: number) => Math.min(far, Math.max(-far, v));
  const toS = (p: Pt): Pt => [size.w / 2 + (p[0] - cam.cx) * cam.scale, size.h / 2 + (p[1] - cam.cz) * cam.scale];

  // satellite tiles (never deeper than the imagery that exists here; deeper zoom enlarges the last level)
  const [maxZ, setMaxZ] = useState(19);
  useEffect(() => { let on = true; maxImageryZoom(tileUrl, d.site.lat, d.site.lng).then((z) => on && setMaxZ(z)); return () => { on = false; }; }, [tileUrl, d.site.lat, d.site.lng]);
  const zoom = Math.max(15, Math.min(maxZ, Math.round(Math.log2((2 * Math.PI * R * Math.cos((d.site.lat * Math.PI) / 180) * cam.scale) / 256))));
  const mpp = metersPerPixel(d.site.lat, zoom);
  const origin = mercator(d.site.lat, d.site.lng, zoom);
  const tiles: { key: string; url: string; left: number; top: number; px: number }[] = [];
  const lim = half / mpp; // map pixels from the site to the edge of the piece shown
  if (satellite > 0) {
    const hw = size.w / 2 / cam.scale, hh = size.h / 2 / cam.scale;
    const gx0 = origin.x + Math.max(-lim, (cam.cx - hw) / mpp), gx1 = origin.x + Math.min(lim, (cam.cx + hw) / mpp), gy0 = origin.y + Math.max(-lim, (cam.cz - hh) / mpp), gy1 = origin.y + Math.min(lim, (cam.cz + hh) / mpp);
    for (let tx = Math.floor(gx0 / 256); tx <= Math.floor(gx1 / 256); tx++) {
      for (let ty = Math.floor(gy0 / 256); ty <= Math.floor(gy1 / 256); ty++) {
        const [left, top] = toS([(tx * 256 - origin.x) * mpp, (ty * 256 - origin.y) * mpp]);
        tiles.push({ key: `${zoom}/${tx}/${ty}`, url: tileUrl.replace("{z}", String(zoom)).replace("{x}", String(tx)).replace("{y}", String(ty)), left, top, px: 256 * mpp * cam.scale });
      }
    }
  }

  function onDown(e: React.PointerEvent) {
    selectedOnDown.current = false;
    let p = toM(e.clientX, e.clientY);
    const t = (e.target as Element).closest("[data-h]") as HTMLElement | null;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (locked) { drag.current = { kind: "pan", sx: e.clientX, sz: e.clientY, ox: cam.cx, oz: cam.cz, moved: false }; return; } // view only: any drag pans
    if (tool === "outline") {
      if (e.button === 2) return;
      const o = d.building.outline;
      const s = inferPoint(o, p, cam.scale, snap, others());
      if (s.close) { finishOutline(); return; }
      const len = typed ? parseLen(typed, d.units) : null;
      p = len && o.length ? atLength(o[o.length - 1], s.p, len) : s.p;
      const last = o[o.length - 1];
      if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.02) return; // double click
      update((q) => { q.building.outline.push([p[0], p[1]]); return q; });
      setTyped("");
      return;
    }
    if (e.button === 1) { drag.current = { kind: "pan", sx: e.clientX, sz: e.clientY, ox: cam.cx, oz: cam.cz, moved: false }; return; }
    if (tool === "circle") {
      if (e.button === 2) return;
      const k = snapPoint(p, chain);
      if (!chain) { setChain(k.p); setTyped(""); return; }
      const r = circleR();
      if (r && r > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, circleLoop(chain, r)); });
      setChain(null); setTyped("");
      return;
    }
    if (tool === "polygon") {
      if (e.button === 2) return;
      const k = snapPoint(p, chain);
      if (!chain) { setChain(k.p); setTyped(""); return; }
      const r = polyR();
      if (r && r > 0.01) setSketch((q) => { q.lines = addLoop(q.lines, polygonLoop(chain, k.p, r, polySides)); });
      setChain(null); setTyped("");
      return;
    }
    if (tool === "arc" || tool === "rrect" || tool === "protractor") {
      if (e.button === 2) return;
      const k = snapPoint(p, pt2 ?? chain);
      if (!chain) { setChain(k.p); setTyped(""); return; }
      if (!pt2) { const q = secondAt(k.p); if (Math.hypot(q[0] - chain[0], q[1] - chain[1]) > 0.01) { setPt2(q); setTyped(""); } return; }
      commit3();
      return;
    }
    if (tool === "text") {
      if (e.button === 2) return;
      const at = snapPoint(p, null).p;
      const txt = window.prompt("Text for the note on the drawing:");
      if (txt && txt.trim()) setSketch((q) => { q.labels = [...(q.labels ?? []), { id: dimId(), at, text: txt.trim().slice(0, 120) }]; });
      return;
    }
    if (tool === "line" || tool === "rect") {
      if (e.button === 2) return;
      const k = snapPoint(p, chain);
      if (!chain) { setChain(k.p); setTyped(""); return; }
      if (tool === "line") {
        const end = lineEnd() ?? k.p;
        if (Math.hypot(end[0] - chain[0], end[1] - chain[1]) < 0.005) return;
        const closes = k.kind === "end" && !typed; // reached an existing corner: the loop is closed
        setSketch((q) => { q.lines = addLine(q.lines, chain, end); });
        setChain(closes ? null : end);
      } else {
        const [ra, rb] = rectAB() ?? [chain, k.p];
        if (Math.abs(rb[0] - ra[0]) > 1e-3 && Math.abs(rb[1] - ra[1]) > 1e-3) setSketch((q) => { q.lines = addLoop(q.lines, rectLoop(ra, rb)); });
        setChain(null);
      }
      setTyped("");
      return;
    }
    if (tool === "dim") {
      if (e.button === 2) return;
      const k = snapPoint(p, dimA);
      if (!dimA) { setDimA(k.p); return; }
      const a = dimA;
      if (Math.hypot(k.p[0] - a[0], k.p[1] - a[1]) > 0.005) setSketch((q) => { q.dims = [...(q.dims ?? []), { id: dimId(), a, b: k.p }]; });
      setDimA(null);
      return;
    }
    if (tool === "move" && !itemMv && !xf && (t?.dataset.h === "vertex" || t?.dataset.h === "mid")) {
      if (e.button === 2) return;
      if (t.dataset.h === "vertex") { const i = Number(t.dataset.i); setSelV(i); setSel(null); drag.current = { kind: "vertex", id: i, sx: p[0], sz: p[1], ox: 0, oz: 0, moved: false }; return; }
      // a side's middle: a new corner there, dragged
      const i = Number(t.dataset.i), o = d.building.outline, a = o[i], b = o[(i + 1) % o.length];
      update((q) => { q.building.outline.splice(i + 1, 0, [r2((a[0] + b[0]) / 2), r2((a[1] + b[1]) / 2)]); return q; });
      setSelV(i + 1); setSel(null);
      drag.current = { kind: "vertex", id: i + 1, sx: p[0], sz: p[1], ox: 0, oz: 0, moved: true };
      return;
    }
    if (tool === "move" && itemMv) {
      if (e.button === 2) return;
      putItem(itemMv, itemTo(p)); setItemMv(null); setTyped(""); setLock(null);
      return;
    }
    if (tool === "move" && !xf && !e.shiftKey && (t?.dataset.h === "block" || t?.dataset.h === "panel" || t?.dataset.h === "obstacle") && t.dataset.id) {
      // a structure or an object: pick it up
      if (e.button === 2) return;
      const id = t.dataset.id;
      const b = d.blocks.find((q) => q.id === id), o = d.obstacles.find((q) => q.id === id) ?? d.objects?.find((q) => q.id === id);
      if (b) { setItemMv({ kind: "block", id, base: p, ox: b.x, oz: b.z }); setSel({ kind: "block", id }); }
      else if (o) { setItemMv({ kind: "obstacle", id, base: p, ox: o.x, oz: o.z }); setSel({ kind: "obstacle", id }); }
      setTyped("");
      return;
    }
    if (tool === "move" || tool === "rotate") {
      if (e.button === 2) return;
      // Shift + click: pick several things first (a row of posts …), then click the base point / pivot
      if (e.shiftKey && (!xf || !xf.base)) {
        const g = grabAt(p);
        const add = g.line ? [g.line.a, g.line.b] : g.face ? [...g.face.outline, ...g.face.holes.flat()] : [];
        if (add.length) {
          const corners = [...(xf?.corners ?? []), ...add];
          setXf({ corners, lines: [...new Set([...(xf?.lines ?? []), ...(g.line ? [g.line.id] : linesOn(add))])], base: null, ref: null });
        }
        return;
      }
      if (!xf) {
        const g = grabAt(p);
        if (g.line) {
          const { a, b } = g.line;
          const nearA = Math.hypot(p[0] - a[0], p[1] - a[1]) < Math.hypot(p[0] - b[0], p[1] - b[1]);
          if (tool === "rotate") {
            // grab a line by one end: it turns about the other end
            const [end, pivot] = nearA ? [a, b] : [b, a];
            setXf({ corners: [end], lines: [g.line.id], base: pivot, ref: end });
          } else setXf({ corners: [a, b], lines: [g.line.id], base: snapPoint(p, null).p, ref: null });
        } else if (g.face) {
          setXf({ ...pickFace(g.face), base: tool === "move" ? snapPoint(p, null).p : null, ref: null });
        }
        setTyped("");
        return;
      }
      const k = snapPoint(p, xf.base);
      if (!xf.base) { setXf({ ...xf, base: k.p }); return; } // rotate: the pivot
      if (tool === "rotate" && !xf.ref) { if (Math.hypot(k.p[0] - xf.base[0], k.p[1] - xf.base[1]) > 0.01) setXf({ ...xf, ref: k.p }); return; }
      commitXf();
      return;
    }
    if (tool === "offset" || tool === "pushpull") {
      if (op) { if (tool === "offset") commitOffset(); else commitPull(); return; }
      const f = faceUnder(p);
      if (!f) return;
      if (tool === "pushpull" && f.fromOutline) {
        if (d.building.ghost) return; // the building is the uploaded model's
        setOp({ face: f, sy: e.clientY, h0: roofHeight(d), fromOutline: true }); setTyped(""); return;
      }
      const existing = sk.solids.find((x) => x.outline.length === f.outline.length && x.holes.length === f.holes.length && x.outline.every((q) => f.outline.some((w) => Math.abs(w[0] - q[0]) < 1e-3 && Math.abs(w[1] - q[1]) < 1e-3)));
      setOp({ face: f, sy: e.clientY, h0: existing?.h ?? 0, fromOutline: f.fromOutline });
      setTyped("");
      return;
    }
    if ((tool === "paint" || tool === "scale" || tool === "followme") && onPick) {
      if (e.button !== 0) return;
      // what is under the mouse: an object, a structure, a drawn block, a drawn face, the roof
      const kind = t?.dataset.h;
      if (kind === "obstacle" && t!.dataset.id) { onPick({ kind: "obstacle", id: t!.dataset.id }, p); return; }
      if ((kind === "block" || kind === "panel") && t!.dataset.id) { onPick({ kind: "struct", id: t!.dataset.id }, p); return; }
      if (kind === "object" && t!.dataset.id) { onPick({ kind: "object", id: t!.dataset.id }, p); return; }
      const solid = [...sk.solids].reverse().find((x) => x.h > 0.005 && inFace(p, x));
      if (solid) { onPick({ kind: "solid", id: solid.id }, p); return; }
      const f = faceAt(fs, p);
      if (f) { const st = faceStand(d, f); onPick({ kind: "face", outline: f.outline, holes: f.holes, onRoof: st.onRoof, base: st.base }, p); return; }
      if (d.building.outline.length >= 3 && pointInPolygon(p, d.building.outline)) { onPick({ kind: "roof" }, p); return; }
      onPick(null, p);
      drag.current = { kind: "pan", sx: e.clientX, sz: e.clientY, ox: cam.cx, oz: cam.cz, moved: false };
      return;
    }
    if (tool === "erase") {
      // a panel of a structure: the Eraser takes it out (or puts a taken-out one back)
      if (t?.dataset.h === "panel" && t.dataset.id && t.dataset.key) {
        const id = t.dataset.id, key = t.dataset.key;
        update((q) => {
          q.blocks = q.blocks.map((b) => {
            if (b.id !== id) return b;
            const s = new Set(b.removed ?? []);
            if (s.has(key)) s.delete(key); else s.add(key);
            return { ...b, removed: [...s] };
          });
          return q;
        });
        return;
      }
      const tol = 8 / cam.scale;
      const dim = (sk.dims ?? []).find((x) => onSegment(p, x.a, x.b).dist < tol);
      if (dim) { setSketch((q) => { q.dims = (q.dims ?? []).filter((x) => x.id !== dim.id); }); return; }
      const lab = (sk.labels ?? []).find((x) => Math.hypot(p[0] - x.at[0], p[1] - x.at[1]) < 14 / cam.scale);
      if (lab) { setSketch((q) => { q.labels = (q.labels ?? []).filter((x) => x.id !== lab.id); }); return; }
      const hit = sk.lines.map((l) => ({ l, d: onSegment(p, l.a, l.b).dist })).filter((x) => x.d < tol).sort((a, b) => a.d - b.d)[0];
      if (hit) { setSketch((q) => { q.lines = eraseLine(q.lines, hit.l.id); }); return; }
      const gd = (sk.guides ?? []).find((g) => onGuide(p, g).dist < tol);
      if (gd) { setSketch((q) => { q.guides = (q.guides ?? []).filter((x) => x.id !== gd.id); }); return; }
      const solid = [...sk.solids].reverse().find((x) => inFace(p, x));
      if (solid) setSketch((q) => { q.solids = q.solids.filter((x) => x.id !== solid.id); });
      return;
    }
    if (tool === "measure") { setMeasure((m) => (!m || m.b ? { a: p, b: null } : { a: m.a, b: p })); return; }
    if (tool.startsWith("place:")) {
      placeWithTool(tool, p, update, setSel, onPlace);
      setTool("select");
      return;
    }
    // Select only selects (a roof corner, an object, a structure); a drag pans the view. Moving, adding corners,
    // taking panels out … are done with their own tools (Move, Eraser …).
    const kind = t?.dataset.h;
    if (kind !== "vertex") setSelV(null);
    if (kind === "vertex") { setSelV(Number(t!.dataset.i)); setSel(null); }
    else if (kind === "obstacle") setSel({ kind: "obstacle", id: t!.dataset.id! });
    else if (kind === "block" || kind === "panel") setSel({ kind: "block", id: t!.dataset.id! });
    selectedOnDown.current = kind === "vertex" || kind === "obstacle" || kind === "block" || kind === "panel";
    drag.current = { kind: "pan", sx: e.clientX, sz: e.clientY, ox: cam.cx, oz: cam.cz, moved: false };
  }

  function onMove(e: React.PointerEvent) {
    const p = toM(e.clientX, e.clientY);
    if (locked && drag.current?.kind !== "pan") return;
    if (tool === "outline") { const s = inferPoint(d.building.outline, p, cam.scale, snap, others()); setSnapInfo(s); setHover(s.p); }
    else if (tool === "measure") setHover(p);
    else if (tool === "line" || tool === "rect" || tool === "circle" || tool === "dim" || tool === "polygon" || tool === "text") { setSnapInfo(null); const k = snapPoint(p, tool === "dim" ? dimA : chain); setPick(k); setHover(k.p); }
    else if (tool === "arc" || tool === "rrect" || tool === "protractor") { setSnapInfo(null); const k = snapPoint(p, pt2 ?? chain); setPick(k); setHover(k.p); }
    else if (tool === "move" && itemMv) { setSnapInfo(null); setPick(null); setHover(p); putItem(itemMv, itemTo(p)); }
    else if ((tool === "move" || tool === "rotate") && xf) { setSnapInfo(null); const k = snapPoint(p, xf.base); setPick(k); setHover(k.p); }
    else { setHover(p); setClientY(e.clientY); }
    const g = drag.current;
    if (!g) return;
    if (g.kind === "pan") {
      const dx = e.clientX - g.sx, dy = e.clientY - g.sz;
      if (Math.abs(dx) + Math.abs(dy) > 3) g.moved = true;
      setCam((c) => ({ ...c, cx: keep(g.ox - dx / c.scale), cz: keep(g.oz - dy / c.scale) }));
      return;
    }
    if (Math.hypot(p[0] - g.sx, p[1] - g.sz) * cam.scale > 3) g.moved = true;
    if (!g.moved) return;
    if (g.kind === "vertex") {
      // keep sides straight: line the corner up with its neighbours when close
      const i = g.id as number, o = d.building.outline, tol = 10 / cam.scale;
      let x = p[0], z = p[1];
      if (snap) for (const nb of [o[(i + o.length - 1) % o.length], o[(i + 1) % o.length]]) {
        if (!nb) continue;
        if (Math.abs(nb[0] - x) < tol) x = nb[0];
        if (Math.abs(nb[1] - z) < tol) z = nb[1];
      }
      update((q) => { q.building.outline[i] = [r2(x), r2(z)]; return q; });
    }
    else if (g.kind === "obstacle") update((q) => { q.obstacles = q.obstacles.map((o) => (o.id === g.id ? { ...o, x: r2(g.ox + p[0] - g.sx), z: r2(g.oz + p[1] - g.sz) } : o)); return q; });
    else update((q) => { q.blocks = q.blocks.map((b) => (b.id === g.id ? { ...b, x: r2(g.ox + p[0] - g.sx), z: r2(g.oz + p[1] - g.sz) } : b)); return q; });
  }

  function onUp() {
    const g = drag.current;
    drag.current = null;
    if (!g || g.moved) return;
    if (g.kind === "pan" && locked) return;
    if (g.kind === "pan" && selectedOnDown.current) { selectedOnDown.current = false; if (tool === "select") setSkSel(null); }
    else if (g.kind === "pan") { setSel(null); if (tool === "select") setSkSel(hover ? selectAt(hover) : null); }
    else if (g.kind === "block" && g.panel) {
      const key = g.panel;
      update((q) => {
        q.blocks = q.blocks.map((b) => {
          if (b.id !== g.id) return b;
          const s = new Set(b.removed ?? []);
          if (s.has(key)) s.delete(key); else s.add(key);
          return { ...b, removed: [...s] };
        });
        return q;
      });
    }
  }

  function onWheel(e: React.WheelEvent) {
    // zoom about the point under the mouse (worked out from the latest view, so quick trackpad scrolls don't drift)
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const sx = e.clientX - r.left - size.w / 2, sy = e.clientY - r.top - size.h / 2; // same frame as toM / toS
    const k = Math.exp(-(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) * 0.0015);
    setCam((c) => {
      const mx = c.cx + sx / c.scale, mz = c.cz + sy / c.scale;
      const scale = Math.min(120, Math.max(Number.isFinite(half) ? minPlanScale(far, size.w, size.h) : 0.5, c.scale * k));
      return { scale, cx: keep(mx - (mx - c.cx) * (c.scale / scale)), cz: keep(mz - (mz - c.cz) * (c.scale / scale)) };
    });
  }

  function onDrop(e: React.DragEvent) {
    if (locked) return;
    const t = e.dataTransfer.getData("text/evg-place"); // a tank, stair room, tree … dragged from the list
    if (t.startsWith("place:")) { e.preventDefault(); placeWithTool(t, toM(e.clientX, e.clientY), update, setSel, onPlace); setTool("select"); return; }
    const what = e.dataTransfer.getData("text/evg-block");
    if (!what) return;
    e.preventDefault();
    onPlace(what, toM(e.clientX, e.clientY));
  }

  const tf = `translate(${size.w / 2 - cam.cx * cam.scale} ${size.h / 2 - cam.cz * cam.scale}) scale(${cam.scale})`;
  const ol = d.building.outline;
  const edges = edgesOf(ol);
  const cursor = tool === "select" ? "cursor-grab" : "cursor-crosshair";
  const label = (p: Pt, text: string, key: string, color = "#111827") => {
    const [x, y] = toS(p);
    return (
      <text key={key} x={x} y={y} textAnchor="middle" dominantBaseline="middle" fontSize={11} fontWeight={700} fill={color}
        stroke="#ffffff" strokeWidth={3.5} paintOrder="stroke" style={{ pointerEvents: "none" }}>{text}</text>
    );
  };

  return (
    <div ref={box} className={`absolute inset-0 select-none overflow-hidden bg-slate-300 ${cursor}`} style={{ touchAction: "none" }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={onWheel}
      onContextMenu={(e) => { if (tool === "outline" && !locked) { e.preventDefault(); if (d.building.outline.length >= 3) finishOutline(); } }}
      onDoubleClick={() => { if (!locked && tool === "outline" && d.building.outline.length >= 3) finishOutline(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className="pointer-events-none absolute inset-0" style={Number.isFinite(half) ? { clipPath: `polygon(${[[-half, -half], [half, -half], [half, half], [-half, half]].map((q) => toS(q as Pt).map((v) => `${v}px`).join(" ")).join(",")})` } : undefined}>
      {tiles.map((t) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={t.key} src={t.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ left: t.left, top: t.top, width: t.px + 0.5, height: t.px + 0.5, opacity: satellite }} />
      ))}
      </div>
      <svg className="absolute inset-0 h-full w-full">
        <g transform={tf}>
          {underlay && <image href={underlay.url} x={underlay.x0} y={underlay.z0} width={underlay.x1 - underlay.x0} height={underlay.z1 - underlay.z0} preserveAspectRatio="none" pointerEvents="none" />}
          {ol.length >= 2 && (
            <polygon points={poly(ol)} fill={ol.length >= 3 ? "rgba(255,255,255,0.22)" : "none"} stroke="#facc15" strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeDasharray={tool === "outline" ? "6 4" : undefined} />
          )}
          {heat && <HeatLayer h={heat} />}
          {/* SketchUp-style drawing: faces, pushed blocks, edges */}
          {fs.map((f) => {
            const hot = (tool === "offset" || tool === "pushpull") && !op && hover && faceAt(fs, hover)?.key === f.key;
            const chosen = op?.face.key === f.key || (tool !== "select" && selFace?.key === f.key);
            return <path key={f.key} d={facePath(f)} fillRule="evenodd" fill={chosen ? "rgba(59,130,246,0.40)" : hot ? "rgba(59,130,246,0.25)" : "rgba(255,255,255,0.20)"} stroke="none" pointerEvents="none" />;
          })}
          {sk.solids.map((x) => (
            <path key={x.id} d={facePath(x)} fillRule="evenodd" fill={x.h >= 0 ? "rgba(120,113,108,0.62)" : "rgba(14,116,144,0.45)"} stroke="#44403c" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          ))}
          {skSel && (selLine ? <line x1={selLine.a[0]} y1={selLine.a[1]} x2={selLine.b[0]} y2={selLine.b[1]} stroke="#f97316" strokeWidth={6} strokeOpacity={0.7} vectorEffect="non-scaling-stroke" pointerEvents="none" />
            : selFace ? <path d={facePath(selFace)} fillRule="evenodd" fill="rgba(249,115,22,0.28)" stroke="#f97316" strokeWidth={3.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
            : skSel.t?.kind === "roof" && roofFace ? <polygon points={poly(roofFace.outline)} fill="rgba(249,115,22,0.12)" stroke="#f97316" strokeWidth={3.5} strokeDasharray="10 5" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null)}
          {sk.lines.map((l) => (
            <line key={l.id} x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke={tool === "erase" && hover && onSegment(hover, l.a, l.b).dist < 8 / cam.scale ? "#dc2626" : "#0f172a"}
              strokeWidth={tool === "erase" && hover && onSegment(hover, l.a, l.b).dist < 8 / cam.scale ? 3.5 : 1.6} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          ))}
          {(tool === "offset" || tool === "pushpull") && !op && hover && (() => {
            const f = faceUnder(hover);
            return f?.fromOutline ? <polygon points={poly(f.outline)} fill="rgba(59,130,246,0.18)" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null;
          })()}
          {tool === "offset" && op && (() => {
            const dist = offsetDist(), inner = dist ? offsetPolygon(op.face.outline, dist) : null;
            return inner ? <polygon points={poly(inner)} fill="none" stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null;
          })()}
          {(tool === "move" || tool === "rotate") && (() => {
            // what is picked (orange), and where it goes (dashed blue)
            const ids = new Set(xf ? xf.lines : (() => { if (!hover) return []; const g = grabAt(hover); return g.line ? [g.line.id] : g.face ? pickFace(g.face).lines : []; })());
            const f = xfMap(), set = new Set((xf?.corners ?? []).map((q) => `${q[0]},${q[1]}`));
            const m = (q: Pt): Pt => (f && set.has(`${q[0]},${q[1]}`) ? f(q) : q);
            const R0 = 34 / cam.scale;
            return (
              <>
                {sk.lines.filter((l) => ids.has(l.id)).map((l) => <line key={`h${l.id}`} x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke="#f97316" strokeWidth={3.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
                {f && sk.lines.filter((l) => (copyMode ? (x: boolean, y: boolean) => x && y : (x: boolean, y: boolean) => x || y)(set.has(`${l.a[0]},${l.a[1]}`), set.has(`${l.b[0]},${l.b[1]}`))).map((l) => { const a = m(l.a), b = m(l.b); return <line key={`p${l.id}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#2563eb" strokeWidth={2.2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" pointerEvents="none" />; })}
                {tool === "rotate" && xf?.base && (
                  <>
                    <circle cx={xf.base[0]} cy={xf.base[1]} r={R0} fill="rgba(37,99,235,0.08)" stroke="#2563eb" strokeWidth={1.2} vectorEffect="non-scaling-stroke" pointerEvents="none" />
                    {Array.from({ length: 24 }, (_, i) => { const a = (i * Math.PI) / 12, r1 = i % 6 === 0 ? R0 * 0.7 : R0 * 0.85; return <line key={`t${i}`} x1={xf.base![0] + Math.cos(a) * r1} y1={xf.base![1] + Math.sin(a) * r1} x2={xf.base![0] + Math.cos(a) * R0} y2={xf.base![1] + Math.sin(a) * R0} stroke="#2563eb" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />; })}
                    {(xf.ref ?? pick?.p) && <line x1={xf.base[0]} y1={xf.base[1]} x2={(xf.ref ?? pick!.p)[0]} y2={(xf.ref ?? pick!.p)[1]} stroke="#64748b" strokeWidth={1.2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
                    {xf.ref && f && <line x1={xf.base[0]} y1={xf.base[1]} x2={f(xf.ref)[0]} y2={f(xf.ref)[1]} stroke="#2563eb" strokeWidth={1.6} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
                  </>
                )}
                {tool === "move" && xf?.base && f && (() => { const to = f(xf.base); return <line x1={xf.base[0]} y1={xf.base[1]} x2={to[0]} y2={to[1]} stroke="#2563eb" strokeWidth={1.4} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />; })()}
              </>
            );
          })()}
          {tool === "line" && chain && (() => {
            const end = lineEnd();
            if (!end) return null;
            const g = snapInfo?.guides[0]?.kind;
            const col = lock === "ew" || g === "ew" ? "#ef4444" : lock === "ns" || g === "ns" ? "#22c55e" : "#0f172a";
            return <line x1={chain[0]} y1={chain[1]} x2={end[0]} y2={end[1]} stroke={col} strokeWidth={lock ? 3.5 : 2.2} vectorEffect="non-scaling-stroke" pointerEvents="none" />;
          })()}
          {tool === "rect" && chain && (() => {
            const ab = rectAB();
            return ab ? <polygon points={poly(rectLoop(ab[0], ab[1]))} fill="rgba(59,130,246,0.15)" stroke="#0f172a" strokeWidth={1.6} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null;
          })()}
          {tool === "circle" && chain && (() => {
            const r = circleR();
            return r ? <><circle cx={chain[0]} cy={chain[1]} r={r} fill="rgba(59,130,246,0.15)" stroke="#0f172a" strokeWidth={1.6} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              <line x1={chain[0]} y1={chain[1]} x2={chain[0] + r} y2={chain[1]} stroke="#64748b" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" pointerEvents="none" /></> : null;
          })()}
          {/* guide lines (Protractor): dashed, endless */}
          {(sk.guides ?? []).map((g) => {
            const dx = g.b[0] - g.a[0], dz = g.b[1] - g.a[1], l = Math.hypot(dx, dz) || 1, L = 400;
            const hot = tool === "erase" && hover && onGuide(hover, g).dist < 8 / cam.scale;
            return <line key={`g${g.id}`} x1={g.a[0] - (dx / l) * L} y1={g.a[1] - (dz / l) * L} x2={g.a[0] + (dx / l) * L} y2={g.a[1] + (dz / l) * L} stroke={hot ? "#dc2626" : "#0ea5e9"} strokeWidth={hot ? 2.5 : 1.2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
          })}
          {tool === "polygon" && chain && pick && (() => {
            const r = polyR();
            return r && r > 0.01 ? <polygon points={poly(polygonLoop(chain, pick.p, r, polySides))} fill="rgba(59,130,246,0.15)" stroke="#0f172a" strokeWidth={1.6} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null;
          })()}
          {(tool === "arc" || tool === "rrect" || tool === "protractor") && chain && (() => {
            const st = { stroke: "#0f172a", strokeWidth: 1.6, strokeDasharray: "5 3", vectorEffect: "non-scaling-stroke" as const, pointerEvents: "none" as const };
            if (!pt2) return pick ? <line x1={chain[0]} y1={chain[1]} x2={secondAt(pick.p)[0]} y2={secondAt(pick.p)[1]} {...st} /> : null;
            if (tool === "arc") { const b = third(); return <polyline points={poly(b != null ? arcPoints(chain, pt2, b) : [chain, pt2])} fill="none" {...st} />; }
            if (tool === "rrect") { const w = third(); return w != null ? <polygon points={poly(rotRectLoop(chain, pt2, w))} fill="rgba(59,130,246,0.15)" {...st} /> : null; }
            const deg = protDeg(), b = pick && deg != null ? protractorPoint(chain, pt2, pick.p, deg) : null, R = 40 / cam.scale;
            const t0 = Math.atan2(pt2[1] - chain[1], pt2[0] - chain[0]), t1 = b ? Math.atan2(b[1] - chain[1], b[0] - chain[0]) : t0;
            return (
              <g pointerEvents="none">
                <circle cx={chain[0]} cy={chain[1]} r={R} fill="rgba(14,165,233,0.08)" stroke="#0ea5e9" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                <line x1={chain[0]} y1={chain[1]} x2={chain[0] + Math.cos(t0) * R * 3} y2={chain[1] + Math.sin(t0) * R * 3} stroke="#0ea5e9" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
                {b && <line x1={chain[0]} y1={chain[1]} x2={chain[0] + Math.cos(t1) * R * 3} y2={chain[1] + Math.sin(t1) * R * 3} stroke="#0ea5e9" strokeWidth={1.6} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />}
              </g>
            );
          })()}
          {/* inference guides while drawing: dotted line to the point it lines up with (red = east–west, green = north–south) */}
          {(tool === "line" || tool === "rect" || tool === "circle" || tool === "dim" || ((tool === "move" || tool === "rotate") && xf)) && pick?.kind === "axis" && snapInfo?.guides.filter((g) => g.kind === "align").map((g, k) => {
            const level = Math.abs(g.from[1] - g.to[1]) < 1e-6;
            return (
              <g key={`ag${k}`} pointerEvents="none">
                <line x1={g.from[0]} y1={g.from[1]} x2={g.to[0]} y2={g.to[1]} stroke={level ? GUIDE.ew : GUIDE.ns} strokeWidth={1.6} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
                <circle cx={g.from[0]} cy={g.from[1]} r={5 / cam.scale} fill="none" stroke={level ? GUIDE.ew : GUIDE.ns} strokeWidth={2} vectorEffect="non-scaling-stroke" />
              </g>
            );
          })}
          {(tool === "line" || tool === "rect" || tool === "circle" || tool === "dim" || tool === "polygon" || tool === "arc" || tool === "rrect" || tool === "protractor" || tool === "text" || ((tool === "move" || tool === "rotate") && xf)) && pick && (
            pick.kind === "edge"
              ? <rect x={pick.p[0] - 4 / cam.scale} y={pick.p[1] - 4 / cam.scale} width={8 / cam.scale} height={8 / cam.scale} fill={PICK_COLOR.edge} stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
              : <circle cx={pick.p[0]} cy={pick.p[1]} r={(pick.kind === "free" ? 3 : 5.5) / cam.scale} fill={PICK_COLOR[pick.kind]} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {tool === "outline" && hover && ol.length > 0 && (() => {
            const len = typed ? parseLen(typed, d.units) : null;
            const end = len ? atLength(ol[ol.length - 1], hover, len) : hover;
            return (
              <>
                {snapInfo?.guides.map((g, k) => (
                  <line key={k} x1={g.from[0]} y1={g.from[1]} x2={g.to[0]} y2={g.to[1]} stroke={GUIDE[g.kind]} strokeWidth={g.kind === "align" ? 1.2 : 2.5}
                    strokeDasharray={g.kind === "align" ? "2 4" : undefined} vectorEffect="non-scaling-stroke" opacity={0.95} />
                ))}
                <line x1={ol[ol.length - 1][0]} y1={ol[ol.length - 1][1]} x2={end[0]} y2={end[1]} stroke="#facc15" strokeWidth={2} strokeDasharray={snapInfo?.guides.length ? undefined : "4 3"} vectorEffect="non-scaling-stroke" />
                <circle cx={end[0]} cy={end[1]} r={4 / cam.scale} fill={snapInfo?.close ? "#22c55e" : "#facc15"} stroke="#111827" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              </>
            );
          })()}
          {d.obstacles.map((o) => (
            <g key={o.id}>
              {/* keep-clear band used by the auto-fill */}
              {!o.ignore && o.onRoof && (o.clearance ?? 0.3) > 0.02 && !ROUND_KINDS.includes(o.kind) && (
                <polygon points={poly(obstacleCorners(o, o.clearance ?? 0.3))} fill="none" stroke="#38bdf8" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              )}
              {o.kind === "tree" && <TreeTop id={o.id} x={o.x} z={o.z} r={o.w / 2} species={o.species} />}
              {ROUND_KINDS.includes(o.kind) ? (
                <circle data-h="obstacle" data-id={o.id} cx={o.x} cy={o.z} r={o.w / 2} fill={o.kind === "tree" ? "rgba(0,0,0,0.001)" : "rgba(17,24,39,0.7)"}
                  stroke={sel?.id === o.id ? "#f97316" : "#fff"} strokeWidth={2} strokeDasharray={o.ignore ? "4 3" : undefined} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
              ) : (
                <polygon data-h="obstacle" data-id={o.id} points={poly(obstacleCorners(o))}
                  fill={o.kind === "walkway" ? "rgba(148,163,184,0.55)" : o.kind === "skylight" ? "rgba(56,189,248,0.45)" : o.ignore ? "rgba(234,179,8,0.2)" : o.onRoof ? "rgba(234,179,8,0.45)" : "rgba(168,85,247,0.35)"}
                  stroke={sel?.id === o.id ? "#f97316" : "#fff"} strokeWidth={2} strokeDasharray={o.ignore ? "4 3" : undefined} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
              )}
            </g>
          ))}
          {/* the picked things (Ctrl + click for more), orange */}
          {picks.map((t, i) => {
            const hl = { fill: "rgba(249,115,22,0.28)", stroke: "#f97316", strokeWidth: 3.5, vectorEffect: "non-scaling-stroke" as const, pointerEvents: "none" as const };
            if (t.kind === "solid") { const x = sk.solids.find((q) => q.id === t.id); return x ? <path key={i} d={facePath(x)} fillRule="evenodd" {...hl} /> : null; }
            if (t.kind === "face") return <path key={i} d={facePath(t)} fillRule="evenodd" {...hl} />;
            if (t.kind === "roof" || t.kind === "wall" || t.kind === "parapet") return d.building.outline.length >= 3 ? <polygon key={i} points={poly(d.building.outline)} {...hl} fill="rgba(249,115,22,0.12)" /> : null;
            if (t.kind === "struct") { const b = d.blocks.find((q) => q.id === t.id); return b ? <polygon key={i} points={poly(blockCorners(b, metas))} {...hl} /> : null; }
            const id = (t as { id: string }).id;
            const o = d.obstacles.find((q) => q.id === id);
            if (o) return ROUND_KINDS.includes(o.kind) ? <circle key={i} cx={o.x} cy={o.z} r={o.w / 2} {...hl} /> : <polygon key={i} points={poly(obstacleCorners(o))} {...hl} />;
            const ob = d.objects?.find((q) => q.id === id);
            if (!ob) return null;
            const w = (ob.size[0] * ob.scale[0]) / 2, dd = (ob.size[2] * ob.scale[2]) / 2, a = (ob.rot * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
            return <polygon key={i} points={poly(([[-w, -dd], [w, -dd], [w, dd], [-w, dd]] as Pt[]).map(([x, z]) => [ob.x + x * c - z * sn, ob.z + x * sn + z * c] as Pt))} {...hl} />;
          })}
          {/* objects from the library: their footprint, turned as placed */}
          {(d.objects ?? []).map((o) => {
            const w = (o.size[0] * o.scale[0]) / 2, dd = (o.size[2] * o.scale[2]) / 2, a = (o.rot * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
            const pts: Pt[] = [[-w, -dd], [w, -dd], [w, dd], [-w, dd]].map(([x, z]) => [o.x + x * c - z * sn, o.z + x * sn + z * c]);
            return (
              <g key={o.id}>
                <polygon data-h="obstacle" data-id={o.id} points={poly(pts)} fill={o.color ? `${o.color}99` : "rgba(20,184,166,0.35)"}
                  stroke={sel?.id === o.id ? "#f97316" : "#0f766e"} strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }}><title>{o.name}</title></polygon>
              </g>
            );
          })}
          {d.blocks.map((b) => <BlockShape key={b.id} b={b} d={d} metas={metas} selected={sel?.kind === "block" && sel.id === b.id} />)}
          {tool === "move" && ol.length >= 3 && edges.map((e) => (
            <rect key={`m${e.i}`} data-h="mid" data-i={e.i} x={(e.a[0] + e.b[0]) / 2 - 4 / cam.scale} y={(e.a[1] + e.b[1]) / 2 - 4 / cam.scale} width={8 / cam.scale} height={8 / cam.scale}
              fill="#fde68a" stroke="#111827" strokeWidth={1} vectorEffect="non-scaling-stroke" style={{ cursor: "copy" }}><title>Drag to add a corner here</title></rect>
          ))}
          {ol.map((q, i) => (
            <circle key={i} data-h="vertex" data-i={i} cx={q[0]} cy={q[1]} r={(selV === i ? 8 : 6) / cam.scale} fill={selV === i ? "#f97316" : i === 0 && tool === "outline" ? "#facc15" : "#fff"} stroke="#111827" strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
          ))}
          {/* dimensions kept on the drawing (and the one being placed) */}
          {[...(sk.dims ?? []), ...(tool === "dim" && dimA && pick ? [{ id: "new", a: dimA, b: pick.p }] : [])].map((x) => {
            const dx = x.b[0] - x.a[0], dz = x.b[1] - x.a[1], l = Math.hypot(dx, dz) || 1, t = 6 / cam.scale, nx = (-dz / l) * t, nz = (dx / l) * t;
            const hot = tool === "erase" && hover && onSegment(hover, x.a, x.b).dist < 8 / cam.scale;
            const col = hot ? "#dc2626" : "#db2777";
            return (
              <g key={`d${x.id}`} pointerEvents="none">
                <line x1={x.a[0]} y1={x.a[1]} x2={x.b[0]} y2={x.b[1]} stroke={col} strokeWidth={1.4} strokeDasharray={x.id === "new" ? "4 3" : undefined} vectorEffect="non-scaling-stroke" />
                {[x.a, x.b].map((q, i) => <line key={i} x1={q[0] - nx} y1={q[1] - nz} x2={q[0] + nx} y2={q[1] + nz} stroke={col} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />)}
              </g>
            );
          })}
          {measure && (measure.b || hover) && (
            <line x1={measure.a[0]} y1={measure.a[1]} x2={(measure.b ?? hover!)[0]} y2={(measure.b ?? hover!)[1]} stroke="#ec4899" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
          )}
        </g>
        {/* labels in screen space so they stay readable at any zoom */}
        {edges.map((e) => label([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], `${bearingName(e.side)} ${fmtLen(e.length, d.units)}`, `e${e.i}`))}
        {d.blocks.map((b) => {
          const c = blockCorners(b, metas);
          if (!c.length) return null;
          const issues = blockIssues(d, b, metas);
          return issues.length ? label([b.x, b.z], "⚠ " + issues[0], `w${b.id}`, "#b91c1c") : null;
        })}
        {tool === "outline" && hover && ol.length > 0 && (() => {
          const a = ol[ol.length - 1], len = typed ? parseLen(typed, d.units) : null, end = len ? atLength(a, hover, len) : hover;
          const l = Math.hypot(end[0] - a[0], end[1] - a[1]);
          return label([(a[0] + end[0]) / 2, (a[1] + end[1]) / 2], `${fmtLen(l, d.units)}${snapInfo?.angleTo != null ? `  ∠${snapInfo.angleTo}°` : ""}`, "rb", "#854d0e");
        })()}
        {(sk.labels ?? []).map((x) => { const [sx, sy] = toS(x.at); const hot = tool === "erase" && hover && Math.hypot(hover[0] - x.at[0], hover[1] - x.at[1]) < 14 / cam.scale; return (
          <g key={`lb${x.id}`} pointerEvents="none">
            <circle cx={sx} cy={sy} r={3} fill={hot ? "#dc2626" : "#7c3aed"} />
            <text x={sx + 6} y={sy - 6} fontSize={12} fontWeight={700} fill={hot ? "#dc2626" : "#4c1d95"} stroke="#ffffff" strokeWidth={3.5} paintOrder="stroke">{x.text}</text>
          </g>
        ); })}
        {tool === "polygon" && chain && (() => { const r = polyR(); return r ? label([chain[0], chain[1] - r - 12 / cam.scale], `${polySides} sides · radius ${fmtLen(r, d.units)} (type 8s + Enter for 8 sides)`, "pg", "#1e3a8a") : null; })()}
        {(tool === "arc" || tool === "rrect") && chain && pt2 && pick && (() => { const v = third(); return v != null ? label(pick.p, `${tool === "arc" ? "Bulge" : "Width"} ${fmtLen(Math.abs(v), d.units)}`, "a3", "#1e3a8a") : null; })()}
        {(tool === "arc" || tool === "rrect" || tool === "protractor") && chain && !pt2 && pick && label(pick.p, tool === "protractor" ? "Click along one side (the 0° arm)" : `${tool === "arc" ? "Chord" : "Side"} ${fmtLen(Math.hypot(secondAt(pick.p)[0] - chain[0], secondAt(pick.p)[1] - chain[1]), d.units)}`, "a2", "#1e3a8a")}
        {tool === "protractor" && chain && pt2 && pick && (() => { const a = protDeg(); return a != null ? label(pick.p, `${a}°${typed ? " (typed)" : ""} · click for a guide line`, "pr", "#0369a1") : null; })()}
        {[...(sk.dims ?? []), ...(tool === "dim" && dimA && pick ? [{ id: "new", a: dimA, b: pick.p }] : [])].map((x) => label([(x.a[0] + x.b[0]) / 2, (x.a[1] + x.b[1]) / 2], fmtLen(dimLen(x), d.units), `dl${x.id}`, "#be185d"))}
        {measure && (measure.b || hover) && (() => {
          const b = measure.b ?? hover!;
          return label([(measure.a[0] + b[0]) / 2, (measure.a[1] + b[1]) / 2], fmtLen(Math.hypot(b[0] - measure.a[0], b[1] - measure.a[1]), d.units), "m", "#be185d");
        })()}
        {sk.solids.map((x) => {
          const c: Pt = [x.outline.reduce((t, q) => t + q[0], 0) / x.outline.length, x.outline.reduce((t, q) => t + q[1], 0) / x.outline.length];
          const at: Pt = x.holes.length ? x.outline[0] : c;
          return label(at, `${x.h >= 0 ? "↑" : "↓"} ${fmtLen(Math.abs(x.h), d.units)}${x.base != null ? ` (on a block, from ${fmtLen(x.base, d.units)})` : ""}`, `s${x.id}`, "#292524");
        })}
        {(tool === "line" || tool === "pushpull" || tool === "erase") && sk.lines.length < 200 && sk.lines.map((l) => {
          const len = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
          return len * cam.scale > 60 ? label([(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2], fmtLen(len, d.units), `l${l.id}`, "#334155") : null;
        })}
        {tool === "line" && chain && (() => {
          const end = lineEnd();
          if (!end) return null;
          const l = Math.hypot(end[0] - chain[0], end[1] - chain[1]);
          const brg = ((Math.atan2(end[0] - chain[0], -(end[1] - chain[1])) * 180) / Math.PI + 360) % 360;
          return label([(chain[0] + end[0]) / 2, (chain[1] + end[1]) / 2], `${fmtLen(l, d.units)} · ${bearingName(brg)} ${Math.round(brg)}°`, "lb", "#1e3a8a");
        })()}
        {tool === "rect" && chain && (() => {
          const ab = rectAB();
          if (!ab) return null;
          const [a, end] = ab;
          return label([(a[0] + end[0]) / 2, (a[1] + end[1]) / 2 - (rectCentre ? 14 / cam.scale : 0)], `${rectCentre ? "From centre · " : ""}${isSquare(a, end) ? "Square " : ""}${fmtLen(Math.abs(end[0] - a[0]), d.units)} × ${fmtLen(Math.abs(end[1] - a[1]), d.units)}`, "rr", isSquare(a, end) ? "#047857" : "#1e3a8a");
        })()}
        {tool === "circle" && chain && (() => { const r = circleR(); return r ? label([chain[0] + r / 2, chain[1]], `Radius ${fmtLen(r, d.units)} · Ø ${fmtLen(2 * r, d.units)}`, "cr", "#1e3a8a") : null; })()}
        {(tool === "line" || tool === "rect" || tool === "circle" || tool === "dim" || ((tool === "move" || tool === "rotate") && xf)) && pick?.label && (() => {
          const [x, y] = toS(pick.p);
          return <text x={x + 12} y={y - 12} fontSize={11} fontWeight={700} fill={PICK_COLOR[pick.kind]} stroke="#fff" strokeWidth={3.5} paintOrder="stroke" style={{ pointerEvents: "none" }}>{pick.label}</text>;
        })()}
        {tool === "pushpull" && op && hover && (() => { const sn = pullSnap(), h = pullHeight() ?? 0; return label(hover, `${h >= 0 ? "↑" : "↓"} ${fmtLen(Math.abs(h), d.units)}${sn ? ` · same height as ${sn.name}` : ""}`, "pp", sn ? "#047857" : "#1e3a8a"); })()}
        {tool === "offset" && op && hover && (() => { const v = offsetDist() ?? 0; return label(hover, `Offset ${fmtLen(Math.abs(v), d.units)} ${v < 0 ? "outside" : "inside"}`, "of", "#1e3a8a"); })()}
        {tool === "rotate" && xf?.base && xf.ref && pick && (() => { const a = rotAngle() ?? 0; return label(pick.p, `${Math.abs(a)}° ${a >= 0 ? "⟳ clockwise" : "⟲ anticlockwise"}`, "ra", "#1e3a8a"); })()}
        {tool === "move" && xf?.base && pick && (() => { const to = moveTo(); return to ? label(to, `Move ${fmtLen(Math.hypot(to[0] - xf.base![0], to[1] - xf.base![1]), d.units)}`, "mv", "#1e3a8a") : null; })()}
      </svg>
      {tool === "dim" && (
        <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 max-lg:bottom-[140px] w-max max-w-[92%] -translate-x-1/2 rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-white shadow">
          {dimA ? "Click the second point — the dimension stays on the drawing" : "Dimension (D): click two points (snaps to corners, midpoints, centres). Erase it with the Eraser."}
        </div>
      )}
      {(tool === "line" || tool === "rect" || tool === "circle" || tool === "offset" || tool === "pushpull" || tool === "move" || tool === "rotate") && (
        <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 max-lg:bottom-[140px] w-max max-w-[92%] -translate-x-1/2 rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-white shadow">
          <span className="text-white/60">{tool === "rect" ? "Dimensions:" : tool === "circle" ? "Radius:" : tool === "offset" || tool === "move" ? "Distance:" : tool === "pushpull" ? "Height:" : tool === "rotate" ? "Angle:" : "Length:"}</span>{" "}
          <b className="font-mono">{typed || (tool === "rect" ? "type 5,3 (or 5 for a square)" : "type a number")}</b>{" "}
          <span className="text-white/60">({tool === "rotate" ? "degrees" : d.units === "ft" ? "feet" : d.units === "mm" ? "mm" : "metres"}) ↵</span>
          {lock && <span className="ml-2 rounded bg-white/15 px-1.5">{lock === "ew" ? "Locked east–west (→)" : "Locked north–south (←)"}</span>}
          {(tool === "move" || tool === "rotate") && copyMode && <span className="ml-2 rounded bg-emerald-500/90 px-1.5 font-semibold">＋ Copy</span>}
          {(tool === "move" || tool === "rotate") && xf?.other && (
            <span className="pointer-events-auto ml-2 inline-flex items-center gap-1" onPointerDown={(e) => e.stopPropagation()}>
              <span className="rounded bg-orange-500/90 px-1.5 font-semibold" data-xf-what>{xf.whole ? "Whole shape" : "Only this face"}</span>
              <button type="button" className="rounded bg-white/20 px-1.5 font-semibold hover:bg-white/30" data-xf-toggle
                onClick={() => setXf((x) => (x?.other ? { ...x, corners: x.other.corners, lines: x.other.lines, other: { corners: x.corners, lines: x.lines }, whole: !x.whole } : x))}>
                {xf.whole ? "Only this face" : "Whole shape"}
              </button>
            </span>
          )}
          {tool === "rect" && rectCentre && <span className="ml-2 rounded bg-violet-500/90 px-1.5 font-semibold">From centre</span>}
          <div className="mt-0.5 text-[11px] text-white/60">{tool === "line" ? "→ / ← lock an axis · Esc = stop" : tool === "rect" ? "Tap Ctrl to draw from the centre · Esc = cancel" : tool === "pushpull" ? (op ? "Move up or down, or type how far in that direction · point at another block to take its height · click / Enter to finish · Esc cancels" : "Click a face or the roof first (in 3D: grab it and drag)") : tool === "offset" ? (op ? "Mouse inside = offset inward, outside = outward; type a distance · click / Enter" : "Click a face (or the roof) first") : tool === "rotate" ? (!xf ? "Grab a line near the end that should turn (it turns about the other end), or click inside a face · Shift + click to pick several" : !xf.base ? "Click the point to turn about (Shift + click adds more)" : !xf.ref ? "Click where the angle starts from" : "Move round, or type degrees (e.g. 45) + Enter · snaps every 15° · tap Ctrl to copy") : tool === "move" ? (itemMv ? "Moving it — click where it goes, or type a distance + Enter · → / ← lock an axis · Esc puts it back" : !xf ? (lastCopy.current ? "Copied — type 3x + Enter for 3 in a row, or pick the next thing" : "Click a structure, an object, a line or inside a face to pick it up · drag a roof corner (or a yellow side-middle for a new corner) · Shift + click to pick several · tap Ctrl to copy") : !xf.base ? "Shift + click more, then click the point to move from" : "Move and click, or type a distance + Enter · → / ← lock an axis · tap Ctrl to copy") : "Esc = cancel"} · a unit typed with the number (m, mm, cm, ', ") wins</div>
        </div>
      )}
      {skSel && (selFace || selLine || skSel.t?.kind === "roof") && (
        <div className="absolute bottom-14 left-3 z-10 max-lg:bottom-[140px] w-max max-w-[calc(100%-5.5rem)] rounded-xl bg-white/95 px-3 py-2 text-xs shadow ring-1 ring-orange-300" onPointerDown={(e) => e.stopPropagation()}>
          <span className="font-semibold text-orange-600">Selected:</span>{" "}
          {selLine ? `Line · ${fmtLen(Math.hypot(selLine.b[0] - selLine.a[0], selLine.b[1] - selLine.a[1]), d.units)}`
            : skSel.t?.kind === "roof" ? "Roof"
            : skSel.t?.kind === "solid" ? `Block · ${fmtLen(Math.abs(sk.solids.find((x) => x.id === (skSel.t as { id: string }).id)?.h ?? 0), d.units)} high`
            : `Face · ${d.units === "ft" ? `${Math.round(selFace!.area * 10.7639)} ft²` : `${selFace!.area.toFixed(1)} m²`}${selFace!.holes.length ? ` (${selFace!.holes.length} hole${selFace!.holes.length > 1 ? "s" : ""})` : ""}`}
          <span className="ml-2 text-slate-500">— now pick a tool: P push/pull · M move · Q rotate · F offset · Delete removes · click empty space to clear</span>
          {selFace && !selFace.holes.length && skSel.t?.kind === "face" && <button className="ml-3 font-semibold text-brand-700" onClick={() => { update((q) => { q.building.outline = selFace.outline.map((x) => [x[0], x[1]] as Pt); return q; }); setSkSel(null); }}>Use as roof outline</button>}
          {(selFace || skSel.t?.kind === "roof") && <button className="ml-3 font-semibold text-brand-700" onClick={() => setTool("pushpull")}>Push/Pull…</button>}
          <button className="ml-3 font-semibold text-slate-500" onClick={() => setSkSel(null)}>✕</button>
        </div>
      )}
      {tool === "outline" && (
        <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 max-lg:bottom-[140px] -translate-x-1/2 rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-white shadow">
          <span className="text-white/60">Length:</span> <b className="font-mono">{typed || "type a number"}</b> {typed && <span className="text-white/60">↵ Enter</span>}
          <span className="ml-3 text-white/60">Backspace = remove last corner · Enter / right-click = finish · Esc = stop</span>
        </div>
      )}
      {tool === "select" && selV !== null && (
        <div className="absolute bottom-14 left-1/2 z-10 max-lg:bottom-[140px] -translate-x-1/2 rounded-xl bg-white/95 px-3 py-2 text-xs shadow ring-1 ring-black/10" onPointerDown={(e) => e.stopPropagation()}>
          Corner {selV + 1} selected · Move tool (M) drags it ·{" "}
          <button className="font-semibold text-red-600" disabled={ol.length <= 3} onClick={() => { update((q) => { q.building.outline.splice(selV, 1); return q; }); setSelV(null); }}>Delete corner</button>
          <span className="ml-2 text-slate-500">(or press Delete)</span>
        </div>
      )}
      <SketchToolbar tool={tool} setTool={setTool} units={d.units} setUnits={(u) => update((q) => { q.units = u; return q; })} />
      {/* north–south: the plan is always north-up (kept low, clear of the toolbars above) */}
      <div className="pointer-events-none absolute bottom-3 right-14 z-20 flex h-[4.5rem] w-9 flex-col items-center justify-between rounded-full bg-white/95 py-1 text-[11px] font-bold shadow ring-1 ring-black/10" data-north title="North is up on the plan">
        <span className="leading-none text-red-600">N</span>
        <svg viewBox="0 0 10 30" className="h-7 w-2.5" aria-hidden><path d="M5 0 L9 13 L5 11 L1 13 Z" fill="#dc2626" /><path d="M5 30 L1 17 L5 19 L9 17 Z" fill="#475569" /></svg>
        <span className="leading-none text-slate-600">S</span>
      </div>
      <ScaleBar scale={cam.scale} units={d.units} />
      <div className="absolute bottom-3 right-3 flex flex-col gap-1" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
        <button className="btn-secondary h-9 w-9 p-0" onClick={() => setCam((c) => ({ ...c, scale: Math.min(120, c.scale * 1.4) }))}>+</button>
        <button className="btn-secondary h-9 w-9 p-0" onClick={() => setCam((c) => ({ ...c, scale: Math.max(0.5, c.scale / 1.4) }))}>−</button>
        <button className="btn-secondary h-9 w-9 p-0 text-xs" title="Zoom to the roof" onClick={fit}>⌖</button>
      </div>
    </div>
  );
}

/** A tree seen from above: a lumpy crown of leafy clumps in mixed greens, lit from the south-east. */
function TreeTop({ id, x, z, r, species }: { id: string; x: number; z: number; r: number; species?: string }) {
  const sp = speciesOf(species);
  const fronds = useMemo(() => {
    if (sp?.form !== "palm" && sp?.form !== "fan-palm" && sp?.form !== "banana") return null;
    const n = sp.form === "fan-palm" ? 18 : 12;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + (i % 2) * 0.12, len = r * (0.85 + ((i * 37) % 10) / 70);
      const wd = sp.form === "palm" ? r * 0.16 : r * 0.3;
      const tx = Math.cos(a) * len, tz = Math.sin(a) * len, sx = -Math.sin(a) * wd, sz = Math.cos(a) * wd;
      return { d: `M0 0Q${tx * 0.5 + sx} ${tz * 0.5 + sz} ${tx} ${tz}Q${tx * 0.5 - sx} ${tz * 0.5 - sz} 0 0Z`, c: sp.greens?.[i % (sp.greens?.length ?? 1)] ?? "#4d7f2a" };
    });
  }, [sp, r]);
  const lobes = useMemo(() => {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    const rnd = () => ((h = (h * 1664525 + 1013904223) >>> 0) / 4294967296);
    const greens = sp?.greens ?? ["#2f6b2a", "#3b7d31", "#4a8a3a", "#5c9a45", "#2a5a25"];
    const out: { cx: number; cz: number; rr: number; c: string }[] = [];
    const n = 9 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.5, k = 0.45 + rnd() * 0.25;
      out.push({ cx: Math.cos(a) * r * k, cz: Math.sin(a) * r * k, rr: r * (0.38 + rnd() * 0.15), c: greens[Math.floor(rnd() * greens.length)] });
    }
    for (let i = 0; i < 4; i++) out.push({ cx: (rnd() - 0.5) * r * 0.5, cz: (rnd() - 0.5) * r * 0.5, rr: r * (0.35 + rnd() * 0.12), c: greens[Math.floor(rnd() * greens.length)] });
    if (sp?.flowers) for (const l of out) if (rnd() < 0.5) l.c = sp.flowers;
    return out;
  }, [id, r, sp]);
  if (fronds) return (
    <g pointerEvents="none" transform={`translate(${x} ${z})`}>
      <circle cx={r * 0.1} cy={r * 0.1} r={r * 0.8} fill="rgba(0,0,0,0.22)" />
      {fronds.map((f, i) => <path key={i} d={f.d} fill={f.c} stroke="#2a4a1a" strokeWidth={0.02} opacity={0.95} />)}
      <circle r={r * 0.08} fill="#6b5a3a" />
    </g>
  );
  return (
    <g pointerEvents="none">
      {sp?.form === "pot" && <circle cx={x} cy={z} r={r * 1.05} fill="#b5562e" />}
      <circle cx={x + r * 0.12} cy={z + r * 0.12} r={r * 0.95} fill="rgba(0,0,0,0.28)" />
      {lobes.map((l, i) => <circle key={i} cx={x + l.cx} cy={z + l.cz} r={l.rr} fill={l.c} opacity={0.92} />)}
      {lobes.slice(0, 6).map((l, i) => <circle key={`h${i}`} cx={x + l.cx - l.rr * 0.25} cy={z + l.cz - l.rr * 0.25} r={l.rr * 0.45} fill="#86c06a" opacity={0.35} />)}
    </g>
  );
}

/** The shade heat map as four coloured layers (one path per colour keeps the page light). */
function HeatLayer({ h }: { h: HeatMap }) {
  const paths = useMemo(() => {
    const by = new Map<string, string[]>();
    for (let j = 0; j < h.nz; j++) for (let i = 0; i < h.nx; i++) {
      const v = h.loss[j * h.nx + i];
      if (!(v >= 0)) continue;
      const c = heatColor(v);
      if (!by.has(c)) by.set(c, []);
      by.get(c)!.push(`M${(h.x0 + i * h.size).toFixed(2)} ${(h.z0 + j * h.size).toFixed(2)}h${h.size.toFixed(3)}v${h.size.toFixed(3)}h${(-h.size).toFixed(3)}z`);
    }
    return [...by.entries()];
  }, [h]);
  return <g opacity={0.5} pointerEvents="none">{paths.map(([c, d]) => <path key={c} d={d.join("")} fill={c} />)}</g>;
}

/** The drawing toolbar (left of the plan; over the 3D when only the 3D is shown). */
/** The tools each designer chose to show (saved to their account); null = all. */
export const ToolbarPrefs = createContext<{ shown: Tool[] | null; save: (tools: Tool[]) => void }>({ shown: null, save: () => {} });

type BarPlace = { x: number; y: number } | null;
const BAR_KEY = (where: string) => `studio-toolbar:${where}`;

export function SketchToolbar({ tool, setTool, units, setUnits, where = "plan" }: { tool: Tool; setTool: (t: Tool) => void; units: Units; setUnits: (u: Units) => void; where?: "plan" | "3d" }) {
  const prefs = useContext(ToolbarPrefs);
  const [edit, setEdit] = useState(false);
  const [open, setOpen] = useState(false); // phones: the tools open from one button, the drawing stays free
  const shut = open ? "" : "max-lg:hidden";
  const [pick, setPick] = useState<Set<Tool>>(new Set());
  // where the bar sits and which way it runs: moved by its grip, kept in this browser for each view
  const [at, setAt] = useState<BarPlace>(null);
  const [row, setRow] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(BAR_KEY(where)) ?? "null") as { x?: unknown; y?: unknown; row?: unknown } | null;
      if (v && typeof v.x === "number" && typeof v.y === "number") setAt({ x: v.x, y: v.y });
      if (v?.row === true) setRow(true);
    } catch { /* nothing kept */ }
  }, [where]);
  const keep = (p: BarPlace, r: boolean) => { try { localStorage.setItem(BAR_KEY(where), JSON.stringify({ ...(p ?? {}), row: r })); } catch { /* private mode */ } };
  // keep the bar inside its pane (also when the pane gets smaller)
  const inside = useCallback((p: { x: number; y: number }) => {
    const el = box.current, host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return p;
    // stay below the view buttons along the top (they can run to two lines)
    const h = host.getBoundingClientRect();
    let top = 4;
    document.querySelectorAll<HTMLElement>("[data-topbar]").forEach((t) => {
      const r = t.getBoundingClientRect();
      if (r.width && r.right > h.left && r.left < h.right) top = Math.max(top, r.bottom - h.top + 6);
    });
    return { x: Math.round(Math.max(4, Math.min(host.clientWidth - el.offsetWidth - 4, p.x))), y: Math.round(Math.max(top, Math.min(host.clientHeight - el.offsetHeight - 4, p.y))) };
  }, []);
  const placed = at !== null;
  useEffect(() => {
    if (!placed) return;
    const fit = () => setAt((p) => { if (!p) return p; const q = inside(p); return q.x === p.x && q.y === p.y ? p : q; });
    const t = setTimeout(fit, 0);
    window.addEventListener("resize", fit);
    return () => { clearTimeout(t); window.removeEventListener("resize", fit); };
  }, [placed, row, open, inside, prefs.shown]);
  const grab = (e: React.PointerEvent) => {
    const el = box.current, host = el?.offsetParent as HTMLElement | null;
    if (!el || !host || e.button !== 0) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const slide = (e: React.PointerEvent) => {
    const g = drag.current, host = box.current?.offsetParent as HTMLElement | null;
    if (!g || !host) return;
    const h = host.getBoundingClientRect();
    setAt(inside({ x: e.clientX - h.left - g.dx, y: e.clientY - h.top - g.dy }));
  };
  const drop = () => { if (!drag.current) return; drag.current = null; keep(at, row); redraw((n) => n + 1); };
  const reset = () => { setAt(null); setRow(false); try { localStorage.removeItem(BAR_KEY(where)); } catch { /* */ } };
  const turn = () => { const r = !row; setRow(r); keep(at, r); };
  const host = box.current?.offsetParent as HTMLElement | null;
  const onRight = !!at && !!host && at.x > host.clientWidth / 2;
  const list = SKETCH_TOOLBAR.filter((t) => t.tool === "select" || !prefs.shown || prefs.shown.includes(t.tool) || t.tool === tool);
  const two = list.length > 10;
  const tipAt = row ? "left-1/2 top-full mt-2 -translate-x-1/2" : onRight ? "right-full top-1/2 mr-2 -translate-y-1/2" : "left-full top-1/2 ml-2 -translate-y-1/2";
  return (
    <div ref={box} style={at ? { left: at.x, top: at.y } : undefined} data-toolbar={where}
      className={`absolute z-10 rounded-xl bg-white/95 p-1 shadow ring-1 ring-black/10 ${open ? "max-lg:z-[36]" : ""} ${at ? "" : row ? "left-1/2 top-16 -translate-x-1/2" : `left-3 top-1/2 -translate-y-1/2 max-lg:top-auto max-lg:translate-y-0 ${where === "3d" ? "max-lg:bottom-[84px]" : "max-lg:bottom-9"}`} ${row ? "flex items-center gap-1" : ""}`}
      onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <button type="button" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={() => { setOpen(!open); redraw((n) => n + 1); }}
        className="flex h-10 items-center gap-2 rounded-lg px-2.5 text-xs font-semibold text-slate-700 lg:hidden">
        <ToolIcon tool={tool} />{open ? "Close" : tool === "select" ? "Tools" : SKETCH_TOOLBAR.find((t) => t.tool === tool)?.name ?? "Tools"}<span aria-hidden>{open ? "▾" : "▴"}</span>
      </button>
      {/* the grip: drag it to move the bar anywhere; ↔ lays the bar flat; double-click puts it back */}
      <div className={`${shut} flex items-center justify-center gap-0.5 ${row ? "flex-col" : "mb-1"}`}>
        <div role="button" tabIndex={-1} aria-label="Move the toolbar" title="Drag to move the toolbar · double-click to put it back"
          onPointerDown={grab} onPointerMove={slide} onPointerUp={drop} onPointerCancel={drop} onDoubleClick={reset}
          className={`flex cursor-grab touch-none select-none items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 active:cursor-grabbing ${row ? "h-9 w-4" : "h-4 flex-1"}`}>
          <svg viewBox="0 0 16 6" className={row ? "h-1.5 w-4 rotate-90" : "h-1.5 w-4"} aria-hidden>{[2, 6, 10, 14].flatMap((x) => [1.5, 4.5].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.1" fill="currentColor" />))}</svg>
        </div>
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={turn} title={row ? "Stand the toolbar up" : "Lay the toolbar flat"} aria-label="Turn the toolbar"
          className={`flex items-center justify-center rounded-md text-[11px] leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-600 ${row ? "h-5 w-4" : "h-4 w-5"}`}>{row ? "↕" : "↔"}</button>
      </div>
      <div className={`${shut} ${row ? (two ? "grid grid-flow-col grid-rows-2 gap-0.5 max-sm:grid-rows-4" : "flex flex-row gap-0.5") : two ? "grid grid-cols-2 gap-0.5 max-lg:grid-cols-5" : "flex flex-col gap-0.5"}`}>
        {list.map((t) => (
          <div key={t.tool} className="group relative">
            <button onMouseDown={(e) => e.preventDefault()} onClick={() => { setTool(tool === t.tool && t.tool !== "select" ? "select" : t.tool); setOpen(false); }} aria-label={t.name}
              className={`flex h-9 w-9 items-center justify-center rounded-lg ${tool === t.tool ? "bg-brand-600 text-white" : "text-slate-700 hover:bg-slate-100"}`}><ToolIcon tool={t.tool} /></button>
            {/* the name comes up at once on hover (a browser tooltip waits a second) */}
            <span role="tooltip" className={`pointer-events-none invisible absolute ${tipAt} z-50 w-max max-w-[220px] rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] leading-snug text-white opacity-0 shadow-lg transition-opacity duration-75 group-hover:visible group-hover:opacity-100`}>
              <b>{t.name}</b> <kbd className="ml-1 rounded bg-white/20 px-1 font-sans text-[10px]">{t.key}</kbd>
              <span className="mt-0.5 block text-white/75">{t.tip}</span>
            </span>
          </div>
        ))}
      </div>
      <div className={`${shut} flex ${row ? "flex-col" : two ? "mt-1 flex-row" : "mt-1 flex-col"} items-center gap-0.5`}>
        <select value={units} onChange={(e) => { const u = e.target.value as Units; e.target.blur(); setUnits(u); }} title="Units for typed lengths" className="w-9 appearance-none rounded-md bg-slate-100 px-0 py-1 text-center text-[11px] font-bold">
          <option value="ft">ft</option><option value="m">m</option><option value="mm">mm</option>
        </select>
        <button type="button" onClick={() => { setPick(new Set(prefs.shown ?? SKETCH_TOOLBAR.map((t) => t.tool))); setEdit(true); }} title="Choose which tools show here (saved to your account)" aria-label="Choose tools"
          className="flex h-7 w-9 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100">⚙</button>
      </div>
      {edit && (
        <div role="dialog" aria-label="Choose your tools" className={`absolute z-50 w-64 rounded-xl bg-white p-3 text-xs shadow-xl ring-1 ring-slate-200 ${row ? "left-0 top-full mt-2" : onRight ? "right-full top-0 mr-2" : "left-full top-0 ml-2"}`}>
          <div className="mb-1 flex items-center justify-between"><b className="text-sm">Your toolbar</b><button onClick={() => setEdit(false)} aria-label="Close" className="rounded px-1.5 text-slate-500 hover:bg-slate-100">✕</button></div>
          <p className="mb-2 text-[11px] text-slate-500">Tick the tools you use. Only those show (in the plan and the 3D); the keys still work for all. Saved to your account.</p>
          <div className="grid max-h-72 grid-cols-1 gap-0.5 overflow-y-auto">
            {SKETCH_TOOLBAR.map((t) => (
              <label key={t.tool} className={`flex items-center gap-2 rounded-md px-1.5 py-1 ${t.tool === "select" ? "opacity-60" : "hover:bg-slate-50"}`}>
                <input type="checkbox" disabled={t.tool === "select"} checked={t.tool === "select" || pick.has(t.tool)}
                  onChange={(e) => setPick((s0) => { const n = new Set(s0); if (e.target.checked) n.add(t.tool); else n.delete(t.tool); return n; })} />
                <span className="text-slate-600"><ToolIcon tool={t.tool} /></span>{t.name} <kbd className="ml-auto rounded bg-slate-100 px-1 text-[10px]">{t.key}</kbd>
              </label>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <button className="rounded-lg bg-brand-600 px-2.5 py-1 font-semibold text-white" onClick={() => { prefs.save([...pick]); setEdit(false); }}>Save</button>
            <button className="rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-100" onClick={() => setPick(new Set(SKETCH_TOOLBAR.map((t) => t.tool)))}>All</button>
            <button className="rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-100" onClick={() => setPick(new Set(["select", "line", "rect", "move", "pushpull", "erase", "measure"] as Tool[]))}>Basic</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Toolbar pictures, drawn to be read at a glance (24 × 24, stroke icons). */
function ToolIcon({ tool }: { tool: Tool }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const g: Record<string, React.ReactNode> = {
    // a mouse pointer
    select: <path {...p} fill="currentColor" fillOpacity={0.15} d="M5 3l14 7.5-6.2 1.6 3.7 6.4-2.6 1.5-3.7-6.4L5.6 18z" />,
    line: <><path {...p} d="M4 20L20 4" /><circle cx="4" cy="20" r="2" fill="currentColor" /><circle cx="20" cy="4" r="2" fill="currentColor" /></>,
    rect: <rect {...p} x="3.5" y="6" width="17" height="12" rx="1" />,
    circle: <><circle {...p} cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /></>,
    move: <path {...p} d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />,
    rotate: <><path {...p} d="M20 12a8 8 0 1 1-2.4-5.7" /><path {...p} d="M20 4v4.5h-4.5" /></>,
    offset: <><rect {...p} x="3" y="3" width="18" height="18" rx="1" /><rect {...p} x="7.5" y="7.5" width="9" height="9" rx="0.5" strokeDasharray="2.5 2" /></>,
    pushpull: <><path {...p} d="M4 15l8 4 8-4-8-4z" /><path {...p} d="M12 3v8M9 6l3-3 3 3" /></>,
    erase: <><path {...p} d="M8.5 20H20M4.6 14.6l8.8-8.8a2 2 0 0 1 2.8 0l2.9 2.9a2 2 0 0 1 0 2.8L11.3 20H8.6l-4-4a1 1 0 0 1 0-1.4z" /><path {...p} d="M9 10l5 5" /></>,
    measure: <><rect {...p} x="2.5" y="8" width="19" height="8" rx="1.5" /><path {...p} d="M6.5 8v3M10 8v4M13.5 8v3M17 8v4" /></>,
    dim: <path {...p} d="M3 8v8M21 8v8M3 12h18M6 9l-3 3 3 3M18 9l3 3-3 3" />,
    arc: <><path {...p} d="M4 18a9 9 0 0 1 16 0" /><circle cx="4" cy="18" r="1.8" fill="currentColor" /><circle cx="20" cy="18" r="1.8" fill="currentColor" /></>,
    polygon: <path {...p} d="M12 3l8 4.6v8.8L12 21l-8-4.6V7.6z" />,
    rrect: <path {...p} d="M8 3l13 7-5 9-13-7z" />,
    protractor: <><path {...p} d="M3 18a9 9 0 0 1 18 0z" /><path {...p} d="M12 18L17 10M7.5 13.5l1 1M12 9v1.5M16.5 13.5l-1 1" /></>,
    text: <path {...p} d="M5 5h14M12 5v14M9 19h6" />,
    scale: <><rect {...p} x="3" y="11" width="10" height="10" rx="0.5" /><path {...p} d="M13 11l8-8M15 3h6v6" /><rect {...p} x="3" y="3" width="18" height="18" rx="1" strokeDasharray="2.5 2" /></>,
    followme: <><path {...p} d="M4 20V8a4 4 0 0 1 4-4h12" /><rect {...p} x="2" y="17" width="4" height="4" fill="currentColor" fillOpacity={0.3} /><path {...p} d="M17 1.5L20 4l-3 2.5" /></>,
    paint: <><path {...p} d="M5 11l6-6 8 8-6 6z" /><path {...p} d="M19 13c1.5 2 2 3 2 4a2 2 0 0 1-4 0c0-1 .5-2 2-4z" fill="currentColor" fillOpacity={0.3} /><path {...p} d="M8 8L3 3" /></>,
  };
  return <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>{g[tool] ?? null}</svg>;
}

function BlockShape({ b, d, metas, selected }: { b: Block; d: Design; metas: Record<string, TemplateMeta>; selected: boolean }) {
  const c = blockCorners(b, metas);
  if (!c.length) return null;
  const bad = blockIssues(d, b, metas).length > 0;
  const stroke = bad ? "#dc2626" : selected ? "#f97316" : "#93c5fd";
  return (
    <g>
      <polygon data-h="block" data-id={b.id} points={poly(c)} fill={selected ? "rgba(249,115,22,0.12)" : "rgba(30,58,138,0.10)"} stroke={stroke} strokeWidth={selected || bad ? 2.5 : 1.5} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
      {b.kind === "param"
        ? paramPanels(b).map((p) => (
          <polygon key={p.key} data-h="panel" data-id={b.id} data-key={p.key} points={poly(p.corners)}
            fill={p.removed ? "rgba(255,255,255,0.15)" : p.flip ? "rgba(37,99,235,0.85)" : "rgba(30,58,138,0.88)"} stroke={p.removed ? "#fff" : "#bfdbfe"} strokeWidth={1}
            strokeDasharray={p.removed ? "3 3" : undefined} vectorEffect="non-scaling-stroke" style={{ cursor: selected ? "pointer" : "move" }} />
        ))
        : null}
      {/* where the legs stand (selected raised structure): they must stay clear of anything it goes over */}
      {selected && b.kind === "param" && paramLegs(b).map(({ p }, i) => (
        <circle key={`leg${i}`} cx={p[0]} cy={p[1]} r={0.07} fill="#111827" stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
      ))}
      {b.kind === "library" && (metas[b.templateId] && (canRemoveModules(metas[b.templateId])
          // each module can be taken out (Eraser), like the panels of an adjustable one
          ? libraryModuleList(b, metas[b.templateId]).map((m) => (
            <polygon key={m.key} data-h="panel" data-id={b.id} data-key={m.key} points={poly(m.corners)}
              fill={m.removed ? "rgba(255,255,255,0.15)" : "rgba(30,58,138,0.88)"} stroke={m.removed ? "#fff" : "#bfdbfe"} strokeWidth={1}
              strokeDasharray={m.removed ? "3 3" : undefined} vectorEffect="non-scaling-stroke" style={{ cursor: selected ? "pointer" : "move" }} />
          ))
          : libraryModules(b, metas[b.templateId]).map((m, i) => (
            <polygon key={i} data-h="block" data-id={b.id} points={poly(m)} fill="rgba(30,58,138,0.88)" stroke="#bfdbfe" strokeWidth={1} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
          ))))}
    </g>
  );
}

function ScaleBar({ scale, units }: { scale: number; units: Units }) {
  const unitM = units === "ft" ? 0.3048 : 1;
  const target = 120 / scale / unitM;
  const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((n) => n >= target * 0.6) ?? 500;
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-white/90 px-2 py-1 text-[10px] font-medium">
      <div className="h-1.5 border-x-2 border-b-2 border-slate-800" style={{ width: nice * unitM * scale }} />
      {nice} {units === "ft" ? "ft" : "m"}
    </div>
  );
}
