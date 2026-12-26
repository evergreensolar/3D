// What the names in a 3D model say about the roof they are on: the material and object names a designer gave in
// SketchUp ("Tin shed", "Metal_Corrugated_Shiny", "RCC slab" …), and the parts drawn in the Design Studio.
import type * as THREE from "three";
import type { RoofKind } from "./shade-area-result";

/** Looked for in this order; the words found are taken out, so "cement sheet" is not also read as cement. */
const WORDS: [Exclude<RoofKind, "roof" | "ground">, RegExp][] = [
  ["asbestos", /\b(asbestos|ac sheets?|fib(er|re) cement|cement sheets?)\b/g],
  ["tiled", /\b(roof(ing)? tiles?|tiled roof|tile roof|clay tiles?|mangalore|roof(ing)? shingles?)\b/g],
  ["tin", /\b(tin|sheds?|metal sheets?|sheet metal|gi sheets?|ppgi|ppgl|galvalume|colou?r coated|trapez\w*|corrugat\w*|standing seam|metal seam\w*|metal roof\w*|roof\w* metal|profiled? sheets?|roof(ing)? sheets?|sheet roof|sandwich panel|puf panel)\b/g],
  ["rcc", /\b(rcc|r c c|concrete|cement|terrace|slab|screed)\b/g],
];

/** "TinShed_Roof#2" → "tin shed roof 2" */
const plain = (n: string) => n.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase();

/** The kind of roof a name speaks of; "mixed" when it speaks of two; null when of none. */
export function kindInName(...names: string[]): RoofKind | "mixed" | null {
  let t = names.map(plain).join(" | ");
  const found: RoofKind[] = [];
  for (const [kind, re] of WORDS) {
    const rest = t.replace(re, " ");
    if (rest !== t) { found.push(kind); t = rest; }
  }
  return !found.length ? null : found.length > 1 ? "mixed" : found[0];
}

const namesOf = (o: { name?: string; userData?: Record<string, unknown> }) => [o.name ?? "", typeof o.userData?.name === "string" ? o.userData.name : ""];
const materialsOf = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]).flatMap(namesOf);

/** A tree or a plant, by its names. */
export const isPlant = (m: THREE.Mesh) => [...namesOf(m), ...materialsOf(m), ...(m.parent ? namesOf(m.parent) : [])].some((n) => /\b(trees?|lea(f|ves)|plants?|foliage|vegetation|palms?|bush(es)?|shrubs?|hedges?)\b/.test(plain(n)));

/** Names a neighbour's house: never the customer's roof. */
export const isNeighbour = (m: THREE.Mesh) => {
  for (let o: THREE.Object3D | null = m; o; o = o.parent) if (namesOf(o).some((n) => /neighbou?r|adjacent|adjoining|next door/i.test(n))) return true;
  return materialsOf(m).some((n) => /neighbou?r|adjacent|adjoining/i.test(n));
};

/**
 * A mesh's kind of roof by names: its own and its material's, else those of the groups it is in. `whole` says which
 * groups are the whole site (they hold the panels too): the name of the model or the project says nothing about a roof.
 */
export function kindByNames(m: THREE.Mesh, whole: (o: THREE.Object3D) => boolean): RoofKind | "mixed" | null {
  const own = kindInName(...namesOf(m), ...materialsOf(m));
  if (own) return own;
  for (let o = m.parent; o && !whole(o); o = o.parent) { const k = kindInName(...namesOf(o)); if (k) return k; }
  return null;
}

/**
 * Parts drawn in the Design Studio (lib/design/build3d.ts), where a roof is either "Flat (RCC)" or "Sloped (tin shed)".
 * `building`: the drawn roof outline itself, always the customer's.
 */
export function studioPart(m: THREE.Mesh): { sloped: boolean; building: boolean } | null {
  const own = namesOf(m).map((n) => n.replace(/[\s_]*\d*$/, "").replace(/\s/g, "_"));
  const sloped = own.includes("Sloped_Roof"), slab = own.includes("Roof_Slab");
  const block = !sloped && !slab && materialsOf(m).some((n) => /^Sketch_Block/.test(n));
  if (!sloped && !slab && !block) return null;
  const studio = (o: THREE.Object3D | null) => !!o && namesOf(o).some((n) => /^Evergreen[\s_]Studio[\s_]Design/.test(n));
  let up = m.parent;
  const building = (sloped || slab) && studio(up);
  while (up && !studio(up)) up = up.parent;
  return up ? { sloped, building } : null;
}
