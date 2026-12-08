"use client";
// Live 3D of the studio design: the building, obstructions and structures standing on the satellite photo
// of the site (free imagery tiles laid on the ground), sun at the real position for the chosen date and
// time with live shadows, structures with a problem shown in red, and a "structure only" view that hides
// the panels to inspect the mounting.
import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { buildDesignScene, type LibraryModels } from "@/lib/design/build3d";
import type { Design, TemplateMeta } from "@/lib/design/types";
import { loadModel } from "@/lib/scene/load";
import { prepareModel } from "@/lib/scene/stage";
import { sunState } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { maxImageryZoom } from "@/lib/design/imagery";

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

// ---------------------------------------------------------------- satellite ground

const R = 6378137;
const mercator = (lat: number, lng: number, z: number) => {
  const n = 256 * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
const metersPerPixel = (lat: number, z: number) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** z);

/** Tiles of one zoom level covering ±half metres around the site (design origin = site lat/lng; +x east, +z south). */
export function groundTiles(lat: number, lng: number, zoom: number, half: number, tileUrl: string) {
  const mpp = metersPerPixel(lat, zoom), o = mercator(lat, lng, zoom), size = 256 * mpp;
  const out: { key: string; url: string; x: number; z: number; size: number }[] = [];
  for (let tx = Math.floor((o.x - half / mpp) / 256); tx <= Math.floor((o.x + half / mpp) / 256); tx++) {
    for (let ty = Math.floor((o.y - half / mpp) / 256); ty <= Math.floor((o.y + half / mpp) / 256); ty++) {
      out.push({ key: `${zoom}/${tx}/${ty}`, url: tileUrl.replace("{z}", String(zoom)).replace("{x}", String(tx)).replace("{y}", String(ty)), x: (tx * 256 - o.x) * mpp, z: (ty * 256 - o.y) * mpp, size });
    }
  }
  return out;
}

function Tile({ url, x, z, size, y, opacity }: { url: string; x: number; z: number; size: number; y: number; opacity: number }) {
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  useEffect(() => {
    let live = true;
    const l = new THREE.TextureLoader();
    l.setCrossOrigin("anonymous");
    l.load(url, (t) => { if (!live) { t.dispose(); return; } t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; setTex(t); }, undefined, () => { /* no imagery: plain ground stays */ });
    return () => { live = false; };
  }, [url]);
  useEffect(() => () => tex?.dispose(), [tex]);
  if (!tex) return null;
  return (
    <mesh rotation-x={-Math.PI / 2} position={[x + size / 2, y, z + size / 2]} receiveShadow>
      <planeGeometry args={[size + 0.02, size + 0.02]} />
      <meshStandardMaterial map={tex} roughness={1} metalness={0} transparent={opacity < 1} opacity={opacity} depthWrite={opacity >= 1} />
    </mesh>
  );
}

function SatelliteGround({ lat, lng, tileUrl, opacity }: { lat: number; lng: number; tileUrl: string; opacity: number }) {
  // a sharp inner area (zoom 19 ≈ 0.3 m per pixel) on a wider, coarser surround
  const [maxZ, setMaxZ] = useState<number | null>(null);
  useEffect(() => { let on = true; maxImageryZoom(tileUrl, lat, lng).then((z) => on && setMaxZ(z)); return () => { on = false; }; }, [tileUrl, lat, lng]);
  const inner = useMemo(() => (maxZ ? groundTiles(lat, lng, maxZ, maxZ >= 19 ? 110 : 180, tileUrl) : []), [lat, lng, tileUrl, maxZ]);
  const outer = useMemo(() => (maxZ ? groundTiles(lat, lng, Math.min(16, maxZ - 1), 800, tileUrl) : []), [lat, lng, tileUrl, maxZ]);
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.06, 0]} receiveShadow>
        <circleGeometry args={[1600, 48]} />
        <meshStandardMaterial color="#b9b5a6" />
      </mesh>
      {opacity > 0 && outer.map((t) => <Tile key={t.key} url={t.url} x={t.x} z={t.z} size={t.size} y={-0.04} opacity={opacity} />)}
      {opacity > 0 && inner.map((t) => <Tile key={t.key} url={t.url} x={t.x} z={t.z} size={t.size} y={-0.02} opacity={opacity} />)}
    </group>
  );
}

// ---------------------------------------------------------------- the 3D view

const RED = new THREE.MeshStandardMaterial({ color: "#ef4444", emissive: "#7f1d1d", emissiveIntensity: 0.4, roughness: 0.5 });

export function Preview3D({ d: live, metas, tileUrl, satellite, bad, compact = false }: {
  d: Design; metas: Record<string, TemplateMeta>; tileUrl: string; satellite: number;
  /** Ids of structures with a problem (drawn red). */
  bad: Set<string>;
  /** Split view: smaller controls. */
  compact?: boolean;
}) {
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
    return s;
  }, [d, lib, badKey]);
  useEffect(() => {
    scene?.traverse((o) => { if (/^Solar Panel /.test(o.name)) o.visible = !structureOnly; });
  }, [scene, structureOnly]);

  // camera and target are fixed from the first view, so editing does not make the camera jump
  // (re-framed once, when the first building appears; the "fit" button re-frames on demand)
  const frame = useRef<{ c: THREE.Vector3; r: number; empty: boolean; n: number } | null>(null);
  const [fitN, setFitN] = useState(0);
  if (scene && (!frame.current || (frame.current.empty && d.building.outline.length >= 3) || frame.current.n !== fitN)) {
    const box = new THREE.Box3().setFromObject(scene);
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
        </Suspense>
        <OrbitControls makeDefault target={[c.x, c.y * 0.4, c.z]} maxPolarAngle={Math.PI / 2 - 0.03} maxDistance={1500} />
      </Canvas>

      {/* top-right: structure-only toggle */}
      <div className="absolute right-2 top-2 z-10 flex gap-1">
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
