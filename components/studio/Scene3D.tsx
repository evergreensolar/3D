"use client";
// Live 3D of the studio design: the building, obstructions and structures standing on the satellite photo
// of the site (free imagery tiles laid on the ground), sun at the real position for the chosen date and
// time with live shadows, structures with a problem shown in red, and a "structure only" view that hides
// the panels to inspect the mounting.
import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { buildDesignScene, type LibraryModels } from "@/lib/design/build3d";
import type { Design, TemplateMeta } from "@/lib/design/types";
import { faceStand, surfaceAt } from "@/lib/design/layout";
import { loadModel } from "@/lib/scene/load";
import { prepareModel } from "@/lib/scene/stage";
import { sunState } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { SatelliteGround } from "@/components/scene/SatelliteGround";
import { faces as sketchFaces, solidOf } from "@/lib/design/sketch";
import { fmtLen, parseLen, type Units } from "@/lib/design/units";
import type { Pt } from "@/lib/design/types";
import { typedChar } from "./PlanView";

/** What a Push/Pull in the 3D view grabs. */
export type PullTarget =
  | { kind: "solid"; id: string }
  | { kind: "roof" }
  | { kind: "face"; outline: Pt[]; holes: Pt[][]; onRoof: boolean; base?: number };
/** A height the pull can lock to (SketchUp inference): another block's top, the roof, the parapet, the ground … */
export interface HeightRef { y: number; name: string; id?: string }
export interface PullHandlers {
  /** Starts a pull; says where the pulled top is now and which heights it can lock to. */
  start: (t: PullTarget) => { top: number; refs: HeightRef[] };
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

function pullTargetOf(o: THREE.Object3D | null): PullTarget | null {
  for (let n = o; n; n = n.parent) {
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
function PullTool({ active, root, units, h, onInfo, grabbedAt }: { active: boolean; root: () => THREE.Object3D | null; units: Units; h: PullHandlers; onInfo: (t: string | null) => void; grabbedAt: { current: number } }) {
  const { camera, gl, controls } = useThree() as unknown as { camera: THREE.Camera; gl: THREE.WebGLRenderer; controls: { enabled: boolean } | null };
  const hr = useRef(h); hr.current = h;
  useEffect(() => {
    if (!active) return;
    const el = gl.domElement;
    const rc = new THREE.Raycaster();
    let op: { plane: THREE.Plane; y0: number; sx: number; sy: number; moved: boolean; delta: number; top0: number; refs: HeightRef[]; gx: number; gz: number; snap: string | null } | null = null;
    let typed = "";
    const cast = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      rc.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
      return rc;
    };
    const hitOf = (ev: PointerEvent) => { const r = root(); return r ? cast(ev).intersectObject(r, true).find((x) => pullTargetOf(x.object)) ?? null : null; };
    const typedLen = () => (typed ? parseLen(typed, units) : null);
    const show = () => {
      if (!op) { onInfo(null); return; }
      const t = typedLen();
      const v = t != null ? (op.delta < 0 ? -t : t) : op.delta;
      onInfo(`${v >= 0 ? "↑" : "↓"} ${fmtLen(Math.abs(v), units)}${typed ? `  (typed ${typed})` : op.snap ? `  = same height as ${op.snap}` : ""} · type a distance + Enter · Esc cancels`);
    };
    const finish = (commit: boolean) => {
      if (!op) return;
      op = null; typed = "";
      grabbedAt.current = Date.now();
      if (controls) controls.enabled = true;
      hr.current.end(commit);
      onInfo(null);
    };
    const down = (ev: PointerEvent) => {
      if (ev.button !== 0 || (ev.altKey && !op)) return; // Alt + drag orbits even over the building
      if (op) { ev.stopImmediatePropagation(); finish(true); return; } // click – move – click
      const hit = hitOf(ev);
      if (!hit) return; // not on anything that can be pulled: orbit as usual
      ev.stopImmediatePropagation();
      if (controls) controls.enabled = false;
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
      dir.normalize();
      // the pull follows the mouse on an upright plane through the grabbed point, facing the camera
      const info = hr.current.start(pullTargetOf(hit.object)!);
      op = { plane: new THREE.Plane().setFromNormalAndCoplanarPoint(dir, hit.point), y0: hit.point.y, sx: ev.clientX, sy: ev.clientY, moved: false, delta: 0,
        top0: info.top, refs: info.refs, gx: hit.point.x, gz: hit.point.z, snap: null };
      show();
    };
    const move = (ev: PointerEvent) => {
      if (!op) { if (ev.target === el && !ev.buttons) el.style.cursor = !ev.altKey && hitOf(ev) ? "ns-resize" : ""; return; }
      if (Math.hypot(ev.clientX - op.sx, ev.clientY - op.sy) > 4) op.moved = true;
      const p = new THREE.Vector3();
      if (cast(ev).ray.intersectPlane(op.plane, p)) {
        op.delta = Math.round((p.y - op.y0) * 100) / 100;
        op.snap = null;
        if (!typed) {
          // SketchUp's inference: touch another block (or the roof / parapet) and the top lines up with it …
          const r = root();
          const first = r ? cast(ev).intersectObject(r, true).find((x) => !(x.object as THREE.Line).isLine && !x.object.userData?.pullFace) : undefined;
          const id = first ? refIdOf(first.object) : null;
          const touched = id ? op.refs.find((q) => q.id === id) : undefined;
          if (touched) { op.delta = Math.round((touched.y - op.top0) * 1000) / 1000; op.snap = touched.name; }
          else {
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
        const t = typedLen();
        hr.current.move(t != null ? (op.delta < 0 ? -t : t) : op.delta);
        show();
      }
    };
    const up = () => { if (op?.moved && !typed) finish(true); };
    const key = (ev: KeyboardEvent) => {
      if (!op) return;
      ev.stopImmediatePropagation();
      if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); return; }
      if (ev.key === "Escape") { ev.preventDefault(); finish(false); return; }
      if (ev.key === "Enter") {
        ev.preventDefault();
        const t = typedLen();
        if (t != null) hr.current.move(op.delta < 0 ? -t : t);
        finish(true);
        return;
      }
      if (ev.key === "Backspace") { ev.preventDefault(); typed = typed.slice(0, -1); }
      else {
        const ch = typedChar(ev);
        if (ch && (/^[0-9.,'"]$/.test(ch) || (typed && /^[a-z ]$/i.test(ch)))) { ev.preventDefault(); typed = (typed + ch).slice(0, 16); }
        else return;
      }
      const t = typedLen();
      hr.current.move(t != null ? (op.delta < 0 ? -t : t) : op.delta);
      show();
    };
    el.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, { capture: true });
    return () => {
      finish(false);
      el.style.cursor = "";
      el.removeEventListener("pointerdown", down, { capture: true });
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, { capture: true });
    };
  }, [active, camera, gl, controls, units, root, onInfo, grabbedAt]);
  return null;
}

// ---------------------------------------------------------------- library models (loaded once per page)

const libCache = new Map<string, Promise<THREE.Object3D>>();
function loadTemplate(t: TemplateMeta) {
  if (!libCache.has(t.id)) libCache.set(t.id, loadModel(t.modelUrl!, "GLB").then((o) => { prepareModel(o); return o; }));
  return libCache.get(t.id)!;
}
export async function libraryFor(d: Design, metas: Record<string, TemplateMeta>): Promise<LibraryModels> {
  const ids = [...new Set(d.blocks.filter((b) => b.kind === "library").map((b) => (b as { templateId: string }).templateId))].filter((id) => metas[id]);
  const out: LibraryModels = {};
  await Promise.all(ids.map(async (id) => { out[id] = { meta: metas[id], object: await loadTemplate(metas[id]) }; }));
  return out;
}

// ---------------------------------------------------------------- the 3D view

const RED = new THREE.MeshStandardMaterial({ color: "#ef4444", emissive: "#7f1d1d", emissiveIntensity: 0.4, roughness: 0.5 });

export function Preview3D({ d: live, metas, tileUrl, satellite, bad, compact = false, base = null, onHide, pulling = false, setPulling, pull }: {
  d: Design; metas: Record<string, TemplateMeta>; tileUrl: string; satellite: number;
  /** Ids of structures with a problem (drawn red). */
  bad: Set<string>;
  /** Split view: smaller controls. */
  compact?: boolean;
  /** The uploaded model the design is drawn on (placed: north-up, on the ground). */
  base?: THREE.Object3D | null;
  /** Remove a part of the uploaded model (its address in the file). */
  onHide?: (path: string) => void;
  /** Push/Pull tool on: grab blocks, the roof or drawn faces and drag them up or down. */
  pulling?: boolean;
  setPulling?: (on: boolean) => void;
  pull?: PullHandlers;
}) {
  const [pullInfo, setPullInfo] = useState<string | null>(null);
  const grabbedAt = useRef(0); // when a pull last ended: that press was not a click on the uploaded model
  const sceneRef = useRef<THREE.Object3D | null>(null);
  const rootOf = useMemo(() => () => sceneRef.current, []);
  const [part, setPart] = useState<THREE.Object3D | null>(null);
  useEffect(() => setPart(null), [base]);
  const helper = useMemo(() => (part ? new THREE.BoxHelper(part, "#f97316") : null), [part]);
  const d = useDeferredValue(live); // keeps dragging in the plan smooth while the 3D catches up
  const [lib, setLib] = useState<LibraryModels | null>(null);
  const [structureOnly, setStructureOnly] = useState(false);
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [hour, setHour] = useState(12);
  const [playing, setPlaying] = useState(false);
  useEffect(() => { let on = true; libraryFor(d, metas).then((l) => on && setLib(l)).catch(() => on && setLib({})); return () => { on = false; }; }, [d, metas]);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setHour((h) => (h >= 18.5 ? 6 : Math.round((h + 0.1) * 10) / 10)), 120);
    return () => clearInterval(id);
  }, [playing]);

  const badKey = [...bad].sort().join(",");
  const scene = useMemo(() => {
    if (!lib) return null;
    const s = buildDesignScene(d, lib);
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
  }, [d, lib, badKey]);
  sceneRef.current = scene;
  useEffect(() => {
    scene?.traverse((o) => { if (/^Solar Panel /.test(o.name)) o.visible = !structureOnly; });
  }, [scene, structureOnly]);

  // camera and target are fixed from the first view, so editing does not make the camera jump
  // (re-framed once, when the first building appears; the "fit" button re-frames on demand)
  const frame = useRef<{ c: THREE.Vector3; r: number; empty: boolean; n: number } | null>(null);
  const [fitN, setFitN] = useState(0);
  if (scene && (!frame.current || (frame.current.empty && d.building.outline.length >= 3) || frame.current.n !== fitN)) {
    const box = new THREE.Box3().setFromObject(scene);
    if (base) box.union(new THREE.Box3().setFromObject(base));
    frame.current = box.isEmpty() ? { c: new THREE.Vector3(), r: 20, empty: true, n: fitN } : { c: box.getCenter(new THREE.Vector3()), r: Math.max(10, box.getSize(new THREE.Vector3()).length() / 2), empty: d.building.outline.length < 3, n: fitN };
  }

  const sun = useMemo(() => {
    const y = new Date().getFullYear();
    return sunState(istDate(y, month, 21, hour), d.site.lat, d.site.lng);
  }, [month, hour, d.site.lat, d.site.lng]);

  if (!scene || !frame.current) return <div className="flex h-full items-center justify-center text-sm text-slate-600">Loading 3D…</div>;
  const { c, r } = frame.current;
  const [sx, sy, sz] = sun.direction;
  const reach = r * 1.6 + Math.hypot(c.x, c.z); // the light aims at the site origin
  const lightPos: [number, number, number] = [sx * r * 4, Math.max(0.05, sy) * r * 4, sz * r * 4];
  const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60);
  const timeText = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`;

  return (
    <div className="relative h-full w-full">
      <Canvas key={`${frame.current.c.x.toFixed(1)},${frame.current.c.z.toFixed(1)},${frame.current.r.toFixed(1)},${fitN}`} shadows camera={{ fov: 45, position: [c.x + r * 1.6, c.y + r * 1.5, c.z + r * 2.3], near: 0.1, far: 5000 }} style={{ touchAction: "none" }}>
        <color attach="background" args={[sun.up ? "#a5c8ec" : "#1e293b"]} />
        <fog attach="fog" args={[sun.up ? "#cfe0f2" : "#1e293b", r * 20, 4000]} />
        <hemisphereLight args={["#dbeafe", "#7c705a", sun.up ? 0.75 : 0.25]} />
        <directionalLight position={lightPos} intensity={sun.up ? 2.4 : 0.05} castShadow
          shadow-mapSize={[2048, 2048]} shadow-camera-left={-reach} shadow-camera-right={reach} shadow-camera-top={reach} shadow-camera-bottom={-reach} shadow-camera-near={0.5} shadow-camera-far={r * 10} shadow-bias={-0.0004} />
        <Suspense fallback={null}>
          <SatelliteGround lat={d.site.lat} lng={d.site.lng} tileUrl={tileUrl} opacity={satellite} />
          <primitive object={scene} />
          {base && (
            <primitive object={base} onClick={(e: { stopPropagation: () => void; object: THREE.Object3D; delta: number }) => {
              if (!onHide || Date.now() - grabbedAt.current < 500 || e.delta > 4) return; // a drag to orbit (or a pull) is not a click
              e.stopPropagation();
              setPart(e.object);
            }} />
          )}
          {helper && <primitive object={helper} />}
        </Suspense>
        {pull && <PullTool active={pulling} root={rootOf} units={d.units} h={pull} onInfo={setPullInfo} grabbedAt={grabbedAt} />}
        <OrbitControls makeDefault target={[c.x, c.y * 0.4, c.z]} maxPolarAngle={Math.PI / 2 - 0.03} maxDistance={1500} />
      </Canvas>

      {part && onHide && (
        <div className="absolute left-2 top-14 z-10 max-w-[90%] rounded-xl bg-white/95 p-2 text-xs shadow ring-1 ring-black/10">
          <div className="font-semibold text-slate-800">Part of the uploaded model: {part.name || part.parent?.name || "unnamed"}</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button className="rounded-lg bg-red-600 px-2 py-1 font-semibold text-white" onClick={() => { const pth = part.userData.basePath; if (typeof pth === "string" && pth) onHide(pth); setPart(null); }}>Remove this part</button>
            {part.parent && typeof part.parent.userData.basePath === "string" && part.parent.userData.basePath !== "" && (
              <button className="rounded-lg bg-slate-100 px-2 py-1 font-semibold text-slate-700" onClick={() => setPart(part.parent)}>Select the group it is in</button>
            )}
            <button className="rounded-lg px-2 py-1 text-slate-500" onClick={() => setPart(null)}>Cancel</button>
          </div>
        </div>
      )}
      {pulling && (
        <div className="pointer-events-none absolute inset-x-2 top-14 z-10 flex justify-center">
          <div className={`max-w-[95%] rounded-xl px-3 py-1.5 text-white shadow ${pullInfo ? "bg-slate-900/90 text-xs" : "bg-slate-900/70 text-[11px]"}`}>
            {pullInfo ?? "⇕ Drag the building, a block or a blue face up / down (or type 5m + Enter while pulling) · drag elsewhere or Alt+drag to orbit"}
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

      {/* bottom: sun position */}
      <div className={`absolute inset-x-2 bottom-2 z-10 rounded-xl bg-slate-900/80 px-3 py-2 text-white shadow backdrop-blur ${compact ? "text-[11px]" : "text-xs"}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setPlaying(!playing)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 hover:bg-white/25" aria-label={playing ? "Pause the sun" : "Play the sun across the day"}>{playing ? "❚❚" : "▶"}</button>
          <span className="w-16 shrink-0 font-semibold tabular-nums">☀ {timeText}</span>
          <input type="range" min={5} max={19} step={0.1} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} className="h-1.5 min-w-0 flex-1 accent-amber-400" aria-label="Time of day" />
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))} className="rounded-md bg-white/15 px-1 py-0.5 text-white" aria-label="Month">
            {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => <option key={m} value={i + 1} className="text-slate-900">{m} 21</option>)}
          </select>
        </div>
        {!compact && <div className="mt-1 text-[10px] text-white/70">Sun {sun.up ? `${Math.round(sun.altitudeDeg)}° high, from ${Math.round((sun.azimuthDeg + 360) % 360)}°` : "below the horizon"} · shadows are live</div>}
      </div>
    </div>
  );
}
