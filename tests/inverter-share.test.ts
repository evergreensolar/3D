// Automatic strings over several identical inverters: every inverter gets about the same PV power, no panel is lost,
// and a design with one inverter keeps the strings it always had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoStrings, evaluate, rankInverters, stringLimits, suggestDesign } from "@/lib/engineering/calc";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import type { MpptInput, OrientationGroup } from "@/lib/engineering/types";

const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const invs = defaultInverters();
const inv = (model: string) => invs.find((i) => i.model === model)!;
const south = (count: number, id = "A") => ({ id, label: "", tilt: 10, azimuth: 180, count, normal: [0, Math.cos(0.1745), Math.sin(0.1745)] }) as OrientationGroup;
const seriesOf = (m: MpptInput) => m.strings.map((s) => s.segments.reduce((a, x) => a + x.count, 0));
/** Panels on each inverter. */
const perInverter = (mppts: MpptInput[], mpptCount: number, n: number) =>
  Array.from({ length: n }, (_, k) => mppts.slice(k * mpptCount, (k + 1) * mpptCount).flatMap(seriesOf).reduce((a, b) => a + b, 0));

test("two inverters share the panels evenly instead of filling the first one", () => {
  const i5 = inv("MIN 5000TL-X");
  assert.deepEqual(perInverter(autoStrings([south(20)], mod, i5, 2), 2, 2), [10, 10], "was 20 / 0");
  assert.deepEqual(perInverter(autoStrings([south(18)], mod, i5, 2), 2, 2), [9, 9], "was 18 / 0");
  assert.deepEqual(perInverter(autoStrings([south(60)], mod, inv("MOD 10KTL3-X"), 3), 2, 3), [20, 20, 20], "was 40 / 20 / 0");
  const ctx = { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: 20 };
  const even = evaluate(suggestDesign([south(20)], mod, i5, 2), ctx);
  assert.ok(!even.checks.some((c) => /unevenly|one inverter/i.test(c.title)));
  // the old plan: 11 kWp on one 5 kW inverter is above its limit, however much the other could take
  const d = suggestDesign([south(20)], mod, i5, 2);
  d.mppts = [10, 10, 0, 0].map((n) => ({ strings: n ? [{ segments: [{ group: "A", count: n }] }] : [] }));
  assert.equal(evaluate(d, ctx).checks.find((c) => c.title === "Too much PV on one inverter")?.level, "fail");
});

test("the inverters the design page picks by itself are loaded evenly at every size", () => {
  for (const phase of [1, 3]) for (const n of [18, 20, 24, 30, 36, 40, 50, 60, 80, 100, 120, 150, 200, 300, 500]) {
    const ranked = rankInverters(invs.filter((i) => i.phase === phase).map((spec) => ({ spec })), (n * mod.wp) / 1000, 1)[0];
    if (ranked.count < 2) continue;
    const got = perInverter(autoStrings([south(n)], mod, ranked.spec, ranked.count), ranked.spec.mpptCount, ranked.count);
    assert.equal(got.reduce((a, b) => a + b, 0), n);
    assert.ok(Math.max(...got) <= Math.max(1.08 * (n / ranked.count), Math.ceil(n / ranked.count)), `${phase}-phase, ${n} panels: ${got.join(" / ")}`);
  }
});

test("every inverter, count and mix of directions: all panels wired, none empty, strings inside the limits", () => {
  const mixes = [[1], [0.5, 0.5], [0.7, 0.3], [0.4, 0.35, 0.25]];
  for (const i of invs) for (const count of [2, 3, 5]) for (const fill of [0.8, 1, 1.2]) for (const mix of mixes) {
    const total = Math.round((i.acKw * count * fill * 1000) / mod.wp);
    const groups = mix.map((w, k) => south(Math.round(total * w), "ABC"[k])), L = stringLimits(mod, i);
    const plan = autoStrings(groups, mod, i, count), tag = `${count} × ${i.model}, ${groups.map((g) => g.count).join(" + ")}`;
    assert.equal(plan.length, count * i.mpptCount, tag);
    for (const g of groups) assert.equal(plan.flatMap((m) => m.strings).flatMap((s) => s.segments).filter((x) => x.group === g.id).reduce((a, x) => a + x.count, 0), g.count, tag);
    const got = perInverter(plan, i.mpptCount, count), all = groups.reduce((a, g) => a + g.count, 0);
    if (all >= count * L.nMin) assert.ok(got.every((x) => x > 0), `${tag}: ${got.join(" / ")}`);
    assert.ok(plan.flatMap(seriesOf).every((x) => x <= L.nHi), tag);
  }
});

test("a design with one inverter keeps its strings", () => {
  assert.deepEqual(autoStrings([south(6)], mod, inv("MIN 5000TL-X")).map(seriesOf), [[6], []]);
  assert.deepEqual(autoStrings([south(14)], mod, inv("MIN 6000TL-X")).map(seriesOf), [[7], [7]]);
  assert.deepEqual(autoStrings([south(7, "A"), south(5, "B")], mod, inv("MIN 6000TL-X")).map(seriesOf), [[7], [5]]);
});
