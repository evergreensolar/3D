// The mounting of a design as the 3D model shows it (flush on the roof / tin shed or on a raised structure, and how
// high): what a new electrical design starts with, what the editor compares a saved one with, and how a saved one
// follows when the mounting is measured again (lib/processing/mount-heal.ts). Isomorphic.
import type { Layout } from "@/lib/scene/layout";
import { DEFAULT_REAR, detectedMounts, mixedMounts, mountOf, type GroupMount, type RearSetup } from "./bifacial";
import { orientationGroups } from "./calc";
import { buildStringPlan } from "./stringplan";
import type { EngineeringDesign, MpptInput, OrientationGroup, StringSeg } from "./types";

/**
 * How the mounting was measured. 2 = to the roof surface itself (lib/scene/under-panels.ts): before, a thin sheet close
 * under the panels was missed and the height of a tin shed's panels was taken down to the ground. Versions measured by an
 * older one are measured again (lib/processing/mount-heal.ts).
 */
export const LAYOUT_REV = 2;

/** Panels facing one way. */
export interface Facing { tiltDeg: number; azimuthDeg: number; panels: number }

/** The directions the panels face (tilt within 4°, facing within 12° is one direction), most panels first. */
export function panelDirections(normals: [number, number, number][], northOffsetDeg: number): Facing[] {
  return orientationGroups(normals, northOffsetDeg).groups
    .map((g) => ({ tiltDeg: g.tilt, azimuthDeg: g.azimuth, panels: g.count })).sort((a, b) => b.panels - a.panels);
}

type Mounting = Pick<EngineeringDesign, "mounting" | "rear" | "mounts">;
type Measured = Pick<Layout, "mount" | "frontClearM" | "backClearM"> | null | undefined;

/** Height of the panels' middle above the roof of a raised structure, m; null when flush or not measured. */
export const modelHeightM = (l: Measured) => (l?.frontClearM != null && l.backClearM != null ? Math.round(((l.frontClearM + l.backClearM) / 2) * 10) / 10 : null);
const mountingOf = (l: Measured): EngineeringDesign["mounting"] => (l?.mount ? (l.mount === "flush" ? "flush" : "elevated") : undefined);

/** Under flush panels a plain roof becomes a metal sheet, as when "flush" is picked in the editor; any other choice stays. */
const flushRear = (r: RearSetup, heightM: number | null): RearSetup => (r.surface === "concrete" ? { surface: "tin", albedo: 0.3, heightM } : { ...r, heightM });

/** What the 3D model says about the mounting; `base`: the design's own answers (its surface under the panels stays). */
export function modelMounting(l: Measured, groups: Pick<OrientationGroup, "id" | "mount" | "heightM">[], base: Mounting = {}): Mounting {
  const mounting = mountingOf(l) ?? base.mounting, rear: RearSetup = { ...(base.rear ?? DEFAULT_REAR), heightM: modelHeightM(l) };
  return {
    mounting, rear: mounting === "flush" ? flushRear(rear, null) : rear,
    mounts: mixedMounts(groups) ? detectedMounts(groups, { mounting, rear }) : undefined,
  };
}

/** Panel groups whose saved mounting is not what the 3D model shows. */
export function mountConflicts(d: Mounting & Pick<EngineeringDesign, "groups">): { group: OrientationGroup; model: "flush" | "elevated" }[] {
  return d.groups.filter((g) => g.count > 0 && g.mount && mountOf(d, g.id).flush !== (g.mount === "flush")).map((group) => ({ group, model: group.mount! }));
}

/** The design with the 3D model's answer for every panel group (`heightM`: of the whole model, for a raised structure). */
export function withModelMounting(d: EngineeringDesign, heightM: number | null): EngineeringDesign {
  const { mounts, ...rest } = d, known = d.groups.filter((g) => g.count > 0 && g.mount);
  if (!known.length) return d;
  const base = d.rear ?? Object.values(mounts ?? {})[0]?.rear ?? DEFAULT_REAR;
  if (mixedMounts(known)) return { ...d, mounts: detectedMounts(d.groups, { mounting: d.mounting, rear: base }) };
  return known[0].mount === "flush" ? { ...rest, mounting: "flush", rear: flushRear(base, null) } : { ...rest, mounting: "elevated", rear: { ...base, heightM: heightM ?? known[0].heightM ?? null } };
}

/** Whether these answers are still the ones the measurement filled in, not a person's own. */
function filledIn(mounting: EngineeringDesign["mounting"], heightM: number | null | undefined, model: EngineeringDesign["mounting"], modelH: number | null) {
  if ((mounting ?? model) !== model) return false;
  return model === "flush" || heightM == null || (modelH !== null && Math.abs(heightM - modelH) < 0.051);
}

interface Measurement { layout: Measured & { mountUnsure?: boolean } | null | undefined; heights: (number | null)[] }
interface Shape { center: number[]; tris: number[]; normal: number[] }

/**
 * A saved design after the mounting was measured again: mounting and height that the old measurement had filled in
 * follow the new one, a person's own choice stays. The panel groups follow too, with every string keeping its panels.
 * Where the model does not tell clearly (Layout.mountUnsure) every saved answer stays: the editor asks a person.
 */
export function remeasuredDesign(d: EngineeringDesign, panels: Shape[], northOffsetDeg: number, old: Measurement, now: Measurement): { design: EngineeringDesign; corrected: boolean } {
  const normals = panels.map((p) => p.normal as [number, number, number]);
  const was = orientationGroups(normals, northOffsetDeg, old.heights), is = orientationGroups(normals, northOffsetDeg, now.heights);
  const unsure = !!now.layout?.mountUnsure, all = !unsure && filledIn(d.mounting, d.rear?.heightM, mountingOf(old.layout), modelHeightM(old.layout));
  let out = d;
  // a design saved for other panels keeps its groups and strings: the editor asks to do it again
  const fits = d.groups.length === was.groups.length && d.groups.every((g, i) => g.id === was.groups[i].id && g.count === was.groups[i].count);
  const mppts = !fits ? null : was.of.every((g, i) => g === is.of[i]) ? d.mppts : regrouped(d, panels, northOffsetDeg, was.of, is.of);
  if (mppts) out = { ...out, groups: is.groups, mppts };
  const model = modelMounting(now.layout, mppts ? is.groups : [], d);
  if (all) out = { ...out, mounting: model.mounting, rear: model.rear, ...(!d.mounts && model.mounts ? { mounts: model.mounts } : {}) };
  if (d.mounts && mppts) {
    const base: RearSetup = { ...(d.rear ?? DEFAULT_REAR), heightM: modelHeightM(now.layout) };
    const auto = (g: OrientationGroup) => { const m = d.mounts![g.id]; return m ? !unsure && filledIn(m.mounting, m.rear.heightM, g.mount, g.heightM ?? modelHeightM(old.layout)) : all; };
    out = { ...out, mounts: Object.fromEntries(is.groups.map((g): [string, GroupMount] => {
      // the old groups these panels were in, most panels first
      const from = was.groups.map((x) => ({ x, n: was.of.filter((id, i) => id === x.id && is.of[i] === g.id).length })).filter((f) => f.n).sort((a, b) => b.n - a.n).map((f) => f.x);
      const hand = from.find((x) => !auto(x));
      if (hand && d.mounts![hand.id]) return [g.id, d.mounts![hand.id]];
      const own = d.mounts![from[0]?.id]?.rear ?? base, flush = g.mount ? g.mount === "flush" : model.mounting === "flush";
      const heightM = g.heightM ?? base.heightM;
      return [g.id, { mounting: flush ? "flush" : "elevated", rear: flush ? flushRear(own, heightM) : { ...own, heightM } }];
    })) };
  }
  const answer = (x: EngineeringDesign) => JSON.stringify([x.mounting, x.rear, x.mounts]);
  return { design: out, corrected: answer(out) !== answer(d) };
}

/** The strings written with the new panel groups: each keeps exactly the panels it had. Null when they do not hold them. */
function regrouped(d: EngineeringDesign, panels: Shape[], northOffsetDeg: number, was: string[], is: string[]): MpptInput[] | null {
  const plan = buildStringPlan(panels, was, d, northOffsetDeg);
  let k = 0, ok = true;
  const mppts = d.mppts.map((mp) => ({ ...mp, strings: mp.strings.map((s) => {
    const n = s.segments.reduce((a, x) => a + Math.max(0, x.count), 0);
    if (!n) return s;
    const no = plan.strings[k++]?.no;
    const mine = plan.panels.map((p, i) => ({ p, i })).filter((x) => x.p.string === no).sort((a, b) => a.p.pos - b.p.pos);
    if (mine.length !== n) ok = false;
    const segments: StringSeg[] = [];
    for (const { i } of mine) { const g = segments.find((x) => x.group === is[i]); if (g) g.count++; else segments.push({ group: is[i], count: 1 }); }
    return { ...s, segments };
  }) }));
  return ok ? mppts : null;
}
