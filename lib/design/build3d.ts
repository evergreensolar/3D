// Turns a Studio design into a 3D model — the same kind of scene a SketchUp export gives, with
// panels named "Solar Panel <Wp>Wp#n" so the pipeline (shading, generation, PDF, viewer) treats it
// exactly like an uploaded model and reads each panel's rating from its name.
import * as THREE from "three";
import { ShapeUtils } from "three";
import type { Design, LibraryBlock, Obstacle, ParamBlock, Pt, TemplateMeta } from "./types";
import { roofHeight } from "./types";
import { buildTree } from "./tree3d";
import { speciesOf } from "./trees";
import { canRemoveModules, libraryCopies, paramGeometry, paramLegs, paramPanels, roofTopAt, shedOf, solidBottom, solidSlope, solidTopAt, standAt } from "./layout";
import { nodeAtPath } from "@/lib/scene/panels";

const D2R = Math.PI / 180;
const mat = (name: string, color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ name, color, roughness: 0.9, ...extra });

/** Loaded library models by template id (already normalised: footprint centre at 0, base at y = 0). */
export type LibraryModels = Record<string, { meta: TemplateMeta; object: THREE.Object3D }>;

export function buildDesignScene(d: Design, lib: LibraryModels = {}, objs: Record<string, THREE.Object3D> = {}): THREE.Group {
  const M = {
    wall: mat("Wall", "#efe3c8"), roof: mat("Roof", "#b9b4aa"), parapet: mat("Parapet", "#f4f1ea"),
    stair: mat("Stair_Room", "#e7dcc4"), tank: mat("Water_Tank", "#1f2937"), neighbour: mat("Neighbour_Building", "#d9c7a5"),
    trunk: mat("Tree_Trunk", "#7c5a3a"), leaves: mat("Tree_Leaves", "#3f7d3a"),
    steel: mat("GI_Structure", "#9ca3af", { metalness: 0.6, roughness: 0.4 }),
    glass: mat("Solar_Panel_Glass", "#1e3a8a", { roughness: 0.25, metalness: 0.2 }),
    frame: mat("Panel_Frame_Aluminium", "#d1d5db", { metalness: 0.7, roughness: 0.35 }),
  };
  // painted with the Paint bucket
  const pc = d.building.colors;
  if (pc?.wall) M.wall = mat("Wall", pc.wall);
  if (pc?.roof) M.roof = mat("Roof", pc.roof);
  if (pc?.parapet) M.parapet = mat("Parapet", pc.parapet);
  const scene = new THREE.Group();
  scene.name = "Evergreen Studio Design";
  const top = roofHeight(d);
  const poly = d.building.outline;
  const sloped = d.building.roof.type === "mono";

  if (poly.length >= 3 && !d.building.ghost) {
    const shape = planShape(poly, []);
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: top, bevelEnabled: false }), M.wall);
    body.rotation.x = -Math.PI / 2;
    body.name = "Building";
    body.userData.pull = "roof"; // Push/Pull in the 3D view changes the roof height
    body.userData.part = "wall";
    scene.add(body);
    if (!sloped) {
      const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.15, bevelEnabled: false }), M.roof);
      slab.rotation.x = -Math.PI / 2;
      slab.position.y = top - 0.15 + 0.001;
      slab.name = "Roof_Slab";
      slab.userData.pull = "roof";
      slab.userData.part = "roof";
      scene.add(slab);
      if (d.building.parapet > 0) {
        const par = new THREE.Group();
        par.name = "Parapet";
        par.userData.part = "parapet";
        for (let i = 0; i < poly.length; i++) {
          const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.05) continue;
          const wall = new THREE.Mesh(new THREE.BoxGeometry(len + 0.2, d.building.parapet, 0.2), M.parapet);
          wall.position.set((x1 + x2) / 2, top + d.building.parapet / 2, (z1 + z2) / 2);
          wall.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
          wall.name = `Parapet_${i + 1}`;
          par.add(wall);
        }
        scene.add(par);
      }
    } else {
      // single-slope roof surface + gable walls up to it
      const [roof, walls] = slopedTop(poly, top, poly.map((p) => roofTopAt(d, p)), M.roof, M.wall);
      roof.name = "Sloped_Roof";
      walls.name = "Gable_Walls";
      roof.userData.part = "roof";
      walls.userData.part = "wall";
      scene.add(roof, walls);
    }
  }

  d.obstacles.forEach((o) => scene.add(buildObstacle(o, o.onRoof ? standAt(d, [o.x, o.z]) : 0, M)));
  // blocks pushed up from faces drawn in the plan (parapet ring, mumty, raised slab, wall …)
  const solidMats = new Map<string, THREE.Material>();
  const solidMat = (hex = "#e9e4d8") => {
    if (!solidMats.has(hex)) solidMats.set(hex, mat(hex === "#e9e4d8" ? "Sketch_Block" : `Sketch_Block_${hex.slice(1)}`, hex));
    return solidMats.get(hex)!;
  };
  // a tin-shed roof with no roof outline drawn: the blocks pulled up from the ground are the building, sloped on top
  const shed = shedOf(d);
  for (const s of d.sketch?.solids ?? []) {
    if (s.outline.length < 3 || Math.abs(s.h) < 0.005) continue;
    if (solidSlope(d, s, shed)) {
      const base = solidBottom(d, s);
      const [roof, walls] = slopedTop(s.outline, base, s.outline.map((p) => solidTopAt(d, s, p, shed)), M.roof, solidMat(s.color), 0);
      const g = new THREE.Group();
      g.name = (s.name || "Block").replace(/\s+/g, "_");
      g.userData.solidId = s.id;
      roof.name = "Sloped_Roof";
      walls.name = "Walls";
      g.add(roof, walls);
      scene.add(g);
      continue;
    }
    const shape = planShape(s.outline, s.holes);
    const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: Math.abs(s.h), bevelEnabled: false }), solidMat(s.color));
    mesh.rotation.x = -Math.PI / 2;
    const base = solidBottom(d, s); // on the roof, the ground, or stacked on another block
    mesh.position.y = s.h >= 0 ? base : base + s.h;
    mesh.name = (s.name || "Block").replace(/\s+/g, "_");
    mesh.userData.solidId = s.id;
    scene.add(mesh);
  }

  // objects from the library (trees, ladders, stairs, walkways …): each stands on the surface under it
  for (const o of d.objects ?? []) {
    const model = objs[o.url];
    if (!model) continue;
    const g = new THREE.Group();
    g.name = o.name.replace(/[^\w-]+/g, "_").slice(0, 60) || "Object";
    g.userData.objectId = o.id;
    const m = model.clone(true);
    if (o.color) {
      const paint = mat(`${g.name}_Paint`, o.color);
      m.traverse((q) => { const mesh = q as THREE.Mesh; if (mesh.isMesh) mesh.material = paint; });
    }
    m.scale.set(o.scale[0], o.scale[1], o.scale[2]);
    g.add(m);
    g.position.set(o.x, standAt(d, [o.x, o.z]) + (o.lift ?? 0), o.z);
    g.rotation.y = -o.rot * D2R;
    scene.add(g);
  }

  const array = new THREE.Group();
  array.name = "PV_Array";
  let n = 0;
  for (const b of d.blocks) {
    if (b.kind === "param") n = addParamBlock(array, d, b, M, n);
    else n = addLibraryBlock(array, d, b, lib, n);
  }
  scene.add(array);
  scene.updateMatrixWorld(true);
  return scene;
}

/**
 * A single-slope top over a plan outline: the roof sheet at the given height at each corner (it is flat between
 * them, as a slope is) and the walls from `bottom` up to it. `sheet` lifts the roof sheet a little above the walls.
 */
function slopedTop(poly: Pt[], bottom: number, h: number[], roofM: THREE.Material, wallM: THREE.Material, sheet = 0.12): [THREE.Mesh, THREE.Mesh] {
  const tris = ShapeUtils.triangulateShape(poly.map(([x, z]) => new THREE.Vector2(x, z)), []);
  const pos: number[] = [];
  tris.forEach(([a, b, c]) => [a, b, c].forEach((k) => pos.push(poly[k][0], h[k] + sheet, poly[k][1])));
  const walls: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const [ax, az] = poly[i], [bx, bz] = poly[j];
    walls.push(ax, bottom, az, bx, bottom, bz, bx, h[j], bz, ax, bottom, az, bx, h[j], bz, ax, h[i], az);
  }
  const mk = (arr: number[], m: THREE.Material) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    const mm = m.clone();
    mm.side = THREE.DoubleSide;
    return new THREE.Mesh(g, mm);
  };
  return [mk(pos, roofM), mk(walls, wallM)];
}

/**
 * A plan outline (with holes) as a shape to extrude. The outline goes one way round and every hole the other:
 * three.js only fixes the holes' direction when it has to turn the outline round, so a ring drawn with its hole
 * the same way round (a parapet made with Offset + Push/Pull) got inside walls facing into the wall — invisible
 * from the roof, leaving only the top edge of the far parapet showing.
 */
export function planShape(outline: Pt[], holes: Pt[][]) {
  const v = (pts: Pt[]) => pts.map(([x, z]) => new THREE.Vector2(x, -z));
  let o = v(outline);
  if (THREE.ShapeUtils.isClockWise(o)) o = o.reverse();
  const shape = new THREE.Shape(o);
  for (const h of holes) {
    let p = v(h);
    if (!THREE.ShapeUtils.isClockWise(p)) p = p.reverse();
    shape.holes.push(new THREE.Path(p));
  }
  return shape;
}

function addParamBlock(parent: THREE.Group, d: Design, b: ParamBlock, M: Record<string, THREE.Material>, n: number) {
  const g = paramGeometry(b);
  const tilt = b.tilt * D2R;
  const rise = g.slope * Math.sin(tilt);
  const block = new THREE.Group();
  block.name = `Structure_${b.rows}x${b.cols}`;
  block.userData.blockId = b.id;
  for (const p of paramPanels(b)) {
    if (p.removed) continue;
    const base = standAt(d, p.center);
    const panel = new THREE.Group();
    panel.name = `Solar Panel ${b.wp}Wp#${++n}`;
    panel.userData.panelRef = { blockId: b.id, key: p.key }; // so a shaded panel can be taken out
    const frameMesh = new THREE.Mesh(new THREE.BoxGeometry(g.across, 0.035, g.slope), M.frame);
    frameMesh.name = "frame";
    const glass = new THREE.Mesh(new THREE.BoxGeometry(g.across - 0.04, 0.004, g.slope - 0.04), M.glass);
    glass.name = "glass";
    glass.position.y = 0.0175;
    panel.add(frameMesh, glass);
    panel.rotation.order = "YXZ";
    panel.rotation.y = Math.PI - (b.facing + (p.flip ? 180 : 0)) * D2R;
    panel.rotation.x = tilt;
    panel.position.set(p.center[0], base + b.height + rise / 2 + 0.05, p.center[1]);
    block.add(panel);
  }
  // legs where the plan checks them (clear of anything the structure goes over)
  for (const { p, high } of paramLegs(b)) {
    const h = high ? b.height + rise : b.height;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, h, 0.06), M.steel);
    leg.position.set(p[0], standAt(d, p) + h / 2, p[1]);
    leg.name = "Leg";
    block.add(leg);
  }
  parent.add(block);
  return n;
}

function addLibraryBlock(parent: THREE.Group, d: Design, b: LibraryBlock, lib: LibraryModels, n: number) {
  const item = lib[b.templateId];
  if (!item) return n;
  const { meta, object } = item;
  const gone = new Set(canRemoveModules(meta) ? b.removed ?? [] : []);
  for (const [ci, c] of libraryCopies(b, meta).entries()) {
    const copy = object.clone(true);
    // rename the modules so processing recognises them and their rating
    copy.updateMatrixWorld(true);
    // find every module first (taking one out changes the child indices the paths use), then rename or take out
    const nodes = meta.panelPaths.map((path) => nodeAtPath(copy, path));
    nodes.forEach((node, i) => {
      if (!node) return;
      if (gone.has(`${ci}:${i}`)) node.removeFromParent();
      else node.name = `Solar Panel ${meta.wp}Wp#${++n}`;
    });
    const inner = new THREE.Group();
    inner.add(copy);
    inner.position.set(-meta.cx, -meta.minY, -meta.cz);
    const outer = new THREE.Group();
    outer.name = meta.name.replace(/\s+/g, "_");
    outer.userData.blockId = b.id;
    outer.add(inner);
    outer.position.set(c.x, standAt(d, [c.x, c.z]) + (b.lift ?? 0), c.z);
    outer.rotation.y = -b.rot * D2R;
    parent.add(outer);
  }
  return n;
}

function buildObstacle(o: Obstacle, base: number, M0: Record<string, THREE.Material>) {
  // painted: the whole object in its colour (a tree keeps its own leaves and bark)
  const paint = o.color && o.kind !== "tree" ? mat(`${o.name.replace(/\s+/g, "_")}_Paint`, o.color) : null;
  const M = paint ? Object.fromEntries(Object.keys(M0).map((k) => [k, paint])) : M0;
  const g = new THREE.Group();
  g.name = o.name.replace(/\s+/g, "_");
  g.userData.obstacleId = o.id; // so it can be grabbed and moved in the 3D view
  g.position.set(o.x, base, o.z);
  g.rotation.y = -o.rot * D2R;
  if (o.kind === "tank" || o.kind === "vent") {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(o.w / 2, o.w / 2, o.h, 32), M.tank);
    m.position.y = o.h / 2;
    g.add(m);
  } else if (o.kind === "tree") {
    // a real-looking tree (trunk, branches, leafy crown) instead of a ball on a stick
    g.add(buildTree(o.id, o.w, o.d, o.h, speciesOf(o.species)));
  } else {
    const material = o.kind === "neighbour" ? M.neighbour : o.kind === "stair" ? M.stair : o.kind === "walkway" ? M.stair : M.wall;
    const m = new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, o.d), material);
    m.position.y = o.h / 2;
    g.add(m);
  }
  return g;
}
