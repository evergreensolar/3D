// A tree that looks like a tree: a bent, tapered trunk, a few main branches, and a crown of many leafy clumps
// in mixed greens (lumpy, flat-shaded), shaped from the tree's height and spread. Each tree is a little
// different (seeded by its id) but stays the same between redraws. The crown is solid, so it casts shade.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const ni = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);

function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const bark = new THREE.MeshStandardMaterial({ name: "Tree_Trunk", vertexColors: true, roughness: 0.95 });
const leaves = new THREE.MeshStandardMaterial({ name: "Tree_Leaves", vertexColors: true, roughness: 0.85, flatShading: true });

/** Paints every vertex of a geometry one colour, a little varied. */
function paint(g: THREE.BufferGeometry, base: THREE.Color, r: () => number, vary = 0.08) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    c.copy(base).offsetHSL((r() - 0.5) * 0.02, (r() - 0.5) * 0.1, (r() - 0.5) * vary);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/** A tube along a gently curved line from a to b. */
function limb(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, bend: THREE.Vector3) {
  const mid = a.clone().lerp(b, 0.5).add(bend);
  const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
  const g = new THREE.TubeGeometry(curve, 8, 1, 7, false);
  // taper: scale each ring from r0 to r1
  const pos = g.attributes.position as THREE.BufferAttribute;
  const p = new THREE.Vector3(), c = new THREE.Vector3();
  const rings = 9, per = 8; // tubularSegments + 1, radialSegments + 1
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 1);
    curve.getPoint(t, c);
    const r = r0 + (r1 - r0) * t;
    for (let k = 0; k < per; k++) {
      const idx = i * per + k;
      p.fromBufferAttribute(pos, idx).sub(c).multiplyScalar(r).add(c);
      pos.setXYZ(idx, p.x, p.y, p.z);
    }
  }
  g.deleteAttribute("uv");
  g.computeVertexNormals();
  return g;
}

/** A leafy clump: an icosphere with its surface pushed in and out. */
function clump(r: () => number, size: number) {
  const g = new THREE.IcosahedronGeometry(size, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const seen = new Map<string, number>(); // the same corner moves the same way on every face it is part of
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    if (!seen.has(k)) seen.set(k, 0.75 + r() * 0.5);
    v.multiplyScalar(seen.get(k)!);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.deleteAttribute("uv");
  g.computeVertexNormals();
  return g;
}

const fronds = new THREE.MeshStandardMaterial({ name: "Tree_Leaves", vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
const potMat = new THREE.MeshStandardMaterial({ name: "Flower_Pot", color: "#b5562e", roughness: 0.9 });
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A leaf blade (palm frond, banana leaf) along a drooping curve: width `wd` at its widest, folded a little. */
function blade(from: THREE.Vector3, dir: THREE.Vector3, len: number, wd: number, droop: number, segs = 10) {
  const side = v3(-dir.z, 0, dir.x).normalize();
  const pos: number[] = [];
  const pt = (t: number) => from.clone().addScaledVector(dir, len * t).add(v3(0, len * (0.25 * t - droop * t * t), 0));
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs;
    const a = pt(t0), b = pt(t1);
    const w0 = wd * Math.sin(Math.PI * Math.min(1, t0 * 1.1 + 0.05)) / 2, w1 = wd * Math.sin(Math.PI * Math.min(1, t1 * 1.1 + 0.05)) / 2;
    const fold = 0.25; // the two halves rise a little from the midrib
    const al = a.clone().addScaledVector(side, -w0).add(v3(0, w0 * fold, 0)), ar = a.clone().addScaledVector(side, w0).add(v3(0, w0 * fold, 0));
    const bl = b.clone().addScaledVector(side, -w1).add(v3(0, w1 * fold, 0)), br = b.clone().addScaledVector(side, w1).add(v3(0, w1 * fold, 0));
    for (const q of [a, al, bl, a, bl, b, a, b, br, a, br, ar]) pos.push(q.x, q.y, q.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Leafy clumps filling an ellipsoid (centre y = cy, radii rx, ry, rz), darker low down. */
function crownClumps(r: () => number, cy: number, rx: number, ry: number, rz: number, greens: THREE.Color[], n: number, flowers?: THREE.Color) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < n; i++) {
    const u = r() * 2 - 1, t = r() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const k = 0.55 + Math.sqrt(r()) * 0.45;
    const x = s * Math.cos(t) * rx * k, y = u * ry * k * 0.9, z = s * Math.sin(t) * rz * k;
    const size = Math.max(0.12, Math.min(rx, rz, ry) * (0.32 + r() * 0.22));
    const c = ni(clump(r, size));
    c.translate(x, cy + y, z);
    const shade = 0.75 + 0.25 * ((y / ry + 1) / 2);
    // a flowering tree: the clumps on top and outside are in flower
    const col = flowers && u > -0.1 && r() < 0.38 ? flowers.clone() : greens[Math.floor(r() * greens.length)].clone().multiplyScalar(shade);
    parts.push(paint(c, col, r, 0.1));
  }
  return parts;
}

/** The tree: `w` × `d` is the spread of the crown, `h` the full height (m), standing at the origin.
 *  `form` picks the kind of tree (a broad tree when not given); greens / flowers colour it. */
export function buildTree(id: string, w: number, d: number, h: number, sp?: { form?: string; greens?: string[]; flowers?: string } | null): THREE.Group {
  const r = rng(id || "tree");
  const g = new THREE.Group();
  g.name = "Tree";
  const form = sp?.form ?? "broad";
  const greens = (sp?.greens?.length ? sp.greens : ["#2f6b2a", "#3b7d31", "#4a8a3a", "#5c9a45", "#33612b"]).map((c) => new THREE.Color(c));
  const flowers = sp?.flowers ? new THREE.Color(sp.flowers) : undefined;
  const wood: THREE.BufferGeometry[] = [];
  const leafy: THREE.BufferGeometry[] = [];
  const blades: THREE.BufferGeometry[] = [];
  const spread = Math.max(0.3, (w + d) / 2);
  const barkColour = new THREE.Color(form === "palm" || form === "fan-palm" ? "#7a6a55" : form === "bamboo" ? "#8a9a4a" : form === "banana" ? "#7d9a4a" : "#5b4331");

  if (form === "palm" || form === "fan-palm") {
    // a slender ringed trunk with a gentle curve, a head of fronds (long feathery ones, or a round fan head)
    const trunkR = Math.max(0.1, Math.min(0.3, h * 0.013 + 0.05));
    const lean = v3((r() - 0.5) * h * 0.08, 0, (r() - 0.5) * h * 0.08);
    const top = v3(lean.x, h * (form === "fan-palm" ? 0.86 : 0.9), lean.z);
    wood.push(limb(v3(0, -0.05, 0), top, trunkR * 1.25, trunkR * 0.85, v3(lean.x * 0.6, 0, lean.z * 0.6)));
    const n = form === "fan-palm" ? 22 : 14 + Math.floor(r() * 5);
    const len = form === "fan-palm" ? spread * 0.42 : spread * 0.55;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.3;
      const up = form === "fan-palm" ? (r() - 0.35) * 1.4 : 0.35 + r() * 0.5;
      const dir = v3(Math.cos(a), up, Math.sin(a)).normalize();
      const bl = blade(top.clone().add(v3(0, 0.1, 0)), dir, len * (0.8 + r() * 0.35), form === "fan-palm" ? len * 0.9 : len * 0.32, form === "fan-palm" ? 0.15 : 0.55 + r() * 0.3);
      blades.push(paint(bl, greens[Math.floor(r() * greens.length)].clone().multiplyScalar(0.85 + r() * 0.25), r, 0.06));
    }
    // a bunch of coconuts / fruit under the head
    if (form === "palm" && h > 6) leafy.push(...crownClumps(r, top.y - 0.35, 0.45, 0.3, 0.45, [new THREE.Color("#6b7f2a"), new THREE.Color("#7d8a2e")], 6));
  } else if (form === "banana") {
    // a few pseudo-stems with big arching leaves
    const stems = 2 + Math.floor(r() * 3);
    for (let s = 0; s < stems; s++) {
      const base = v3((r() - 0.5) * spread * 0.3, 0, (r() - 0.5) * spread * 0.3);
      const top = base.clone().add(v3((r() - 0.5) * 0.3, h * (0.5 + r() * 0.2), (r() - 0.5) * 0.3));
      wood.push(limb(base, top, 0.14, 0.1, v3(0, 0, 0)));
      for (let i = 0; i < 7; i++) {
        const a = r() * Math.PI * 2;
        const dir = v3(Math.cos(a), 0.6 + r() * 0.6, Math.sin(a)).normalize();
        blades.push(paint(blade(top, dir, spread * (0.4 + r() * 0.2), spread * 0.22, 0.6), greens[Math.floor(r() * greens.length)].clone(), r, 0.05));
      }
    }
  } else if (form === "bamboo") {
    // a clump of tall thin culms leaning out, leafy towards the top
    const n = 14 + Math.floor(r() * 10);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, rr = r() * spread * 0.18;
      const base = v3(Math.cos(a) * rr, 0, Math.sin(a) * rr);
      const out = spread * (0.25 + r() * 0.3);
      const tip = v3(Math.cos(a) * out, h * (0.75 + r() * 0.25), Math.sin(a) * out);
      wood.push(limb(base, tip, 0.05, 0.025, v3(Math.cos(a) * out * 0.2, 0, Math.sin(a) * out * 0.2)));
      for (let k = 0; k < 4; k++) {
        const t = 0.55 + r() * 0.45;
        const p = base.clone().lerp(tip, t);
        leafy.push(...crownClumps(r, p.y, h * 0.06, h * 0.05, h * 0.06, greens, 1).map((c) => c.translate(p.x, 0, p.z)));
      }
    }
  } else if (form === "pot") {
    // a terracotta pot (or a tulsi mancha) with a leafy, flowering plant in it
    const potH = Math.min(0.45, h * 0.4), potR = Math.max(0.15, spread * 0.32);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(potR, potR * 0.72, potH, 16), potMat);
    pot.position.y = potH / 2;
    pot.name = "Flower_Pot";
    g.add(pot);
    const ph = h - potH;
    leafy.push(...crownClumps(r, potH + ph * 0.5, spread / 2, ph / 2, spread / 2, greens, 10 + Math.floor(spread * 8), flowers));
  } else {
    // broad (mango, banyan, neem …), umbrella (gulmohar: wide flat-topped) or column (debdaru, eucalyptus)
    const trunkFrac = form === "column" ? (h > 15 ? 0.35 : 0.12) : form === "umbrella" ? 0.55 : 0.38 + r() * 0.12;
    const trunkH = Math.max(0.6, h * trunkFrac);
    const trunkR = Math.max(0.06, Math.min(0.55, spread * 0.04 + h * 0.012));
    const lean = v3((r() - 0.5) * 0.3, 0, (r() - 0.5) * 0.3);
    const top = v3(lean.x, trunkH, lean.z);
    wood.push(limb(v3(0, -0.05, 0), form === "column" ? v3(lean.x, h * 0.9, lean.z) : top, trunkR, trunkR * (form === "column" ? 0.3 : 0.65), v3((r() - 0.5) * 0.25, 0, (r() - 0.5) * 0.25)));
    const crownH = Math.max(0.5, h - trunkH);
    const ry = form === "umbrella" ? crownH * 0.42 : crownH / 2;
    const cy = form === "umbrella" ? h - ry : trunkH + crownH * 0.48;
    const rx = w / 2, rz = d / 2;
    if (form !== "column") {
      const nb = 4 + Math.floor(r() * 3);
      for (let i = 0; i < nb; i++) {
        const a = (i / nb) * Math.PI * 2 + r() * 0.6;
        const from = top.clone().multiplyScalar(0.85 + r() * 0.15);
        const to = v3(Math.cos(a) * rx * (0.45 + r() * 0.3), cy + (r() - 0.3) * ry * 0.7, Math.sin(a) * rz * (0.45 + r() * 0.3));
        wood.push(limb(from, to, trunkR * 0.5, trunkR * 0.15, v3(0, 0.3, 0)));
      }
    }
    // a banyan: aerial roots hanging from the branches
    if (spread > 15) for (let i = 0; i < 10; i++) {
      const a = r() * Math.PI * 2, k = 0.3 + r() * 0.5;
      const x = Math.cos(a) * rx * k, z = Math.sin(a) * rz * k;
      wood.push(limb(v3(x, cy - ry * 0.5, z), v3(x + (r() - 0.5) * 0.3, 0, z + (r() - 0.5) * 0.3), trunkR * 0.12, trunkR * 0.18, v3(0, 0, 0)));
    }
    const n = Math.round(Math.min(90, 18 + spread * 4 + crownH * 1.5));
    leafy.push(...crownClumps(r, cy, rx, ry, rz, greens, n, flowers));
  }
  if (wood.length) {
    const trunk = new THREE.Mesh(mergeGeometries(wood.map((x) => paint(ni(x), barkColour, r, 0.12))), bark);
    trunk.name = "Tree_Trunk";
    trunk.castShadow = true;
    g.add(trunk);
  }
  if (leafy.length) {
    const crown = new THREE.Mesh(mergeGeometries(leafy), leaves);
    crown.name = "Tree_Leaves";
    crown.castShadow = true;
    g.add(crown);
  }
  if (blades.length) {
    const head = new THREE.Mesh(mergeGeometries(blades), fronds);
    head.name = "Tree_Leaves";
    head.castShadow = true;
    g.add(head);
  }
  return g;
}
