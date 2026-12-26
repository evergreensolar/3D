"use client";
import { useEffect, useMemo, useRef } from "react";
import { Canvas, useLoader, useThree, useFrame, type ThreeEvent } from "@react-three/fiber";
import { Html, Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DesignStage, type SunResult } from "@/lib/scene/stage";
import type { Panel } from "@/lib/scene/panels";
import type { ShadingEngine } from "@/lib/scene/shading";
import { disposeHeat, roofHeatMesh, type RoofHeat } from "@/lib/scene/roofheat";
import { markMerged } from "@/lib/scene/roof-names";
import { layPhoto } from "@/lib/scene/sitePhoto";
import type { SiteGround } from "@/lib/site-photo";
import { SatelliteGround } from "@/components/scene/SatelliteGround";

export interface StageOpts {
  lat: number;
  lng: number;
  northOffsetDeg: number;
}

export type Vec3 = [number, number, number];
export interface Measure {
  a: Vec3;
  b: Vec3;
  label?: string;
  /** Saved by the team (shown to the customer) vs. a measurement made in this session. */
  saved?: boolean;
  /** Measured automatically from the model (structure front/back height). */
  auto?: boolean;
}

/** Camera actions for the on-screen control pad. */
export interface ViewApi {
  pan: (right: number, up: number) => void; // in steps
  zoom: (factor: number) => void; // <1 zooms in
  rotate: (deg: number) => void;
  reset: () => void;
  setDragMode: (mode: "rotate" | "move") => void;
}

export interface Scene3DProps {
  url: string;
  /** Weak or software graphics: smaller shadow map, no high-DPI rendering. */
  lite?: boolean;
  opts: StageOpts;
  /** Exact panels from processing; null → detect from the model. */
  panels?: Panel[] | null;
  date: Date;
  highlight: boolean;
  onSun: (r: SunResult) => void;
  onReady: (info: { panelCount: number; normals: [number, number, number][]; weights: number[]; ownTerrain: boolean }) => void;
  /** The open design's shade casters, for the shade-free area (null when it is closed). */
  onEngine?: (e: ShadingEngine | null) => void;
  /** The year's shade heat map, laid on the roof and the panels. */
  heat?: RoofHeat | null;
  /** Receives the camera's true compass heading (degrees) whenever the view changes. */
  onHeading?: (deg: number) => void;
  onApi?: (api: ViewApi) => void;
  /** When set, clicks on the model report the 3D point (measuring). */
  onPick?: ((p: Vec3) => void) | null;
  measures?: Measure[];
  pending?: Vec3 | null;
  /** Numbered comment pins on the model. */
  pins?: Pin[];
  onPinClick?: (id: string) => void;
  /** The site's satellite photo, ready to lie on the ground (useSitePhoto.ts). */
  photo?: { sheet: HTMLCanvasElement; across: number; atOrigin: boolean } | null;
  /** Live map tiles on the ground instead (Design Studio designs until their photo is there: origin = the site's lat/lng). */
  tiles?: SiteGround["tiles"];
}

export interface Pin { id: string; n: number; point: Vec3; resolved: boolean; active: boolean }

function StageNode({ url, lite, opts, panels, date, highlight, onSun, onReady, onEngine, onHeading, onApi, onPick, photo, tiles, heat }: Scene3DProps) {
  const gltf = useLoader(GLTFLoader, url, (loader) => {
    const draco = new DRACOLoader();
    draco.setDecoderPath("/draco/");
    loader.setDRACOLoader(draco);
    loader.setMeshoptDecoder(MeshoptDecoder);
  });
  const { gl, scene, camera, controls, invalidate, size } = useThree();
  const stage = useMemo(() => {
    const big = !lite && gl.capabilities.maxTextureSize >= 8192 && !/Mobi|Android/i.test(navigator.userAgent);
    // Clone: the stage re-parents and mutates the model, and React may build this twice in development.
    return new DesignStage(markMerged(gltf).clone(true), { ...opts, panels, shadowMapSize: lite ? 1024 : big ? 4096 : 2048 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gltf]);
  useEffect(() => () => stage.dispose(), [stage]);

  useEffect(() => {
    onEngine?.(stage.engine);
    return () => onEngine?.(null);
  }, [stage, onEngine]);

  // Initial camera: from the south-east, framed on the solar panels (whole model if none).
  const home = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const focus = stage.focus.clone();
    const focusR = stage.focusRadius;
    cam.position.copy(stage.viewPositionAt("se", cam.fov, size.width / size.height, focus, focusR));
    cam.near = Math.max(0.05, stage.focusRadius / 300);
    cam.far = Math.max(stage.radius * 60, stage.hasTerrain ? 3000 : 0);
    cam.updateProjectionMatrix();
    const c = controls as unknown as OrbitControlsImpl | null;
    if (c) {
      c.target.copy(focus);
      c.maxDistance = stage.radius * 8;
      c.minDistance = Math.max(0.5, stage.radius * 0.03);
      c.screenSpacePanning = true;
      c.update();
    }
    home.current = { pos: cam.position.clone(), target: focus.clone() };
    onReady({
      panelCount: stage.panels.length,
      normals: stage.panels.map((x) => [x.normal.x, x.normal.y, x.normal.z] as [number, number, number]),
      weights: stage.panels.map((x) => x.wp ?? 1),
      ownTerrain: !stage.ownGround,
    });
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, controls]);

  // Control-pad API: pan / zoom / rotate / reset / one-finger drag mode.
  useEffect(() => {
    const c = controls as unknown as OrbitControlsImpl | null;
    if (!c || !onApi) return;
    const apply = () => { c.update(); invalidate(); };
    onApi({
      pan(right, up) {
        const dist = camera.position.distanceTo(c.target);
        const step = Math.max(0.3, dist * 0.08);
        const m = camera.matrixWorld.elements;
        const vx = new THREE.Vector3(m[0], m[1], m[2]).normalize().multiplyScalar(right * step);
        const vy = new THREE.Vector3(m[4], m[5], m[6]).normalize().multiplyScalar(up * step);
        const d = vx.add(vy);
        camera.position.add(d);
        c.target.add(d);
        apply();
      },
      zoom(factor) {
        const off = camera.position.clone().sub(c.target).multiplyScalar(factor);
        const len = THREE.MathUtils.clamp(off.length(), c.minDistance, c.maxDistance);
        camera.position.copy(c.target).add(off.setLength(len));
        apply();
      },
      rotate(deg) {
        const off = camera.position.clone().sub(c.target).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
        camera.position.copy(c.target).add(off);
        apply();
      },
      reset() {
        if (!home.current) return;
        camera.position.copy(home.current.pos);
        c.target.copy(home.current.target);
        apply();
      },
      setDragMode(mode) {
        c.mouseButtons = mode === "move"
          ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
          : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
        c.touches = mode === "move"
          ? { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }
          : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
      },
    });
  }, [controls, camera, invalidate, onApi]);

  useEffect(() => {
    const r = stage.setTime(date);
    scene.background = stage.skyColor();
    onSun(r);
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, date.getTime()]);

  useEffect(() => {
    stage.setHighlight(highlight);
    invalidate();
  }, [stage, highlight, invalidate]);

  useEffect(() => {
    if (!photo) return;
    const t = new THREE.CanvasTexture(photo.sheet);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = lite ? 1 : Math.min(8, gl.capabilities.getMaxAnisotropy());
    const off = layPhoto(stage, t, photo.across, photo.atOrigin);
    invalidate();
    return () => { off?.(); t.dispose(); invalidate(); };
  }, [stage, photo, lite, gl, invalidate]);

  useEffect(() => {
    if (!heat) return;
    const m = roofHeatMesh(heat);
    stage.group.add(m);
    invalidate();
    return () => { stage.group.remove(m); disposeHeat(m); invalidate(); };
  }, [stage, heat, invalidate]);

  const lastHeading = useRef(NaN);
  useFrame(() => {
    if (!onHeading) return;
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    const model = (Math.atan2(f.x, -f.z) * 180) / Math.PI;
    const h = (((model + opts.northOffsetDeg) % 360) + 360) % 360;
    if (Math.abs(h - lastHeading.current) > 0.5) {
      lastHeading.current = h;
      onHeading(h);
    }
  });

  const pick = (e: ThreeEvent<MouseEvent>) => {
    if (!onPick || e.delta > 6) return;
    e.stopPropagation();
    // first real surface (skip shading overlays and the compass; the ground counts)
    const hit = e.intersections.find((i) => !i.object.userData.evgHelper || i.object.name === "__ground");
    if (hit) onPick(hit.point.toArray() as Vec3);
  };

  return (
    <>
      <primitive object={stage.group} onClick={onPick ? pick : undefined} />
      {tiles && <SatelliteGround lat={tiles.lat} lng={tiles.lng} tileUrl={tiles.tileUrl} y={stage.groundY} northOffsetDeg={opts.northOffsetDeg} plain={false} />}
    </>
  );
}

const fmt = (m: number) => (m < 10 ? m.toFixed(2) : m.toFixed(1));

function Measures({ measures, pending }: { measures: Measure[]; pending?: Vec3 | null }) {
  return (
    <>
      {measures.map((m, i) => {
        const a = new THREE.Vector3(...m.a), b = new THREE.Vector3(...m.b);
        const dist = a.distanceTo(b), dh = Math.abs(b.y - a.y);
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const color = m.auto ? "#16a34a" : m.saved ? "#f59e0b" : "#ec4899";
        return (
          <group key={i}>
            <Line points={[a, b]} color={color} lineWidth={3} depthTest={false} renderOrder={10} />
            {[a, b].map((p, k) => (
              <mesh key={k} position={p} renderOrder={11}>
                <sphereGeometry args={[Math.max(0.04, dist * 0.015), 12, 8]} />
                <meshBasicMaterial color={color} depthTest={false} />
              </mesh>
            ))}
            <Html position={mid} center zIndexRange={[20, 0]}>
              <div className="pointer-events-none whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-white shadow" style={{ background: color }}>
                {m.label ? `${m.label}: ` : ""}{fmt(dist)} m{dh > 0.05 && Math.abs(dh - dist) > 0.05 ? ` (height ${fmt(dh)} m)` : ""}
              </div>
            </Html>
          </group>
        );
      })}
      {pending && (
        <mesh position={pending} renderOrder={11}>
          <sphereGeometry args={[0.08, 12, 8]} />
          <meshBasicMaterial color="#ec4899" depthTest={false} />
        </mesh>
      )}
    </>
  );
}

function Pins({ pins, onClick }: { pins: Pin[]; onClick?: (id: string) => void }) {
  return (
    <>
      {pins.map((p) => (
        <Html key={p.id} position={p.point} zIndexRange={[25, 0]} style={{ transform: "translate(-50%, -100%)" }}>
          <button
            onClick={() => onClick?.(p.id)}
            className={`flex h-7 min-w-7 items-center justify-center rounded-full rounded-bl-none px-1.5 text-xs font-bold text-white shadow-md ring-2 ring-white ${p.resolved ? "bg-slate-400" : "bg-violet-600"} ${p.active ? "scale-125" : ""}`}
            title={`Comment ${p.n}`}
          >{p.n}</button>
        </Html>
      ))}
    </>
  );
}

function Invalidate({ deps }: { deps: unknown[] }) {
  const { invalidate } = useThree();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => invalidate(), deps);
  return null;
}

export default function Scene3D(props: Scene3DProps) {
  return (
    <Canvas
      shadows={props.lite ? true : "soft"}
      frameloop="demand"
      dpr={props.lite ? 1 : [1, 2]}
      camera={{ fov: 45, position: [20, 15, 20] }}
      gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, preserveDrawingBuffer: false }}
      style={{ touchAction: "none", cursor: props.onPick ? "crosshair" : undefined }}
    >
      <StageNode {...props} />
      <Measures measures={props.measures ?? []} pending={props.pending} />
      <Pins pins={props.pins ?? []} onClick={props.onPinClick} />
      <Invalidate deps={[props.measures, props.pending, props.pins]} />
      <OrbitControls makeDefault enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2 - 0.03} />
    </Canvas>
  );
}
