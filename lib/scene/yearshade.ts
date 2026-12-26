// Shade on every panel through the year, cell by cell (sections.ts), at the moments lib/energy/shadeloss.ts works with,
// and what in the model casts it.
import * as THREE from "three";
import { clearSkyAt, PROFILE_HOURS } from "@/lib/energy/model";
import { shadeMoment, YearShade, type ShadeCaster } from "@/lib/energy/shadeloss";
import type { ShadingEngine } from "./shading";
import { SectionShader } from "./sections";

/**
 * Moments per half hour: four hold the year's loss within 0.1 point; two on big roofs, where single panels weigh less.
 * Never one: a parapet shades a whole row at once, and one day a month then misses half of a month like February.
 */
export const momentsFor = (panels: number) => (panels <= 60 ? 4 : 2);

export async function traceYear(engine: ShadingEngine, o: { lat: number; lng: number; northOffsetDeg: number; moments?: number }, breathe?: () => Promise<unknown>): Promise<{ shade: YearShade; casters: ShadeCaster[] }> {
  const n = engine.panels.length, moments = o.moments ?? momentsFor(n);
  const shade = new YearShade(n, moments), shader = new SectionShader(engine);
  const hits = new Map<number, number>();
  let last = Date.now();
  for (let month = 1; month <= 12; month++) for (let h = 0; h < PROFILE_HOURS.length; h++) for (let k = 0; k < moments; k++) {
    const irr = clearSkyAt(o.lat, o.lng, o.northOffsetDeg, shadeMoment(month, h, moments, k), month);
    if (!irr.up) continue;
    for (let i = 0; i < n; i++) {
      const p = engine.panels[i].normal, cos = p.x * irr.sun[0] + p.y * irr.sun[1] + p.z * irr.sun[2];
      const s = shader.shade(i, irr.sun, { hits, w: Math.max(0, cos) * irr.dni });
      if (s.f > 0) shade.set(i, month - 1, h, k, s.f, s.q, s.u);
    }
    if (breathe && Date.now() - last > 60) { await breathe(); last = Date.now(); }
  }
  return { shade, casters: castersOf(engine, hits, o.northOffsetDeg) };
}

/** Names that say nothing about the object (exporters' defaults, SketchUp groups) or only a part of it: the name of the group above is taken. */
const GENERIC = /^(?:untitled|scene|root|model|world|default|node|mesh|assembly|geom(?:etry)?|group|component|object|instance|primitive|sketchup|skp|auxscene|gltf|solid|shape|body|part|block|layer|material|cube|plane|cylinder|box|leg|bar|rod|brace|bracing|pipe|post|beam|angle|bolt|id|buffer\s?geometry)?[\s_\-.#:0-9a-f]*$/i;
function nameOf(o: THREE.Object3D | null): string | undefined {
  for (let n = o; n; n = n.parent) {
    const t = n.name.replace(/[_\s]+/g, " ").trim();
    if (t && t.length <= 40 && !GENERIC.test(t) && !/^geom3d|\.(?:glb|gltf|skp|dae)$|^ID\d/i.test(t)) return t;
  }
  return undefined;
}

/** The triangles that cast shade, put together where they stand (within about 2 m of each other), most shade first. */
function castersOf(engine: ShadingEngine, hits: Map<number, number>, northOffsetDeg: number): ShadeCaster[] {
  const pos = engine.triangles, total = [...hits.values()].reduce((a, b) => a + b, 0);
  if (!(total > 0) || !engine.panels.length) return [];
  const mid = new THREE.Vector3(), CELL = 1;
  for (const p of engine.panels) mid.addScaledVector(p.center, 1 / engine.panels.length);
  const span = Math.max(...engine.panels.map((p) => Math.hypot(p.center.x - mid.x, p.center.z - mid.z))) + 1;
  // panels as casters: triangles in the plane of a panel, within its outline
  const isPanel = (x: number, y: number, z: number) => engine.panels.some((p) => {
    const dx = x - p.center.x, dy = y - p.center.y, dz = z - p.center.z;
    return dx * dx + dy * dy + dz * dz < 2.2 && Math.abs(dx * p.normal.x + dy * p.normal.y + dz * p.normal.z) < 0.06;
  });
  interface Tri { w: number; x: number; z: number; top: number; no: number }
  const cells = new Map<string, Tri[]>();
  let panels = 0;
  for (const [no, w] of hits) {
    const o = no * 9, c = [0, 1, 2].map((k) => (pos[o + k] + pos[o + 3 + k] + pos[o + 6 + k]) / 3);
    if (isPanel(c[0], c[1], c[2])) { panels += w; continue; }
    const key = `${Math.round(c[0] / CELL)},${Math.round(c[2] / CELL)}`;
    const t = { w, x: c[0], z: c[2], top: Math.max(pos[o + 1], pos[o + 4], pos[o + 7]), no };
    (cells.get(key) ?? cells.set(key, []).get(key)!).push(t);
  }
  const t = (northOffsetDeg * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  const out: ShadeCaster[] = [];
  while (cells.size) {
    const first = cells.keys().next().value as string, todo = [first], group: Tri[] = [];
    while (todo.length) {
      const key = todo.pop()!, here = cells.get(key);
      if (!here) continue;
      cells.delete(key); group.push(...here);
      const [cx, cz] = key.split(",").map(Number);
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) if (a || b) todo.push(`${cx + a},${cz + b}`);
    }
    const w = group.reduce((s, g) => s + g.w, 0);
    const x = group.reduce((s, g) => s + g.w * g.x, 0) / w - mid.x, n = -(group.reduce((s, g) => s + g.w * g.z, 0) / w - mid.z);
    const E = x * cs + n * sn, N = -x * sn + n * cs, dist = Math.hypot(x, n);
    const above = Math.max(...group.map((g) => g.top)) - mid.y;
    const main = group.reduce((a, b) => (b.w > a.w ? b : a));
    const name = nameOf(engine.parts.find((p) => main.no >= p.from && main.no < p.to)?.mesh ?? null);
    out.push({
      kind: dist < span + 3 && above < 3 ? "near" : "object", ...(name ? { name } : {}),
      distM: Math.round(dist * 10) / 10, bearing: Math.round(((Math.atan2(E, N) * 180) / Math.PI + 360) % 360), aboveM: Math.round(above * 10) / 10, pct: (w / total) * 100,
    });
  }
  // a long wall can come in several pieces (big triangles): one entry for each named object
  for (let i = out.length - 1; i > 0; i--) {
    const j = out.findIndex((c, k) => k < i && c.name && c.name === out[i].name && c.kind === out[i].kind);
    if (j < 0) continue;
    const [small, big] = out[i].pct > out[j].pct ? [out[j], out[i]] : [out[i], out[j]];
    out[j] = { ...big, pct: big.pct + small.pct, aboveM: Math.max(big.aboveM, small.aboveM) };
    out.splice(i, 1);
  }
  if (panels) out.push({ kind: "panels", distM: 0, bearing: 0, aboveM: 0, pct: (panels / total) * 100 });
  return out.sort((a, b) => b.pct - a.pct).filter((c) => c.pct >= 3).slice(0, 4).map((c) => ({ ...c, pct: Math.round(c.pct) }));
}
