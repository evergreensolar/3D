"use client";
// An interactive 3D model of the surveyed building, made from PVERP's survey numbers (floors, floor height, parapet,
// water tank, staircase room, shadow-free area, structure, lightning arrester, earthing, cable runs). The roof's real
// outline is not in the survey, so the footprint is laid out around the shadow-free area: it shows sizes and what is on
// the roof, not the exact plan. Units are feet. Lazy-loaded (ssr:false) through SiteModel.tsx.
import { useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { ContactShadows, Html, Line, OrbitControls, RoundedBox } from "@react-three/drei";
import * as THREE from "three";

export interface SiteModelData {
  floors: number | null; floorHeight: number | null; area: number | null; slope: number | null;
  parapet: { h: number | null; w: number | null }; tank: { h: number | null; w: number | null }; stair: { h: number | null; w: number | null };
  structure: string | null; kw: number | null; la: boolean; acLength: number | null; dcLength: number | null; earthLength: number | null;
}

type Layer = "panels" | "obstacles" | "sizes" | "electrical";
const S = 0.1; // feet → scene units

function useLayout(d: SiteModelData) {
  return useMemo(() => {
    const floors = Math.max(1, Math.min(8, Math.round(d.floors ?? 1)));
    const fh = d.floorHeight && d.floorHeight > 5 && d.floorHeight < 25 ? d.floorHeight : 10;
    const area = d.area && d.area > 20 ? Math.min(d.area, 20000) : 300;
    const zw = Math.sqrt(area * 1.45), zd = area / zw; // shadow-free zone, a little wider than deep
    const pw = d.parapet.w && d.parapet.w < 3 ? d.parapet.w : 0.75;
    const ph = d.parapet.h && d.parapet.h < 8 ? d.parapet.h : 0;
    const stW = d.stair.w && d.stair.w < 30 ? d.stair.w : 0, stH = d.stair.h && d.stair.h < 20 ? d.stair.h : 0;
    const tkW = d.tank.w && d.tank.w < 20 ? d.tank.w : 0, tkH = d.tank.h && d.tank.h < 20 ? d.tank.h : 0;
    const band = Math.max(stW ? stW * 2.4 : 0, tkW, 0) ? Math.max(stW * 2.4, tkW) + 3 : 0; // obstacle strip behind the zone
    const W = zw + 4 + pw * 2, D = zd + band + 4 + pw * 2, H = floors * fh;
    // structure height: "Man height" ≈ 7 ft clear, else a low tilt frame
    const sh = /man|elevat|high/i.test(d.structure ?? "") ? 7 : 1.5;
    const panelW = 3.75, panelD = 2.5, tilt = (15 * Math.PI) / 180; // 540 Wp module, landscape rows
    const wanted = d.kw && d.kw > 0 ? Math.ceil((d.kw * 1000) / 540) : 0;
    const cols = Math.max(1, Math.floor((zw - 1) / (panelW + 0.2))), rows = Math.max(1, Math.floor((zd - 1) / (panelD * Math.cos(tilt) + 1.4)));
    const fit = cols * rows, n = wanted ? Math.min(wanted, fit) : fit;
    return { floors, fh, zw, zd, pw, ph, stW, stH, tkW, tkH, W, D, H, sh, panelW, panelD, tilt, wanted, fit, n, cols, rows, band };
  }, [d]);
}

function Label({ at, children, tone = "light" }: { at: [number, number, number]; children: React.ReactNode; tone?: "light" | "sun" | "blue" }) {
  const cls = tone === "sun" ? "bg-sun-400 text-ink" : tone === "blue" ? "bg-energy-500 text-white" : "bg-white/92 text-ink";
  return (
    <Html position={at} center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold shadow-lg ring-1 ring-black/10 ${cls}`}>{children}</span>
    </Html>
  );
}

function Dim({ a, b, text }: { a: [number, number, number]; b: [number, number, number]; text: string }) {
  const mid: [number, number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  return (
    <group>
      <Line points={[a, b]} color="#f5a300" lineWidth={1.6} />
      <Label at={mid} tone="sun">{text}</Label>
    </group>
  );
}

const ft = (v: number) => `${Math.round(v * 10) / 10} ft`;

function Building({ d, layers }: { d: SiteModelData; layers: Record<Layer, boolean> }) {
  const L = useLayout(d);
  const { W, D, H, fh, floors } = L;
  const w = W * S, dd = D * S, h = H * S;
  const roofY = h;
  // shadow-free zone sits at the front (+z) of the roof; obstacles at the back
  const zoneZ = (dd / 2) - (L.pw + 2) * S - (L.zd * S) / 2;
  const backZ = -dd / 2 + (L.pw + 1.5) * S;
  const windows = useMemo(() => {
    const out: { p: [number, number, number]; r: number }[] = [];
    const per = Math.max(2, Math.floor(W / 9));
    for (let f = 0; f < floors; f++) {
      const y = (f * fh + fh * 0.55) * S;
      for (let i = 0; i < per; i++) {
        const x = (-W / 2 + (W / per) * (i + 0.5)) * S;
        out.push({ p: [x, y, dd / 2 + 0.006], r: 0 });
      }
      const perS = Math.max(2, Math.floor(D / 10));
      for (let i = 0; i < perS; i++) out.push({ p: [w / 2 + 0.006, y, (-D / 2 + (D / perS) * (i + 0.5)) * S], r: Math.PI / 2 });
    }
    return out;
  }, [W, D, floors, fh, w, dd]);

  const panels = useMemo(() => {
    const out: [number, number, number][] = [];
    const rowStep = L.panelD * Math.cos(L.tilt) + 1.4;
    const usedCols = Math.min(L.cols, L.n), usedRows = Math.ceil(L.n / usedCols);
    const x0 = -((usedCols * (L.panelW + 0.2)) / 2) + L.panelW / 2;
    const z0 = -((usedRows * rowStep) / 2) + rowStep / 2;
    for (let i = 0; i < L.n; i++) {
      const c = i % usedCols, r = Math.floor(i / usedCols);
      out.push([(x0 + c * (L.panelW + 0.2)) * S, 0, (z0 + r * rowStep) * S]);
    }
    return out;
  }, [L]);

  const slabs = Array.from({ length: floors - 1 }, (_, i) => (i + 1) * fh * S);
  return (
    <group>
      {/* the building */}
      <RoundedBox args={[w, h, dd]} radius={0.04} smoothness={3} position={[0, h / 2, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#e9edf3" roughness={0.85} />
      </RoundedBox>
      {slabs.map((y) => (
        <mesh key={y} position={[0, y, 0]}><boxGeometry args={[w + 0.05, 0.05, dd + 0.05]} /><meshStandardMaterial color="#c8d0dc" /></mesh>
      ))}
      {windows.map((o, i) => (
        <mesh key={i} position={o.p} rotation={[0, o.r, 0]}><planeGeometry args={[0.32, 0.38]} /><meshStandardMaterial color="#1d3466" metalness={0.4} roughness={0.25} emissive="#0b1835" /></mesh>
      ))}
      {/* door */}
      <mesh position={[0, 0.36, dd / 2 + 0.007]}><planeGeometry args={[0.34, 0.72]} /><meshStandardMaterial color="#7a5233" /></mesh>
      {/* roof slab */}
      <mesh position={[0, roofY + 0.015, 0]} receiveShadow><boxGeometry args={[w, 0.03, dd]} /><meshStandardMaterial color="#d5dbe4" roughness={0.95} /></mesh>

      {/* parapet */}
      {L.ph > 0 && layers.obstacles && (
        <group position={[0, roofY + (L.ph * S) / 2, 0]}>
          {[[0, dd / 2 - (L.pw * S) / 2, w, L.pw * S], [0, -dd / 2 + (L.pw * S) / 2, w, L.pw * S], [w / 2 - (L.pw * S) / 2, 0, L.pw * S, dd], [-w / 2 + (L.pw * S) / 2, 0, L.pw * S, dd]].map(([x, z, a, b], i) => (
            <mesh key={i} position={[x, 0, z]} castShadow><boxGeometry args={[a, L.ph * S, b]} /><meshStandardMaterial color="#f3f5f8" roughness={0.8} /></mesh>
          ))}
        </group>
      )}

      {/* shadow-free area */}
      <mesh position={[0, roofY + 0.035, zoneZ]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[L.zw * S, L.zd * S]} />
        <meshStandardMaterial color="#22c55e" transparent opacity={0.28} />
      </mesh>
      <Line points={[[-L.zw * S / 2, roofY + 0.04, zoneZ - L.zd * S / 2], [L.zw * S / 2, roofY + 0.04, zoneZ - L.zd * S / 2], [L.zw * S / 2, roofY + 0.04, zoneZ + L.zd * S / 2], [-L.zw * S / 2, roofY + 0.04, zoneZ + L.zd * S / 2], [-L.zw * S / 2, roofY + 0.04, zoneZ - L.zd * S / 2]]} color="#16a34a" lineWidth={2} dashed dashSize={0.12} gapSize={0.07} />

      {/* panels on the structure */}
      {layers.panels && (
        <group position={[0, roofY, zoneZ]}>
          {panels.map((p, i) => (
            <group key={i} position={p}>
              {[-1, 1].map((sx) => [-1, 1].map((sz) => (
                <mesh key={`${sx}${sz}`} position={[sx * (L.panelW / 2 - 0.2) * S, ((L.sh + (sz > 0 ? 0 : Math.sin(L.tilt) * L.panelD)) * S) / 2, sz * (L.panelD / 2 - 0.3) * S * Math.cos(L.tilt)]} castShadow>
                  <boxGeometry args={[0.022, (L.sh + (sz > 0 ? 0 : Math.sin(L.tilt) * L.panelD)) * S, 0.022]} />
                  <meshStandardMaterial color="#9aa5b4" metalness={0.7} roughness={0.35} />
                </mesh>
              )))}
              <mesh position={[0, (L.sh + (Math.sin(L.tilt) * L.panelD) / 2) * S, 0]} rotation={[L.tilt, 0, 0]} castShadow>
                <boxGeometry args={[L.panelW * S, 0.012, L.panelD * S]} />
                <meshStandardMaterial color="#cbd5e1" metalness={0.8} roughness={0.3} />
              </mesh>
              <mesh position={[0, (L.sh + (Math.sin(L.tilt) * L.panelD) / 2) * S + 0.0075, 0]} rotation={[L.tilt, 0, 0]}>
                <boxGeometry args={[L.panelW * S - 0.02, 0.004, L.panelD * S - 0.02]} />
                <meshStandardMaterial color="#2453c9" metalness={0.45} roughness={0.15} emissive="#0c2a7a" emissiveIntensity={0.6} />
              </mesh>
            </group>
          ))}
        </group>
      )}

      {/* staircase room and water tank at the back of the roof */}
      {layers.obstacles && L.stW > 0 && L.stH > 0 && (
        <group position={[-w / 2 + (L.pw + 1 + L.stW * 1.2) * S, roofY + (L.stH * S) / 2, backZ + (L.stW * 1.2) * S]}>
          <RoundedBox args={[L.stW * 2.4 * S, L.stH * S, L.stW * 2.4 * S]} radius={0.02} castShadow receiveShadow><meshStandardMaterial color="#cfd6e1" roughness={0.9} /></RoundedBox>
          <mesh position={[0, -(L.stH * S) / 2 + 0.33, (L.stW * 1.2) * S + 0.004]}><planeGeometry args={[0.26, 0.62]} /><meshStandardMaterial color="#8a6040" /></mesh>
          {layers.sizes && <Label at={[0, (L.stH * S) / 2 + 0.16, 0]}>Staircase · {ft(L.stH)} high · {ft(L.stW)} wide</Label>}
        </group>
      )}
      {layers.obstacles && L.tkW > 0 && L.tkH > 0 && (
        <group position={[w / 2 - (L.pw + 1 + L.tkW / 2) * S, roofY + (L.tkH * S) / 2, backZ + (L.tkW / 2) * S]}>
          <mesh castShadow><cylinderGeometry args={[(L.tkW / 2) * S, (L.tkW / 2) * S * 0.96, L.tkH * S, 32]} /><meshStandardMaterial color="#1f2937" roughness={0.6} /></mesh>
          <mesh position={[0, (L.tkH * S) / 2 + 0.02, 0]}><cylinderGeometry args={[(L.tkW / 2) * S * 0.4, (L.tkW / 2) * S * 0.5, 0.05, 24]} /><meshStandardMaterial color="#111827" /></mesh>
          {layers.sizes && <Label at={[0, (L.tkH * S) / 2 + 0.2, 0]}>Water tank · {ft(L.tkH)} × {ft(L.tkW)}</Label>}
        </group>
      )}

      {/* lightning arrester mast at the front-left corner */}
      {d.la && layers.electrical && (
        <group position={[-w / 2 + 0.12, roofY, dd / 2 - 0.12]}>
          <mesh position={[0, 0.55, 0]} castShadow><cylinderGeometry args={[0.012, 0.018, 1.1, 10]} /><meshStandardMaterial color="#b87333" metalness={0.8} roughness={0.3} /></mesh>
          <mesh position={[0, 1.13, 0]}><coneGeometry args={[0.035, 0.1, 12]} /><meshStandardMaterial color="#d08a46" metalness={0.8} roughness={0.25} /></mesh>
          <Label at={[0, 1.3, 0]} tone="sun">Lightning arrester</Label>
        </group>
      )}

      {/* cable run down the side wall, inverter and earth pits on the ground */}
      {layers.electrical && (
        <group>
          <Line points={[[w / 2 + 0.03, roofY + 0.02, zoneZ], [w / 2 + 0.03, 0.9, zoneZ], [w / 2 + 0.03, 0.9, dd / 2 - 0.3]]} color="#3b82f6" lineWidth={3} dashed dashSize={0.1} gapSize={0.05} />
          <RoundedBox args={[0.05, 0.42, 0.3]} radius={0.01} position={[w / 2 + 0.03, 0.9, dd / 2 - 0.3]}><meshStandardMaterial color="#f8fafc" /></RoundedBox>
          <Label at={[w / 2 + 0.25, 1.25, dd / 2 - 0.3]} tone="blue">Inverter{d.acLength ? ` · AC ${ft(d.acLength)}` : ""}{d.dcLength ? ` · DC ${ft(d.dcLength)}` : ""}</Label>
          {[0, 1, 2].map((i) => (
            <group key={i} position={[w / 2 + 0.55 + i * 0.32, 0, dd / 2 + 0.35]}>
              <mesh position={[0, 0.03, 0]}><cylinderGeometry args={[0.1, 0.1, 0.06, 20]} /><meshStandardMaterial color="#78716c" /></mesh>
              <mesh position={[0, 0.065, 0]}><cylinderGeometry args={[0.065, 0.065, 0.012, 20]} /><meshStandardMaterial color="#b87333" metalness={0.7} /></mesh>
            </group>
          ))}
          <Label at={[w / 2 + 0.87, 0.3, dd / 2 + 0.35]}>Earth pits{d.earthLength ? ` · ${ft(d.earthLength)} cable` : ""}</Label>
        </group>
      )}

      {/* sizes */}
      {layers.sizes && (
        <group>
          <Dim a={[-w / 2 - 0.25, 0, dd / 2 + 0.25]} b={[-w / 2 - 0.25, h, dd / 2 + 0.25]} text={`${floors} floor${floors > 1 ? "s" : ""} · ${ft(H)}`} />
          <Dim a={[-L.zw * S / 2, roofY + 0.06, zoneZ + L.zd * S / 2 + 0.12]} b={[L.zw * S / 2, roofY + 0.06, zoneZ + L.zd * S / 2 + 0.12]} text={`${Math.round(L.zw * L.zd)} sq ft shadow-free`} />
          {L.ph > 0 && <Label at={[w / 2 - 0.1, roofY + L.ph * S + 0.12, dd / 2 - 0.1]}>Parapet {ft(L.ph)}</Label>}
          {layers.panels && <Label at={[0, roofY + (L.sh + 3) * S + 0.2, zoneZ]} tone="blue">{L.n} panels · {L.sh >= 5 ? "man-height" : "low"} structure</Label>}
        </group>
      )}
    </group>
  );
}

function Sun() {
  const ref = useRef<THREE.DirectionalLight>(null);
  return <directionalLight ref={ref} position={[6, 9, 5]} intensity={2.3} castShadow shadow-mapSize={[2048, 2048]} shadow-camera-left={-6} shadow-camera-right={6} shadow-camera-top={6} shadow-camera-bottom={-6} />;
}

function Spin({ on, children }: { on: boolean; children: React.ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame((_, dt) => { if (on && g.current) g.current.rotation.y += dt * 0.12; });
  return <group ref={g}>{children}</group>;
}

export default function SiteModel3D({ data }: { data: SiteModelData }) {
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ panels: true, obstacles: true, sizes: true, electrical: true });
  const [spin, setSpin] = useState(true);
  const L = useLayout(data);
  const size = Math.max(L.W, L.D, L.H) * S;
  const LAYERS: [Layer, string][] = [["panels", "Panels"], ["obstacles", "Roof items"], ["electrical", "Electrical"], ["sizes", "Sizes"]];
  return (
    <div className="relative h-full w-full" onPointerDown={() => setSpin(false)}>
      <Canvas shadows dpr={[1, 2]} camera={{ position: [size * 1.8, size * 1.9, size * 2.1], fov: 36 }} gl={{ antialias: true, preserveDrawingBuffer: true }}>
        <color attach="background" args={["#0b1636"]} />
        <fog attach="fog" args={["#0b1636", size * 4, size * 9]} />
        <hemisphereLight args={["#dbeafe", "#1e293b", 0.9]} />
        <ambientLight intensity={0.25} />
        <Sun />
        <Spin on={spin}>
          <Building d={data} layers={layers} />
        </Spin>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.001, 0]} receiveShadow>
          <circleGeometry args={[size * 3, 64]} />
          <meshStandardMaterial color="#13234a" roughness={1} />
        </mesh>
        <gridHelper args={[size * 5, 40, "#2b4378", "#1a2c58"]} position={[0, 0.001, 0]} />
        <ContactShadows position={[0, 0.003, 0]} opacity={0.55} scale={size * 3} blur={2.4} far={size * 2} />
        <OrbitControls makeDefault enableDamping target={[0, (L.H * S) / 2, 0]} minDistance={size * 0.6} maxDistance={size * 5} maxPolarAngle={Math.PI / 2.05} />
      </Canvas>
      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-center gap-1.5 p-3">
        {LAYERS.map(([k, label]) => (
          <button key={k} type="button" onClick={() => setLayers((v) => ({ ...v, [k]: !v[k] }))}
            className={`pointer-events-auto rounded-full px-3 py-1 text-[11px] font-bold backdrop-blur transition ${layers[k] ? "bg-sun-400 text-ink shadow-[0_0_18px_rgba(245,163,0,.45)]" : "bg-white/10 text-white/70 ring-1 ring-white/20 hover:bg-white/20"}`}>
            {label}
          </button>
        ))}
        <button type="button" onClick={() => setSpin((v) => !v)} className="pointer-events-auto ml-auto rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold text-white/80 ring-1 ring-white/20 backdrop-blur hover:bg-white/20">
          {spin ? "Pause" : "Rotate"}
        </button>
      </div>
      <p className="pointer-events-none absolute bottom-2 left-3 right-3 text-[10px] text-white/55">
        Drag to turn · scroll to zoom. Built from the survey&apos;s sizes; the roof outline is not in the survey, so the plan is a layout, not the exact shape.
        {L.wanted > L.fit ? ` ${L.wanted} panels wanted for ${data.kw} kW, about ${L.fit} fit this area.` : ""}
      </p>
    </div>
  );
}
