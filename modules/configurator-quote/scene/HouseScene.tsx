"use client";
// The 3D configurator scene (lazy-loaded: import it with next/dynamic, ssr:false).
// Procedural placeholder geometry for every component, a floating tag per component, smooth camera fly-to on
// click, highlight + blink, adaptive quality. Any component can be swapped for a real GLB through `models`
// (modelKey → URL), see docs/3d-quotation/README.md "Swapping in GLB models".
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Html, Line, OrbitControls, PerformanceMonitor, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { SceneLayout, Vec3 } from "./layout";

export interface SceneTag { slotKey: string; label: string; badge?: string; tone?: "included" | "upgrade" | "save" | "locked" }

export interface SceneLook {
  /** Earthing material, lightning arrester type and structure colour follow the selected options. */
  copperEarthing: boolean;
  eseLa: boolean;
  premiumBoxes: boolean;
  armouredAc: boolean;
}

export interface HouseSceneProps {
  layout: SceneLayout;
  tags: SceneTag[];
  look: SceneLook;
  focus: string | null;
  blink: string[];
  onSelect: (slotKey: string | null) => void;
  /** modelKey → GLB URL replacing the placeholder (panels: one module, instanced on every panel position). */
  models?: Partial<Record<string, string>>;
  cableLabel: string;
  onContextLost?: () => void;
}

const COLORS = {
  wall: "#f4efe6", wallDark: "#e6dccb", roof: "#d9d4cc", tin: "#9fb3c8", parapet: "#ebe4d6", panel: "#14254f", frame: "#c7ccd6",
  steel: "#9aa3ad", copper: "#c46a2b", gi: "#8d959e", cable: "#111827", ac: "#b45309", highlight: "#f5a300", ground: "#cfe3c2",
};

// ------------------------------------------------------------------ camera fly-to

function CameraRig({ to, controls }: { to: { camera: Vec3; target: Vec3 }; controls: React.RefObject<OrbitControlsImpl | null> }) {
  const { camera } = useThree();
  const goal = useRef({ cam: new THREE.Vector3(...to.camera), target: new THREE.Vector3(...to.target), active: true });
  // Only fly when the destination really changes (not on every price update), so a customer's own orbiting is kept.
  const key = `${to.camera.map((x) => x.toFixed(2)).join()}|${to.target.map((x) => x.toFixed(2)).join()}`;
  useEffect(() => {
    goal.current.cam.set(...to.camera);
    goal.current.target.set(...to.target);
    goal.current.active = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useFrame((_, dt) => {
    const g = goal.current;
    const c = controls.current;
    if (!g.active || !c) return;
    const k = 1 - Math.exp(-dt * 3.2); // frame-rate independent easing
    camera.position.lerp(g.cam, k);
    c.target.lerp(g.target, k);
    c.update();
    if (camera.position.distanceTo(g.cam) < 0.02 && c.target.distanceTo(g.target) < 0.02) g.active = false;
  });
  return null;
}

// ------------------------------------------------------------------ highlight / blink material

function useGlow(slot: string, focus: string | null, blink: string[]) {
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  const on = focus === slot;
  const blinking = blink.includes(slot);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const pulse = blinking ? (Math.sin(clock.elapsedTime * 8) + 1) / 2 : 0;
    m.emissive.set(COLORS.highlight);
    m.emissiveIntensity = on ? 0.45 : pulse * 0.9;
  });
  return ref;
}

function Glow({ slot, focus, blink, color, ...rest }: { slot: string; focus: string | null; blink: string[]; color: string; metalness?: number; roughness?: number }) {
  const ref = useGlow(slot, focus, blink);
  return <meshStandardMaterial ref={ref} color={color} {...rest} />;
}

// ------------------------------------------------------------------ GLB swap with fallback

class Fallback extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function Glb({ url, size }: { url: string; size: Vec3 }) {
  const { scene } = useGLTF(url);
  const obj = useMemo(() => {
    const o = scene.clone(true);
    const box = new THREE.Box3().setFromObject(o);
    const s = new THREE.Vector3();
    box.getSize(s);
    const k = Math.min(size[0] / (s.x || 1), size[1] / (s.y || 1), size[2] / (s.z || 1));
    o.scale.setScalar(k);
    const c = new THREE.Vector3();
    new THREE.Box3().setFromObject(o).getCenter(c);
    o.position.sub(c);
    return o;
  }, [scene, size]);
  return <primitive object={obj} />;
}

function Swappable({ url, size, children }: { url?: string; size: Vec3; children: ReactNode }) {
  if (!url) return <>{children}</>;
  return <Fallback fallback={children}><Suspense fallback={children}><Glb url={url} size={size} /></Suspense></Fallback>;
}

// ------------------------------------------------------------------ the house and its components

function House({ l, focus, blink }: { l: SceneLayout; focus: string | null; blink: string[] }) {
  const { w, d, h, floorH, storeys, parapet, sloped } = l.house;
  return (
    <group>
      <mesh position={[0, -0.05, 0]} receiveShadow><boxGeometry args={[w + 12, 0.1, d + 12]} /><meshStandardMaterial color={COLORS.ground} /></mesh>
      {Array.from({ length: storeys }, (_, i) => (
        <mesh key={i} position={[0, i * floorH + floorH / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[w, floorH - 0.04, d]} />
          <Glow slot="building" focus={focus} blink={blink} color={i % 2 ? COLORS.wallDark : COLORS.wall} />
        </mesh>
      ))}
      {/* windows and door, so the house reads as a house */}
      {Array.from({ length: storeys }, (_, i) => [-w / 4, w / 4].map((x, j) => (
        <mesh key={`${i}-${j}`} position={[x, i * floorH + 1.6, d / 2 + 0.01]}><planeGeometry args={[1.2, 1.1]} /><meshStandardMaterial color="#8fb4d9" /></mesh>
      )))}
      <mesh position={[0, 1.05, d / 2 + 0.012]}><planeGeometry args={[1, 2.1]} /><meshStandardMaterial color="#7a5232" /></mesh>
      {sloped ? (
        <mesh position={[0, h + 0.3, 0]} rotation={[-0.12, 0, 0]} castShadow receiveShadow>
          <boxGeometry args={[w + 0.6, 0.06, d + 0.6]} /><meshStandardMaterial color={COLORS.tin} metalness={0.5} roughness={0.5} />
        </mesh>
      ) : (
        <>
          <mesh position={[0, h + 0.02, 0]} receiveShadow><boxGeometry args={[w, 0.04, d]} /><meshStandardMaterial color={COLORS.roof} /></mesh>
          {[[0, d / 2], [0, -d / 2]].map(([x, z], k) => <mesh key={`pz${k}`} position={[x, h + parapet / 2, z]}><boxGeometry args={[w, parapet, 0.15]} /><meshStandardMaterial color={COLORS.parapet} /></mesh>)}
          {[[w / 2, 0], [-w / 2, 0]].map(([x, z], k) => <mesh key={`px${k}`} position={[x, h + parapet / 2, z]}><boxGeometry args={[0.15, parapet, d]} /><meshStandardMaterial color={COLORS.parapet} /></mesh>)}
        </>
      )}
    </group>
  );
}

function Panels({ l, focus, blink, url }: { l: SceneLayout; focus: string | null; blink: string[]; url?: string }) {
  return (
    <group>
      {l.panels.map((p, i) => (
        <group key={i} position={p.pos} rotation={[-(p.tiltDeg * Math.PI) / 180, 0, 0]}>
          <Swappable url={url} size={[p.w, 0.04, p.h]}>
            <mesh castShadow><boxGeometry args={[p.w, 0.04, p.h]} /><Glow slot="panels" focus={focus} blink={blink} color={COLORS.panel} metalness={0.3} roughness={0.25} /></mesh>
            <mesh position={[0, 0.021, 0]}><boxGeometry args={[p.w * 0.98, 0.002, p.h * 0.98]} /><meshStandardMaterial color="#1e3a8a" metalness={0.6} roughness={0.15} /></mesh>
          </Swappable>
        </group>
      ))}
    </group>
  );
}

function Structure({ l, focus, blink }: { l: SceneLayout; focus: string | null; blink: string[] }) {
  return (
    <group>
      {l.legs.map((g, i) => (
        <mesh key={i} position={[g.pos[0], g.pos[1] + g.height / 2, g.pos[2]]} castShadow>
          <cylinderGeometry args={[0.035, 0.035, g.height, 8]} />
          <Glow slot="structure" focus={focus} blink={blink} color={COLORS.steel} metalness={0.7} roughness={0.35} />
        </mesh>
      ))}
      {l.walkways.map((wk, i) => (
        <mesh key={`w${i}`} position={wk.pos} receiveShadow><boxGeometry args={wk.size} /><Glow slot="walkway" focus={focus} blink={blink} color="#a8b0b9" metalness={0.6} roughness={0.5} /></mesh>
      ))}
    </group>
  );
}

function Equipment({ l, look, focus, blink, models }: { l: SceneLayout; look: SceneLook; focus: string | null; blink: string[]; models?: HouseSceneProps["models"] }) {
  const earth = look.copperEarthing ? COLORS.copper : COLORS.gi;
  return (
    <group>
      <group position={l.inverter}>
        <Swappable url={models?.inverter} size={[0.18, 0.6, 0.45]}>
          <mesh castShadow><boxGeometry args={[0.18, 0.6, 0.45]} /><Glow slot="inverter" focus={focus} blink={blink} color="#f8fafc" /></mesh>
          <mesh position={[0.091, 0.15, 0]}><planeGeometry args={[0.001, 0.001]} /></mesh>
        </Swappable>
      </group>
      <mesh position={l.boxes.acdb}><boxGeometry args={[0.14, 0.4, 0.3]} /><Glow slot="acdb_dcdb" focus={focus} blink={blink} color={look.premiumBoxes ? "#334155" : "#cbd5e1"} /></mesh>
      <mesh position={l.boxes.dcdb}><boxGeometry args={[0.14, 0.4, 0.3]} /><Glow slot="acdb_dcdb" focus={focus} blink={blink} color={look.premiumBoxes ? "#334155" : "#cbd5e1"} /></mesh>
      <mesh position={l.boxes.meter}><boxGeometry args={[0.35, 0.45, 0.12]} /><Glow slot="net_meter" focus={focus} blink={blink} color="#e2e8f0" /></mesh>
      <Line points={l.cable} color={focus === "dc_cable" || blink.includes("dc_cable") ? COLORS.highlight : COLORS.cable} lineWidth={focus === "dc_cable" ? 4 : 2.5} />
      <Line points={[l.inverter, l.boxes.acdb, [l.boxes.acdb[0], 0.4, l.boxes.acdb[2]], [l.boxes.meter[0], 0.4, l.boxes.meter[2] - 0.02], l.boxes.meter]}
        color={focus === "ac_cable" ? COLORS.highlight : look.armouredAc ? "#57534e" : COLORS.ac} lineWidth={focus === "ac_cable" ? 4 : 2.5} />
      {l.earthPits.map((p, i) => (
        <group key={i} position={p}>
          <mesh position={[0, 0.06, 0]}><cylinderGeometry args={[0.25, 0.25, 0.12, 16]} /><Glow slot="earthing" focus={focus} blink={blink} color="#78716c" /></mesh>
          <mesh position={[0, 0.25, 0]}><cylinderGeometry args={[0.03, 0.03, 0.5, 8]} /><meshStandardMaterial color={earth} metalness={0.8} roughness={0.3} /></mesh>
        </group>
      ))}
      <Line points={[[l.earthPits[0][0], 0.15, l.earthPits[0][2]], [l.boxes.dcdb[0], 0.15, l.boxes.dcdb[2]], [l.boxes.dcdb[0], l.boxes.dcdb[1], l.boxes.dcdb[2]]]} color={earth} lineWidth={focus === "earthing" ? 4 : 2} />
      <Line points={[[l.earthPits[2][0], 0.15, l.earthPits[2][2]], [l.boxes.acdb[0], 0.15, l.boxes.acdb[2]], [l.boxes.acdb[0], l.boxes.acdb[1], l.boxes.acdb[2]]]} color={earth} lineWidth={focus === "earthing" ? 4 : 2} />
      <group position={l.la.base}>
        <mesh position={[0, l.la.height / 2, 0]} castShadow><cylinderGeometry args={[0.025, 0.04, l.la.height, 8]} /><Glow slot="la" focus={focus} blink={blink} color={look.copperEarthing ? COLORS.copper : COLORS.gi} metalness={0.8} roughness={0.3} /></mesh>
        {look.eseLa
          ? <mesh position={[0, l.la.height + 0.15, 0]}><sphereGeometry args={[0.14, 16, 12]} /><Glow slot="la" focus={focus} blink={blink} color="#e5e7eb" metalness={0.9} roughness={0.2} /></mesh>
          : <mesh position={[0, l.la.height + 0.12, 0]}><coneGeometry args={[0.06, 0.25, 8]} /><Glow slot="la" focus={focus} blink={blink} color={COLORS.gi} metalness={0.8} /></mesh>}
      </group>
      <Line points={[[l.la.base[0], l.la.base[1] + 0.1, l.la.base[2]], [-l.house.w / 2 - 0.05, l.la.base[1], l.la.base[2]], [-l.house.w / 2 - 0.05, 0.15, l.la.base[2]], [l.earthPits[0][0], 0.15, -l.house.d / 2 - 0.5]]}
        color={earth} lineWidth={1.5} dashed dashSize={0.3} gapSize={0.15} />
    </group>
  );
}

// ------------------------------------------------------------------ tags

const TONE: Record<NonNullable<SceneTag["tone"]>, string> = {
  included: "bg-white text-ink ring-black/10", upgrade: "bg-sun-400 text-ink ring-sun-500/40", save: "bg-money-500 text-white ring-money-600/40", locked: "bg-slate-200 text-slate-600 ring-slate-300",
};

function Tags({ l, tags, focus, blink, onSelect }: { l: SceneLayout; tags: SceneTag[]; focus: string | null; blink: string[]; onSelect: (k: string) => void }) {
  return (
    <>
      {tags.map((t) => {
        const a = l.anchors[t.slotKey];
        if (!a) return null;
        const hidden = focus && focus !== t.slotKey;
        return (
          <Html key={t.slotKey} position={a.tag} center zIndexRange={[20, 0]} style={{ pointerEvents: hidden ? "none" : "auto", opacity: hidden ? 0.35 : 1, transition: "opacity .3s" }}>
            <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(t.slotKey); }}
              className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-lg ring-1 transition-transform active:scale-95 ${TONE[t.tone ?? "included"]} ${blink.includes(t.slotKey) ? "animate-pulse ring-2 ring-sun-500" : ""} ${focus === t.slotKey ? "scale-110" : ""}`}>
              {t.label}{t.badge && <span className="ml-1 opacity-80">{t.badge}</span>}
            </button>
          </Html>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------ canvas

export default function HouseScene(p: HouseSceneProps) {
  const controls = useRef<OrbitControlsImpl | null>(null);
  const [dpr, setDpr] = useState(1.5);
  const [shadows, setShadows] = useState(true);
  const view = useMemo(() => (p.focus && p.layout.anchors[p.focus]) ? { camera: p.layout.anchors[p.focus].camera, target: p.layout.anchors[p.focus].target } : p.layout.overview, [p.focus, p.layout]);
  const { w, d, h } = p.layout.house;
  // Low-end phones: start with a lower pixel ratio and no shadows.
  useEffect(() => {
    const cores = (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 4;
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
    if (cores <= 4 || mem <= 3) { setDpr(1); setShadows(false); }
  }, []);
  return (
    <Canvas
      shadows={shadows}
      dpr={dpr}
      camera={{ position: p.layout.overview.camera, fov: 42, near: 0.1, far: 500 }}
      onPointerMissed={() => p.onSelect(null)}
      onCreated={({ gl }) => { gl.domElement.addEventListener("webglcontextlost", () => p.onContextLost?.(), { once: true }); }}
      gl={{ antialias: dpr > 1, powerPreference: "low-power" }}
    >
      <PerformanceMonitor onDecline={() => { setDpr(1); setShadows(false); }} />
      <color attach="background" args={["#eef3f8"]} />
      <hemisphereLight args={["#ffffff", "#cfe3c2", 0.9]} />
      <directionalLight position={[w, h * 2 + 8, d * 1.4]} intensity={1.6} castShadow={shadows} shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-w} shadow-camera-right={w} shadow-camera-top={d + h} shadow-camera-bottom={-d - h} />
      <House l={p.layout} focus={p.focus} blink={p.blink} />
      <Structure l={p.layout} focus={p.focus} blink={p.blink} />
      <Panels l={p.layout} focus={p.focus} blink={p.blink} url={p.models?.panels} />
      <Equipment l={p.layout} look={p.look} focus={p.focus} blink={p.blink} models={p.models} />
      <Html position={p.layout.cableLabel} center zIndexRange={[10, 0]}>
        <span className="pointer-events-none whitespace-nowrap rounded-md bg-ink/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">{p.cableLabel}</span>
      </Html>
      <Tags l={p.layout} tags={p.tags} focus={p.focus} blink={p.blink} onSelect={(k) => p.onSelect(k)} />
      <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.12} minDistance={2} maxDistance={80} maxPolarAngle={Math.PI / 2.05} />
      <CameraRig to={view} controls={controls} />
    </Canvas>
  );
}
