"use client";
// Live 3D of the studio design: the building, obstructions and structures standing on the satellite photo
// of the site (free imagery tiles laid on the ground), sun at the real position for the chosen date and
// time with live shadows, structures with a problem shown in red, and a "structure only" view that hides
// the panels to inspect the mounting.
import { Suspense, type DragEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import type { Hit3, WallPlane } from "./draw3d";
import { Html, OrbitControls } from "@react-three/drei";
import { buildDesignScene, type LibraryModels } from "@/lib/design/build3d";
import { siteBox } from "@/lib/design/base";
import type { Design, TemplateMeta } from "@/lib/design/types";
import { faceStand, standAt, surfaceAt } from "@/lib/design/layout";
import { heatColor, type HeatMap } from "@/lib/scene/heatmap";
import { disposeHeat, isRoofHeat, roofHeatMesh } from "@/lib/scene/roofheat";
import { loadModel } from "@/lib/scene/load";
import { prepareModel } from "@/lib/scene/stage";
import { sunState } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { SatelliteGround } from "@/components/scene/SatelliteGround";
import type { HiddenSide } from "@/lib/design/hide-side";
import { dimLen, faces as sketchFaces, solidOf, type SketchDim } from "@/lib/design/sketch";
import { fmtLen, parseLen, type Units } from "@/lib/design/units";
import { editKey, type EditTarget } from "@/lib/design/tools3";
import { objectsFor, type ObjectModels } from "@/lib/design/objects3d";
import type { Pt } from "@/lib/design/types";
import { typedChar } from "./PlanView";
import { detectPanels, type Panel } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";

/** A panel that can be taken out of the design: a studio structure's panel, or a part of the uploaded model. */
export interface ShadedPanels { refs: { blockId: string; key: string }[]; basePaths: string[] }
const SHADE_OVER = new THREE.MeshBasicMaterial({ color: "#ef4444", transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

/**
 * Tape measure in the 3D (T): click two points anywhere on the model — roof, parapet top, a block, a structure, the
 * ground — and read the true distance with its upright and level parts (a parapet's height: click the roof by the
 * parapet, then its top edge). Corners and edges of what is under the mouse pull the point to them; straight up from
 * the first point locks to the blue (upright) axis. The last measurement stays until the next one; Esc clears it.
 */
function MeasureTool({ units, onInfo, angle = false, onSave }: { units: Units; onInfo: (t: string | null) => void; angle?: boolean;
  /** Dimension tool: each measurement is kept on the drawing (ends in 3D). A press-and-drag draws one too. */
  onSave?: (a: [number, number, number], b: [number, number, number]) => void }) {
  const { camera, gl, scene: world } = useThree();
  const controls = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  const saveRef = useRef(onSave); saveRef.current = onSave;
  const [a, setA] = useState<THREE.Vector3 | null>(null);
  const [b, setB] = useState<THREE.Vector3 | null>(null);
  const [c, setC] = useState<THREE.Vector3 | null>(null); // Protractor: the second arm
  const [armB, setArmB] = useState(false); // Protractor: the first arm is fixed
  const [done, setDone] = useState(false);
  const [snapName, setSnapName] = useState<string | null>(null);
  const st = useRef({ a, done, armB, angle }); st.current = { a, done, armB, angle };
  useEffect(() => { setA(null); setB(null); setC(null); setArmB(false); setDone(false); }, [angle]);
  useEffect(() => {
    const el = gl.domElement;
    const rc = new THREE.Raycaster();
    rc.params.Line = { threshold: 0.05 };
    const toScreen = (v: THREE.Vector3) => { const r = el.getBoundingClientRect(); const q = v.clone().project(camera); return { x: ((q.x + 1) / 2) * r.width + r.left, y: ((1 - q.y) / 2) * r.height + r.top }; };
    const pick = (ev: { clientX: number; clientY: number }): { p: THREE.Vector3; name: string } | null => {
      const r = el.getBoundingClientRect();
      rc.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = rc.intersectObjects(world.children, true).find((x) => {
        const m = x.object as THREE.Mesh;
        if (!m.isMesh || x.distance > 5000 || m.userData?.measure) return false;
        for (let n: THREE.Object3D | null = m; n; n = n.parent) if (!n.visible) return false;
        return true;
      });
      let p: THREE.Vector3, name = "On face";
      if (hit) {
        p = hit.point.clone();
        // the corners and edges of the triangle under the mouse (in the world)
        const g = (hit.object as THREE.Mesh).geometry as THREE.BufferGeometry;
        const pos = g.getAttribute("position");
        if (hit.face && pos) {
          const vs = [hit.face.a, hit.face.b, hit.face.c].map((k) => new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(hit.object.matrixWorld));
          const at = toScreen(p);
          let best: { v: THREE.Vector3; px: number } | null = null;
          for (const v of vs) { const s2 = toScreen(v), px = Math.hypot(s2.x - at.x, s2.y - at.y); if (px < 14 && (!best || px < best.px)) best = { v, px }; }
          if (best) { p = best.v.clone(); name = "Endpoint"; }
          else {
            for (let k = 0; k < 3; k++) {
              const line = new THREE.Line3(vs[k], vs[(k + 1) % 3]), q = new THREE.Vector3();
              line.closestPointToPoint(p, true, q);
              const s2 = toScreen(q);
              if (Math.hypot(s2.x - at.x, s2.y - at.y) < 8) { p = q; name = "On edge"; break; }
            }
          }
        }
      } else {
        const q = new THREE.Vector3();
        if (!rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), q)) return null;
        p = q; name = "On ground";
      }
      // straight up / down from the first point: lock to the upright (blue) axis
      const a0 = st.current.done || st.current.angle ? null : st.current.a;
      if (a0) {
        const flat = Math.hypot(p.x - a0.x, p.z - a0.z), up = Math.abs(p.y - a0.y);
        const sa = toScreen(a0), sp = toScreen(new THREE.Vector3(a0.x, p.y, a0.z)), sm = toScreen(p);
        if (up > 0.02 && (flat < 0.04 * up || Math.hypot(sp.x - sm.x, sp.y - sm.y) < 10) && Math.hypot(sa.x - sm.x, sa.y - sm.y) > 6) { p = new THREE.Vector3(a0.x, p.y, a0.z); name = "On blue axis (straight up)"; }
      }
      return { p, name };
    };
    let press: { x: number; y: number } | null = null;
    let drag: { from: THREE.Vector3; to: THREE.Vector3 } | null = null; // Dimension: press on a point and drag to the other end
    const r3v = (v: THREE.Vector3): [number, number, number] => [Math.round(v.x * 1000) / 1000, Math.round(v.y * 1000) / 1000, Math.round(v.z * 1000) / 1000];
    const save = (p: THREE.Vector3, q: THREE.Vector3) => { if (p.distanceTo(q) > 0.01) saveRef.current?.(r3v(p), r3v(q)); setA(null); setB(null); setDone(false); };
    const down = (ev: PointerEvent) => {
      if (ev.button !== 0 || ev.target !== el) return;
      press = { x: ev.clientX, y: ev.clientY };
      // Dimension with nothing started: the press is the first end, a drag pulls the dimension (the view stays still)
      if (saveRef.current && !ev.altKey && !ev.shiftKey && (!st.current.a || st.current.done)) {
        const k = pick(ev);
        if (!k) return;
        drag = { from: k.p, to: k.p };
        if (controls) controls.enabled = false;
      }
    };
    const up = (ev: PointerEvent) => {
      const pr = press; press = null;
      const dg = drag; drag = null;
      if (dg) {
        if (controls) controls.enabled = true;
        if (pr && Math.hypot(ev.clientX - pr.x, ev.clientY - pr.y) > 5) { save(dg.from, dg.to); return; }
      }
      if (!pr || ev.button !== 0 || Math.hypot(ev.clientX - pr.x, ev.clientY - pr.y) > 5) return; // a drag turns the view
      const k = dg ? { p: dg.from, name: "" } : pick(ev);
      if (!k) return;
      const { a: a0, done: d0, armB: ab, angle: an } = st.current;
      if (saveRef.current && a0 && !d0) { save(a0, k.p); return; } // second click: kept, ready for the next one
      if (!a0 || d0) { setA(k.p); setB(k.p); setC(null); setArmB(false); setDone(false); }
      else if (an && !ab) { setB(k.p); setArmB(true); setC(k.p); }
      else if (an) { setC(k.p); setDone(true); }
      else { setB(k.p); setDone(true); }
    };
    const move = (ev: PointerEvent) => {
      if (drag && ev.buttons & 1) {
        const k = pick(ev);
        if (k && Math.hypot(ev.clientX - (press?.x ?? ev.clientX), ev.clientY - (press?.y ?? ev.clientY)) > 5) { drag.to = k.p; if (!st.current.a) setA(drag.from); setB(k.p); setSnapName(k.name); }
        return;
      }
      if (ev.buttons || ev.target !== el) return;
      const k = pick(ev);
      el.style.cursor = "crosshair";
      setSnapName(k?.name ?? null);
      if (k && st.current.a && !st.current.done) { if (st.current.angle && st.current.armB) setC(k.p); else setB(k.p); }
    };
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape" && st.current.a) { drag = null; if (controls) controls.enabled = true; ev.stopImmediatePropagation(); setA(null); setB(null); setC(null); setArmB(false); setDone(false); } };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointermove", move);
    window.addEventListener("keydown", key, { capture: true });
    return () => {
      el.style.cursor = "";
      el.removeEventListener("pointerdown", down); el.removeEventListener("pointerup", up); el.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key, { capture: true });
      if (drag && controls) controls.enabled = true;
    };
  }, [camera, gl, world, controls]);
  const parts = a && b ? { all: a.distanceTo(b), up: b.y - a.y, flat: Math.hypot(b.x - a.x, b.z - a.z) } : null;
  const f = (v: number) => fmtLen(Math.abs(v), units);
  // Protractor: the true angle at a between a→b and a→c, and how steep the second arm is (its tilt from level)
  const ang = angle && a && b && c && armB && b.distanceTo(a) > 1e-3 && c.distanceTo(a) > 1e-3
    ? { deg: Math.round(THREE.MathUtils.radToDeg(b.clone().sub(a).angleTo(c.clone().sub(a))) * 10) / 10,
        tilt: Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.abs(c.y - a.y), Math.hypot(c.x - a.x, c.z - a.z))) * 10) / 10 }
    : null;
  useEffect(() => {
    if (angle) {
      if (!a) { onInfo(`📐 Protractor — click the corner of the angle (e.g. where the panel meets the roof)${snapName ? ` · ${snapName}` : ""} · drag turns the view`); return; }
      if (!armB) { onInfo(`📐 Click along the first side (e.g. along the roof)${snapName ? ` · ${snapName}` : ""}`); return; }
      onInfo(ang ? `📐 ${ang.deg}°  ·  second side is ${ang.tilt}° from level${done ? " — click to measure again · Esc clears" : ` — click along the second side (e.g. up the panel)${snapName ? ` · ${snapName}` : ""}`}` : "📐 Click along the second side");
      return;
    }
    if (onSave) {
      if (!a) { onInfo(`📏 Dimension — click a point (a pillar top, a corner, the roof, the ground) then the other end, or press and drag from one end to the other${snapName ? ` · ${snapName}` : ""} · it is kept on the drawing; ✕ on its label deletes it · turn the view: wheel-button drag, or Alt + drag`); return; }
      if (!parts) return;
      onInfo(`📏 ${f(parts.all)}  ·  ↕ upright ${parts.up >= 0 ? "+" : "−"}${f(parts.up)}  ·  ↔ level ${f(parts.flat)} — click (or let go at) the other end${snapName ? ` · ${snapName}` : ""} · Esc cancels`);
      return;
    }
    if (!a) { onInfo(`📏 Measure — click the first point (roof, parapet, block, structure, ground)${snapName ? ` · ${snapName}` : ""} · drag turns the view`); return; }
    if (!parts) return;
    onInfo(`📏 ${f(parts.all)}  ·  ↕ upright ${parts.up >= 0 ? "+" : "−"}${f(parts.up)}  ·  ↔ level ${f(parts.flat)}${done ? " — click to measure again · Esc clears" : ` — click the second point${snapName ? ` · ${snapName}` : ""}`}`);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onInfo(null), [onInfo]);
  const lineObj = useMemo(() => {
    if (!a || !b) return null;
    const g = new THREE.Group();
    if (angle) {
      const mkA = (pts: THREE.Vector3[]) => { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: "#0ea5e9", depthTest: false })); l.renderOrder = 20; return l; };
      g.add(mkA([a, b]));
      if (c && armB) g.add(mkA([a, c]));
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), new THREE.MeshBasicMaterial({ color: "#0284c7", depthTest: false }));
      m.position.copy(a); m.renderOrder = 21; g.add(m);
      g.traverse((o) => { o.userData.measure = true; o.raycast = () => {}; });
      return g;
    }
    const mk = (pts: THREE.Vector3[], color: string, dashed = false) => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.15, gapSize: 0.1, depthTest: false }) : new THREE.LineBasicMaterial({ color, depthTest: false });
      const l = new THREE.Line(geo, m);
      if (dashed) l.computeLineDistances();
      l.renderOrder = 20; l.userData.measure = true;
      return l;
    };
    g.add(mk([a, b], "#f97316"));
    const corner = new THREE.Vector3(a.x, b.y, a.z);
    if (Math.abs(b.y - a.y) > 0.01 && Math.hypot(b.x - a.x, b.z - a.z) > 0.01) { g.add(mk([a, corner], "#2563eb", true)); g.add(mk([corner, b], "#16a34a", true)); }
    for (const p of [a, b]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), new THREE.MeshBasicMaterial({ color: "#ea580c", depthTest: false }));
      m.position.copy(p); m.renderOrder = 21; m.userData.measure = true; g.add(m);
    }
    g.traverse((o) => { o.userData.measure = true; o.raycast = () => {}; });
    return g;
  }, [a, b, c, armB, angle]);
  if (angle) return lineObj ? (
    <>
      <primitive object={lineObj} />
      {ang && <Html position={a!} center style={{ pointerEvents: "none" }} zIndexRange={[20, 0]}><div className="-translate-y-5 whitespace-nowrap rounded-md bg-sky-900/90 px-2 py-1 text-[11px] font-semibold text-white shadow">{ang.deg}°</div></Html>}
    </>
  ) : null;
  if (!lineObj || !parts || parts.all < 0.005) return lineObj ? <primitive object={lineObj} /> : null;
  const mid = a!.clone().add(b!).multiplyScalar(0.5);
  return (
    <>
      <primitive object={lineObj} />
      <Html position={mid} center style={{ pointerEvents: "none" }} zIndexRange={[20, 0]}>
        <div className="whitespace-nowrap rounded-md bg-slate-900/90 px-2 py-1 text-[11px] font-semibold text-white shadow">
          {f(parts.all)}{Math.abs(parts.up) > 0.01 && parts.flat > 0.01 && <span className="font-normal text-white/75"> · ↕ {f(parts.up)} · ↔ {f(parts.flat)}</span>}
          {Math.abs(parts.up) > 0.01 && parts.flat <= 0.01 && <span className="font-normal text-white/75"> upright</span>}
        </div>
      </Html>
    </>
  );
}

/**
 * The saved dimensions in the 3D: a pink line with its ends and the length on a label. Drawn in the 3D they keep their
 * heights (up a pillar, along a parapet top); from the plan they lie on what is under them. ✕ deletes one.
 */
function Dims3D({ dims, d, units, onDelete }: { dims: SketchDim[]; d: Design; units: Units; onDelete?: (id: string) => void }) {
  const items = useMemo(() => dims.map((x) => {
    const a = new THREE.Vector3(x.a[0], x.ya ?? surfaceAt(d, x.a) + 0.05, x.a[1]), b = new THREE.Vector3(x.b[0], x.yb ?? surfaceAt(d, x.b) + 0.05, x.b[1]);
    return { id: x.id, a, b, mid: a.clone().add(b).multiplyScalar(0.5), len: dimLen({ ...x, ya: a.y, yb: b.y }) };
  }), [dims, d]);
  const obj = useMemo(() => {
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: "#be185d", depthTest: false });
    const dot = new THREE.MeshBasicMaterial({ color: "#be185d", depthTest: false });
    const ball = new THREE.SphereGeometry(0.045, 10, 6);
    for (const it of items) {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([it.a, it.b]), mat);
      l.renderOrder = 19; g.add(l);
      for (const p of [it.a, it.b]) { const m = new THREE.Mesh(ball, dot); m.position.copy(p); m.renderOrder = 19; g.add(m); }
    }
    g.name = "Dimensions";
    g.traverse((o) => { o.userData.measure = true; o.raycast = () => {}; });
    return g;
  }, [items]);
  // the labels (HTML over the canvas) wait until the canvas is on the page: made before that, they never show
  const gl = useThree((st) => st.gl);
  const [ready, setReady] = useState(false);
  useFrame(() => { if (!ready && gl.domElement.isConnected && gl.domElement.parentNode) setReady(true); });
  if (!items.length) return null;
  return (
    <>
      <primitive object={obj} />
      {ready && items.map((it) => (
        <Html key={it.id} position={it.mid} center zIndexRange={[18, 0]} style={{ pointerEvents: "none" }}>
          <div className="flex items-center gap-1 whitespace-nowrap rounded-md bg-pink-700/90 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow" data-dim3d={it.id}>
            {fmtLen(it.len, units)}
            {onDelete && (
              <button type="button" aria-label="Delete this dimension" title="Delete this dimension" data-dim-del
                className="pointer-events-auto -mr-0.5 rounded bg-white/20 px-1 leading-4 hover:bg-white/40"
                onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onDelete(it.id); }}>✕</button>
            )}
          </div>
        </Html>
      ))}
    </>
  );
}

/** Standard views (SketchUp's Scenes → Standard views): top, front (from the south), 3D. */
function ViewSetter({ cmd, c, r }: { cmd: { v: "top" | "front" | "iso"; n: number } | null; c: THREE.Vector3; r: number }) {
  const { camera, controls } = useThree() as unknown as { camera: THREE.PerspectiveCamera; controls: { target: THREE.Vector3; update: () => void } | null };
  useEffect(() => {
    if (!cmd) return;
    const p = cmd.v === "top" ? [c.x, c.y + r * 2.6, c.z + 0.01] : cmd.v === "front" ? [c.x, c.y + r * 0.35, c.z + r * 2.6] : [c.x + r * 1.6, c.y + r * 1.5, c.z + r * 2.3];
    camera.position.set(p[0], p[1], p[2]);
    if (controls) { controls.target.set(c.x, cmd.v === "top" ? c.y : c.y * 0.4, c.z); controls.update(); } else camera.lookAt(c);
  }, [cmd]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** What a Push/Pull in the 3D view grabs. */
export type PullTarget =
  | { kind: "solid"; id: string }
  | { kind: "roof" }
  | { kind: "face"; outline: Pt[]; holes: Pt[][]; onRoof: boolean; base?: number }
  /** A solar structure: pulling it raises or lowers just the structure (its clear height), never the building. */
  | { kind: "struct"; id: string }
  /** A tank, stair room, tree … : grabbed in the 3D it moves to where the mouse points (it is never pulled). */
  | { kind: "obstacle"; id: string };
/** Select tool: what is picked (in the plan or the 3D) — a block, the roof, a drawn face, or a plan line. The next tool works on it. */
export type SkSel = { from: "plan" | "3d"; t: PullTarget | null; line?: string } | null;
/** A height the pull can lock to (SketchUp inference): another block's top, the roof, the parapet, the ground … */
export interface HeightRef { y: number; name: string; id?: string }
export interface PullHandlers {
  /** Sliding a solar structure across the ground / roof by hand in the 3D (like the plan's drag). */
  slide?: { start: (id: string, kind?: "struct" | "obstacle") => boolean; to: (dx: number, dz: number) => void; end: (commit: boolean) => void };
  /** Starts a pull; says where the pulled top is now and which heights it can lock to. */
  start: (t: PullTarget) => { top: number; refs: HeightRef[] } | null;
  move: (delta: number) => void;
  end: (commit: boolean) => void;
}
/** The id a hovered part answers to in the height list: a block, the roof or the parapet. */
function refIdOf(o: THREE.Object3D | null): string | null {
  for (let n = o; n; n = n.parent) {
    if (typeof n.userData?.solidId === "string") return n.userData.solidId;
    if (n.name.startsWith("Parapet")) return "parapet";
    if (n.userData?.pull === "roof") return "roof";
  }
  return null;
}

/** A Text-tool note in the 3D: a sprite that always faces the camera and keeps its size on screen (no page elements, so
 *  switching views never trips over them). */
function LabelSprite({ text, at }: { text: string; at: [number, number, number] }) {
  const { tex, w, h } = useMemo(() => {
    const c = document.createElement("canvas"), g = c.getContext("2d")!;
    const font = "600 26px system-ui, sans-serif";
    g.font = font;
    const tw = Math.ceil(g.measureText(text).width) + 20;
    c.width = tw; c.height = 40;
    g.font = font;
    g.fillStyle = "rgba(76,29,149,0.88)";
    g.beginPath(); g.roundRect(0, 0, tw, 40, 8); g.fill();
    g.fillStyle = "#fff"; g.textBaseline = "middle"; g.fillText(text, 10, 21);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return { tex: t, w: tw, h: 40 };
  }, [text]);
  useEffect(() => () => tex.dispose(), [tex]);
  const k = 0.00055; // screen size (sizeAttenuation off)
  return (
    <sprite position={at} scale={[w * k, h * k, 1]} renderOrder={20}>
      <spriteMaterial map={tex} sizeAttenuation={false} depthTest={false} transparent />
    </sprite>
  );
}

/** What Paint / Scale / Follow Me clicked on in the 3D. */
function editTargetOf(o: THREE.Object3D | null): EditTarget | null {
  for (let n = o; n; n = n.parent) {
    if (typeof n.userData?.obstacleId === "string") return { kind: "obstacle", id: n.userData.obstacleId };
    if (typeof n.userData?.objectId === "string") return { kind: "object", id: n.userData.objectId };
    if (typeof n.userData?.blockId === "string") return { kind: "struct", id: n.userData.blockId };
    if (typeof n.userData?.solidId === "string") return { kind: "solid", id: n.userData.solidId };
    if (n.userData?.pullFace) return { kind: "face", ...(n.userData.pullFace as { outline: Pt[]; holes: Pt[][]; onRoof: boolean; base?: number }) };
    const part = n.userData?.part;
    if (part === "roof" || part === "wall" || part === "parapet") return { kind: part };
  }
  return null;
}

/** Paint bucket, Scale, Follow Me in the 3D: a click (not a drag — that still orbits) picks what is under the mouse. */
function PickTool({ root, onPick }: { root: () => THREE.Object3D | null; onPick: (t: EditTarget | null, at: Pt | null) => void }) {
  const { camera, gl } = useThree();
  const pickRef = useRef(onPick); pickRef.current = onPick;
  useEffect(() => {
    const el = gl.domElement;
    const rc = new THREE.Raycaster();
    let press: { x: number; y: number } | null = null;
    const down = (ev: PointerEvent) => { press = ev.button === 0 ? { x: ev.clientX, y: ev.clientY } : null; };
    const up = (ev: PointerEvent) => {
      const pr = press; press = null;
      if (!pr || ev.target !== el || Math.hypot(ev.clientX - pr.x, ev.clientY - pr.y) > 5) return;
      const r = el.getBoundingClientRect();
      rc.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
      const ro = root();
      const hits = ro ? rc.intersectObject(ro, true).filter((x) => !(x.object as unknown as THREE.Line).isLine) : [];
      for (const h of hits) {
        let vis = true;
        for (let n: THREE.Object3D | null = h.object; n; n = n.parent) if (!n.visible) vis = false;
        const t = vis ? editTargetOf(h.object) : null;
        if (t) { pickRef.current(t, [Math.round(h.point.x * 100) / 100, Math.round(h.point.z * 100) / 100]); return; }
      }
      pickRef.current(null, null);
    };
    el.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("pointerup", up);
    el.style.cursor = "crosshair";
    return () => { el.removeEventListener("pointerdown", down, { capture: true }); window.removeEventListener("pointerup", up); el.style.cursor = ""; };
  }, [camera, gl, root]);
  return null;
}

function pullTargetOf(o: THREE.Object3D | null): PullTarget | null {
  for (let n = o; n; n = n.parent) {
    if (typeof n.userData?.obstacleId === "string") return { kind: "obstacle", id: n.userData.obstacleId };
    // a library object moves (and is picked) like a tank or a stair room
    if (typeof n.userData?.objectId === "string") return { kind: "obstacle", id: n.userData.objectId };
    if (typeof n.userData?.blockId === "string") return { kind: "struct", id: n.userData.blockId };
    if (typeof n.userData?.solidId === "string") return { kind: "solid", id: n.userData.solidId };
    if (n.userData?.pullFace) return { kind: "face", ...(n.userData.pullFace as { outline: Pt[]; holes: Pt[][]; onRoof: boolean; base?: number }) };
    if (n.userData?.pull === "roof") return { kind: "roof" };
  }
  return null;
}

/**
 * SketchUp's Push/Pull in 3D: press on a block, the roof or a drawn face and drag up or down (or click, move,
 * click). Type a distance while pulling and press Enter: it goes that far in the direction you were pulling.
 * Esc puts it back. Orbiting still works when you press on anything else.
 */
function PullTool({ active, raise = false, moving = false, root, units, h, onInfo, grabbedAt, onSelect, arm, onPlace, onHover, pickRef, wallPlane = null }: {
  /** Placing / drawing: where the mouse is over the model, the blocks or the ground (null when it leaves), with its height, facing and the point on `wallPlane`. */
  onHover?: (p: Pt | null, h?: Hit3) => void;
  /** Drawing upright: the wall plane the mouse may go up on. */
  wallPlane?: WallPlane | null;
  /** Set here: where on the model / blocks / ground a screen point falls (for a tank dropped from the list). */
  pickRef?: { current: ((cx: number, cy: number) => Pt | null) | null };
  /** A thing to put down (tank, tree, structure …) is chosen: a click puts it where the mouse is (orbiting still works). */
  onPlace?: (p: Pt, h?: Hit3) => void;
  active: boolean;
  /** The Push/Pull tool is chosen: a structure grabbed goes up / down (otherwise it slides; Shift + drag raises it). */
  raise?: boolean;
  /** The Move tool is chosen: structures and objects slide with the mouse. (Select only selects.) */
  moving?: boolean; root: () => THREE.Object3D | null; units: Units; h: PullHandlers; onInfo: (t: string | null) => void; grabbedAt: { current: number };
  /** A click (no drag) selects what is under the mouse, or clears the selection on empty space. */
  onSelect?: (t: PullTarget | null) => void;
  /** Start pulling this (selected) thing now, without grabbing it: move the mouse or type a distance. */
  arm?: { target: PullTarget; n: number } | null;
}) {
  const { camera, gl, controls, scene: world } = useThree() as unknown as { camera: THREE.Camera; gl: THREE.WebGLRenderer; controls: { enabled: boolean } | null; scene: THREE.Scene };
  const placeRef = useRef(onPlace); placeRef.current = onPlace;
  const hoverRef = useRef(onHover); hoverRef.current = onHover;
  const wallRef = useRef(wallPlane); wallRef.current = wallPlane;
  const hr = useRef(h); hr.current = h;
  const activeRef = useRef(active); activeRef.current = active;
  const raiseRef = useRef(raise); raiseRef.current = raise;
  const movingRef = useRef(moving); movingRef.current = moving;
  const selRef = useRef(onSelect); selRef.current = onSelect;
  const armFn = useRef<((t: PullTarget) => void) | null>(null);
  useEffect(() => {
    const el = gl.domElement;
    const rc = new THREE.Raycaster();
    let op: { plane: THREE.Plane; y0: number; sx: number; sy: number; moved: boolean; delta: number; top0: number; refs: HeightRef[]; gx: number; gz: number; snap: string | null; t: PullTarget; armed: boolean; free?: boolean } | null = null;
    let press: { x: number; y: number; t: PullTarget | null; place?: boolean } | null = null; // a press that may turn out to be a click
    let typed = "";
    // a structure being slid by hand: on a level plane through where it was grabbed
    let slide: { plane: THREE.Plane; from: THREE.Vector3; sx: number; sy: number; moved: boolean; id: string; kind: "struct" | "obstacle" } | null = null;
    const slides = (t: PullTarget | null, ev: { shiftKey: boolean }): t is { kind: "struct" | "obstacle"; id: string } =>
      !!hr.current.slide && movingRef.current && ((t?.kind === "struct" && !ev.shiftKey) || t?.kind === "obstacle");
    const cast = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      rc.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
      return rc;
    };
    /** The first solid thing under a screen point (the model's roof, a block, the ground), leaving out an object being moved. */
    const pointUnder = (ev: { clientX: number; clientY: number }, skip?: string) => {
      const hits = cast(ev).intersectObjects(world.children, true).filter((x) => {
        const m = x.object as THREE.Mesh;
        if (!m.isMesh || (m as unknown as THREE.Line).isLine || x.distance > 5000) return false;
        for (let n: THREE.Object3D | null = m; n; n = n.parent) if (!n.visible || (skip && (n.userData?.obstacleId === skip || n.userData?.objectId === skip))) return false;
        return true;
      });
      const p = new THREE.Vector3();
      return hits[0]?.point.clone() ?? (cast(ev).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null);
    };
    /** The first solid thing under the mouse with its facing (world), or the ground. */
    const hitUnder = (ev: { clientX: number; clientY: number }): { point: THREE.Vector3; normal: THREE.Vector3 | null } | null => {
      const hits = cast(ev).intersectObjects(world.children, true).filter((x) => {
        const m = x.object as THREE.Mesh;
        if (!m.isMesh || (m as unknown as THREE.Line).isLine || x.distance > 5000) return false;
        for (let n: THREE.Object3D | null = m; n; n = n.parent) if (!n.visible) return false;
        return true;
      });
      const h0 = hits[0];
      if (h0) return { point: h0.point.clone(), normal: h0.face ? h0.face.normal.clone().transformDirection(h0.object.matrixWorld).normalize() : null };
      const p = new THREE.Vector3();
      return cast(ev).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? { point: p, normal: new THREE.Vector3(0, 1, 0) } : null;
    };
    const r2 = (n: number) => Math.round(n * 100) / 100;
    /** What drawing needs to know about the mouse: height, facing, and where it meets the upright plane being drawn on. */
    const hit3 = (ev: { clientX: number; clientY: number }, h: { point: THREE.Vector3; normal: THREE.Vector3 | null }): Hit3 => {
      let wall: [number, number, number] | null = null;
      const wp = wallRef.current;
      if (wp) {
        const P = new THREE.Vector3(...wp.point), N = new THREE.Vector3(...wp.normal).normalize();
        const ray = cast(ev).ray, v = new THREE.Vector3(), g = new THREE.Vector3();
        const onV = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(N, P), v);
        if (onV) {
          if (wp.free) wall = [r2(v.x), r2(v.y), r2(v.z)];
          else {
            // above the first side, and the wall is met before the level ground behind it: the mouse is "up the wall"
            const onG = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -P.y), g);
            if (v.y > P.y + 0.03 && (!onG || ray.origin.distanceTo(v) <= ray.origin.distanceTo(g) + 1e-6)) wall = [r2(v.x), r2(v.y), r2(v.z)];
          }
        }
      }
      return { y: r2(h.point.y), normal: h.normal ? [h.normal.x, h.normal.y, h.normal.z] : null, wall };
    };
    if (pickRef) pickRef.current = (cx, cy) => { const at = pointUnder({ clientX: cx, clientY: cy }); return at ? [Math.round(at.x * 100) / 100, Math.round(at.z * 100) / 100] : null; };
    const hitOf = (ev: PointerEvent) => { const r = root(); return r ? cast(ev).intersectObject(r, true).find((x) => pullTargetOf(x.object)) ?? null : null; };
    /** The typed distance, signed: "-" typed or pulling down = down. */
    const typedSigned = () => {
      const t = typed ? parseLen(typed.replace(/^-/, ""), units) : null;
      return t == null || !op ? null : typed.startsWith("-") || op.delta < 0 ? -t : t;
    };
    const show = () => {
      if (!op) { onInfo(null); return; }
      const t = typedSigned();
      const v = t != null ? t : op.delta;
      onInfo(`${v >= 0 ? "↑" : "↓"} ${fmtLen(Math.abs(v), units)}${typed ? `  (typed ${typed})` : op.snap ? `  = same height as ${op.snap}` : ""} · ${op.armed || op.free ? "move the mouse up / down, click to fix it, or " : ""}type a height + Enter${op.armed ? " (-5 = down)" : ""} · Esc cancels`);
    };
    const finish = (commit: boolean) => {
      if (!op) return;
      op = null; typed = "";
      grabbedAt.current = Date.now();
      if (controls) controls.enabled = true;
      hr.current.end(commit);
      onInfo(null);
    };
    const begin = (t: PullTarget, at: THREE.Vector3, ev: { clientX: number; clientY: number } | null) => {
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
      dir.normalize();
      // the pull follows the mouse on an upright plane through the grabbed point, facing the camera
      const info = hr.current.start(t);
      if (!info) { if (controls) controls.enabled = true; return; } // refused (a joined building)
      op = { plane: new THREE.Plane().setFromNormalAndCoplanarPoint(dir, at), y0: ev ? at.y : NaN, sx: ev?.clientX ?? 0, sy: ev?.clientY ?? 0, moved: !ev, delta: 0,
        top0: info.top, refs: info.refs, gx: at.x, gz: at.z, snap: null, t, armed: !ev };
      show();
    };
    // a selected thing pulled with the Push/Pull tool (P) — no need to reach it with the mouse
    armFn.current = (t) => {
      if (op) finish(false);
      const r = root();
      let obj: THREE.Object3D | null = null;
      r?.traverse((o) => { if (!obj && pullTargetOf(o) && sameTarget(pullTargetOf(o)!, t)) obj = o; });
      const box = obj ? new THREE.Box3().setFromObject(obj) : null;
      const at = box && !box.isEmpty() ? new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2) : new THREE.Vector3();
      if (controls) controls.enabled = false;
      begin(t, at, null);
    };
    const down = (ev: PointerEvent) => {
      if (ev.button !== 0 || (ev.altKey && !op)) return; // Alt + drag orbits even over the building
      if (op) { ev.stopImmediatePropagation(); finish(true); return; } // a pull started from the selection ends with a click
      if (placeRef.current) { press = { x: ev.clientX, y: ev.clientY, t: null, place: true }; return; } // placing: a click puts it down, a drag orbits
      const hit = hitOf(ev);
      press = { x: ev.clientX, y: ev.clientY, t: hit ? pullTargetOf(hit.object) : null };
      const tg = press.t;
      if (hit && slides(tg, ev)) {
        // grab a structure and slide it (onto the roof, along it …); a click without moving selects it
        if (!hr.current.slide!.start(tg.id, tg.kind)) return;
        ev.stopImmediatePropagation();
        if (controls) controls.enabled = false;
        // an object (tank, stair room …) follows the surface under the mouse, so it can go from one roof to another
        const from = tg.kind === "obstacle" ? pointUnder(ev, tg.id) ?? hit.point.clone() : hit.point.clone();
        slide = { plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y), from, sx: ev.clientX, sy: ev.clientY, moved: false, id: tg.id, kind: tg.kind };
        onInfo(tg.kind === "obstacle" ? "✥ Moving it — let go where it should stand (on the roof of the model, a block or the ground) · Esc puts it back"
          : "✥ Moving the structure — let go where it should stand (it goes onto a roof or block it is wholly on) · Shift + drag raises / lowers it");
        return;
      }
      if (!hit || !activeRef.current) return; // orbit as usual (a click still selects)
      ev.stopImmediatePropagation();
      if (controls) controls.enabled = false;
      begin(pullTargetOf(hit.object)!, hit.point, ev);
    };
    const move = (ev: PointerEvent) => {
      if (slide) {
        if (Math.hypot(ev.clientX - slide.sx, ev.clientY - slide.sy) > 4) slide.moved = true;
        const p = new THREE.Vector3();
        const q = slide.moved ? slide.kind === "obstacle" ? pointUnder(ev, slide.id) : cast(ev).ray.intersectPlane(slide.plane, p) : null;
        if (q) hr.current.slide?.to(Math.round((q.x - slide.from.x) * 100) / 100, Math.round((q.z - slide.from.z) * 100) / 100);
        return;
      }
      if (!op) {
        if (placeRef.current && hoverRef.current) {
          // drawing / placing: follow the mouse over the roof, the blocks or the ground
          if (ev.target !== el) return;
          const h = hitUnder(ev);
          hoverRef.current(h ? [r2(h.point.x), r2(h.point.z)] : null, h ? hit3(ev, h) : undefined);
          el.style.cursor = "crosshair";
          return;
        }
        if (ev.target !== el || ev.buttons) return;
        const hv = !ev.altKey ? hitOf(ev) : null;
        const t = hv ? pullTargetOf(hv.object) : null;
        el.style.cursor = slides(t, ev) ? "move" : activeRef.current && hv ? "ns-resize" : "";
        return;
      }
      if (op.free && ev.buttons & 4) return; // turning the view with the middle button: the height stays
      if (Math.hypot(ev.clientX - op.sx, ev.clientY - op.sy) > 4) op.moved = true;
      const p = new THREE.Vector3();
      if (cast(ev).ray.intersectPlane(op.plane, p)) {
        if (Number.isNaN(op.y0)) op.y0 = p.y; // armed: the pull starts where the mouse is now
        op.delta = Math.round((p.y - op.y0) * 100) / 100;
        op.snap = null;
        if (!typed) {
          // SketchUp's inference: touch another block (or the roof / parapet) and the top lines up with it …
          const r = root();
          const first = r ? cast(ev).intersectObject(r, true).find((x) => !(x.object as THREE.Line).isLine && !x.object.userData?.pullFace) : undefined;
          const id = first ? refIdOf(first.object) : null;
          const touched = id ? op.refs.find((q) => q.id === id) : undefined;
          if (touched) { op.delta = Math.round((touched.y - op.top0) * 1000) / 1000; op.snap = touched.name; }
          else if (!op.armed) {
            // … or come within a few pixels of a height already in the model
            const rect = el.getBoundingClientRect();
            let best: { d: number; ref: HeightRef } | null = null;
            for (const q of op.refs) {
              const v = new THREE.Vector3(op.gx, op.y0 + (q.y - op.top0), op.gz).project(camera);
              const dpx = Math.abs(((1 - v.y) / 2) * rect.height + rect.top - ev.clientY);
              if (dpx < 7 && (!best || dpx < best.d)) best = { d: dpx, ref: q };
            }
            if (best) { op.delta = Math.round((best.ref.y - op.top0) * 1000) / 1000; op.snap = best.ref.name; }
          }
        }
        const t = typedSigned();
        hr.current.move(t != null ? t : op.delta);
        show();
      }
    };
    const up = (ev: PointerEvent) => {
      const pr = press;
      press = null;
      const click = !!pr && Math.hypot(ev.clientX - pr.x, ev.clientY - pr.y) < 5;
      if (pr?.place) {
        if (!click || ev.target !== el || !placeRef.current) return;
        // where the mouse points: the first solid thing under it (the roof of the model, a block, the ground)
        const h = hitUnder(ev);
        grabbedAt.current = Date.now(); // this click placed something: it does not also pick a part of the model
        if (h) placeRef.current([r2(h.point.x), r2(h.point.z)], hit3(ev, h));
        return;
      }
      if (slide) {
        const sl = slide;
        slide = null;
        grabbedAt.current = Date.now();
        if (controls) controls.enabled = true;
        onInfo(null);
        hr.current.slide?.end(sl.moved);
        if (sl.moved || click) selRef.current?.({ kind: sl.kind, id: sl.id }); // a click (or a move) selects it
        return;
      }
      if (op && !op.armed) {
        // a drag: the height stays exactly where the mouse let go (no following afterwards). A typed height waits for
        // Enter; a click with the Push/Pull tool starts a pull that follows the mouse until the next click (as in SketchUp).
        // the middle button still turns the view meanwhile
        if (typed) { op.free = true; if (controls) controls.enabled = true; show(); return; }
        if (op.moved && !op.free) { finish(true); return; }
        if (op.moved) { op.free = true; if (controls) controls.enabled = true; show(); return; }
        if (click && raiseRef.current) { op.free = true; if (controls) controls.enabled = true; show(); return; } // Push/Pull tool: a click starts the pull
        if (click) { const t = op.t; finish(false); selRef.current?.(t); } // otherwise a click selects it
        return;
      }
      if (!op && click && ev.target === el) selRef.current?.(pr!.t); // click on empty space: nothing selected
    };
    const key = (ev: KeyboardEvent) => {
      if (slide && ev.key === "Escape") {
        // Esc while sliding: it goes back where it was
        ev.preventDefault(); ev.stopImmediatePropagation();
        slide = null;
        if (controls) controls.enabled = true;
        onInfo(null);
        hr.current.slide?.end(false);
        return;
      }
      if (!op) return;
      ev.stopImmediatePropagation();
      if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); return; }
      if (ev.key === "Escape") { ev.preventDefault(); finish(false); return; }
      if (ev.key === "Enter") {
        ev.preventDefault();
        const t = typedSigned();
        if (t != null) hr.current.move(t);
        finish(true);
        return;
      }
      if (ev.key === "Backspace") { ev.preventDefault(); typed = typed.slice(0, -1); }
      else {
        const ch = typedChar(ev);
        if (ch && (/^[0-9.,'"]$/.test(ch) || (!typed && ch === "-") || (typed && /^[a-z ]$/i.test(ch)))) { ev.preventDefault(); typed = (typed + ch).slice(0, 16); }
        else return;
      }
      const t = typedSigned();
      hr.current.move(t != null ? t : op.delta);
      show();
    };
    el.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, { capture: true });
    return () => {
      finish(false);
      if (slide) { slide = null; if (controls) controls.enabled = true; hr.current.slide?.end(true); }
      armFn.current = null;
      el.style.cursor = "";
      el.removeEventListener("pointerdown", down, { capture: true });
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, { capture: true });
    };
  }, [camera, gl, controls, units, root, onInfo, grabbedAt, world]);
  useEffect(() => { if (arm) armFn.current?.(arm.target); }, [arm?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** The same block / roof / drawn face. */
export function sameTarget(a: PullTarget, b: PullTarget) {
  if (a.kind !== b.kind) return false;
  if (a.kind === "solid" && b.kind === "solid") return a.id === b.id;
  if (a.kind === "struct" && b.kind === "struct") return a.id === b.id;
  if (a.kind === "obstacle" && b.kind === "obstacle") return a.id === b.id;
  if (a.kind === "face" && b.kind === "face") return faceKeyOf(a.outline) === faceKeyOf(b.outline) && a.holes.length === b.holes.length;
  return true;
}
const faceKeyOf = (o: Pt[]) => o.map((p) => `${Math.round(p[0] * 1000) / 1000},${Math.round(p[1] * 1000) / 1000}`).sort().join(";");

// ---------------------------------------------------------------- library models (loaded once per page)

const libCache = new Map<string, Promise<THREE.Object3D>>();
function loadTemplate(t: TemplateMeta) {
  if (!libCache.has(t.id)) {
    const p = loadModel(t.modelUrl!, "GLB").then((o) => { prepareModel(o); return o; });
    p.catch(() => libCache.delete(t.id)); // a failed download is tried again next time, not remembered
    libCache.set(t.id, p);
  }
  return libCache.get(t.id)!;
}
/** The library models a design uses. One that cannot be loaded is left out (and named in `failed`); the others still show. */
export async function libraryFor(d: Design, metas: Record<string, TemplateMeta>, failed?: string[]): Promise<LibraryModels> {
  const ids = [...new Set(d.blocks.filter((b) => b.kind === "library").map((b) => (b as { templateId: string }).templateId))].filter((id) => metas[id]);
  const out: LibraryModels = {};
  await Promise.all(ids.map(async (id) => {
    try { out[id] = { meta: metas[id], object: await loadTemplate(metas[id]) }; }
    catch (e) { console.error("Structure model could not be loaded:", metas[id].name, e); failed?.push(metas[id].name); }
  }));
  return out;
}

// ---------------------------------------------------------------- the 3D view

const RED = new THREE.MeshStandardMaterial({ color: "#ef4444", emissive: "#7f1d1d", emissiveIntensity: 0.4, roughness: 0.5 });

export function Preview3D({ d: live, metas, tileUrl, satellite, half, bad, compact = false, base = null, onHide, pulling = false, raise = false, moving = false, setPulling, pull, onRemoveShaded, selected = null, onSelect, arm = null, heat = null, onPlace, onDropPlace, onHover, ghost = null, placeHint, measure = false, angle = false, onPick, highlight = [], wallPlane = null, dimTool = false, onDim, onDimDelete, onHideSide, putBack = null }: {
  /** Drawing upright on a wall: the plane the mouse may go up on. */
  wallPlane?: WallPlane | null;
  /** Everything picked (Ctrl + click for more): tinted orange so it is plain what the next tool works on. */
  highlight?: EditTarget[];
  /** Paint bucket / Scale / Follow Me chosen: a click picks what it works on. */
  onPick?: (t: EditTarget | null, at: Pt | null) => void;
  /** Protractor (U) chosen: click three points for the true angle between two sides (panel tilt …). */
  angle?: boolean;
  /** Tape measure (T) chosen: click two points in the 3D for the true distance (upright and level parts too). */
  measure?: boolean;
  /** Placing / drawing: the point under the mouse (plan metres), with what the 3D knows about it. */
  onHover?: (p: Pt | null, h?: Hit3) => void;
  /** A line / rectangle / circle being drawn in the 3D: its outline so far (plan metres), shown on what is under it; `pts3` = an upright one, in 3D. */
  ghost?: { pts: Pt[]; closed?: boolean; dot?: Pt | null; pts3?: [number, number, number][] } | null;
  /** What a click does now (shown at the top while placing / drawing). */
  placeHint?: string;
  /** A thing to put down is chosen (tank, tree, structure …): a click in the 3D puts it there. */
  onPlace?: (p: Pt, h?: Hit3) => void;
  /** Dimension tool (D) in the 3D: click / drag two points anywhere on the model; each is kept. */
  dimTool?: boolean;
  onDim?: (a: [number, number, number], b: [number, number, number]) => void;
  /** Delete a saved dimension (its ✕), shown while the Dimension tool or the Eraser is picked. */
  onDimDelete?: (id: string) => void;
  /** Something dragged from the list (its "place:…" tool) and let go over the 3D, at the spot it fell on. */
  onDropPlace?: (tool: string, p: Pt) => void;
  d: Design; metas: Record<string, TemplateMeta>; tileUrl: string; satellite: number;
  /** The map shown: ±half metres around the site. */
  half: number;
  /** Ids of structures with a problem (drawn red). */
  bad: Set<string>;
  /** Split view: smaller controls. */
  compact?: boolean;
  /** The uploaded model the design is drawn on (placed: north-up, on the ground). */
  base?: THREE.Object3D | null;
  /** Remove a part of the uploaded model (its address in the file). */
  onHide?: (path: string) => void;
  /** Hide only the side of the part that was clicked (e.g. one side of a pedestal). */
  onHideSide?: (s: HiddenSide) => void;
  /** Sides / parts of the uploaded model hidden now, and putting them back. */
  putBack?: { sides: number; parts: number; sidesBack: () => void; lastBack: () => void; allBack: () => void } | null;
  /** Push/Pull tool on: grab blocks, the roof or drawn faces and drag them up or down. */
  pulling?: boolean;
  /** The Push/Pull tool (P) is chosen: a structure grabbed goes up / down instead of sliding. */
  raise?: boolean;
  setPulling?: (on: boolean) => void;
  /** The Move tool: structures and objects are dragged to a new place. */
  moving?: boolean;
  pull?: PullHandlers;
  /** Take out the panels found in shade (shade check). */
  onRemoveShaded?: (p: ShadedPanels) => void;
  /** What is selected (Select tool / a click in 3D): shown with an orange box. */
  selected?: PullTarget | null;
  onSelect?: (t: PullTarget | null) => void;
  /** Pull the selected thing now (Push/Pull chosen with something selected). */
  arm?: { target: PullTarget; n: number } | null;
  /** Shade heat map of the roof, laid on the roof in colour. */
  heat?: HeatMap | null;
}) {
  const [pullInfo, setPullInfo] = useState<string | null>(null);
  const [measureInfo, setMeasureInfo] = useState<string | null>(null);
  const sketchLabels = live.sketch?.labels ?? [];
  const boxRef = useRef<HTMLDivElement>(null);
  const northRef = useRef<HTMLDivElement>(null);
  const [viewCmd, setViewCmd] = useState<{ v: "top" | "front" | "iso"; n: number } | null>(null);
  const [shadeOn, setShadeOn] = useState(false);
  const pickRef = useRef<((cx: number, cy: number) => Pt | null) | null>(null);
  const grabbedAt = useRef(0); // when a pull last ended: that press was not a click on the uploaded model
  const sceneRef = useRef<THREE.Object3D | null>(null);
  const rootOf = useMemo(() => () => sceneRef.current, []);
  const [part, setPart] = useState<THREE.Object3D | null>(null);
  const [partSide, setPartSide] = useState<HiddenSide | null>(null); // the side of the part that was clicked
  useEffect(() => setPart(null), [base]);
  const helper = useMemo(() => (part ? new THREE.BoxHelper(part, "#f97316") : null), [part]);
  const d = useDeferredValue(live); // keeps dragging in the plan smooth while the 3D catches up
  const [lib, setLib] = useState<LibraryModels | null>(null);
  const [structureOnly, setStructureOnly] = useState(false);
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [light, setLight] = useLightPrefs();
  const [lightOpen, setLightOpen] = useState(false);
  const [hour, setHour] = useState(12);
  const [playing, setPlaying] = useState(false);
  const [libFailed, setLibFailed] = useState<string[]>([]);
  useEffect(() => {
    let on = true;
    const failed: string[] = [];
    libraryFor(d, metas, failed).then((l) => { if (on) { setLib(l); setLibFailed(failed); } }).catch(() => on && setLib({}));
    return () => { on = false; };
  }, [d, metas]);
  // models from the object library (trees, ladders, stairs …) the design uses
  const [objs, setObjs] = useState<ObjectModels>({});
  const objKey = [...new Set((d.objects ?? []).map((o) => o.url))].sort().join("|");
  useEffect(() => {
    let on = true;
    objectsFor(d).then((o) => { if (on) setObjs(o); }).catch(() => {});
    return () => { on = false; };
  }, [objKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setHour((h) => (h >= 18.5 ? 6 : Math.round((h + 0.1) * 10) / 10)), 120);
    return () => clearInterval(id);
  }, [playing]);

  // the line / rectangle / circle being drawn in the 3D: orange, on what is under it
  const ghostKey = ghost ? JSON.stringify(ghost) : "";
  const ghostObj = useMemo(() => {
    if (!ghost || (!ghost.pts.length && !ghost.dot && !ghost.pts3?.length)) return null;
    const g = new THREE.Group();
    g.name = "Draw_Ghost";
    if (ghost.pts3?.length) {
      // an upright panel being drawn: its outline and a see-through face, where it will stand
      const v = ghost.pts3.map((p) => new THREE.Vector3(...p));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...v, v[0]]), new THREE.LineBasicMaterial({ color: "#f97316", depthTest: false }));
      line.renderOrder = 10;
      g.add(line);
      if (v.length === 4) {
        const geo = new THREE.BufferGeometry().setFromPoints([v[0], v[1], v[2], v[0], v[2], v[3]]);
        const face = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: "#fb923c", transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthTest: false }));
        face.renderOrder = 9;
        g.add(face);
      }
      g.traverse((o) => { o.raycast = () => {}; });
      return g;
    }
    const at = (p: Pt) => new THREE.Vector3(p[0], surfaceAt(live, p) + 0.05, p[1]);
    if (ghost.pts.length >= 2) {
      const pts = ghost.pts.map(at);
      if (ghost.closed) pts.push(pts[0].clone());
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: "#f97316", depthTest: false }));
      line.renderOrder = 10;
      g.add(line);
    }
    for (const p of [...ghost.pts.slice(0, 1), ...(ghost.dot ? [ghost.dot] : [])]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshBasicMaterial({ color: "#ea580c", depthTest: false }));
      m.position.copy(at(p));
      m.renderOrder = 11;
      g.add(m);
    }
    g.traverse((o) => { o.raycast = () => {}; }); // never picked: the click goes to what is under it
    return g;
  }, [ghostKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const badKey = [...bad].sort().join(",");
  const scene = useMemo(() => {
    if (!lib) return null;
    const s = buildDesignScene(d, lib, objs);
    // the lines drawn in the plan, as edges (preview only; not part of the saved model)
    const ln = d.sketch?.lines ?? [];
    if (ln.length) {
      const pos: number[] = [];
      // each line on what is under it: a block top, the roof or the ground
      for (const l of ln) { const y = surfaceAt(d, [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2]) + 0.03; pos.push(l.a[0], y, l.a[1], l.b[0], y, l.b[1]); }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const edges = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: "#0f172a" }));
      edges.name = "Sketch_Lines";
      s.add(edges);
    }
    // guide lines (Protractor), dashed, on the roof / ground
    const gl0 = d.sketch?.guides ?? [];
    if (gl0.length) {
      const pos: number[] = [];
      for (const g of gl0) {
        const dx = g.b[0] - g.a[0], dz = g.b[1] - g.a[1], l = Math.hypot(dx, dz) || 1, L = 60;
        const y = surfaceAt(d, g.a) + 0.04;
        pos.push(g.a[0] - (dx / l) * L, y, g.a[1] - (dz / l) * L, g.a[0] + (dx / l) * L, y, g.a[1] + (dz / l) * L);
      }
      const gg = new THREE.BufferGeometry();
      gg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const gls = new THREE.LineSegments(gg, new THREE.LineDashedMaterial({ color: "#0ea5e9", dashSize: 0.3, gapSize: 0.2 }));
      gls.computeLineDistances();
      gls.name = "Guides";
      gls.raycast = () => {};
      s.add(gls);
    }
    s.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; }
    });
    // structures with a problem → red
    if (badKey) {
      const ids = new Set(badKey.split(","));
      s.traverse((o) => {
        if (!ids.has(o.userData?.blockId)) return;
        o.traverse((c) => { const m = c as THREE.Mesh; if (m.isMesh) m.material = RED; });
      });
    }
    // drawn faces not pulled yet: faint, so they can be seen — and grabbed — in 3D
    const solids = d.sketch?.solids ?? [];
    for (const f of sketchFaces(d.sketch?.lines ?? [])) {
      if (solidOf(solids, f)) continue;
      const shape = new THREE.Shape(f.outline.map(([x, z]) => new THREE.Vector2(x, -z)));
      for (const hole of f.holes) shape.holes.push(new THREE.Path(hole.map(([x, z]) => new THREE.Vector2(x, -z))));
      const st = faceStand(d, f); // on the ground, the roof, or the top of a block (stacking)
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: "#3b82f6", transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.position.y = st.y + 0.025;
      m.userData.pullFace = { outline: f.outline, holes: f.holes, onRoof: st.onRoof, base: st.base };
      m.name = "Sketch_Face";
      s.add(m);
    }
    return s;
  }, [d, lib, objs, badKey, base]); // (the model loaded: things on it stand on its roof)
  sceneRef.current = scene;
  useEffect(() => {
    scene?.traverse((o) => { if (/^Solar Panel /.test(o.name)) o.visible = !structureOnly; });
  }, [scene, structureOnly]);

  // camera and target are fixed from the first view, so editing does not make the camera jump
  // (re-framed once, when the first building appears; the "fit" button re-frames on demand)
  const frame = useRef<{ c: THREE.Vector3; r: number; empty: boolean; n: number; /** Whether the uploaded model was there when it was framed. */ base: boolean } | null>(null);
  const [fitN, setFitN] = useState(0);
  if (scene && (!frame.current || (frame.current.empty && d.building.outline.length >= 3) || (base && !frame.current.base) || frame.current.n !== fitN)) {
    // the building and what is on it — not the endless guide lines (Protractor), which would push the camera far away
    const box = new THREE.Box3();
    for (const ch of scene.children) if (ch.name !== "Guides") box.expandByObject(ch);
    if (base) box.union(siteBox(base));
    frame.current = box.isEmpty() ? { c: new THREE.Vector3(), r: 20, empty: true, n: fitN, base: !!base } : { c: box.getCenter(new THREE.Vector3()), r: Math.max(10, box.getSize(new THREE.Vector3()).length() / 2), empty: d.building.outline.length < 3, n: fitN, base: !!base };
  }

  const sun = useMemo(() => {
    const y = new Date().getFullYear();
    return sunState(istDate(y, month, 21, hour), d.site.lat, d.site.lng);
  }, [month, hour, d.site.lat, d.site.lng]);

  // Shade check (as in the SketchUp tutorial: move the sun and see which modules fall in shade): every panel
  // is ray-traced towards the sun at the chosen time; panels in shade are painted red and can be taken out.
  const shadeEngine = useMemo(() => {
    if (!shadeOn || !scene) return null;
    const roots = base ? [scene, base] : [scene];
    const all = new THREE.Object3D();
    all.children = roots; // a view over both models for the occluders, without moving them
    const panels: (Panel & { node: THREE.Object3D | null })[] = [];
    for (const root of roots) for (const p of detectPanels(root)) {
      const node = p.path != null ? nodeAtPathSafe(root, p.path) : null;
      panels.push({ ...p, index: panels.length, node });
    }
    return { panels, engine: new ShadingEngine(all, panels) };
  }, [shadeOn, scene, base]);
  const shade = useMemo(() => {
    if (!shadeEngine) return null;
    if (!sun.up) return { total: shadeEngine.panels.length, count: 0, over: new THREE.Group(), refs: [], basePaths: [], fixed: 0, night: true };
    const f = shadeEngine.engine.panelShading(sun.direction);
    const hit = shadeEngine.panels.filter((p) => f[p.index] > 0.05);
    const over = new THREE.Group();
    over.userData.evgHelper = true;
    for (const p of hit) p.node?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const x = new THREE.Mesh(m.geometry, SHADE_OVER);
      x.matrixAutoUpdate = false; x.matrix.copy(m.matrixWorld); x.userData.evgHelper = true;
      over.add(x);
    });
    const refs = hit.map((p) => p.node?.userData.panelRef).filter(Boolean) as ShadedPanels["refs"];
    const basePaths = hit.map((p) => p.node?.userData.basePath).filter((x): x is string => typeof x === "string" && x !== "");
    return { total: shadeEngine.panels.length, count: hit.length, over, refs, basePaths, fixed: hit.length - refs.length - basePaths.length, night: false };
  }, [shadeEngine, sun]);

  // the shade heat map, laid just above the roof surface
  const heatMesh = useMemo(() => {
    if (!heat) return null;
    if (isRoofHeat(heat)) return roofHeatMesh(heat);
    const pos: number[] = [], col: number[] = [];
    const c = new THREE.Color();
    const s = heat.size;
    for (let j = 0; j < heat.nz; j++) for (let i = 0; i < heat.nx; i++) {
      const v = heat.loss[j * heat.nx + i];
      if (!(v >= 0)) continue;
      const x = heat.x0 + i * s, z = heat.z0 + j * s;
      const y = standAt(d, [x + s / 2, z + s / 2]) + 0.04;
      c.set(heatColor(v));
      for (const [px, pz] of [[x, z], [x, z + s], [x + s, z + s], [x, z], [x + s, z + s], [x + s, z]]) { pos.push(px, y, pz); col.push(c.r, c.g, c.b); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
    m.userData.evgHelper = true;
    m.raycast = () => {}; // never picked or counted as shade
    m.name = "Shade map";
    return m;
  }, [heat, isRoofHeat(heat) ? null : d]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (heatMesh) disposeHeat(heatMesh); }, [heatMesh]);

  // the picked things, tinted orange (their own colours come back when they are let go)
  const hlKey = highlight.map(editKey).sort().join("|");
  useEffect(() => {
    if (!scene || !highlight.length) return;
    const keys = new Set(highlight.map(editKey));
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
    const tint = (m: THREE.Material) => {
      const c = m.clone() as THREE.MeshStandardMaterial;
      if ("emissive" in c && c.emissive) { c.emissive = new THREE.Color("#f97316"); c.emissiveIntensity = 0.55; }
      else if ("color" in c && c.color) (c.color as THREE.Color).lerp(new THREE.Color("#f97316"), 0.5);
      return c;
    };
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData?.evgHelper) return;
      const t = editTargetOf(mesh) ?? pullTargetOf(mesh);
      if (!t) return;
      let k = editKey(t as EditTarget);
      // a library object answers to its id like a tank or a stair room
      if (k.startsWith("object:")) k = `obstacle:${k.slice(7)}`;
      if (!keys.has(k)) return;
      swapped.push([mesh, mesh.material]);
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tint) : tint(mesh.material);
    });
    return () => {
      for (const [mesh, mat] of swapped) {
        const now = mesh.material;
        (Array.isArray(now) ? now : [now]).forEach((m) => m.dispose());
        mesh.material = mat;
      }
    };
  }, [scene, hlKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // the selected block / roof / face, outlined in orange
  const selBox = useMemo(() => {
    if (!selected || !scene) return null;
    let obj: THREE.Object3D | null = null;
    scene.traverse((o) => { const t = pullTargetOf(o); if (!obj && t && sameTarget(t, selected) && (o as THREE.Mesh).isMesh) obj = o; });
    if (!obj) return null;
    const b = new THREE.BoxHelper(obj, "#f97316");
    b.userData.evgHelper = true;
    return b;
  }, [selected, scene]);

  if (!scene || !frame.current) return <div className="flex h-full items-center justify-center text-sm text-slate-600">Loading 3D…</div>;
  const { c, r } = frame.current;
  const [sx, sy, sz] = sun.direction;
  const reach = r * 1.6 + Math.hypot(c.x, c.z); // the light aims at the site origin
  const lightPos: [number, number, number] = [sx * r * 4, Math.max(0.05, sy) * r * 4, sz * r * 4];
  const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60);
  const timeText = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`;

  const dropOf = (e: DragEvent) => {
    const t = e.dataTransfer.getData("text/evg-place");
    const b = e.dataTransfer.getData("text/evg-block");
    return t.startsWith("place:") ? t : b ? `place:block:${b}` : null;
  };
  return (
    <div ref={boxRef} className="relative h-full w-full"
      onDragOver={onDropPlace ? (e) => { if ([...e.dataTransfer.types].some((t) => t === "text/evg-place" || t === "text/evg-block")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } } : undefined}
      onDrop={onDropPlace ? (e) => {
        // a tank, stair room, tree or structure dragged from the list: it goes where it was let go (on the model's roof …)
        const t = dropOf(e);
        const at = t ? pickRef.current?.(e.clientX, e.clientY) : null;
        if (!t || !at) return;
        e.preventDefault();
        grabbedAt.current = Date.now();
        onDropPlace(t, at);
      } : undefined}>
      <Canvas gl={{ preserveDrawingBuffer: true }} key={`${frame.current.c.x.toFixed(1)},${frame.current.c.z.toFixed(1)},${frame.current.r.toFixed(1)},${fitN}`} shadows camera={{ fov: 45, position: [c.x + r * 1.6, c.y + r * 1.5, c.z + r * 2.3], near: 0.1, far: 5000 }} style={{ touchAction: "none" }}>
        <color attach="background" args={[sun.up ? "#a5c8ec" : "#1e293b"]} />
        <NorthDial target={northRef} />
        <fog attach="fog" args={[sun.up ? "#cfe0f2" : "#1e293b", r * 20, 4000]} />
        <hemisphereLight args={["#dbeafe", "#7c705a", (sun.up ? 0.75 : 0.25) * light.fill]} />
        <Exposure value={light.exposure} />
        {light.head > 0 && <HeadLight intensity={light.head} />}
        <directionalLight position={lightPos} intensity={sun.up ? 2.4 : 0.05} castShadow
          shadow-mapSize={[2048, 2048]} shadow-camera-left={-reach} shadow-camera-right={reach} shadow-camera-top={reach} shadow-camera-bottom={-reach} shadow-camera-near={0.5} shadow-camera-far={r * 10} shadow-bias={-0.0004} />
        <Suspense fallback={null}>
          <SatelliteGround lat={d.site.lat} lng={d.site.lng} tileUrl={tileUrl} opacity={satellite} half={half} />
          <primitive object={scene} />
          {base && (
            <primitive object={base} onClick={(e: { stopPropagation: () => void; object: THREE.Object3D; delta: number; point: THREE.Vector3; face?: THREE.Face | null }) => {
              if (!onHide || Date.now() - grabbedAt.current < 500 || e.delta > 4) return; // a drag to orbit (or a pull) is not a click
              e.stopPropagation();
              setPart(e.object);
              // the side clicked, in the part's own coordinates (so it is found again when the model is loaded)
              const pth = e.object.userData.basePath;
              if (e.face && typeof pth === "string" && pth) {
                const lp = e.object.worldToLocal(e.point.clone()), n = e.face.normal;
                const r = (v: number) => Math.round(v * 1e5) / 1e5;
                setPartSide({ path: pth, n: [r(n.x), r(n.y), r(n.z)], p: [r(lp.x), r(lp.y), r(lp.z)] });
              } else setPartSide(null);
            }} />
          )}
          {helper && <primitive object={helper} />}
          {base && light.plain && <PlainColours root={base} />}
          {shade && <primitive object={shade.over} />}
          {selBox && <primitive object={selBox} />}
          {heatMesh && <primitive object={heatMesh} />}
          {ghostObj && <primitive object={ghostObj} />}
        </Suspense>
        <ViewSetter cmd={viewCmd} c={c} r={r} />
        {(measure || angle) && <MeasureTool units={d.units} onInfo={setMeasureInfo} angle={angle} />}
        {dimTool && !measure && !angle && <MeasureTool units={d.units} onInfo={setMeasureInfo} onSave={onDim} />}
        <Dims3D dims={live.sketch?.dims ?? []} d={d} units={d.units} onDelete={onDimDelete} />
        {sketchLabels.map((x) => <LabelSprite key={x.id} text={x.text} at={[x.at[0], surfaceAt(d, x.at) + 0.4, x.at[1]]} />)}
        {pull && !measure && !angle && !dimTool && !onPick && <PullTool active={pulling} raise={raise} moving={moving} onPlace={onPlace} onHover={onHover} wallPlane={wallPlane} pickRef={pickRef} root={rootOf} units={d.units} h={pull} onInfo={setPullInfo} grabbedAt={grabbedAt} onSelect={onSelect} arm={arm} />}
        {onPick && !measure && !angle && <PickTool root={rootOf} onPick={onPick} />}
        <OrbitControls makeDefault zoomToCursor mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN }} target={[c.x, c.y * 0.4, c.z]} maxPolarAngle={Math.PI / 2 - 0.03} maxDistance={Math.min(1500, Math.max(half * 4, r * 6))} />
      </Canvas>

      {part && onHide && (
        <div className="absolute left-2 top-14 z-10 max-w-[90%] rounded-xl bg-white/95 p-2 text-xs shadow ring-1 ring-black/10">
          <div className="font-semibold text-slate-800">Part of the uploaded model: {part.name || part.parent?.name || "unnamed"}</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {onHideSide && partSide && partSide.path === part.userData.basePath && (
              <button className="rounded-lg bg-amber-500 px-2 py-1 font-semibold text-white" data-hide-side title="Hide only the flat side you clicked (e.g. one side of a pedestal) to measure inside; put it back any time"
                onClick={() => { onHideSide(partSide); setPart(null); setPartSide(null); }}>Hide this side only</button>
            )}
            <button className="rounded-lg bg-red-600 px-2 py-1 font-semibold text-white" onClick={() => { const pth = part.userData.basePath; if (typeof pth === "string" && pth) onHide(pth); setPart(null); }}>Remove this part</button>
            {part.parent && typeof part.parent.userData.basePath === "string" && part.parent.userData.basePath !== "" && (
              <button className="rounded-lg bg-slate-100 px-2 py-1 font-semibold text-slate-700" onClick={() => setPart(part.parent)}>Select the group it is in</button>
            )}
            <button className="rounded-lg px-2 py-1 text-slate-500" onClick={() => setPart(null)}>Cancel</button>
          </div>
        </div>
      )}
      {putBack && !part && (
        <div className="absolute bottom-16 left-1/2 z-10 flex max-lg:bottom-[136px] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-xl bg-white/95 px-2 py-1.5 text-xs shadow ring-1 ring-black/10" data-put-back>
          <span className="font-semibold text-slate-700">🙈 {[putBack.sides ? `${putBack.sides} side${putBack.sides > 1 ? "s" : ""} hidden` : "", putBack.parts ? `${putBack.parts} part${putBack.parts > 1 ? "s" : ""} removed` : ""].filter(Boolean).join(" · ")}</span>
          <button className="rounded-lg bg-brand-600 px-2 py-1 font-semibold text-white" onClick={putBack.lastBack} title="Put back the last side or part hidden">↶ Put back the last</button>
          {putBack.sides > 0 && putBack.parts > 0 && <button className="rounded-lg bg-slate-100 px-2 py-1 font-semibold text-slate-700" onClick={putBack.sidesBack}>Put back the sides</button>}
          <button className="rounded-lg bg-slate-100 px-2 py-1 font-semibold text-slate-700" onClick={putBack.allBack}>Put all back</button>
        </div>
      )}
      {(measure || angle || dimTool) && measureInfo && (
        <div className="pointer-events-none absolute inset-x-2 top-[76px] z-10 flex justify-center">
          <div className="max-w-[95%] rounded-xl bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-white shadow">{measureInfo}</div>
        </div>
      )}
      {!measure && !angle && !dimTool && (pulling || onPlace || moving) && (
        <div className="pointer-events-none absolute inset-x-2 top-[76px] z-10 flex justify-center">
          <div className={`max-w-[95%] rounded-xl px-3 py-1.5 text-white shadow ${pullInfo ? "bg-slate-900/90 text-xs" : "bg-slate-900/70 text-[11px]"}`}>
            {pullInfo ?? (onPlace && placeHint ? placeHint : onPlace ? "✚ Click where it goes — on the roof of the model, a block or the ground (drag to turn the view)" : moving
              ? "✥ Move: drag a solar structure or an object (tank, tree …) to its new place · drag elsewhere to turn the view"
              : pull?.slide && !raise
              ? "✥ Drag a solar structure to move it (onto the roof too) · ⇕ pull the building, a block or a blue face up / down, let go, click to fix (or type a height + Enter) · Shift + drag a structure raises it · middle button / Alt + drag orbits"
              : "⇕ Pull the building, a block or a blue face up / down — drag and let go where it should stop (or click it, move, click again), or type 5m + Enter · middle button, Alt + drag or drag elsewhere orbits")}
          </div>
        </div>
      )}
      {/* top-right: structure-only toggle */}
      <div className="absolute right-2 top-2 z-10 flex gap-1">
        {setPulling && (
          <button onClick={() => setPulling(!pulling)} title="Push/Pull (P): grab and drag up or down"
            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold shadow-sm ring-1 ring-black/5 ${pulling ? "bg-brand-600 text-white" : "bg-white/95 text-slate-700"}`}>⇕ Push/Pull</button>
        )}
        <button onClick={() => setFitN(fitN + 1)} title="Fit the view to the building" className="rounded-lg bg-white/95 px-2.5 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-black/5">⤢ Fit</button>
        <button onClick={() => setStructureOnly(!structureOnly)} title="Hide the panels to inspect the mounting structure"
          className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold shadow-sm ring-1 ring-black/5 ${structureOnly ? "bg-slate-900 text-white" : "bg-white/95 text-slate-700"}`}>
          {structureOnly ? "▦ Show panels" : "⌗ Structure only"}
        </button>
      </div>
      {/* north–south dial: turns with the camera (north = −z) */}
      <div className="pointer-events-none absolute bottom-[84px] right-2 z-10 flex h-14 w-14 items-center justify-center rounded-full bg-white/90 shadow ring-1 ring-black/10" data-north3d title="North / south">
        <div ref={northRef} className="relative flex h-12 w-12 flex-col items-center justify-between py-0.5 text-[10px] font-bold">
          <span className="leading-none text-red-600">N</span>
          <svg viewBox="0 0 10 30" className="h-5 w-2" aria-hidden><path d="M5 0 L9 13 L5 11 L1 13 Z" fill="#dc2626" /><path d="M5 30 L1 17 L5 19 L9 17 Z" fill="#475569" /></svg>
          <span className="leading-none text-slate-600">S</span>
        </div>
      </div>
      {/* second row: standard views, picture, shade check */}
      <div className="absolute right-2 top-11 z-10 flex flex-wrap justify-end gap-1">
        {(["top", "front", "iso"] as const).map((v) => (
          <button key={v} onClick={() => setViewCmd({ v, n: (viewCmd?.n ?? 0) + 1 })} title={v === "top" ? "Top view (plan)" : v === "front" ? "Front view, from the south" : "3D view"}
            className="rounded-lg bg-white/90 px-2 py-1 text-[11px] font-semibold text-slate-700 shadow-sm ring-1 ring-black/5">{v === "top" ? "Top" : v === "front" ? "Front" : "3D"}</button>
        ))}
        <button title="Save the 3D view as a picture (PNG)" className="rounded-lg bg-white/90 px-2 py-1 text-[11px] font-semibold text-slate-700 shadow-sm ring-1 ring-black/5"
          onClick={() => {
            const cv = boxRef.current?.querySelector("canvas");
            if (!cv) return;
            const a = document.createElement("a");
            a.href = cv.toDataURL("image/png");
            a.download = "design-3d.png";
            a.click();
          }}>📷 PNG</button>
        <button onClick={() => setShadeOn(!shadeOn)} title="Shade check: panels in shade at the time and month below turn red"
          className={`rounded-lg px-2 py-1 text-[11px] font-semibold shadow-sm ring-1 ring-black/5 ${shadeOn ? "bg-red-600 text-white" : "bg-white/90 text-slate-700"}`}>☁ Shade check</button>
      </div>
      {libFailed.length > 0 && (
        <div className="absolute left-2 top-[104px] z-10 max-w-[90%] rounded-lg bg-red-600/95 px-3 py-1.5 text-xs font-semibold text-white shadow">
          Could not load the 3D model of: {libFailed.join(", ")}. Reload the page; if it stays, upload that structure again in the library.
        </div>
      )}
      {shade && (
        <div className="absolute inset-x-2 bottom-[68px] z-10 flex max-lg:bottom-[136px] justify-center">
          <div className="max-w-[95%] rounded-xl bg-white/95 px-3 py-2 text-xs shadow ring-1 ring-black/10">
            {shade.total === 0 ? "No panels yet." : shade.night ? <span className="font-semibold text-slate-600">The sun is down at {timeText}, {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} 21 — move the time to daylight.</span> : shade.count === 0
              ? <span className="font-semibold text-green-700">No panel in shade at {timeText}, {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} 21.</span>
              : <>
                <b className="text-red-700">{shade.count} of {shade.total} panels in shade</b> at {timeText}, {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} 21 (red). Move the time / month to check other hours.
                {onRemoveShaded && shade.refs.length + shade.basePaths.length > 0 && (
                  <button className="ml-2 rounded-lg bg-red-600 px-2 py-1 font-semibold text-white" onClick={() => onRemoveShaded({ refs: shade.refs, basePaths: shade.basePaths })}>
                    Remove {shade.refs.length + shade.basePaths.length === shade.count ? "them" : `${shade.refs.length + shade.basePaths.length}`}
                  </button>
                )}
                {shade.fixed > 0 && <span className="ml-2 text-slate-500">({shade.fixed} in a ready-made structure: change it in the Panel layout)</span>}
              </>}
          </div>
        </div>
      )}

      {/* bottom: sun position */}
      <div className={`absolute inset-x-2 bottom-2 z-10 rounded-xl bg-slate-900/80 px-3 py-2 text-white shadow backdrop-blur ${compact ? "text-[11px]" : "text-xs"}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setPlaying(!playing)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 hover:bg-white/25" aria-label={playing ? "Pause the sun" : "Play the sun across the day"}>{playing ? "❚❚" : "▶"}</button>
          <span className="w-16 shrink-0 font-semibold tabular-nums">☀ {timeText}</span>
          <input type="range" min={5} max={19} step={0.1} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} className="h-1.5 min-w-0 flex-1 accent-amber-400" aria-label="Time of day" />
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))} className="rounded-md bg-white/15 px-1 py-0.5 text-white" aria-label="Month">
            {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => <option key={m} value={i + 1} className="text-slate-900">{m} 21</option>)}
          </select>
          <button onClick={() => setLightOpen(!lightOpen)} className={`shrink-0 rounded-md px-2 py-0.5 font-semibold ${lightOpen ? "bg-amber-400 text-slate-900" : "bg-white/15"}`} aria-label="Light" title="Light: brighter view for designing" data-light-btn>💡 Light</button>
        </div>
        {lightOpen && (
          <div className="mt-2 grid gap-1.5 border-t border-white/15 pt-2" data-light-panel>
            <label className="flex items-center gap-2"><span className="w-28 shrink-0">Brightness</span>
              <input type="range" min={0.6} max={3} step={0.05} value={light.exposure} onChange={(e) => setLight({ ...light, exposure: Number(e.target.value) })} className="h-1.5 min-w-0 flex-1 accent-amber-400" aria-label="Brightness" />
              <span className="w-10 text-right tabular-nums">{Math.round(light.exposure * 100)}%</span></label>
            <label className="flex items-center gap-2"><span className="w-28 shrink-0">Fill light</span>
              <input type="range" min={0.5} max={4} step={0.1} value={light.fill} onChange={(e) => setLight({ ...light, fill: Number(e.target.value) })} className="h-1.5 min-w-0 flex-1 accent-amber-400" aria-label="Fill light" />
              <span className="w-10 text-right tabular-nums">{Math.round(light.fill * 100)}%</span></label>
            <label className="flex items-center gap-2"><span className="w-28 shrink-0">Light from my view</span>
              <input type="range" min={0} max={3} step={0.1} value={light.head} onChange={(e) => setLight({ ...light, head: Number(e.target.value) })} className="h-1.5 min-w-0 flex-1 accent-amber-400" aria-label="Light from my view" />
              <span className="w-10 text-right tabular-nums">{Math.round(light.head * 100)}%</span></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={light.plain} onChange={(e) => setLight({ ...light, plain: e.target.checked })} className="accent-amber-400" aria-label="Light grey model" />
              Show the uploaded model in light grey (like SketchUp's plain style)</label>
            <div className="flex gap-2">
              <button onClick={() => setLight(DESIGN_LIGHT)} className="rounded-md bg-amber-400 px-2 py-0.5 font-semibold text-slate-900">Bright for designing</button>
              <button onClick={() => setLight(SUN_ONLY)} className="rounded-md bg-white/15 px-2 py-0.5">Sun only (true look)</button>
            </div>
            <p className="text-[10px] text-white/60">Only the view changes: shadows and the shade check still follow the sun.</p>
          </div>
        )}
        {!compact && <div className="mt-1 text-[10px] text-white/70">Sun {sun.up ? `${Math.round(sun.altitudeDeg)}° high, from ${Math.round((sun.azimuthDeg + 360) % 360)}°` : "below the horizon"} · shadows are live</div>}
      </div>
    </div>
  );
}

/** nodeAtPath for a node address taken from the same root. */
function nodeAtPathSafe(root: THREE.Object3D, path: string): THREE.Object3D | null {
  if (path === "") return root;
  let n: THREE.Object3D | undefined = root;
  for (const i of path.split(".").map(Number)) { n = n?.children[i]; if (!n) return null; }
  return n ?? null;
}

// ------------------------------------------------------------------ light for designing

interface LightPrefs { exposure: number; fill: number; head: number; plain: boolean }
const SUN_ONLY: LightPrefs = { exposure: 1, fill: 1, head: 0, plain: false };
const DESIGN_LIGHT: LightPrefs = { exposure: 1.35, fill: 2, head: 1.2, plain: false };
const LIGHT_KEY = "evg.studio.light.v1";

/** The designer's light settings, kept in this browser. Designing starts bright (a dark model is hard to work on). */
function useLightPrefs(): [LightPrefs, (l: LightPrefs) => void] {
  const [l, setL] = useState<LightPrefs>(DESIGN_LIGHT);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(LIGHT_KEY) || "null");
      if (v && typeof v.exposure === "number") setL({ exposure: v.exposure, fill: v.fill ?? 1, head: v.head ?? 0, plain: !!v.plain });
    } catch { /* defaults */ }
  }, []);
  return [l, (x) => { setL(x); try { localStorage.setItem(LIGHT_KEY, JSON.stringify(x)); } catch { /* full */ } }];
}

/** Overall brightness of the picture (the renderer's exposure). */
function Exposure({ value }: { value: number }) {
  const { gl } = useThree();
  useEffect(() => { gl.toneMappingExposure = value; }, [gl, value]);
  return null;
}

/** A soft light from where the designer looks, so the walls facing them are never black. Casts no shadow. */
function HeadLight({ intensity }: { intensity: number }) {
  const { camera, scene } = useThree();
  const ref = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  useEffect(() => { scene.add(target); return () => { scene.remove(target); }; }, [scene, target]);
  useFrame(() => {
    const l = ref.current;
    if (!l) return;
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    l.position.copy(camera.position);
    target.position.copy(camera.position).add(dir);
    l.target = target;
  });
  return <directionalLight ref={ref} intensity={intensity} color="#ffffff" />;
}

/** The uploaded model shown in light grey (its own colours come back when this is switched off). */
function PlainColours({ root }: { root: THREE.Object3D }) {
  useEffect(() => {
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
    const plain = new THREE.MeshStandardMaterial({ color: "#e7e5e4", roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.userData?.evgHelper) return;
      // keep glass and solar panels as they are: only walls, slabs and the rest go grey
      const names = `${m.name} ${(Array.isArray(m.material) ? m.material[0] : m.material)?.name ?? ""}`.toLowerCase();
      if (/solar|panel|glass|window/.test(names)) return;
      swapped.push([m, m.material]);
      m.material = plain;
    });
    return () => { for (const [m, mat] of swapped) m.material = mat; plain.dispose(); };
  }, [root]);
  return null;
}

/** Turns the north–south dial (a DOM element outside the canvas) so N points where north (−z) is on screen. */
function NorthDial({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  const last = useRef(NaN);
  const dir = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    camera.getWorldDirection(dir);
    // looking straight down: use the camera's up direction on screen instead
    let x = dir.x, z = dir.z;
    if (Math.hypot(x, z) < 1e-4) { const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion); x = up.x; z = up.z; }
    const heading = (Math.atan2(x, -z) * 180) / Math.PI; // where the camera faces, clockwise from north
    const deg = Math.round(-heading * 2) / 2;
    if (deg !== last.current && target.current) { last.current = deg; target.current.style.transform = `rotate(${deg}deg)`; }
  });
  return null;
}
