"use client";
// The 3D configurator scene (lazy-loaded: import it with next/dynamic, ssr:false).
// Procedural placeholder geometry for every component, a floating tag per component, smooth camera fly-to on
// click, highlight + blink, adaptive quality. Any component can be swapped for a real GLB through `models`
// (modelKey → URL), see docs/3d-quotation/README.md "Swapping in GLB models".
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Environment, Html, Lightformer, Line, OrbitControls, PerformanceMonitor, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { detectPanels, nodeAtPath } from "@/lib/scene/panels";
import { makeWalkRig } from "@/lib/scene/walkRig";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { SkeletonUtils } from "three-stdlib";
import { buildTable, PERSON_H, type Joint, type Member, type PanelBox, type SceneLayout, type SheetRoof, type TableSpec, type Vec3 } from "./layout";

export interface SceneTag { slotKey: string; label: string; badge?: string; tone?: "included" | "upgrade" | "save" | "locked" }

export interface SceneLook {
  /** Earthing material, lightning arrester type and structure colour follow the selected options. */
  copperEarthing: boolean;
  eseLa: boolean;
  /** Brass lightning arrester (else copper-bonded). */
  brassLa?: boolean;
  premiumBoxes: boolean;
  armouredAc: boolean;
  /** A battery is chosen: a battery cabinet stands below the inverter, cabled to it. */
  battery?: boolean;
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
  /** Uploaded 3D model of the chosen structure design (replaces the drawn structure and panels). */
  structureUrl?: string;
  /** For a Library structure model: how many of its module places stay empty (places it holds − the customer's panels). */
  structureSpare?: number;
  cableLabel: string;
  /** Scale labels: the person ("5′10″ person") and the clear height under the panels ("2.4 m clear"). */
  personLabel?: string;
  heightLabel?: (m: number) => string;
  /** Formats a length (metres and feet) for the roof-space dimensions of the structure. */
  lengthLabel?: (m: number) => string;
  /** Labels of the three earth pits (DC / AC / lightning arrester), shown when earthing is in focus. */
  pitLabels?: [string, string, string];
  /** Shown beside the lightning-arrester mast when it is extended. */
  laLabel?: string;
  /** Captions of the guided structure tour (runs while the structure is focused). Omit to turn the tour off. */
  tour?: TourText;
  onContextLost?: () => void;
}

export interface TourText {
  rise: string;
  legRafter: string;
  rafterPurlin: string;
  clamp: string;
  /** LA tip height above the panels, and the extender length (0: none). */
  la: (aboveM: number, extenderM: number) => string;
}

const COLORS = {
  wall: "#efe9df", wallDark: "#e2d8c8", roof: "#b9b4ab", tin: "#9fb3c8", parapet: "#dcd4c6", panel: "#0d1b3d", frame: "#c9ced6",
  steel: "#b4bcc5", copper: "#c46a2b", gi: "#8d959e", cable: "#111827", ac: "#b45309", highlight: "#f5a300", ground: "#cfe3c2",
};

// ------------------------------------------------------------------ camera fly-to

function CameraRig({ to, controls }: { to: { camera: Vec3; target: Vec3 }; controls: React.RefObject<OrbitControlsImpl | null> }) {
  const { camera, size } = useThree();
  // a tall, narrow canvas (phones held upright) sees less to the sides: step back so nothing is cut off
  const back = size.width < size.height ? Math.min(1.7, size.height / size.width) : 1;
  const goal = useRef({ cam: new THREE.Vector3(...to.camera), target: new THREE.Vector3(...to.target), active: true });
  // Only fly when the destination really changes (not on every price update), so a customer's own orbiting is kept.
  const key = `${to.camera.map((x) => x.toFixed(2)).join()}|${to.target.map((x) => x.toFixed(2)).join()}`;
  useEffect(() => {
    goal.current.target.set(...to.target);
    goal.current.cam.set(...to.camera).sub(goal.current.target).multiplyScalar(back).add(goal.current.target);
    goal.current.active = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, back]);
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

function useGlow(slot: string, focus: string | null, blink: string[], focusLevel = 0.45) {
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  const on = focus === slot;
  const blinking = blink.includes(slot);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const pulse = blinking ? (Math.sin(clock.elapsedTime * 8) + 1) / 2 : 0;
    m.emissive.set(COLORS.highlight);
    m.emissiveIntensity = on ? focusLevel : pulse * 0.9;
  });
  return ref;
}

function Glow({ slot, focus, blink, color, focusLevel, ...rest }: { slot: string; focus: string | null; blink: string[]; color: string; metalness?: number; roughness?: number; focusLevel?: number; map?: THREE.Texture }) {
  const ref = useGlow(slot, focus, blink, focusLevel);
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

// ---- procedural surface textures (drawn once on a small canvas: no downloads)
const texCache = new Map<string, THREE.CanvasTexture>();
function noiseTexture(key: string, base: string, tones: string[], opts: { size?: number; dots?: number; grid?: number; repeat?: [number, number] } = {}) {
  const hit = texCache.get(key);
  if (hit || typeof document === "undefined") return hit ?? null;
  const size = opts.size ?? 256;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  // a fixed seed keeps the look the same on every visit
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < (opts.dots ?? 2600); i++) {
    g.fillStyle = tones[Math.floor(rnd() * tones.length)];
    g.globalAlpha = 0.12 + rnd() * 0.25;
    const r = 0.6 + rnd() * 2.4;
    g.beginPath(); g.arc(rnd() * size, rnd() * size, r, 0, Math.PI * 2); g.fill();
  }
  g.globalAlpha = 1;
  if (opts.grid) {
    g.strokeStyle = "rgba(70,66,60,.28)"; g.lineWidth = 1;
    const step = size / opts.grid;
    for (let k = 0; k <= opts.grid; k++) { g.beginPath(); g.moveTo(k * step, 0); g.lineTo(k * step, size); g.moveTo(0, k * step); g.lineTo(size, k * step); g.stroke(); }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(...(opts.repeat ?? [1, 1]));
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  texCache.set(key, t);
  return t;
}

/** Day sky: deep blue overhead fading to a pale, warm horizon, with a soft glow around the sun. */
function SkyDome({ sun }: { sun: Vec3 }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sunDir: { value: new THREE.Vector3(...sun).normalize() } },
    vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `varying vec3 vDir; uniform vec3 sunDir;
      void main(){
        float h = clamp(vDir.y, -0.2, 1.0);
        vec3 zenith = vec3(0.24, 0.52, 0.86), horizon = vec3(0.86, 0.92, 0.97), low = vec3(0.80, 0.86, 0.84);
        vec3 col = h > 0.0 ? mix(horizon, zenith, pow(h, 0.55)) : mix(horizon, low, clamp(-h * 5.0, 0.0, 1.0));
        float s = max(dot(normalize(vDir), sunDir), 0.0);
        col += vec3(1.0, 0.93, 0.78) * (pow(s, 600.0) * 1.6 + pow(s, 24.0) * 0.22);
        gl_FragColor = vec4(col, 1.0);
      }`,
  }), [sun]);
  return <mesh material={mat} renderOrder={-10}><sphereGeometry args={[220, 32, 16]} /></mesh>;
}

let cloudTex: THREE.CanvasTexture | null = null;
function cloudTexture() {
  if (cloudTex || typeof document === "undefined") return cloudTex;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 128;
  const g = c.getContext("2d")!;
  for (const [x, y, r] of [[70, 76, 44], [118, 60, 54], [170, 74, 46], [205, 84, 30], [42, 88, 26]]) {
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, "rgba(255,255,255,.95)"); grd.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grd; g.fillRect(0, 0, 256, 128);
  }
  cloudTex = new THREE.CanvasTexture(c);
  cloudTex.colorSpace = THREE.SRGBColorSpace;
  return cloudTex;
}

/** A few soft clouds drifting slowly, far behind the house. */
function Clouds() {
  const tex = useMemo(() => cloudTexture(), []);
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => { if (ref.current) ref.current.rotation.y += dt * 0.004; });
  if (!tex) return null;
  const at: [number, number, number, number][] = [[-90, 46, -120, 60], [40, 58, -150, 80], [130, 42, -60, 54], [-150, 52, 20, 70], [-40, 66, 150, 76], [110, 50, 120, 58]];
  return (
    <group ref={ref}>
      {at.map(([x, y, z, sc], i) => (
        <sprite key={i} position={[x, y, z]} scale={[sc, sc / 2, 1]}><spriteMaterial map={tex} transparent opacity={0.9} depthWrite={false} fog={false} /></sprite>
      ))}
    </group>
  );
}

function Tree({ at, s = 1 }: { at: Vec3; s?: number }) {
  return (
    <group position={at} scale={s}>
      <mesh position={[0, 1.1, 0]} castShadow><cylinderGeometry args={[0.11, 0.17, 2.2, 8]} /><meshStandardMaterial color="#6b4a2f" roughness={0.95} /></mesh>
      {([[0, 2.9, 0, 1.25, "#3f7d3a"], [0.7, 2.4, 0.2, 0.85, "#4c8f43"], [-0.6, 2.5, -0.3, 0.9, "#356e33"], [0.1, 3.7, -0.1, 0.8, "#55994a"]] as const).map(([x, y, z, r, c], i) => (
        <mesh key={i} position={[x, y, z]} castShadow><icosahedronGeometry args={[r, 1]} /><meshStandardMaterial color={c} roughness={0.95} flatShading /></mesh>
      ))}
    </group>
  );
}

/** Lawn, a paved apron round the house, the path to the road, trees and hedges: the house stands somewhere real. */
function Surroundings({ w, d }: { w: number; d: number }) {
  const grass = useMemo(() => noiseTexture("grass", "#6f9f50", ["#5c8a41", "#84b262", "#679648", "#93bd6e"], { repeat: [36, 36], dots: 3600 }), []);
  const paving = useMemo(() => noiseTexture("paving", "#b5afa4", ["#a19b90", "#c6c1b7", "#aba59a"], { grid: 4, repeat: [8, 8] }), []);
  const road = d / 2 + 7.5;
  // the road with its centre line, as one textured strip (one draw call)
  const asphalt = useMemo(() => {
    if (typeof document === "undefined") return null;
    const hit = texCache.get("asphalt");
    if (hit) return hit;
    const c = document.createElement("canvas");
    c.width = 64; c.height = 64;
    const g = c.getContext("2d")!;
    g.fillStyle = "#5b6066"; g.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 500; i++) { g.fillStyle = i % 2 ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.08)"; g.fillRect((i * 37) % 64, (i * 53) % 64, 1.5, 1.5); }
    g.fillStyle = "#e9e6dc"; g.fillRect(8, 31, 30, 2);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping; t.repeat.set(60, 1); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    texCache.set("asphalt", t);
    return t;
  }, []);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]} receiveShadow><circleGeometry args={[150, 48]} /><meshStandardMaterial color="#ffffff" map={grass ?? undefined} roughness={1} /></mesh>
      <mesh position={[0, 0.015, 0]} receiveShadow><boxGeometry args={[w + 2.2, 0.03, d + 2.2]} /><meshStandardMaterial color="#ffffff" map={paving ?? undefined} roughness={0.95} /></mesh>
      {/* path from the door to the road */}
      <mesh position={[0, 0.012, d / 2 + 3.6]} receiveShadow><boxGeometry args={[1.6, 0.024, 5.2]} /><meshStandardMaterial color="#ffffff" map={paving ?? undefined} roughness={0.95} /></mesh>
      <mesh position={[0, 0.008, road]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow><planeGeometry args={[300, 5]} /><meshStandardMaterial color="#ffffff" map={asphalt ?? undefined} roughness={0.92} /></mesh>
      {/* trees stay behind and to the west, clear of the usual camera side (south-east) */}
      <Tree at={[-w / 2 - 4.5, 0, -d / 2 - 2]} s={1.25} />
      <Tree at={[-w / 2 - 6.5, 0, d / 2 + 1.5]} s={1.05} />
      <Tree at={[-w / 2 - 3.2, 0, d / 2 + 4.6]} s={0.8} />
      <Tree at={[w / 4, 0, -d / 2 - 5.5]} s={1.35} />
      <Tree at={[w / 2 + 6.5, 0, -d / 2 - 4]} s={1.1} />
      <Tree at={[-w / 2 - 12, 0, -d / 2 - 9]} s={1.5} />
      <Tree at={[w / 2 + 13, 0, -d / 2 - 11]} s={1.4} />
      {/* low hedge along the road front */}
      {[-1, 1].map((sd) => <mesh key={sd} position={[sd * (w / 4 + 2.6), 0.3, d / 2 + 4.6]} castShadow><boxGeometry args={[w / 2 + 3, 0.6, 0.5]} /><meshStandardMaterial color="#4f8a45" roughness={1} /></mesh>)}
    </group>
  );
}

/** A window: frame, reflective glass with a mullion, a sill and a sunshade. `yaw` turns it onto its wall. */
function WindowUnit({ at, yaw = 0, wide = 1.25, high = 1.15 }: { at: Vec3; yaw?: number; wide?: number; high?: number }) {
  return (
    <group position={at} rotation={[0, yaw, 0]}>
      <mesh position={[0, 0, 0.02]}><boxGeometry args={[wide + 0.12, high + 0.12, 0.06]} /><meshStandardMaterial color="#f6f3ee" roughness={0.6} /></mesh>
      <mesh position={[0, 0, 0.052]}><planeGeometry args={[wide, high]} /><meshPhysicalMaterial color="#2c4a63" roughness={0.06} metalness={0.55} envMapIntensity={1.5} clearcoat={1} /></mesh>
      <mesh position={[0, 0, 0.056]}><boxGeometry args={[0.035, high, 0.012]} /><meshStandardMaterial color="#f6f3ee" /></mesh>
      <mesh position={[0, 0.12, 0.056]}><boxGeometry args={[wide, 0.03, 0.012]} /><meshStandardMaterial color="#f6f3ee" /></mesh>
      <mesh position={[0, -high / 2 - 0.09, 0.09]} castShadow><boxGeometry args={[wide + 0.3, 0.06, 0.2]} /><meshStandardMaterial color="#d9d2c6" roughness={0.8} /></mesh>
      <mesh position={[0, high / 2 + 0.16, 0.22]} castShadow><boxGeometry args={[wide + 0.4, 0.07, 0.46]} /><meshStandardMaterial color="#e6dfd3" roughness={0.8} /></mesh>
    </group>
  );
}

function House({ l, focus, blink }: { l: SceneLayout; focus: string | null; blink: string[] }) {
  const { w, d, h, floorH, storeys, parapet, sloped, roof } = l.house;
  const plaster = useMemo(() => noiseTexture("plaster", "#ffffff", ["#f1ede6", "#e9e4da", "#fbf9f5"], { size: 128, dots: 900, repeat: [3, 2] }), []);
  const slab = useMemo(() => {
    const t = noiseTexture("slab", "#a9a49a", ["#979288", "#b9b4aa", "#9f9a90", "#8b867d"], { grid: 2, dots: 3200 });
    if (t) t.repeat.set(Math.max(2, Math.round(w / 1.2)), Math.max(2, Math.round(d / 1.2)));
    return t;
  }, [w, d]);
  const floors = Array.from({ length: storeys }, (_, i) => i);
  return (
    <group>
      <Surroundings w={w} d={d} />
      {/* plinth */}
      <mesh position={[0, 0.2, 0]} castShadow receiveShadow><boxGeometry args={[w + 0.14, 0.4, d + 0.14]} /><meshStandardMaterial color="#b7ad9f" roughness={0.95} /></mesh>
      {floors.map((i) => (
        <mesh key={i} position={[0, i * floorH + floorH / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[w, floorH, d]} />
          <Glow slot="building" focus={focus} blink={blink} color={i % 2 ? COLORS.wallDark : COLORS.wall} roughness={0.92} map={plaster ?? undefined} />
        </mesh>
      ))}
      {/* slab bands at every floor line (a slim projection, kept inside the wall-mounted equipment) */}
      {floors.map((i) => <mesh key={`b${i}`} position={[0, (i + 1) * floorH - 0.07, 0]} castShadow><boxGeometry args={[w + 0.08, 0.14, d + 0.08]} /><meshStandardMaterial color="#f7f4ee" roughness={0.85} /></mesh>)}
      {/* windows: front, back and west walls (the east wall carries the inverter and boxes) */}
      {floors.map((i) => {
        const y = i * floorH + 1.65;
        return (
          <group key={`w${i}`}>
            {[-w / 4, w / 4].map((x) => <WindowUnit key={`f${x}`} at={[x, y, d / 2]} />)}
            {[-w / 4, w / 4].map((x) => <WindowUnit key={`k${x}`} at={[x, y, -d / 2]} yaw={Math.PI} />)}
            {[-d / 4, d / 4].map((z) => <WindowUnit key={`s${z}`} at={[-w / 2, y, z]} yaw={-Math.PI / 2} />)}
          </group>
        );
      })}
      {/* door: frame, leaf, handle, canopy and two steps */}
      <group position={[0, 0, d / 2]}>
        <mesh position={[0, 1.25, 0.02]}><boxGeometry args={[1.22, 2.3, 0.06]} /><meshStandardMaterial color="#f6f3ee" roughness={0.6} /></mesh>
        <mesh position={[0, 1.22, 0.055]}><boxGeometry args={[1.02, 2.12, 0.03]} /><meshStandardMaterial color="#6f4526" roughness={0.55} /></mesh>
        {[0.62, 1.55].map((y) => <mesh key={y} position={[0, y + 0.2, 0.073]}><boxGeometry args={[0.74, 0.62, 0.01]} /><meshStandardMaterial color="#7d5130" roughness={0.5} /></mesh>)}
        <mesh position={[0.4, 1.2, 0.09]}><sphereGeometry args={[0.035, 12, 10]} /><meshStandardMaterial color="#d4b15a" metalness={0.9} roughness={0.25} /></mesh>
        <mesh position={[0, 2.62, 0.4]} castShadow><boxGeometry args={[1.9, 0.08, 0.8]} /><meshStandardMaterial color="#e6dfd3" roughness={0.8} /></mesh>
        {[0, 1].map((k) => <mesh key={k} position={[0, 0.3 - k * 0.15, 0.25 + k * 0.3]} castShadow receiveShadow><boxGeometry args={[1.8, 0.15, 0.5 + k * 0.1]} /><meshStandardMaterial color="#b7ad9f" roughness={0.95} /></mesh>)}
      </group>
      {roof ? <SheetRoofMesh roof={roof} focus={focus} blink={blink} /> : sloped ? (
        <mesh position={[0, h + 0.3, 0]} rotation={[-0.12, 0, 0]} castShadow receiveShadow>
          <boxGeometry args={[w + 0.6, 0.06, d + 0.6]} /><meshStandardMaterial color={COLORS.tin} metalness={0.5} roughness={0.5} />
        </mesh>
      ) : (
        <>
          <mesh position={[0, h + 0.02, 0]} receiveShadow><boxGeometry args={[w, 0.04, d]} /><meshStandardMaterial color="#ffffff" map={slab ?? undefined} roughness={0.95} /></mesh>
          {[[0, d / 2], [0, -d / 2]].map(([x, z], k) => (
            <group key={`pz${k}`} position={[x, h, z]}>
              <mesh position={[0, parapet / 2, 0]} castShadow receiveShadow><boxGeometry args={[w + 0.15, parapet, 0.15]} /><meshStandardMaterial color={COLORS.parapet} roughness={0.92} map={plaster ?? undefined} /></mesh>
              <mesh position={[0, parapet + 0.02, 0]}><boxGeometry args={[w + 0.23, 0.04, 0.23]} /><meshStandardMaterial color="#f7f4ee" roughness={0.85} /></mesh>
            </group>
          ))}
          {[[w / 2, 0], [-w / 2, 0]].map(([x, z], k) => (
            <group key={`px${k}`} position={[x, h, z]}>
              <mesh position={[0, parapet / 2, 0]} castShadow receiveShadow><boxGeometry args={[0.15, parapet, d - 0.15]} /><meshStandardMaterial color={COLORS.parapet} roughness={0.92} map={plaster ?? undefined} /></mesh>
              <mesh position={[0, parapet + 0.02, 0]}><boxGeometry args={[0.23, 0.04, d - 0.07]} /><meshStandardMaterial color="#f7f4ee" roughness={0.85} /></mesh>
            </group>
          ))}
        </>
      )}
    </group>
  );
}

/** A corrugated tin roof on one slope or two (gable), with the wall gable / wedge filled under it. */
function SheetRoofMesh({ roof, focus, blink }: { roof: SheetRoof; focus: string | null; blink: string[] }) {
  const { gable, yawDeg, pitchDeg, eaveY, rise, lw, ld } = roof;
  const p = (pitchDeg * Math.PI) / 180;
  const tex = useMemo(() => corrugation(), []);
  // wall infill under the roof: a triangle (gable) or a right-angle wedge (single slope), across the roof's depth
  const fill = useMemo(() => {
    const sh = new THREE.Shape();
    const hl = ld / 2;
    if (gable) { sh.moveTo(-hl, 0); sh.lineTo(hl, 0); sh.lineTo(0, rise); sh.closePath(); }
    else { sh.moveTo(-hl, 0); sh.lineTo(hl, 0); sh.lineTo(-hl, rise); sh.closePath(); }
    const g = new THREE.ExtrudeGeometry(sh, { depth: lw, bevelEnabled: false });
    g.translate(0, 0, -lw / 2);
    // the shape's x runs along the slope (local z), the extrusion along local x
    g.rotateY(-Math.PI / 2);
    return g;
  }, [gable, ld, lw, rise]);
  const sheetLen = (gable ? ld / 2 : ld) / Math.cos(p) + 0.4;
  const faces = gable ? [1, -1] : [1];
  return (
    <group rotation={[0, (yawDeg * Math.PI) / 180, 0]}>
      <mesh geometry={fill} position={[0, eaveY - 0.1, 0]} castShadow receiveShadow><meshStandardMaterial color={COLORS.wall} side={THREE.DoubleSide} /></mesh>
      {faces.map((f) => {
        const zc = gable ? f * (ld / 4) : 0;
        const yc = eaveY + (gable ? rise / 2 : rise / 2);
        return (
          <mesh key={f} position={[0, yc + 0.03, zc]} rotation={new THREE.Euler(p, f > 0 ? 0 : Math.PI, 0, "YXZ")} castShadow receiveShadow>
            <boxGeometry args={[lw + 0.5, 0.04, sheetLen]} />
            <Glow slot="building" focus={focus} blink={blink} color={COLORS.tin} metalness={0.55} roughness={0.45} map={tex ?? undefined} />
          </mesh>
        );
      })}
      {gable && <mesh position={[0, eaveY + rise + 0.06, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.07, 0.07, lw + 0.5, 8]} /><meshStandardMaterial color="#9aa3ad" metalness={0.6} roughness={0.4} /></mesh>}
    </group>
  );
}

// corrugated sheet look: light/dark stripes down the slope
let corrTex: THREE.CanvasTexture | null = null;
function corrugation() {
  if (corrTex || typeof document === "undefined") return corrTex;
  const c = document.createElement("canvas");
  c.width = 64; c.height = 8;
  const g = c.getContext("2d")!;
  const grd = g.createLinearGradient(0, 0, 64, 0);
  for (let k = 0; k <= 4; k++) { grd.addColorStop(k / 4, k % 2 ? "#8d97a3" : "#e4e9ef"); }
  g.fillStyle = grd; g.fillRect(0, 0, 64, 8);
  corrTex = new THREE.CanvasTexture(c);
  corrTex.wrapS = corrTex.wrapT = THREE.RepeatWrapping;
  corrTex.repeat.set(40, 1);
  corrTex.colorSpace = THREE.SRGBColorSpace;
  return corrTex;
}

// ---- solar module: a cell texture (half-cut mono cells, busbars), aluminium frame, glass
let cellTex: THREE.CanvasTexture | null = null;
function cellTexture() {
  if (cellTex || typeof document === "undefined") return cellTex;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#dfe5ee"; g.fillRect(0, 0, 256, 512); // backsheet showing between cells
  const cols = 6, rows = 20, pad = 2;
  const cw = (256 - pad * (cols + 1)) / cols, ch = (512 - pad * (rows + 1) - 6) / rows;
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
    const x = pad + k * (cw + pad), y = pad + r * (ch + pad) + (r >= rows / 2 ? 6 : 0);
    const grd = g.createLinearGradient(x, y, x + cw, y + ch);
    grd.addColorStop(0, "#14244a"); grd.addColorStop(1, "#0a1631");
    g.fillStyle = grd; g.fillRect(x, y, cw, ch);
    g.fillStyle = "rgba(190,200,215,.55)";
    for (let b = 1; b <= 4; b++) g.fillRect(x + (b * cw) / 5 - 0.5, y, 1, ch); // busbars
  }
  cellTex = new THREE.CanvasTexture(c);
  cellTex.colorSpace = THREE.SRGBColorSpace;
  cellTex.anisotropy = 4;
  return cellTex;
}

function Module({ p, focus, blink, url }: { p: PanelBox; focus: string | null; blink: string[]; url?: string }) {
  const tex = useMemo(() => cellTexture(), []);
  const f = 0.035; // frame width
  return (
    <group position={p.pos} rotation={new THREE.Euler((p.tiltDeg * Math.PI) / 180, ((p.yawDeg ?? 0) * Math.PI) / 180, 0, "YXZ")}>
      <Swappable url={url} size={[p.w, 0.035, p.h]}>
        <mesh castShadow receiveShadow><boxGeometry args={[p.w - 0.01, 0.03, p.h - 0.01]} /><Glow slot="panels" focus={focus} blink={blink} color="#1a2340" metalness={0.2} roughness={0.6} /></mesh>
        <mesh position={[0, 0.0155, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[p.w - 2 * f, p.h - 2 * f]} />
          <meshPhysicalMaterial map={tex ?? undefined} color={tex ? "#ffffff" : COLORS.panel} roughness={0.12} metalness={0.1} clearcoat={1} clearcoatRoughness={0.05} />
        </mesh>
        {/* aluminium frame */}
        {[[0, p.h / 2 - f / 2, p.w, f], [0, -p.h / 2 + f / 2, p.w, f], [p.w / 2 - f / 2, 0, f, p.h], [-p.w / 2 + f / 2, 0, f, p.h]].map(([x, z, sx, sz], i) => (
          <mesh key={i} position={[x, 0.012, z]} castShadow><boxGeometry args={[sx, 0.038, sz]} /><meshStandardMaterial color="#d5d9df" metalness={0.9} roughness={0.28} /></mesh>
        ))}
      </Swappable>
    </group>
  );
}

function Panels({ list, focus, blink, url }: { list: PanelBox[]; focus: string | null; blink: string[]; url?: string }) {
  return <group>{list.map((p, i) => <Module key={i} p={p} focus={focus} blink={blink} url={url} />)}</group>;
}

/** Empty place of the structure design (e.g. 3 spare places on the 10-panel design for 7 panels). */
function SparePlace({ p }: { p: PanelBox }) {
  return (
    <group position={p.pos} rotation={[(p.tiltDeg * Math.PI) / 180, 0, 0]}>
      <mesh><boxGeometry args={[p.w - 0.04, 0.005, p.h - 0.04]} /><meshStandardMaterial color="#f5a300" transparent opacity={0.16} depthWrite={false} /></mesh>
      <Line points={[[-p.w / 2 + 0.03, 0.01, -p.h / 2 + 0.03], [p.w / 2 - 0.03, 0.01, -p.h / 2 + 0.03], [p.w / 2 - 0.03, 0.01, p.h / 2 - 0.03], [-p.w / 2 + 0.03, 0.01, p.h / 2 - 0.03], [-p.w / 2 + 0.03, 0.01, -p.h / 2 + 0.03]]}
        color="#f5a300" lineWidth={1.5} dashed dashSize={0.12} gapSize={0.08} />
    </group>
  );
}

// ---- GI steel members (square hollow sections between two points)
const UP = new THREE.Vector3(0, 1, 0);
// Real GI sections, not plain boxes: square hollow tube for legs / braces / ties (open ends visible), lipped
// C-channel for rafters and purlins, a base plate with anchor bolts. Hot-dip galvanised finish (spangle map,
// metallic, a little rough) lit by the scene's environment. Geometry is cached per section and length.
const secCache = new Map<string, THREE.BufferGeometry>();
function sectionGeo(kind: Member["kind"], size: number, len: number) {
  const k = `${kind}|${size.toFixed(3)}|${len.toFixed(2)}`;
  const hit = secCache.get(k);
  if (hit) return hit;
  const h = size / 2, t = Math.max(0.002, size * 0.06);
  const shape = new THREE.Shape();
  if (kind === "rafter" || kind === "purlin") {
    // lipped C: web along x, flanges along y, small lips turned in
    const b = size * 0.62, lip = size * 0.22;
    shape.moveTo(-h, -b / 2); shape.lineTo(h, -b / 2); shape.lineTo(h, -b / 2 + lip); shape.lineTo(h - t, -b / 2 + lip); shape.lineTo(h - t, -b / 2 + t);
    shape.lineTo(-h + t, -b / 2 + t); shape.lineTo(-h + t, b / 2 - t); shape.lineTo(h - t, b / 2 - t); shape.lineTo(h - t, b / 2 - lip); shape.lineTo(h, b / 2 - lip);
    shape.lineTo(h, b / 2); shape.lineTo(-h, b / 2); shape.lineTo(-h, -b / 2);
  } else {
    shape.moveTo(-h, -h); shape.lineTo(h, -h); shape.lineTo(h, h); shape.lineTo(-h, h); shape.lineTo(-h, -h);
    const hole = new THREE.Path();
    hole.moveTo(-h + t, -h + t); hole.lineTo(-h + t, h - t); hole.lineTo(h - t, h - t); hole.lineTo(h - t, -h + t); hole.lineTo(-h + t, -h + t);
    shape.holes.push(hole);
  }
  const g = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false, steps: 1 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, 0);
  g.computeBoundingBox();
  const y0 = g.boundingBox!.min.y, y1 = g.boundingBox!.max.y;
  g.translate(0, -(y0 + y1) / 2, 0);
  g.computeVertexNormals();
  secCache.set(k, g);
  return g;
}
function Steel({ m, focus, blink }: { m: Member; focus: string | null; blink: string[] }) {
  const { pos, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...m.a), b = new THREE.Vector3(...m.b);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize());
    return { pos: a.add(b).multiplyScalar(0.5), quat, len };
  }, [m]);
  const tex = galvanised();
  const geo = useMemo(() => (m.kind === "plate" ? null : sectionGeo(m.kind, m.size, len)), [m.kind, m.size, len]);
  if (m.kind === "plate") {
    return (
      <group position={pos}>
        <mesh receiveShadow castShadow><boxGeometry args={[0.2, 0.01, 0.2]} /><meshStandardMaterial color="#a9b0b7" metalness={0.8} roughness={0.5} map={tex ?? undefined} /></mesh>
        {/* grout pad under the plate */}
        <mesh position={[0, -0.012, 0]} receiveShadow><boxGeometry args={[0.26, 0.02, 0.26]} /><meshStandardMaterial color="#a39d94" roughness={0.95} /></mesh>
      </group>
    );
  }
  return (
    <mesh position={pos} quaternion={quat} geometry={geo ?? undefined} castShadow receiveShadow>
      <Glow slot="structure" focus={focus} blink={blink} focusLevel={0} color={m.kind === "purlin" || m.kind === "rafter" ? "#d3d8dd" : "#c7cdd3"} metalness={0.82} roughness={0.42} map={tex ?? undefined} />
    </mesh>
  );
}

/** The raised structure with its panels; the clear height animates when low-rise ↔ high-rise is switched. */
/** Text drawn on a canvas and shown as a sprite in the scene (always faces the camera, no DOM overlay). */
function TextSprite({ text, position, height = 0.034, bg = "#f5b400", fg = "#14202b", screen = true }: { text: string; position: Vec3; height?: number; bg?: string; fg?: string; screen?: boolean }) {
  const { tex, aspect } = useMemo(() => {
    const c = document.createElement("canvas");
    const px = 64, pad = 20;
    const ctx = c.getContext("2d")!;
    const font = `700 ${px * 0.62}px system-ui, -apple-system, "Segoe UI", "Noto Sans Bengali", sans-serif`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    c.width = w; c.height = px;
    ctx.font = font;
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.roundRect(0, 0, w, px, 14); ctx.fill();
    ctx.fillStyle = fg; ctx.textBaseline = "middle"; ctx.fillText(text, pad, px / 2 + 2);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return { tex: t, aspect: w / px };
  }, [text, bg, fg]);
  useEffect(() => () => tex.dispose(), [tex]);
  return (
    <sprite position={position} scale={[height * aspect, height, 1]} renderOrder={10}>
      <spriteMaterial map={tex} depthTest={false} transparent toneMapped={false} sizeAttenuation={!screen} />
    </sprite>
  );
}

// ---- nuts & bolts at every joint (hex heads; aluminium clamps on the panels); the toured kind pulses
const HEX = new THREE.CylinderGeometry(0.022, 0.022, 0.026, 6);
const CLAMP = new THREE.BoxGeometry(0.045, 0.03, 0.07);
function Bolts({ joints, hi }: { joints: Joint[]; hi: Joint["kind"] | null }) {
  const groups = useMemo(() => {
    const by = new Map<Joint["kind"], Joint[]>();
    for (const j of joints) by.set(j.kind, [...(by.get(j.kind) ?? []), j]);
    return [...by.entries()];
  }, [joints]);
  return <>{groups.map(([kind, list]) => <BoltSet key={kind} list={list} kind={kind} on={hi === kind} />)}</>;
}
function BoltSet({ list, kind, on }: { list: Joint[]; kind: Joint["kind"]; on: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const o = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const big = kind === "clamp" ? 1.3 : 2.8;
    const pulse = on ? big + Math.sin(clock.elapsedTime * 6) * big * 0.2 : 1;
    list.forEach((j, i) => {
      o.position.set(...j.pos);
      o.rotation.set(kind === "clamp" || kind === "base" ? 0 : 0, 0, kind === "legRafter" || kind === "rafterPurlin" ? Math.PI / 2 : 0);
      o.scale.setScalar(pulse);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    if (mat.current) { mat.current.emissive.set(COLORS.highlight); mat.current.emissiveIntensity = on ? 1.1 + Math.sin(clock.elapsedTime * 6) * 0.5 : 0; mat.current.color.set(on ? "#ffcf4a" : kind === "clamp" ? "#d9dde2" : "#9aa1a8"); }
  });
  return (
    <instancedMesh ref={ref} args={[kind === "clamp" ? CLAMP : HEX, undefined, list.length]} castShadow frustumCulled={false}>
      <meshStandardMaterial ref={mat} color={kind === "clamp" ? "#d9dde2" : "#9aa1a8"} metalness={0.7} roughness={0.35} />
    </instancedMesh>
  );
}

function Table({ spec, focus, blink, url, heightLabel, lengthLabel, hi, replay }: { spec: TableSpec; focus: string | null; blink: string[]; url?: string; heightLabel?: (m: number) => string; lengthLabel?: (m: number) => string; hi: Joint["kind"] | null; replay: number }) {
  const [front, setFront] = useState(spec.front);
  const cur = useRef(spec.front);
  // the tour starts with the frame rising from the roof to its real height
  useEffect(() => { if (replay > 0) cur.current = Math.min(0.3, spec.front); }, [replay, spec.front]);
  useFrame((_, dt) => {
    const d = spec.front - cur.current;
    if (Math.abs(d) < 0.002) { if (cur.current !== spec.front) { cur.current = spec.front; setFront(spec.front); } return; }
    cur.current += d * (1 - Math.exp(-dt * 2.6));
    setFront(cur.current);
  });
  const g = useMemo(() => buildTable(spec, front), [spec, front]);
  const xEnd = g.arrayW / 2 + 0.45;
  return (
    <group>
      {g.members.map((m, i) => <Steel key={i} m={m} focus={focus} blink={blink} />)}
      <Panels list={g.panels} focus={focus} blink={blink} url={url} />
      {g.empty.map((p, i) => <SparePlace key={`e${i}`} p={p} />)}
      {/* clear height under the low edge */}
      <Line points={[[xEnd, spec.roofY, g.zFront], [xEnd, g.yFront, g.zFront]]} color="#f5a300" lineWidth={2.5} />
      <Line points={[[xEnd - 0.12, g.yFront, g.zFront], [xEnd + 0.12, g.yFront, g.zFront]]} color="#f5a300" lineWidth={2.5} />
      <Line points={[[xEnd - 0.12, spec.roofY + 0.01, g.zFront], [xEnd + 0.12, spec.roofY + 0.01, g.zFront]]} color="#f5a300" lineWidth={2.5} />
      <Bolts joints={g.joints} hi={hi} />
      {/* roof space the frame stands on: east–west along the front, north–south along the east side */}
      {lengthLabel && (() => {
        const y = spec.roofY + 0.02, zf = g.zFront + 0.35, xe = g.arrayW / 2 + 0.95, zr = g.zRear - 0.05;
        const ew = Math.round((g.arrayW + 0.1) * 10) / 10, ns = Math.round((g.D + 0.1) * 10) / 10;
        return (
          <group>
            <Line points={[[-g.arrayW / 2 - 0.05, y, zf], [g.arrayW / 2 + 0.05, y, zf]]} color="#1d4ed8" lineWidth={2} />
            {[-1, 1].map((k) => <Line key={k} points={[[k * (g.arrayW / 2 + 0.05), y, zf - 0.12], [k * (g.arrayW / 2 + 0.05), y, zf + 0.12]]} color="#1d4ed8" lineWidth={2} />)}
            <TextSprite text={`↔ ${lengthLabel(ew)}`} position={[0, y + 0.12, zf]} bg="#1d4ed8" fg="#ffffff" height={0.03} />
            <Line points={[[xe, y, g.zFront + 0.05], [xe, y, zr]]} color="#1d4ed8" lineWidth={2} />
            {[g.zFront + 0.05, zr].map((z, k) => <Line key={k} points={[[xe - 0.12, y, z], [xe + 0.12, y, z]]} color="#1d4ed8" lineWidth={2} />)}
            <TextSprite text={`↕ ${lengthLabel(ns)}`} position={[xe + 0.1, y + 0.12, (g.zFront + zr) / 2]} bg="#1d4ed8" fg="#ffffff" height={0.03} />
          </group>
        );
      })()}
      {heightLabel && <TextSprite text={`↕ ${heightLabel(Math.round((g.yFront - spec.roofY) * 20) / 20)}`} position={[xEnd + 0.15, spec.roofY + (g.yFront - spec.roofY) / 2, g.zFront]} height={0.04} />}
    </group>
  );
}

/** A 5′10″ (1.78 m) person walking back and forth: under a high-rise, beside a low-rise. */
/** Walk path: there and back along a line at ~0.85 m/s; returns position, heading and gait phase. */
function useWalk(from: Vec3, to: Vec3) {
  const a = useMemo(() => new THREE.Vector3(...from), [from]);
  const b = useMemo(() => new THREE.Vector3(...to), [to]);
  return (t: number, body: THREE.Object3D) => {
    const len = a.distanceTo(b), speed = 0.85;
    const u = len > 0 ? (t * speed) % (2 * len) : 0;
    const fwd = u < len;
    body.position.lerpVectors(a, b, fwd ? u / len : 2 - u / len);
    body.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) + (fwd ? 0 : Math.PI);
    return t * speed * 4.2; // gait phase (rad)
  };
}

/**
 * An uploaded human (.glb), scaled to 1.78 m on the roof, walking there and back. A walk clip in the file is played;
 * a fixed-pose model (one static mesh) gets its legs and arms swung by a small vertex-shader rig (lib/scene/walkRig).
 * "&turn=90|180|270" on the url turns a model that was drawn facing another way.
 */
function PersonGlb({ url, from, to, children }: { url: string; from: Vec3; to: Vec3; children?: ReactNode }) {
  const turn = ((Number(/[?&]turn=(\d+)/.exec(url)?.[1] ?? 0) % 360) * Math.PI) / 180;
  const gltf = useGLTF(url);
  const body = useRef<THREE.Group>(null);
  const walk = useWalk(from, to);
  const { obj, mixer, still, rig } = useMemo(() => {
    const o = SkeletonUtils.clone(gltf.scene);
    const box = new THREE.Box3().setFromObject(o);
    const size = box.getSize(new THREE.Vector3());
    o.scale.setScalar(PERSON_H / (size.y || 1));
    const b2 = new THREE.Box3().setFromObject(o);
    const c = b2.getCenter(new THREE.Vector3());
    o.position.set(-c.x, -b2.min.y, -c.z);
    o.traverse((m) => { if ((m as THREE.Mesh).isMesh) { m.castShadow = true; (m as THREE.Mesh).frustumCulled = false; } });
    const turned = new THREE.Group();
    turned.rotation.y = turn;
    const mx = new THREE.AnimationMixer(o);
    const clip = gltf.animations.find((k) => /walk/i.test(k.name)) ?? gltf.animations[0];
    if (clip) mx.clipAction(clip).play();
    const rig = clip ? null : makeWalkRig(o);
    turned.add(rig ? rig.root : o);
    return { obj: turned, mixer: mx, still: !clip && !rig, rig };
  }, [gltf, turn]);
  const sway = useRef<THREE.Group>(null);
  useFrame(({ clock }, dt) => {
    mixer.update(dt);
    if (!body.current) return;
    if (!still) {
      const phase = walk(clock.elapsedTime, body.current);
      if (rig) {
        rig.setPhase(phase);
        if (sway.current) sway.current.position.y = Math.abs(Math.cos(phase)) * 0.025; // up on each step
      }
      return;
    }
    // a fixed pose: stand half-way along the path, facing the viewer, with a slight breathing sway
    body.current.position.set((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2);
    body.current.rotation.y = 0;
    if (sway.current) sway.current.rotation.z = Math.sin(clock.elapsedTime * 0.9) * 0.012;
  });
  return <group ref={body}><group ref={sway}><primitive object={obj} /></group>{children}</group>;
}

/**
 * The drawn 5′10″ person: proportioned body (pelvis, tapered torso, shoulders), thighs and shins with knees that
 * bend in the stride, upper arms and forearms with elbows, hands, a face with nose and ears, hair, shirt and trousers.
 */
function Walker({ from, to, label, url }: { from: Vec3; to: Vec3; label?: string; url?: string }) {
  const H = PERSON_H;
  const lab = label ? (
    <Html position={[0, H + 0.25, 0]} center zIndexRange={[15, 0]}>
      <span className="pointer-events-none whitespace-nowrap rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink shadow">{label}</span>
    </Html>
  ) : null;
  const drawn = <DrawnPerson from={from} to={to}>{lab}</DrawnPerson>;
  if (!url) return drawn;
  return (
    <Fallback fallback={drawn}>
      {/* while the model loads: the drawn person without its label (an Html label inside a Suspense fallback is
          torn down mid-render, which the browser reports as an error) */}
      <Suspense fallback={<DrawnPerson from={from} to={to} />}><PersonGlb url={url} from={from} to={to}>{lab}</PersonGlb></Suspense>
    </Fallback>
  );
}
function DrawnPerson({ from, to, children }: { from: Vec3; to: Vec3; children?: ReactNode }) {
  const body = useRef<THREE.Group>(null), hips = useRef<THREE.Group>(null);
  const thigh = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)], shin = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const upper = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)], fore = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const walk = useWalk(from, to);
  const H = PERSON_H;
  const hip = H * 0.52, knee = H * 0.285, shoulder = H * 0.815;
  const thighL = hip - knee, shinL = knee - 0.07, upperL = 0.3, foreL = 0.27;
  useFrame(({ clock }) => {
    if (!body.current) return;
    const ph = walk(clock.elapsedTime, body.current);
    for (let i = 0; i < 2; i++) {
      const p = ph + i * Math.PI;
      const sw = Math.sin(p);
      const th = thigh[i].current, sh = shin[i].current, up = upper[i].current, fo = fore[i].current;
      if (th) th.rotation.x = -sw * 0.42;
      if (sh) sh.rotation.x = Math.max(0, Math.cos(p + 0.6)) * 0.75; // knee bends on the swing
      if (up) up.rotation.x = sw * 0.38;
      if (fo) fo.rotation.x = -0.25 - Math.max(0, sw) * 0.35; // elbows a little bent
    }
    body.current.position.y = from[1] + Math.abs(Math.cos(ph)) * 0.022;
    if (hips.current) hips.current.rotation.y = Math.sin(ph) * 0.08;
  });
  const skin = "#a8714f", shirt = "#e9edf2", shirtShade = "#c9d1da", trousers = "#3a4250", shoe = "#2a211b", hair = "#1b130d", belt = "#3b2a1e";
  const torso = useMemo(() => {
    // tapered torso from the waist (y=0) to the shoulders, slightly flattened front–back
    const pts = [[0.145, 0], [0.155, 0.08], [0.15, 0.16], [0.165, 0.26], [0.18, 0.33], [0.175, shoulder - hip - 0.05], [0.12, shoulder - hip + 0.01], [0.05, shoulder - hip + 0.03]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const g = new THREE.LatheGeometry(pts, 20);
    g.scale(1, 1, 0.68);
    return g;
  }, [hip, shoulder]);
  return (
    <group ref={body} position={from}>
      {/* pelvis and legs */}
      <group ref={hips} position={[0, hip, 0]}>
        <mesh castShadow scale={[1, 0.75, 0.7]}><sphereGeometry args={[0.16, 18, 12]} /><meshStandardMaterial color={trousers} roughness={0.9} /></mesh>
        <mesh position={[0, 0.06, 0]} scale={[1, 1, 0.7]}><cylinderGeometry args={[0.152, 0.152, 0.04, 20]} /><meshStandardMaterial color={belt} roughness={0.5} /></mesh>
        {[-1, 1].map((sd, i) => (
          <group key={i} ref={thigh[i]} position={[sd * 0.09, -0.02, 0]}>
            <mesh position={[0, -thighL / 2, 0]} castShadow><capsuleGeometry args={[0.068, thighL - 0.1, 6, 12]} /><meshStandardMaterial color={trousers} roughness={0.9} /></mesh>
            <group ref={shin[i]} position={[0, -thighL, 0]}>
              <mesh position={[0, -shinL / 2, 0]} castShadow><capsuleGeometry args={[0.052, shinL - 0.08, 6, 12]} /><meshStandardMaterial color={trousers} roughness={0.9} /></mesh>
              <mesh position={[0, -shinL - 0.02, 0.045]} castShadow scale={[1, 0.65, 1]}><capsuleGeometry args={[0.048, 0.16, 6, 10]} /><meshStandardMaterial color={shoe} roughness={0.55} /></mesh>
            </group>
          </group>
        ))}
      </group>
      {/* torso (shirt), collar, neck, head */}
      <mesh position={[0, hip + 0.05, 0]} geometry={torso} castShadow><meshStandardMaterial color={shirt} roughness={0.85} /></mesh>
      <mesh position={[0, shoulder + 0.0, 0.0]} scale={[1, 1, 0.8]}><torusGeometry args={[0.058, 0.014, 6, 16]} /><meshStandardMaterial color={shirtShade} roughness={0.8} /></mesh>
      <mesh position={[0, shoulder + 0.05, 0]}><cylinderGeometry args={[0.047, 0.052, 0.11, 12]} /><meshStandardMaterial color={skin} roughness={0.7} /></mesh>
      <group position={[0, H - 0.12, 0.005]}>
        <mesh castShadow scale={[0.92, 1.12, 1]}><sphereGeometry args={[0.1, 24, 18]} /><meshStandardMaterial color={skin} roughness={0.6} /></mesh>
        <mesh position={[0, 0.03, -0.012]} scale={[0.96, 1.0, 1.04]}><sphereGeometry args={[0.104, 24, 18, 0, Math.PI * 2, 0, Math.PI / 2.05]} /><meshStandardMaterial color={hair} roughness={0.95} /></mesh>
        <mesh position={[0, -0.005, 0.1]} rotation={[Math.PI / 2, 0, 0]}><coneGeometry args={[0.014, 0.035, 8]} /><meshStandardMaterial color={skin} roughness={0.6} /></mesh>
        {[-1, 1].map((sd) => <mesh key={sd} position={[sd * 0.093, 0, 0]} scale={[0.4, 1, 0.7]}><sphereGeometry args={[0.025, 10, 8]} /><meshStandardMaterial color={skin} /></mesh>)}
        {[-1, 1].map((sd) => <mesh key={`e${sd}`} position={[sd * 0.034, 0.02, 0.088]}><sphereGeometry args={[0.009, 8, 6]} /><meshStandardMaterial color="#1f1712" /></mesh>)}
      </group>
      {/* arms: shoulder → elbow → wrist, hands */}
      {[-1, 1].map((sd, i) => (
        <group key={i} ref={upper[i]} position={[sd * 0.2, shoulder - 0.03, 0]}>
          <mesh castShadow><sphereGeometry args={[0.058, 12, 10]} /><meshStandardMaterial color={shirt} roughness={0.85} /></mesh>
          <mesh position={[sd * 0.01, -upperL / 2, 0]} castShadow><capsuleGeometry args={[0.046, upperL - 0.08, 6, 10]} /><meshStandardMaterial color={shirt} roughness={0.85} /></mesh>
          <group ref={fore[i]} position={[sd * 0.012, -upperL, 0]}>
            <mesh position={[0, -foreL / 2, 0]} castShadow><capsuleGeometry args={[0.036, foreL - 0.07, 6, 10]} /><meshStandardMaterial color={skin} roughness={0.7} /></mesh>
            <mesh position={[0, -foreL - 0.03, 0.005]} scale={[0.55, 1, 0.85]} castShadow><sphereGeometry args={[0.05, 12, 10]} /><meshStandardMaterial color={skin} roughness={0.7} /></mesh>
          </group>
        </group>
      ))}
      {children}
    </group>
  );
}

/** An uploaded structure design (.glb, metres or millimetres), standing on the roof where the table would be. */
/** `panels`: how many panels the customer has. A structure drawn with more modules than that shows the spare
 *  places empty (the modules at the east end are left out), so 5 panels on a 6-panel structure look like 5. */
function StructureGlb({ url, at, spare: want }: { url: string; at: Vec3; /** module places to leave empty */ spare?: number }) {
  const { scene } = useGLTF(url);
  const obj = useMemo(() => {
    const o = scene.clone(true);
    if (want && want > 0) {
      try {
        const found = detectPanels(o).filter((x) => x.path !== undefined);
        const spare = Math.round(want);
        if (spare > 0 && spare < found.length) {
          const cx = (t: Float32Array) => { let s = 0; for (let i = 0; i < t.length; i += 3) s += t[i]; return s / (t.length / 3); };
          const cz = (t: Float32Array) => { let s = 0; for (let i = 2; i < t.length; i += 3) s += t[i]; return s / (t.length / 3); };
          const nodes = [...found].sort((a, b) => cx(b.tris) - cx(a.tris) || cz(a.tris) - cz(b.tris)).slice(0, spare).map((x) => nodeAtPath(o, x.path!));
          nodes.forEach((n) => { if (n) n.visible = false; });
        }
      } catch { /* a model whose modules cannot be told apart is shown whole */ }
    }
    const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    if (Math.max(s.x, s.y, s.z) > 100) o.scale.setScalar(0.001); // drawn in millimetres
    const b = new THREE.Box3().setFromObject(o);
    const c = b.getCenter(new THREE.Vector3());
    o.position.set(-c.x, -b.min.y, -c.z);
    o.traverse((m) => { if ((m as THREE.Mesh).isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    const g = new THREE.Group();
    g.add(o);
    return g;
  }, [scene, want]);
  return <primitive object={obj} position={at} />;
}

function Structure({ l, focus, blink, url, structureUrl, structureSpare, personUrl, heightLabel, lengthLabel, personLabel, hi, replay }: { l: SceneLayout; focus: string | null; blink: string[]; url?: string; personUrl?: string; heightLabel?: (m: number) => string; lengthLabel?: (m: number) => string; personLabel?: string; hi: Joint["kind"] | null; replay: number; structureUrl?: string; structureSpare?: number }) {
  const procedural = l.table ? <Table spec={l.table} focus={focus} blink={blink} url={url} heightLabel={heightLabel} lengthLabel={lengthLabel} hi={hi} replay={replay} /> : null;
  return (
    <group>
      {structureUrl && l.table ? (
        <Fallback fallback={procedural}><Suspense fallback={procedural}><StructureGlb url={structureUrl} at={[0, l.table.roofY, l.table.zc]} spare={structureSpare} /></Suspense></Fallback>
      ) : l.table ? <Table spec={l.table} focus={focus} blink={blink} url={url} heightLabel={heightLabel} lengthLabel={lengthLabel} hi={hi} replay={replay} /> : <Panels list={l.panels} focus={focus} blink={blink} url={url} />}
      {l.person && <Walker from={l.person.from} to={l.person.to} label={personLabel} url={personUrl} />}
      {l.walkways.map((wk, i) => <Walkway key={`w${i}`} pos={wk.pos} size={wk.size} focus={focus} blink={blink} />)}
    </group>
  );
}

/** GI walkway on a sheet roof: two side runners with cross treads (a grating you can stand on) on short posts. */
function Walkway({ pos, size, focus, blink }: { pos: Vec3; size: Vec3; focus: string | null; blink: string[] }) {
  const alongX = size[0] >= size[2];
  const len = alongX ? size[0] : size[2], wid = alongX ? size[2] : size[0];
  const treads = Math.max(2, Math.floor(len / 0.2));
  const rail = (o: number) => (
    <mesh position={alongX ? [0, 0, o] : [o, 0, 0]} castShadow receiveShadow>
      <boxGeometry args={alongX ? [len, 0.05, 0.04] : [0.04, 0.05, len]} />
      <Glow slot="walkway" focus={focus} blink={blink} color="#9aa3ad" metalness={0.7} roughness={0.45} />
    </mesh>
  );
  return (
    <group position={pos}>
      {rail(-wid / 2)}{rail(wid / 2)}
      {Array.from({ length: treads }, (_, k) => {
        const t = -len / 2 + (k + 0.5) * (len / treads);
        return (
          <mesh key={k} position={alongX ? [t, 0.02, 0] : [0, 0.02, t]} receiveShadow>
            <boxGeometry args={alongX ? [0.05, 0.015, wid] : [wid, 0.015, 0.05]} />
            <Glow slot="walkway" focus={focus} blink={blink} color="#b8c0c8" metalness={0.7} roughness={0.4} />
          </mesh>
        );
      })}
      {Array.from({ length: Math.max(2, Math.ceil(len / 1.2) + 1) }, (_, k, ) => {
        const t = -len / 2 + (k * len) / Math.max(1, Math.ceil(len / 1.2));
        return [-1, 1].map((sd) => (
          <mesh key={`${k}${sd}`} position={alongX ? [t, -0.07, (sd * wid) / 2] : [(sd * wid) / 2, -0.07, t]}>
            <boxGeometry args={[0.04, 0.1, 0.04]} /><meshStandardMaterial color="#8a939c" metalness={0.6} roughness={0.5} />
          </mesh>
        ));
      })}
    </group>
  );
}

/** A pipe / conduit / round cable along straight runs (bends are the corners of the path). */
function Pipe({ points, r, color, metalness = 0.1, roughness = 0.6, glow }: { points: Vec3[]; r: number; color: string; metalness?: number; roughness?: number; glow?: { slot: string; focus: string | null; blink: string[] } }) {
  const geo = useMemo(() => {
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(new THREE.Vector3(...points[i - 1]), new THREE.Vector3(...points[i])));
    return new THREE.TubeGeometry(path, Math.max(16, points.length * 24), r, 10, false);
  }, [points, r]);
  return (
    <mesh geometry={geo} castShadow>
      {glow ? <Glow slot={glow.slot} focus={glow.focus} blink={glow.blink} color={color} metalness={metalness} roughness={roughness} /> : <meshStandardMaterial color={color} metalness={metalness} roughness={roughness} />}
    </mesh>
  );
}

/** Saddle clamps on a conduit, about every metre. */
function Clamps({ points, r }: { points: Vec3[]; r: number }) {
  const at = useMemo(() => {
    const out: Vec3[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = new THREE.Vector3(...points[i - 1]), b = new THREE.Vector3(...points[i]);
      const n = Math.floor(a.distanceTo(b));
      for (let k = 1; k <= n; k++) out.push(a.clone().lerp(b, k / (n + 1)).toArray() as Vec3);
    }
    return out;
  }, [points]);
  return <>{at.map((p, i) => <mesh key={i} position={p}><sphereGeometry args={[r * 1.35, 8, 6]} /><meshStandardMaterial color="#9ca3af" metalness={0.6} roughness={0.4} /></mesh>)}</>;
}

// matte hot-dip galvanised look: mottled grey "spangle"
let galvTex: THREE.CanvasTexture | null = null;
function galvanised() {
  if (galvTex || typeof document === "undefined") return galvTex;
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#b9bec3"; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 260; i++) {
    const v = 160 + Math.floor(Math.random() * 60);
    g.fillStyle = `rgba(${v},${v + 3},${v + 6},0.55)`;
    g.beginPath(); g.ellipse(Math.random() * 128, Math.random() * 128, 3 + Math.random() * 9, 2 + Math.random() * 6, Math.random() * 3, 0, Math.PI * 2); g.fill();
  }
  galvTex = new THREE.CanvasTexture(c);
  galvTex.wrapS = galvTex.wrapT = THREE.RepeatWrapping;
  galvTex.colorSpace = THREE.SRGBColorSpace;
  return galvTex;
}

/**
 * GI earthing strip, 25 × 3 mm, galvanised, with its pre-drilled holes: lies flat on the ground / roof and flat
 * against the wall (vertical runs), screwed to the wall with a clamp about every 60 cm, rounded at the bends.
 */
function Strip({ points, glow }: { points: Vec3[]; glow: { slot: string; focus: string | null; blink: string[] } }) {
  const tex = useMemo(() => galvanised(), []);
  const segs = useMemo(() => points.slice(1).map((q, i) => {
    const a = new THREE.Vector3(...points[i]), b = new THREE.Vector3(...q);
    const dir = b.clone().sub(a); const len = dir.length(); dir.normalize();
    // flat face: against the (east) wall on vertical runs, facing up on flat runs
    const n = Math.abs(dir.y) > 0.7 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const wdt = new THREE.Vector3().crossVectors(dir, n).normalize();
    const nn = new THREE.Vector3().crossVectors(wdt, dir).normalize();
    const m = new THREE.Matrix4().makeBasis(wdt, dir, nn);
    const quat = new THREE.Quaternion().setFromRotationMatrix(m);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const along = (k: number) => a.clone().addScaledVector(dir, k).addScaledVector(nn, 0.0021);
    const holes = Array.from({ length: Math.max(0, Math.floor(len / 0.5)) }, (_, k) => along(0.25 + k * 0.5));
    const clamps = Math.abs(dir.y) > 0.7 ? Array.from({ length: Math.max(1, Math.floor(len / 0.6)) }, (_, k) => along(0.3 + k * 0.6)) : [];
    return { len, quat, mid, holes, clamps };
  }), [points]);
  return (
    <>
      {segs.map((sg, i) => (
        <group key={i}>
          <mesh position={sg.mid.toArray()} quaternion={sg.quat} castShadow receiveShadow>
            <boxGeometry args={[0.025, sg.len + 0.015, 0.003]} />
            <meshStandardMaterial color="#c3c8cd" metalness={0.45} roughness={0.62} map={tex ?? undefined} />
          </mesh>
          {sg.holes.map((h, k) => <mesh key={`h${k}`} position={h.toArray()} quaternion={sg.quat}><cylinderGeometry args={[0.0045, 0.0045, 0.0012, 10]} /><meshStandardMaterial color="#3f4448" /></mesh>)}
          {sg.clamps.map((h, k) => (
            <mesh key={`c${k}`} position={h.toArray()} quaternion={sg.quat}><boxGeometry args={[0.036, 0.018, 0.008]} /><meshStandardMaterial color="#9aa1a8" metalness={0.6} roughness={0.4} /></mesh>
          ))}
        </group>
      ))}
      {/* rounded bends */}
      {points.slice(1, -1).map((p, i) => <mesh key={`b${i}`} position={p}><sphereGeometry args={[0.014, 10, 8]} /><meshStandardMaterial color="#c3c8cd" metalness={0.45} roughness={0.62} /></mesh>)}
    </>
  );
}

/** Earth pit: a small brick chamber with a cast-iron cover, the electrode head and its clamp. */
function EarthPit({ p, label, copper, glow }: { p: Vec3; label?: string; copper: boolean; glow: { slot: string; focus: string | null; blink: string[] } }) {
  return (
    <group position={p}>
      <mesh position={[0, 0.05, 0]} castShadow receiveShadow><boxGeometry args={[0.45, 0.1, 0.45]} /><meshStandardMaterial color="#9c8f84" roughness={0.95} /></mesh>
      <mesh position={[0, 0.105, 0]}><boxGeometry args={[0.34, 0.012, 0.34]} /><Glow slot={glow.slot} focus={glow.focus} blink={glow.blink} color="#3f3f46" metalness={0.5} roughness={0.6} /></mesh>
      <mesh position={[0, 0.112, 0]}><boxGeometry args={[0.14, 0.004, 0.03]} /><meshStandardMaterial color="#52525b" /></mesh>
      {/* electrode head and clamp, seen through the open side */}
      <mesh position={[0.16, 0.17, 0]}><cylinderGeometry args={[0.022, 0.022, 0.14, 12]} /><meshStandardMaterial color={copper ? "#b87333" : "#a9b1ba"} metalness={0.85} roughness={0.3} /></mesh>
      <mesh position={[0.16, 0.2, 0]}><boxGeometry args={[0.06, 0.03, 0.05]} /><meshStandardMaterial color="#9ca3af" metalness={0.7} roughness={0.35} /></mesh>
      {label && <TextSprite text={label} position={[0, 0.3, 0.45]} height={0.02} bg="#14202b" fg="#ffffff" />}
    </group>
  );
}

function Equipment({ l, look, focus, blink, models, laLabel, pitLabels }: { l: SceneLayout; look: SceneLook; focus: string | null; blink: string[]; models?: HouseSceneProps["models"]; laLabel?: string; pitLabels?: [string, string, string] }) {
  const copper = !!look.copperEarthing;
  const gEarth = { slot: "earthing", focus, blink };
  const dcOn = focus === "dc_cable" || blink.includes("dc_cable");
  const { w, h, parapet } = l.house;
  const wall = w / 2 + 0.004; // strips lie on the outside face of the east wall
  const top = h + parapet + 0.004; // over the parapet coping (sheet roof: the eave)
  const [p1, p2, p3] = l.earthPits;
  const dcdb = l.boxes.dcdb, acdb = l.boxes.acdb, la = l.la.base;
  const clampAt = (p: Vec3): Vec3 => [p[0] - 0.16, 0.12, p[2]]; // the electrode clamp in the pit
  // GI: three separate strips, each pit → its own point
  const giDc: Vec3[] = [clampAt(p1), [p1[0] - 0.16, 0.012, p1[2]], [wall, 0.012, p1[2]], [wall, 0.012, dcdb[2] + 0.1], [wall, dcdb[1] - 0.2, dcdb[2] + 0.1]];
  const giAc: Vec3[] = [clampAt(p2), [p2[0] - 0.16, 0.012, p2[2]], [wall, 0.012, p2[2]], [wall, 0.012, acdb[2] + 0.1], [wall, acdb[1] - 0.2, acdb[2] + 0.1]];
  const giLa: Vec3[] = [clampAt(p3), [p3[0] - 0.16, 0.012, p3[2]], [wall, 0.012, p3[2]], [wall, top - 0.02, p3[2]], [w / 2 - 0.12, top, la[2]], [w / 2 - 0.12, h + 0.01, la[2]], [la[0] + 0.12, h + 0.01, la[2]], [la[0] + 0.12, la[1] + 0.05, la[2]]];
  // copper: each pit's cable in its own buried pipe to one junction box on the wall, then up together in one pipe,
  // branching to the DCDB and ACDB, and on up over the parapet to the LA
  const jz = (dcdb[2] + acdb[2]) / 2, pw = w / 2 + 0.035, man = Math.min(dcdb[1], acdb[1]) - 0.38;
  const J: Vec3 = [pw, 0.4, jz];
  const feeds: Vec3[][] = [p1, p2, p3].map((p, i) => [clampAt(p), [p[0] - 0.16, 0.03, p[2]], [pw + 0.05, 0.03, p[2]], [pw + 0.05, 0.03, jz + (i - 1) * 0.05], [pw, 0.32, jz + (i - 1) * 0.05]]);
  const trunk: Vec3[] = [J, [pw, man, jz]];
  const manifold: Vec3[] = [[pw, man, dcdb[2] + 0.1], [pw, man, acdb[2] + 0.1]];
  const risers: Vec3[][] = [[[pw, man, dcdb[2] + 0.1], [pw, dcdb[1] - 0.2, dcdb[2] + 0.1]], [[pw, man, acdb[2] + 0.1], [pw, acdb[1] - 0.2, acdb[2] + 0.1]]];
  const laPipe: Vec3[] = [[pw, man, dcdb[2] + 0.1], [pw, man, la[2]], [pw, top - 0.03, la[2]], [w / 2 - 0.12, top + 0.03, la[2]], [w / 2 - 0.12, h + 0.04, la[2]], [la[0] + 0.12, h + 0.04, la[2]], [la[0] + 0.12, la[1] + 0.05, la[2]]];
  const pvc = (pts: Vec3[], k: string, r = 0.016) => <group key={k}><Pipe points={pts} r={r} color="#d6d3d1" roughness={0.7} /><Clamps points={pts} r={r} /></group>;
  return (
    <group>
      {/* string inverter: white body, heat-sink fins, display and DC isolator */}
      <group position={l.inverter}>
        <Swappable url={models?.inverter} size={[0.18, 0.6, 0.45]}>
          <mesh castShadow><boxGeometry args={[0.16, 0.6, 0.45]} /><Glow slot="inverter" focus={focus} blink={blink} color="#f8fafc" roughness={0.4} /></mesh>
          {Array.from({ length: 7 }, (_, i) => <mesh key={i} position={[-0.09, -0.24 + i * 0.08, 0]}><boxGeometry args={[0.03, 0.012, 0.42]} /><meshStandardMaterial color="#cbd5e1" metalness={0.6} roughness={0.4} /></mesh>)}
          <mesh position={[0.081, 0.14, 0]} rotation={[0, Math.PI / 2, 0]}><planeGeometry args={[0.16, 0.07]} /><meshStandardMaterial color="#0f172a" emissive="#1d4ed8" emissiveIntensity={0.35} /></mesh>
          <mesh position={[0.081, 0.05, 0.12]} rotation={[0, Math.PI / 2, 0]}><circleGeometry args={[0.012, 16]} /><meshStandardMaterial color="#22c55e" emissive="#22c55e" emissiveIntensity={0.8} /></mesh>
          <mesh position={[0.09, -0.2, -0.12]}><boxGeometry args={[0.03, 0.08, 0.08]} /><meshStandardMaterial color="#dc2626" /></mesh>
        </Swappable>
      </group>
      {/* battery cabinet on the floor below the inverter, with its DC cable up to the inverter */}
      {look.battery && (
        <group>
          <group position={l.battery}>
            <mesh castShadow><boxGeometry args={[0.3, 0.6, 0.5]} /><Glow slot="battery" focus={focus} blink={blink} color="#e5e7eb" roughness={0.5} /></mesh>
            <mesh position={[0.151, 0.2, 0]} rotation={[0, Math.PI / 2, 0]}><planeGeometry args={[0.3, 0.06]} /><meshStandardMaterial color="#0f172a" emissive="#16a34a" emissiveIntensity={0.4} /></mesh>
            <TextSprite text="BATTERY" position={[0.16, 0.06, 0]} height={0.03} />
          </group>
          <Pipe points={[[l.battery[0] - 0.1, l.battery[1] + 0.3, l.battery[2]], [l.inverter[0], l.battery[1] + 0.3, l.inverter[2]], [l.inverter[0], l.inverter[1] - 0.3, l.inverter[2]]]} r={0.012} color={focus === "battery" ? COLORS.highlight : "#1f2937"} roughness={0.6} />
        </group>
      )}
      {[l.boxes.acdb, l.boxes.dcdb].map((bx, i) => (
        <group key={i} position={bx}>
          <mesh castShadow><boxGeometry args={[0.14, 0.4, 0.3]} /><Glow slot="acdb_dcdb" focus={focus} blink={blink} color={look.premiumBoxes ? "#334155" : "#e2e8f0"} roughness={0.5} /></mesh>
          <mesh position={[0.071, 0.04, 0]} rotation={[0, Math.PI / 2, 0]}><planeGeometry args={[0.22, 0.24]} /><meshStandardMaterial color="#93c5fd" transparent opacity={0.45} /></mesh>
          <TextSprite text={i === 0 ? "ACDB" : "DCDB"} position={[0.09, 0.26, 0]} height={0.022} />
        </group>
      ))}
      <mesh position={l.boxes.meter}><boxGeometry args={[0.35, 0.45, 0.12]} /><Glow slot="net_meter" focus={focus} blink={blink} color="#e2e8f0" /></mesh>

      {/* DC cable inside a conduit: over the parapet and down the wall */}
      <Pipe points={l.cable} r={0.017} color={dcOn ? COLORS.highlight : "#9ca3af"} roughness={0.65} />
      <Clamps points={l.cable} r={0.017} />
      {/* AC: inverter → ACDB → meter, in a conduit low on the wall */}
      <Pipe points={[l.inverter, l.boxes.acdb, [l.boxes.acdb[0], 0.4, l.boxes.acdb[2]], [l.boxes.meter[0], 0.4, l.boxes.meter[2] - 0.02], l.boxes.meter]}
        r={0.014} color={focus === "ac_cable" ? COLORS.highlight : look.armouredAc ? "#57534e" : "#9ca3af"} roughness={0.65} />

      {/* earthing: pit 1 → DCDB, pit 2 → ACDB, pit 3 → lightning arrester */}
      {copper ? (
        <>
          {feeds.map((f, i) => <group key={i}><Pipe points={f.slice(1)} r={0.011} color="#a8a29e" roughness={0.8} /><Pipe points={f.slice(0, 2)} r={0.005} color="#65a30d" roughness={0.5} /></group>)}
          <mesh position={J}><boxGeometry args={[0.07, 0.16, 0.2]} /><meshStandardMaterial color="#e7e5e4" roughness={0.6} /></mesh>
          {pvc(trunk, "trunk", 0.024)}{pvc(manifold, "man", 0.02)}{risers.map((r, i) => pvc(r, `r${i}`))}{pvc(laPipe, "la")}
        </>
      ) : (
        <><Strip points={giDc} glow={gEarth} /><Strip points={giAc} glow={gEarth} /><Strip points={giLa} glow={gEarth} /></>
      )}
      <EarthPit p={p1} label={focus === "earthing" ? pitLabels?.[0] : undefined} copper={copper} glow={gEarth} />
      <EarthPit p={p2} label={focus === "earthing" ? pitLabels?.[1] : undefined} copper={copper} glow={gEarth} />
      <EarthPit p={p3} label={focus === "earthing" || focus === "la" ? pitLabels?.[2] : undefined} copper={copper} glow={gEarth} />

      <group position={l.la.base}>
        <mesh position={[0, 0.06, 0]}><cylinderGeometry args={[0.12, 0.14, 0.12, 16]} /><meshStandardMaterial color="#a8a29e" roughness={0.9} /></mesh>
        <mesh position={[0, l.la.height / 2, 0]} castShadow><cylinderGeometry args={[0.022, 0.03, l.la.height, 12]} /><Glow slot="la" focus={focus} blink={blink} color={look.brassLa ? "#b5a642" : "#b87333"} metalness={0.85} roughness={0.3} /></mesh>
        {look.eseLa
          ? <mesh position={[0, l.la.height + 0.15, 0]}><sphereGeometry args={[0.14, 16, 12]} /><Glow slot="la" focus={focus} blink={blink} color="#e5e7eb" metalness={0.9} roughness={0.2} /></mesh>
          : <mesh position={[0, l.la.height + 0.12, 0]}><coneGeometry args={[0.035, 0.25, 12]} /><Glow slot="la" focus={focus} blink={blink} color={look.brassLa ? "#b5a642" : "#b87333"} metalness={0.85} /></mesh>}
        {l.la.extensionM > 0 && (
          <>
            {/* the extension: a coupler and a contrasting band on the added length */}
            <mesh position={[0, l.la.height - l.la.extensionM, 0]}><cylinderGeometry args={[0.05, 0.05, 0.12, 12]} /><meshStandardMaterial color="#a8a29e" metalness={0.6} roughness={0.4} /></mesh>
            {laLabel && <TextSprite text={laLabel} position={[0.75, l.la.height - l.la.extensionM / 2, 0]} />}
          </>
        )}
      </group>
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

// ------------------------------------------------------------------ guided structure tour

// Close-ups of the joints belong to the nuts & bolts question; the structure / tier questions stay wide.
const TOUR_STEPS = ["legRafter", "rafterPurlin", "clamp"] as const;
type TourStep = (typeof TOUR_STEPS)[number];
const TOUR_MS = 4500;

/** Where the camera goes for each step, and where its caption sits. */
function tourPlan(l: SceneLayout) {
  if (!l.table) return null;
  const g = buildTable(l.table);
  const pick = (kind: Joint["kind"], score: (j: Joint) => number) => g.joints.filter((j) => j.kind === kind).sort((a, b) => score(a) - score(b))[0];
  const nearMidFront = (j: Joint) => Math.abs(j.pos[0]) - j.pos[2] * 0.5;
  const lr = pick("legRafter", nearMidFront), rp = pick("rafterPurlin", nearMidFront), cl = pick("clamp", (j) => Math.abs(j.pos[0]) - j.pos[2]);
  const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const panelTop = g.yRear + 0.16;
  const tip = l.la.base[1] + l.la.height;
  // nearest top corner of the array to the mast: the LA height is read from there
  const corner: Vec3 = [Math.max(-g.arrayW / 2, Math.min(g.arrayW / 2, l.la.base[0])), panelTop, g.zRear];
  const laMid: Vec3 = [(l.la.base[0] + corner[0]) / 2, panelTop + (tip - panelTop) * 0.35, (l.la.base[2] + corner[2]) / 2];
  const span = Math.max(3.5, tip - panelTop, Math.hypot(l.la.base[0] - corner[0], l.la.base[2] - corner[2]));
  void laMid; void span;
  const views: Record<TourStep, { camera: Vec3; target: Vec3; caption: Vec3 }> = {
    legRafter: { target: lr.pos, camera: add(lr.pos, [1.4, 0.1, 2.0]), caption: add(lr.pos, [0, 0.38, 0]) },
    rafterPurlin: { target: rp.pos, camera: add(rp.pos, [1.2, -0.7, 1.6]), caption: add(rp.pos, [0, -0.32, 0.1]) },
    clamp: { target: cl.pos, camera: add(cl.pos, [0.7, 1.3, 1.6]), caption: add(cl.pos, [0, 0.3, 0]) },
  };
  return { views, panelTop, tip, corner };
}

/** The LA tip measured from the top of the panels: a dimension line beside the mast. */
function LaHeight({ l, panelTop, tip, corner, label }: { l: SceneLayout; panelTop: number; tip: number; corner: Vec3; label: string }) {
  const x = l.la.base[0] + 0.3, z = l.la.base[2];
  const ext = l.la.extensionM;
  return (
    <group>
      {/* level of the top of the panels, carried over to the mast */}
      <Line points={[corner, [corner[0], panelTop, z], [x + 0.15, panelTop, z]]} color="#f5a300" lineWidth={2} dashed dashSize={0.12} gapSize={0.08} />
      <Line points={[[x, panelTop, z], [x, tip, z]]} color="#f5a300" lineWidth={2.5} />
      <Line points={[[x - 0.12, tip, z], [x + 0.12, tip, z]]} color="#f5a300" lineWidth={2.5} />
      {ext > 0 && <Line points={[[x + 0.2, tip - ext, z], [x + 0.2, tip, z]]} color="#1d4ed8" lineWidth={4} />}
      <TextSprite text={label} position={[x + 0.25, panelTop + (tip - panelTop) * 0.22, z]} bg="#14202b" fg="#ffffff" />
    </group>
  );
}

// ------------------------------------------------------------------ canvas

export default function HouseScene(p: HouseSceneProps) {
  const controls = useRef<OrbitControlsImpl | null>(null);
  const [dpr, setDpr] = useState(1.5);
  const [shadows, setShadows] = useState(true);
  const plan = useMemo(() => tourPlan(p.layout), [p.layout]);
  const touring = !!p.tour && !!plan && p.focus === "hardware";
  const [step, setStep] = useState(0);
  const [replay, setReplay] = useState(0);
  const paused = useRef(false);
  const tableFront = p.layout.table?.front;
  useEffect(() => {
    if (!touring) return;
    paused.current = false;
    setStep(0);
    const id = setInterval(() => { if (!paused.current) setStep((s) => (s + 1) % TOUR_STEPS.length); }, TOUR_MS);
    return () => clearInterval(id);
  }, [touring, tableFront]);
  // structure / tier questions: a wide view where the frame rises from the roof to its real height
  const structureFocus = p.focus === "structure";
  useEffect(() => { if (structureFocus) setReplay((r) => r + 1); }, [structureFocus, tableFront]);
  const stepKey: TourStep | null = touring ? TOUR_STEPS[step] : null;
  const view = useMemo(() => {
    if (stepKey && plan) return plan.views[stepKey];
    return (p.focus && p.layout.anchors[p.focus]) ? { camera: p.layout.anchors[p.focus].camera, target: p.layout.anchors[p.focus].target } : p.layout.overview;
  }, [p.focus, p.layout, stepKey, plan]);
  const hi: Joint["kind"] | null = stepKey === "legRafter" || stepKey === "rafterPurlin" || stepKey === "clamp" ? stepKey : null;
  const laAbove = plan ? Math.round((plan.tip - plan.panelTop) * 10) / 10 : 0;
  const caption = stepKey && p.tour ? p.tour[stepKey] : null;
  const { w, d, h } = p.layout.house;
  const sun = useMemo<Vec3>(() => [w * 0.45, h * 2 + 9, d * 1.9], [w, d, h]);
  // "cq-3d" = "hq" in localStorage keeps full quality whatever the frame rate (for screenshots and demos).
  const [hq, setHq] = useState(false);
  // Low-end phones: start with a lower pixel ratio and no shadows.
  useEffect(() => {
    const cores = (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 4;
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
    let keep = false;
    try { keep = localStorage.getItem("cq-3d") === "hq"; } catch {}
    setHq(keep);
    if (!keep && (cores <= 4 || mem <= 3)) { setDpr(1); setShadows(false); }
  }, []);
  return (
    <div className="relative h-full w-full">
    <Canvas
      shadows={shadows ? "soft" : false}
      dpr={dpr}
      camera={{ position: p.layout.overview.camera, fov: 42, near: 0.1, far: 500 }}
      onPointerMissed={() => p.onSelect(null)}
      onCreated={({ gl }) => { gl.domElement.addEventListener("webglcontextlost", () => p.onContextLost?.(), { once: true }); }}
      gl={{ antialias: dpr > 1, powerPreference: "low-power" }}
    >
      <PerformanceMonitor onDecline={() => { if (!hq) { setDpr(1); setShadows(false); } }} />
      <color attach="background" args={["#dbe9f6"]} />
      <fog attach="fog" args={["#dbe9f6", 70, 190]} />
      <SkyDome sun={sun} />
      <Clouds />
      {/* Studio-free reflections (no HDR download): a soft sky and a sun strip for the glass and the GI steel. */}
      <Environment resolution={128} environmentIntensity={0.55}>
        <Lightformer form="rect" intensity={2} color="#dbe8ff" position={[0, 10, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[30, 30, 1]} />
        <Lightformer form="rect" intensity={4} color="#fff3d6" position={[8, 6, 10]} scale={[6, 2, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#c8d6c0" position={[0, -4, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[30, 30, 1]} />
      </Environment>
      <hemisphereLight args={["#eaf3ff", "#8fae7c", 0.32]} />
      <directionalLight position={sun} intensity={2.1} color="#fff3df" castShadow={shadows} shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.03} shadow-radius={3}
        shadow-camera-left={-w - 6} shadow-camera-right={w + 6} shadow-camera-top={d + h + 4} shadow-camera-bottom={-d - h - 4} shadow-camera-far={h * 4 + 80} />
      {/* a cool fill from the shaded side, so the walls away from the sun keep their shape */}
      <directionalLight position={[-w * 1.2, h + 6, -d * 1.4]} intensity={0.25} color="#cfe0ff" />
      <House l={p.layout} focus={p.focus} blink={p.blink} />
      <Structure l={p.layout} focus={p.focus} blink={p.blink} url={p.models?.panels} structureUrl={p.structureUrl} structureSpare={p.structureSpare} personUrl={p.models?.["scene:person"]} heightLabel={p.heightLabel} lengthLabel={p.lengthLabel} personLabel={p.personLabel} hi={hi} replay={replay} />
      {plan && p.tour && p.focus === "la" && <LaHeight l={p.layout} panelTop={plan.panelTop} tip={plan.tip} corner={plan.corner} label={p.tour.la(laAbove, p.layout.la.extensionM)} />}
      <Equipment l={p.layout} look={p.look} focus={p.focus} blink={p.blink} models={p.models} laLabel={p.laLabel} pitLabels={p.pitLabels} />
      <Html position={p.layout.cableLabel} center zIndexRange={[10, 0]}>
        <span className="pointer-events-none whitespace-nowrap rounded-md bg-ink/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">{p.cableLabel}</span>
      </Html>
      <Tags l={p.layout} tags={p.tags} focus={p.focus} blink={p.blink} onSelect={(k) => p.onSelect(k)} />
      <OrbitControls ref={controls} onStart={() => { paused.current = true; }} makeDefault enableDamping dampingFactor={0.12} minDistance={2} maxDistance={80} maxPolarAngle={Math.PI / 2.05} />
      <CameraRig to={view} controls={controls} />
    </Canvas>
    {stepKey && p.tour && (
      <div className="pointer-events-none absolute inset-x-0 top-14 flex justify-center sm:top-3 px-3" aria-live="polite">
        <div className="flex items-center gap-2 rounded-full bg-ink/85 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur">
          <span className="flex gap-1">{TOUR_STEPS.map((k, i) => <span key={k} className={`h-1.5 w-1.5 rounded-full ${i === step ? "bg-sun-400" : "bg-white/40"}`} />)}</span>
          <span>{caption}</span>
        </div>
      </div>
    )}
    </div>
  );
}
