"use client";
// The satellite photo of the site laid on the ground of a 3D scene (free imagery tiles): a sharp area
// around the building on a wider, coarser surround. Used by the Design Studio and by the design viewer
// (team page and customer link) for designs made in the studio, whose origin is the site's lat/lng
// (+x east, −z north, metres). Never deeper than the imagery that exists at the site.
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { maxImageryZoom } from "@/lib/design/imagery";

const R = 6378137;
const mercator = (lat: number, lng: number, z: number) => {
  const n = 256 * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
const metersPerPixel = (lat: number, z: number) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** z);

/** Tiles of one zoom level covering ±half metres around the site (+x east, +z south). */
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
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let live = true;
    const l = new THREE.TextureLoader();
    l.setCrossOrigin("anonymous");
    l.load(url, (t) => { if (!live) { t.dispose(); return; } t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; setTex(t); }, undefined, () => { /* no imagery: plain ground stays */ });
    return () => { live = false; };
  }, [url]);
  useEffect(() => { if (tex) invalidate(); return () => tex?.dispose(); }, [tex, invalidate]);
  if (!tex) return null;
  return (
    <mesh rotation-x={-Math.PI / 2} position={[x + size / 2, y, z + size / 2]} receiveShadow userData={{ evgHelper: true }}>
      <planeGeometry args={[size + 0.02, size + 0.02]} />
      <meshStandardMaterial map={tex} roughness={1} metalness={0} transparent={opacity < 1} opacity={opacity} depthWrite={opacity >= 1} />
    </mesh>
  );
}

export function SatelliteGround({ lat, lng, tileUrl, opacity = 1, y = 0, northOffsetDeg = 0, plain = true }: {
  lat: number; lng: number; tileUrl: string; opacity?: number;
  /** Ground level of the scene. */
  y?: number;
  /** Compass bearing the model's north (−z) points to. */
  northOffsetDeg?: number;
  /** Draw a plain ground disc under the photo (the viewer has its own ground). */
  plain?: boolean;
}) {
  const [maxZ, setMaxZ] = useState<number | null>(null);
  useEffect(() => { let on = true; maxImageryZoom(tileUrl, lat, lng).then((z) => on && setMaxZ(z)); return () => { on = false; }; }, [tileUrl, lat, lng]);
  const inner = useMemo(() => (maxZ ? groundTiles(lat, lng, maxZ, maxZ >= 19 ? 110 : 180, tileUrl) : []), [lat, lng, tileUrl, maxZ]);
  const outer = useMemo(() => (maxZ ? groundTiles(lat, lng, Math.min(16, maxZ - 1), 800, tileUrl) : []), [lat, lng, tileUrl, maxZ]);
  return (
    <group position={[0, y, 0]} rotation-y={(northOffsetDeg * Math.PI) / 180}>
      {plain && (
        <mesh rotation-x={-Math.PI / 2} position={[0, -0.06, 0]} receiveShadow>
          <circleGeometry args={[1600, 48]} />
          <meshStandardMaterial color="#b9b5a6" />
        </mesh>
      )}
      {opacity > 0 && outer.map((t) => <Tile key={t.key} url={t.url} x={t.x} z={t.z} size={t.size} y={-0.04} opacity={opacity} />)}
      {opacity > 0 && inner.map((t) => <Tile key={t.key} url={t.url} x={t.x} z={t.z} size={t.size} y={-0.02} opacity={opacity} />)}
    </group>
  );
}
