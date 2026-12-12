"use client";
// Removes unwanted parts from a library model (e.g. a bare frame drawn beside the structure with modules):
// click a part, delete it, then save. The cleaned model is handed back as a .glb file.
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { Bounds, OrbitControls } from "@react-three/drei";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { loadModel } from "@/lib/scene/load";

/** The chain of nodes from the first branching level down to the clicked mesh: [largest part, …, the mesh]. */
function chainTo(root: THREE.Object3D, hit: THREE.Object3D): THREE.Object3D[] {
  const up: THREE.Object3D[] = [];
  for (let n: THREE.Object3D | null = hit; n && n !== root; n = n.parent) up.unshift(n);
  // skip wrapper levels that hold everything (a single visible child)
  let parent = root, i = 0;
  while (i < up.length - 1 && parent.children.filter((c) => c.visible).length <= 1) { parent = up[i]; i++; }
  return up.slice(i);
}

/** The separate parts of the model: the children of the first level that holds more than one visible thing. */
function topParts(root: THREE.Object3D): THREE.Object3D[] {
  let n = root;
  for (;;) {
    const kids = n.children.filter((c) => c.visible);
    if (kids.length !== 1) return kids;
    n = kids[0];
  }
}

/** Hands the camera to the dialog, so a click near a thin bar can still find the part it belongs to. */
function Cam({ to }: { to: React.MutableRefObject<THREE.Camera | null> }) {
  const camera = useThree((s) => s.camera);
  useEffect(() => { to.current = camera; }, [camera, to]);
  return null;
}

export function TrimModel({ url, title, onClose, onSave }: { url: string; title: string; onClose: () => void; onSave: (file: File) => Promise<void> }) {
  const [root, setRoot] = useState<THREE.Object3D | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [chain, setChain] = useState<THREE.Object3D[]>([]);
  const [level, setLevel] = useState(0);
  const [removed, setRemoved] = useState<THREE.Object3D[]>([]);
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState(0);
  const sel = chain[level] ?? null;
  const helper = useRef<THREE.BoxHelper | null>(null);

  useEffect(() => {
    let off = false;
    loadModel(url, "GLB").then((o) => { if (!off) setRoot(o); }).catch((e) => { if (!off) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { off = true; };
  }, [url]);

  const box = useMemo(() => (sel ? new THREE.BoxHelper(sel, 0xdc2626) : null), [sel]);
  useEffect(() => { helper.current = box; return () => { box?.geometry.dispose(); }; }, [box]);

  const cam = useRef<THREE.Camera | null>(null);
  const down = useRef<[number, number]>([0, 0]);
  /** A click that hit nothing (steel bars are thin): take the smallest part whose outline on screen holds the click. */
  const pickNear = (e: MouseEvent) => {
    if (Math.hypot(e.clientX - down.current[0], e.clientY - down.current[1]) > 5) return; // the view was turned
    const el = e.target as HTMLElement, c = cam.current;
    if (!root || !c || !el?.getBoundingClientRect) return setChain([]);
    const r = el.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 2 - 1, y = -(((e.clientY - r.top) / r.height) * 2 - 1);
    let best: THREE.Object3D | null = null, area = Infinity;
    const v = new THREE.Vector3();
    for (const part of topParts(root)) {
      const b = new THREE.Box3().setFromObject(part);
      if (b.isEmpty()) continue;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const px of [b.min.x, b.max.x]) for (const py of [b.min.y, b.max.y]) for (const pz of [b.min.z, b.max.z]) {
        v.set(px, py, pz).project(c);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      const a = (x1 - x0) * (y1 - y0);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && a < area) { best = part; area = a; }
    }
    setChain(best ? [best] : []); setLevel(0);
  };
  const pick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (!root || e.delta > 5) return; // a drag turns the view
    const c = chainTo(root, e.object);
    setChain(c); setLevel(0);
  };
  const del = () => { if (!sel) return; sel.visible = false; setRemoved([...removed, sel]); setChain([]); setFit((f) => f + 1); };
  const undo = () => { const last = removed.at(-1); if (!last) return; last.visible = true; setRemoved(removed.slice(0, -1)); setFit((f) => f + 1); };
  const save = async () => {
    if (!root || !removed.length) return;
    setBusy(true); setErr(null);
    try {
      // hidden parts are left out of the export
      const buf = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
      await onSave(new File([buf as ArrayBuffer], "model.glb", { type: "model/gltf-binary" }));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-3">
      <div className="w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          <b className="min-w-0 flex-1 truncate text-sm">Remove parts · {title}</b>
          <button type="button" className="btn bg-slate-100 px-3 py-1.5 text-xs" disabled={!removed.length || busy} onClick={undo}>↶ Undo</button>
          <button type="button" className="btn bg-brand-600 px-3 py-1.5 text-xs text-white disabled:opacity-40" disabled={!removed.length || busy} onClick={() => void save()}>{busy ? "Saving…" : `Save model (${removed.length} removed)`}</button>
          <button type="button" className="btn bg-slate-100 px-3 py-1.5 text-xs" disabled={busy} onClick={onClose}>Close</button>
        </div>
        <div className="relative aspect-[3/2] w-full bg-gradient-to-b from-sky-50 to-slate-100" onPointerDownCapture={(e) => { down.current = [e.clientX, e.clientY]; }}>
          <Canvas camera={{ position: [6, 5, 8], fov: 40 }} onPointerMissed={pickNear}>
            <Cam to={cam} />
            <hemisphereLight args={["#ffffff", "#9aa4b2", 1.1]} />
            <directionalLight position={[5, 10, 6]} intensity={1.2} />
            {root && <Bounds key={fit} fit clip margin={1.2}><primitive object={root} onClick={pick} /></Bounds>}
            {box && <primitive object={box} />}
            <OrbitControls makeDefault />
          </Canvas>
          {!root && !err && <p className="absolute inset-0 grid place-items-center text-sm text-muted">Loading the model…</p>}
          {sel && (
            <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2 rounded-xl bg-white/95 p-2 text-xs shadow ring-1 ring-slate-200">
              <span className="font-semibold">Selected: {sel.name || "part"}</span>
              {chain.length > 1 && (
                <>
                  <button type="button" className="btn bg-slate-100 px-2 py-1" disabled={level === 0} onClick={() => setLevel(level - 1)}>Bigger</button>
                  <button type="button" className="btn bg-slate-100 px-2 py-1" disabled={level >= chain.length - 1} onClick={() => setLevel(level + 1)}>Smaller</button>
                </>
              )}
              <button type="button" className="btn bg-red-600 px-2 py-1 font-semibold text-white" onClick={del}>🗑 Delete this part</button>
            </div>
          )}
        </div>
        <p className="px-4 py-2 text-xs text-muted">Click the part you do not need (it gets a red box), then “Delete this part”. Use Bigger / Smaller if the box is not around the right piece. Drag to turn · scroll to zoom.</p>
        {err && <p className="mx-4 mb-3 rounded-lg bg-red-50 p-2 text-xs text-red-700">{err}</p>}
      </div>
    </div>
  );
}
