"use client";
// The 3D configurator scene (lazy-loaded: import it with next/dynamic, ssr:false).
// Procedural placeholder geometry for every component, a floating tag per component, smooth camera fly-to on
// click, highlight + blink, adaptive quality. Any component can be swapped for a real GLB through `models`
// (modelKey → URL), see docs/3d-quotation/README.md "Swapping in GLB models".
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Environment, Html, Lightformer, Line, OrbitControls, PerformanceMonitor, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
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

function House({ l, focus, blink }: { l: SceneLayout; focus: string | null; blink: string[] }) {
  const { w, d, h, floorH, storeys, parapet, sloped, roof } = l.house;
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
      {roof ? <SheetRoofMesh roof={roof} focus={focus} blink={blink} /> : sloped ? (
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
function Steel({ m, focus, blink }: { m: Member; focus: string | null; blink: string[] }) {
  const { pos, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...m.a), b = new THREE.Vector3(...m.b);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize());
    return { pos: a.add(b).multiplyScalar(0.5), quat, len };
  }, [m]);
  if (m.kind === "plate") {
    return <mesh position={pos} receiveShadow><boxGeometry args={[0.24, 0.012, 0.24]} /><meshStandardMaterial color="#8f979f" metalness={0.8} roughness={0.45} /></mesh>;
  }
  return (
    <mesh position={pos} quaternion={quat} castShadow receiveShadow>
      <boxGeometry args={[m.size, len, m.size]} />
      <Glow slot="structure" focus={focus} blink={blink} focusLevel={0} color={m.kind === "purlin" || m.kind === "rafter" ? "#cfd5db" : "#bfc6cd"} metalness={0.55} roughness={0.38} />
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
function Walker({ from, to, label }: { from: Vec3; to: Vec3; label?: string }) {
  const body = useRef<THREE.Group>(null);
  const legL = useRef<THREE.Group>(null), legR = useRef<THREE.Group>(null), armL = useRef<THREE.Group>(null), armR = useRef<THREE.Group>(null);
  const a = useMemo(() => new THREE.Vector3(...from), [from]);
  const b = useMemo(() => new THREE.Vector3(...to), [to]);
  const len = a.distanceTo(b);
  useFrame(({ clock }) => {
    if (!body.current) return;
    const speed = 0.85; // m/s
    const t = len > 0 ? (clock.elapsedTime * speed) % (2 * len) : 0;
    const fwd = t < len;
    const s = fwd ? t / len : 2 - t / len;
    body.current.position.lerpVectors(a, b, s);
    body.current.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) + (fwd ? 0 : Math.PI);
    const ph = clock.elapsedTime * speed * 4.2;
    const sw = Math.sin(ph) * 0.45;
    body.current.position.y = a.y + Math.abs(Math.cos(ph)) * 0.025;
    if (legL.current) legL.current.rotation.x = sw;
    if (legR.current) legR.current.rotation.x = -sw;
    if (armL.current) armL.current.rotation.x = -sw * 0.8;
    if (armR.current) armR.current.rotation.x = sw * 0.8;
  });
  const H = PERSON_H; // proportions of a 1.78 m adult
  const skin = "#b9805c", shirt = "#3f6fa3", trousers = "#2b313c", shoe = "#1f2329", hair = "#22170f";
  const hip = H * 0.53, shoulder = H * 0.82;
  return (
    <group ref={body} position={from}>
      {/* legs (pivot at the hip) */}
      {[[legL, -0.1], [legR, 0.1]].map(([ref, x], i) => (
        <group key={i} ref={ref as React.RefObject<THREE.Group>} position={[x as number, hip, 0]}>
          <mesh position={[0, -hip / 2 + 0.05, 0]} castShadow><capsuleGeometry args={[0.068, hip - 0.2, 4, 10]} /><meshStandardMaterial color={trousers} roughness={0.85} /></mesh>
          <mesh position={[0, -hip + 0.045, 0.05]} castShadow><boxGeometry args={[0.11, 0.08, 0.27]} /><meshStandardMaterial color={shoe} roughness={0.6} /></mesh>
        </group>
      ))}
      {/* torso, neck, head */}
      <mesh position={[0, (hip + shoulder) / 2 + 0.02, 0]} castShadow><capsuleGeometry args={[0.17, shoulder - hip - 0.2, 4, 12]} /><meshStandardMaterial color={shirt} roughness={0.8} /></mesh>
      <mesh position={[0, shoulder + 0.05, 0]}><cylinderGeometry args={[0.05, 0.055, 0.1, 10]} /><meshStandardMaterial color={skin} roughness={0.7} /></mesh>
      <mesh position={[0, H - 0.115, 0]} castShadow><sphereGeometry args={[0.105, 20, 16]} /><meshStandardMaterial color={skin} roughness={0.65} /></mesh>
      <mesh position={[0, H - 0.085, -0.015]}><sphereGeometry args={[0.108, 20, 16, 0, Math.PI * 2, 0, Math.PI / 2.1]} /><meshStandardMaterial color={hair} roughness={0.9} /></mesh>
      {/* arms (pivot at the shoulder) */}
      {[[armL, -0.23], [armR, 0.23]].map(([ref, x], i) => (
        <group key={i} ref={ref as React.RefObject<THREE.Group>} position={[x as number, shoulder - 0.02, 0]}>
          <mesh position={[0, -0.3, 0]} castShadow><capsuleGeometry args={[0.048, 0.5, 4, 8]} /><meshStandardMaterial color={shirt} roughness={0.8} /></mesh>
          <mesh position={[0, -0.62, 0]}><sphereGeometry args={[0.045, 10, 8]} /><meshStandardMaterial color={skin} /></mesh>
        </group>
      ))}
      {label && (
        <Html position={[0, H + 0.25, 0]} center zIndexRange={[15, 0]}>
          <span className="pointer-events-none whitespace-nowrap rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink shadow">{label}</span>
        </Html>
      )}
    </group>
  );
}

/** An uploaded structure design (.glb, metres or millimetres), standing on the roof where the table would be. */
function StructureGlb({ url, at }: { url: string; at: Vec3 }) {
  const { scene } = useGLTF(url);
  const obj = useMemo(() => {
    const o = scene.clone(true);
    const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    if (Math.max(s.x, s.y, s.z) > 100) o.scale.setScalar(0.001); // drawn in millimetres
    const b = new THREE.Box3().setFromObject(o);
    const c = b.getCenter(new THREE.Vector3());
    o.position.set(-c.x, -b.min.y, -c.z);
    o.traverse((m) => { if ((m as THREE.Mesh).isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    const g = new THREE.Group();
    g.add(o);
    return g;
  }, [scene]);
  return <primitive object={obj} position={at} />;
}

function Structure({ l, focus, blink, url, structureUrl, heightLabel, lengthLabel, personLabel, hi, replay }: { l: SceneLayout; focus: string | null; blink: string[]; url?: string; heightLabel?: (m: number) => string; lengthLabel?: (m: number) => string; personLabel?: string; hi: Joint["kind"] | null; replay: number; structureUrl?: string }) {
  const procedural = l.table ? <Table spec={l.table} focus={focus} blink={blink} url={url} heightLabel={heightLabel} lengthLabel={lengthLabel} hi={hi} replay={replay} /> : null;
  return (
    <group>
      {structureUrl && l.table ? (
        <Fallback fallback={procedural}><Suspense fallback={procedural}><StructureGlb url={structureUrl} at={[0, l.table.roofY, l.table.zc]} /></Suspense></Fallback>
      ) : l.table ? <Table spec={l.table} focus={focus} blink={blink} url={url} heightLabel={heightLabel} lengthLabel={lengthLabel} hi={hi} replay={replay} /> : <Panels list={l.panels} focus={focus} blink={blink} url={url} />}
      {l.person && <Walker from={l.person.from} to={l.person.to} label={personLabel} />}
      {l.walkways.map((wk, i) => (
        <mesh key={`w${i}`} position={wk.pos} receiveShadow><boxGeometry args={wk.size} /><Glow slot="walkway" focus={focus} blink={blink} color="#a8b0b9" metalness={0.6} roughness={0.5} /></mesh>
      ))}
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

/** GI earthing strip (25 × 3 mm flat, galvanised) along a path. */
function Strip({ points, glow }: { points: Vec3[]; glow: { slot: string; focus: string | null; blink: string[] } }) {
  return (
    <>
      {points.slice(1).map((q, i) => {
        const a = new THREE.Vector3(...points[i]), b = new THREE.Vector3(...q);
        const len = a.distanceTo(b);
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
        return (
          <mesh key={i} position={mid.toArray()} quaternion={quat} castShadow>
            <boxGeometry args={[0.025, len + 0.02, 0.004]} />
            <Glow slot={glow.slot} focus={glow.focus} blink={glow.blink} color="#a9b1ba" metalness={0.85} roughness={0.35} />
          </mesh>
        );
      })}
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
  const side = l.house.w / 2 + 0.03; // outside face of the east wall
  const [p1, p2, p3] = l.earthPits;
  // earth conductors: from each box down the wall in a PVC pipe, then buried (just below the ground) to the pit
  const wallRun = (box: Vec3, pit: Vec3): { pipe: Vec3[]; ground: Vec3[] } => ({
    pipe: [[box[0], box[1] - 0.2, box[2] + 0.1], [side + 0.02, box[1] - 0.25, box[2] + 0.1], [side + 0.02, 0.3, box[2] + 0.1]],
    ground: [[side + 0.02, 0.3, box[2] + 0.1], [side + 0.02, 0.02, box[2] + 0.1], [pit[0] + 0.16, 0.02, box[2] + 0.1], [pit[0] + 0.16, 0.02, pit[2]], [pit[0] + 0.16, 0.2, pit[2]]],
  });
  const dc = wallRun(l.boxes.dcdb, p1), ac = wallRun(l.boxes.acdb, p2);
  const laDown: Vec3[] = [[l.la.base[0], l.la.base[1] + 0.1, l.la.base[2]], [-l.house.w / 2 - 0.04, l.la.base[1] + 0.1, l.la.base[2]], [-l.house.w / 2 - 0.04, 0.3, l.la.base[2]]];
  const laGround: Vec3[] = [[-l.house.w / 2 - 0.04, 0.3, l.la.base[2]], [-l.house.w / 2 - 0.04, 0.02, l.la.base[2]], [p3[0] + 0.16, 0.02, p3[2]], [p3[0] + 0.16, 0.2, p3[2]]];
  const conductor = (pts: Vec3[], k: string) => copper
    ? <Pipe key={k} points={pts} r={0.006} color="#4d7c0f" roughness={0.5} glow={gEarth} /> /* green-yellow PVC-insulated copper */
    : <Strip key={k} points={pts} glow={gEarth} />;
  const pvc = (pts: Vec3[], k: string) => <group key={k}><Pipe points={pts} r={0.016} color="#d6d3d1" roughness={0.7} /><Clamps points={pts} r={0.016} /></group>;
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

      {/* earthing: each box → its own pit; LA → its own pit */}
      {pvc(dc.pipe, "dcp")}{pvc(ac.pipe, "acp")}{pvc(laDown, "lap")}
      {conductor(dc.ground, "dcg")}{conductor(ac.ground, "acg")}{conductor(laGround, "lag")}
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

const TOUR_STEPS = ["rise", "legRafter", "rafterPurlin", "clamp", "la"] as const;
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
  const views: Record<TourStep, { camera: Vec3; target: Vec3; caption: Vec3 }> = {
    rise: { ...l.anchors.structure, caption: [0, g.yRear + 0.9, g.zRear] },
    legRafter: { target: lr.pos, camera: add(lr.pos, [1.4, 0.1, 2.0]), caption: add(lr.pos, [0, 0.38, 0]) },
    rafterPurlin: { target: rp.pos, camera: add(rp.pos, [1.2, -0.7, 1.6]), caption: add(rp.pos, [0, -0.32, 0.1]) },
    clamp: { target: cl.pos, camera: add(cl.pos, [0.7, 1.3, 1.6]), caption: add(cl.pos, [0, 0.3, 0]) },
    la: { target: laMid, camera: add(laMid, [span * 1.1, span * 0.35, span * 1.5]), caption: [l.la.base[0] + 0.6, tip + 0.4, l.la.base[2]] },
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
  const touring = !!p.tour && !!plan && p.focus === "structure";
  const [step, setStep] = useState(0);
  const [replay, setReplay] = useState(0);
  const paused = useRef(false);
  const tableFront = p.layout.table?.front;
  useEffect(() => {
    if (!touring) return;
    paused.current = false;
    setStep(0);
    setReplay((r) => r + 1);
    const id = setInterval(() => { if (!paused.current) setStep((s) => (s + 1) % TOUR_STEPS.length); }, TOUR_MS);
    return () => clearInterval(id);
  }, [touring, tableFront]);
  const stepKey: TourStep | null = touring ? TOUR_STEPS[step] : null;
  const view = useMemo(() => {
    if (stepKey && plan) return plan.views[stepKey];
    return (p.focus && p.layout.anchors[p.focus]) ? { camera: p.layout.anchors[p.focus].camera, target: p.layout.anchors[p.focus].target } : p.layout.overview;
  }, [p.focus, p.layout, stepKey, plan]);
  const hi: Joint["kind"] | null = stepKey === "legRafter" || stepKey === "rafterPurlin" || stepKey === "clamp" ? stepKey : null;
  const laAbove = plan ? Math.round((plan.tip - plan.panelTop) * 10) / 10 : 0;
  const caption = stepKey && p.tour ? (stepKey === "la" ? null : p.tour[stepKey]) : null;
  const { w, d, h } = p.layout.house;
  // Low-end phones: start with a lower pixel ratio and no shadows.
  useEffect(() => {
    const cores = (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 4;
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
    if (cores <= 4 || mem <= 3) { setDpr(1); setShadows(false); }
  }, []);
  return (
    <div className="relative h-full w-full">
    <Canvas
      shadows={shadows}
      dpr={dpr}
      camera={{ position: p.layout.overview.camera, fov: 42, near: 0.1, far: 500 }}
      onPointerMissed={() => p.onSelect(null)}
      onCreated={({ gl }) => { gl.domElement.addEventListener("webglcontextlost", () => p.onContextLost?.(), { once: true }); }}
      gl={{ antialias: dpr > 1, powerPreference: "low-power" }}
    >
      <PerformanceMonitor onDecline={() => { setDpr(1); setShadows(false); }} />
      <color attach="background" args={["#dfe9f3"]} />
      <fog attach="fog" args={["#dfe9f3", 60, 160]} />
      {/* Studio-free reflections (no HDR download): a soft sky and a sun strip for the glass and the GI steel. */}
      <Environment resolution={128}>
        <Lightformer form="rect" intensity={2} color="#dbe8ff" position={[0, 10, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[30, 30, 1]} />
        <Lightformer form="rect" intensity={4} color="#fff3d6" position={[8, 6, 10]} scale={[6, 2, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#c8d6c0" position={[0, -4, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[30, 30, 1]} />
      </Environment>
      <hemisphereLight args={["#ffffff", "#b8c9a8", 0.55]} />
      <directionalLight position={[w * 0.8, h * 2 + 10, d * 1.6]} intensity={2.2} color="#fff6e8" castShadow={shadows} shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.02}
        shadow-camera-left={-w} shadow-camera-right={w} shadow-camera-top={d + h} shadow-camera-bottom={-d - h} />
      <House l={p.layout} focus={p.focus} blink={p.blink} />
      <Structure l={p.layout} focus={p.focus} blink={p.blink} url={p.models?.panels} structureUrl={p.structureUrl} heightLabel={p.heightLabel} lengthLabel={p.lengthLabel} personLabel={p.personLabel} hi={hi} replay={replay} />
      {plan && p.tour && (stepKey === "la" || p.focus === "la") && <LaHeight l={p.layout} panelTop={plan.panelTop} tip={plan.tip} corner={plan.corner} label={p.tour.la(laAbove, p.layout.la.extensionM)} />}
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
          <span>{stepKey === "la" ? p.tour.la(laAbove, p.layout.la.extensionM) : caption}</span>
        </div>
      </div>
    )}
    </div>
  );
}
