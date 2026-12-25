// The satellite photo of the site under the model: which map tiles make it, and how it lies on the ground of a
// DesignStage. North is up in the photo and it is as wide as high. It is drawn as the ground's own texture (faded into
// the ground's plain colour), not as a second surface over it: nothing can flicker, shadows fall on it as they did, and
// measuring, comments and the framing see the same ground as before.
import * as THREE from "three";
import { bearingVector } from "./sun";
import type { DesignStage } from "./stage";

const R = 6378137;
/** Web-Mercator pixel of a point at a zoom level (256 px tiles). */
export const mercator = (lat: number, lng: number, z: number) => {
  const n = 256 * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
export const metersPerPixel = (lat: number, z: number) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** z);

/** A point a satellite map can show (0, 0 is an empty form, not a site). */
export const validPoint = (lat: unknown, lng: unknown): boolean =>
  typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 80 && Math.abs(lng) < 179.9 && !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01);

/** Metres from edge to edge: the building with the road and the neighbours; more around a big plant. */
export function photoAcross(bbox: unknown): number {
  const b = bbox as { min?: number[]; max?: number[] } | null | undefined;
  const w = b?.min && b.max ? Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]) : 0;
  return w > 130 ? 640 : w > 60 ? 320 : 160;
}

export interface PhotoPlan {
  z: number;
  /** The photo is n × n map pixels … */
  n: number;
  /** … and this many metres across (`across` rounded to whole pixels). */
  across: number;
  /** The tiles it is cut from; dx, dy = where a tile's corner is in the photo, in map pixels. */
  tiles: { x: number; y: number; dx: number; dy: number }[];
  tx: number; ty: number; cols: number; rows: number;
}
/** The tiles and the cut that put the site in the middle of the photo. */
export function photoPlan(lat: number, lng: number, across: number, z: number): PhotoPlan {
  const mpp = metersPerPixel(lat, z), o = mercator(lat, lng, z), n = Math.max(2, Math.round(across / mpp));
  const left = Math.round(o.x - n / 2), top = Math.round(o.y - n / 2);
  const tx = Math.floor(left / 256), ty = Math.floor(top / 256);
  const cols = Math.floor((left + n - 1) / 256) - tx + 1, rows = Math.floor((top + n - 1) / 256) - ty + 1;
  const tiles: PhotoPlan["tiles"] = [];
  for (let y = ty; y < ty + rows; y++) for (let x = tx; x < tx + cols; x++) tiles.push({ x, y, dx: x * 256 - left, dy: y * 256 - top });
  return { z, n, across: n * mpp, tiles, tx, ty, cols, rows };
}

/** The photo as saved where the server has no image library: its map tiles, put together by the browser. */
export interface TilePack { v: 1; n: number; tiles: { dx: number; dy: number; data: string }[] }

/** Where a point of the model lies in the photo: u from west to east, v from south to north, 0 … 1. */
export function photoUv(x: number, z: number, site: { x: number; z: number }, across: number, northOffsetDeg: number): [number, number] {
  const n = bearingVector(0, northOffsetDeg), e = bearingVector(90, northOffsetDeg);
  const dx = x - site.x, dz = z - site.z;
  return [0.5 + (dx * e[0] + dz * e[2]) / across, 0.5 + (dx * n[0] + dz * n[2]) / across];
}

/**
 * Lays the photo on the stage's ground. `texture` must already end in the ground's plain colour at its edges
 * (components/viewer/useSitePhoto.ts): beyond them the edge goes on, so there is no border to see. `atOrigin`: the site
 * is the model's origin (Design Studio); else it is put under the middle of the site's box. Returns how to take it off
 * again, or null when the model brings its own terrain (there is no ground of ours to draw on).
 */
export function layPhoto(stage: DesignStage, texture: THREE.Texture, across: number, atOrigin: boolean): (() => void) | null {
  const ground = stage.group.children.find((o) => o.name === "__ground" && o.userData.evgHelper) as THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial> | undefined;
  if (!ground) return null;
  const site = atOrigin ? { x: 0, z: 0 } : { x: stage.center.x, z: stage.center.z };
  const mapped = <G extends THREE.BufferGeometry>(g: G): G => {
    // the ground lies flat: its own x, y are the model's x, −z from its centre
    const p = g.getAttribute("position"), uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) uv.set(photoUv(ground.position.x + p.getX(i), ground.position.z - p.getY(i), site, across, stage.opts.northOffsetDeg), i * 2);
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    return g;
  };
  mapped(ground.geometry);
  const m = ground.material, plain = m.color.clone();
  m.map = texture;
  m.color.set("#ffffff");
  m.needsUpdate = true;
  // a small house's ground ends inside the photo: more of the same ground around it (never picked: see Scene3D pick)
  const { radius, segments } = ground.geometry.parameters;
  const reach = (across / 2) * 1.35 + Math.hypot(site.x - ground.position.x, site.z - ground.position.z);
  let ring: THREE.Mesh | null = null;
  if (reach > radius) {
    ring = new THREE.Mesh(mapped(new THREE.RingGeometry(radius, reach, segments)), m);
    ring.position.copy(ground.position);
    ring.rotation.copy(ground.rotation);
    ring.receiveShadow = true;
    ring.userData.evgHelper = true;
    ring.name = "__ground_more";
    stage.group.add(ring);
  }
  return () => {
    m.map = null;
    m.color.copy(plain);
    m.needsUpdate = true;
    if (ring) { stage.group.remove(ring); ring.geometry.dispose(); }
  };
}
