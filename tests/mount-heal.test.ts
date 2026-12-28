// What follows from the measured mounting: a new electrical design, the editor's warning, the directions written on every
// page, and older versions measured again in the background. All sheds are made up (tests/mount-models.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
const dir = mkdtempSync(path.join(os.tmpdir(), "evg-mount-test-"));
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = path.join(dir, "storage");
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
import { directionText, layoutLines, versionLayout } from "@/lib/details";
import { bifacialResult, DEFAULT_REAR } from "@/lib/engineering/bifacial";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { LAYOUT_REV, modelMounting, mountConflicts, panelDirections, remeasuredDesign, withModelMounting } from "@/lib/engineering/mounting";
import type { EngineeringDesign } from "@/lib/engineering/types";
import type { EnergyEstimate } from "@/lib/energy/model";
import { needsReprocessing } from "@/lib/processing/shade-heal";
import type { Layout } from "@/lib/scene/layout";
import type { PanelsFile } from "@/lib/scene/panels";
import { backedTable, glbOf, shed } from "./mount-models";
import { processed, SITE } from "./shade-models";

const TOP = defaultModules().find((m) => /topcon/i.test(m.tech) && (m.bifacial ?? true)) ?? defaultModules()[0];
const bif = { ...TOP, bifacial: true, bifaciality: 0.8 }, inv = defaultInverters().find((x) => x.phase === 3)!;
const model = () => shed({ gap: 0.06, slope: 10, sheet: "plane", module: "box", cols: 6, west: 4 });
/** As the older measurement saw it: down to the ground, 4.1 m. */
const before = processed(model(), { heightM: 4.1 }), after = processed(model());
const oldLayout = { panelCount: 20, tiltDeg: 2, azimuthDeg: 90, structureHeightM: 4, structureType: "Elevated structure", mount: "structure", frontClearM: 3.9, backClearM: 4.3, tables: 2, heightMarks: [] } as Layout;
const flushLayout = { ...oldLayout, rev: LAYOUT_REV, structureHeightM: 0.1, structureType: "Flush mount (on the roof / tin shed)", mount: "flush", frontClearM: null, backClearM: null } as Layout;
const groupsOf = (f: PanelsFile) => orientationGroups(f.panels.map((x) => x.normal as [number, number, number]), 0, f.panels.map((x) => x.heightM ?? null)).groups;
/** A design as the editor saved it with the old measurement. */
const savedDesign = (f: PanelsFile): EngineeringDesign => { const g = groupsOf(f); return { ...suggestDesign(g, bif, inv), ...modelMounting(oldLayout, g), savedAt: "2026-12-01T00:00:00.000Z", savedBy: "Test" } as EngineeringDesign; };
const strings = (d: EngineeringDesign) => d.mppts.flatMap((m) => m.strings.map((s) => s.segments.reduce((n, x) => n + x.count, 0))).filter(Boolean);

test("a first design on a tin shed is flush: no height, no rear gain, the hot-day voltage of flush panels", async () => {
  const g = groupsOf((await after).file);
  assert.ok(g.every((x) => x.mount === "flush"));
  const m = modelMounting(flushLayout, g);
  assert.deepEqual(m, { mounting: "flush", rear: { surface: "tin", albedo: 0.3, heightM: null }, mounts: undefined });
  const d = { ...suggestDesign(g, bif, inv), ...m } as EngineeringDesign, raised = { ...d, ...modelMounting(oldLayout, groupsOf((await before).file)) };
  assert.equal(raised.rear!.heightM, 4.1);
  assert.equal(bifacialResult(d).gainPct, 0);
  assert.ok(bifacialResult(raised).gainPct > 4);
  const r = evaluate(d, { ...SITE, energy: (await after).energy, panelsAvailable: 20, shadingPct: 0 }), up = evaluate(raised, { ...SITE, energy: (await before).energy, panelsAvailable: 20, shadingPct: 0 });
  assert.deepEqual([...new Set(Object.values(r.thermal.uc!))], [20]);
  assert.ok(r.thermal.hotDay.cellC > up.thermal.hotDay.cellC + 5);
  assert.ok(!layoutLines(flushLayout).some((x) => /height/i.test(x.label)), "no front or back height");
});

test("the editor says when the saved mounting is not the model's, and takes the model's on request", async () => {
  const g = groupsOf((await after).file), d = { ...savedDesign((await before).file), groups: g };
  assert.equal(mountConflicts(d).length, 2);
  const fixed = withModelMounting(d, null);
  assert.equal(mountConflicts(fixed).length, 0);
  assert.deepEqual([fixed.mounting, fixed.rear, fixed.mounts], ["flush", { surface: "tin", albedo: 0.3, heightM: null }, undefined]);
  // one side on the sheet, one raised: an answer for each
  const mixed = { ...d, groups: g.map((x, i) => (i ? { ...x, mount: "elevated" as const, heightM: 1.8 } : x)) }, m = withModelMounting(mixed, null);
  assert.equal(mountConflicts(mixed).length, 1);
  assert.deepEqual(Object.values(m.mounts!).map((x) => [x.mounting, x.rear.heightM]), [["flush", 0.1], ["elevated", 1.8]]);
  assert.equal(mountConflicts(m).length, 0);
  assert.equal(mountConflicts({ ...d, groups: g.map(({ mount: _m, ...x }) => x) }).length, 0, "nothing measured, nothing to say");
});

test("measured again: what the old measurement filled in follows, a person's own choice stays", async () => {
  const f = (await before).file, now = { layout: flushLayout, heights: (await after).heights }, old = { layout: oldLayout, heights: (await before).heights };
  const run = (d: EngineeringDesign) => remeasuredDesign(d, f.panels, 0, old, now), d = savedDesign(f);
  const a = run(d);
  assert.equal(a.corrected, true);
  assert.deepEqual([a.design.mounting, a.design.rear!.surface, a.design.rear!.heightM], ["flush", "tin", null]);
  assert.ok(a.design.groups.every((g) => g.mount === "flush" && g.heightM! < 0.35));
  assert.deepEqual(a.design.mppts, d.mppts);
  // the surface a person picked stays
  assert.equal(run({ ...d, rear: { surface: "white", albedo: 0.6, heightM: 4.1 } }).design.rear!.surface, "white");
  // another height, or flush, was a person's answer
  for (const own of [{ rear: { ...DEFAULT_REAR, heightM: 1.5 } }, { mounting: "flush" as const }]) {
    const o = run({ ...d, ...own });
    assert.equal(o.corrected, false);
    assert.deepEqual([o.design.mounting, o.design.rear], [{ ...d, ...own }.mounting, { ...d, ...own }.rear]);
    assert.ok(o.design.groups.every((g) => g.mount === "flush"), "but the model's own reading is new: the editor compares with it");
  }
  // answers per group: each on its own
  const per = run({ ...d, mounts: { A: { mounting: "elevated", rear: { ...DEFAULT_REAR, heightM: 4.1 } }, B: { mounting: "elevated", rear: { ...DEFAULT_REAR, heightM: 0.9 } } } }).design.mounts!;
  assert.deepEqual([per.A.mounting, per.B.mounting, per.B.rear.heightM], ["flush", "elevated", 0.9]);
});

test("measured again: every string keeps its panels when the panel groups part or join", async () => {
  const f = (await before).file, d = savedDesign(f), flat = (await before).heights;
  // the east side turns out half on the sheet, half on a structure
  const east = f.panels.map((x) => x.normal[0] > 0), half = f.panels.map((_, i) => (east[i] && i % 2 ? 1.8 : 0.06));
  const parted = remeasuredDesign(d, f.panels, 0, { layout: oldLayout, heights: flat }, { layout: { ...flushLayout }, heights: half }).design;
  assert.equal(parted.groups.length, 3);
  assert.deepEqual(strings(parted), strings(d));
  const wired: Record<string, number> = {};
  for (const m of parted.mppts) for (const s of m.strings) for (const x of s.segments) wired[x.group] = (wired[x.group] ?? 0) + x.count;
  assert.deepEqual(wired, Object.fromEntries(parted.groups.map((g) => [g.id, g.count])));
  assert.deepEqual(Object.fromEntries(parted.groups.map((g) => [g.mount, parted.mounts![g.id].mounting])), { flush: "flush", elevated: "elevated" });
  const joined = remeasuredDesign(parted, f.panels, 0, { layout: flushLayout, heights: half }, { layout: flushLayout, heights: half.map(() => 0.06) }).design;
  assert.equal(joined.groups.length, 2);
  assert.deepEqual(strings(joined), strings(d));
  // a design saved for other panels is left for the editor
  const other = { ...d, groups: d.groups.map((g, i) => (i ? g : { ...g, count: g.count - 1 })) };
  assert.deepEqual(remeasuredDesign(other, f.panels, 0, { layout: oldLayout, heights: flat }, { layout: flushLayout, heights: half }).design.mppts, d.mppts);
});

test("where the model does not tell clearly, a saved design keeps its answers when it is processed again", async () => {
  const f = (await before).file, d = savedDesign(f), old = { layout: oldLayout, heights: (await before).heights }, now = { layout: { ...flushLayout, mountUnsure: true }, heights: (await after).heights };
  for (const x of [d, { ...d, mounts: { A: { mounting: "elevated" as const, rear: { ...DEFAULT_REAR, heightM: 4.1 } }, B: { mounting: "elevated" as const, rear: { ...DEFAULT_REAR, heightM: 4.1 } } } }]) {
    const r = remeasuredDesign(x, f.panels, 0, old, now);
    assert.equal(r.corrected, false);
    assert.equal(mountConflicts(r.design).length, 2, "the editor asks");
  }
});

test("each direction is written with its own tilt and panels; an approved version keeps its text", async () => {
  const f = (await after).file, directions = panelDirections(f.panels.map((x) => x.normal as [number, number, number]), 11);
  const l = { ...oldLayout, directions };
  assert.equal(directionText(l), "10° facing E (101°): 12 panels · 10° facing W (281°): 8 panels");
  assert.equal(directionText({ ...l, directions: directions.slice(0, 1) }), "2° facing E (90°)", "one direction: as before");
  assert.equal(directionText(oldLayout), "2° facing E (90°)");
  assert.match(directionText({ ...l, directions: Array.from({ length: 6 }, (_, i) => ({ tiltDeg: 10, azimuthDeg: i * 60, panels: 1 })) }), /: 1 panel · 2 panels facing other ways$/);
  // processed before the directions were kept: from the saved design, not on an approved version
  const v = { layout: oldLayout as never, engineering: savedDesign(f) as never, lockedAt: null };
  assert.equal(layoutLines(versionLayout({ northOffsetDeg: 11 }, v))[0].value, directionText(l));
  assert.equal(layoutLines(versionLayout({ northOffsetDeg: 11 }, { ...v, lockedAt: new Date() }))[0].value, "2° facing E (90°)");
});

test("older versions are measured again in the background, all figures together; approved ones never", { skip: !process.env.DATABASE_URL }, async () => {
  const { buildShadeArea } = await import("../scripts/build-shade-area.mjs" as string) as { buildShadeArea: (f: string) => Promise<string> };
  const { db } = await import("@/lib/db"), { storage } = await import("@/lib/storage");
  const { healMount } = await import("@/lib/processing/mount-heal");
  const { finalEstimate } = await import("@/lib/engineering/yield");
  const r = await before, good = await after, tag = `mh${Date.now().toString(36)}`, d = savedDesign(r.file), script = await buildShadeArea(path.join(dir, "child.mjs"));
  const u = await db.user.create({ data: { name: "Mount Tester", email: `${tag}@test.local`, role: "DESIGNER", passwordHash: "x" }, select: { id: true } });
  const p = await db.project.create({ data: { code: `P-${tag}`, customerName: "Test Customer", customerMobile: "+919800000001", address: "1 Sample Road", latitude: SITE.lat, longitude: SITE.lng, northOffsetDeg: 0, shareToken: tag, createdById: u.id, structureType: "Elevated structure", structureHeightM: 4 } });
  const glb = await glbOf(model());
  const json = (x: unknown) => Buffer.from(JSON.stringify(x));
  const mk = async (number: number, o: object, file: PanelsFile = r.file, energy: EnergyEstimate = r.energy) => {
    const at = `tests/${tag}/v${number}`;
    await storage().put(`${at}/model.glb`, glb, { contentType: "model/gltf-binary" });
    await storage().put(`${at}/panels.json`, json(file), { contentType: "application/json" });
    return db.designVersion.create({ data: { projectId: p.id, number, status: "READY", pipelineVersion: 9, processedAt: new Date(), modelKey: `${at}/model.glb`, panelsKey: `${at}/panels.json`, originalKey: "x", originalFormat: "GLB", originalFilename: "t.glb", originalBytes: 1, uploadedById: u.id, detectedPanelCount: 20, layout: oldLayout as never, shadingSummary: { annualPct: 0 } as never, energyEstimate: energy as never, ...o } });
  };
  const row = (id: string) => db.designVersion.findUniqueOrThrow({ where: { id } }), near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.002 * b, `${what}: ${a} vs ${b}`);
  try {
    const locked = await mk(1, { engineering: d as never, lockedAt: new Date() }), kept = JSON.stringify(await row(locked.id));
    assert.equal(await healMount(locked.id, script), null);
    assert.equal(JSON.stringify(await row(locked.id)), kept, "an approved version is not touched at all");

    const v = await mk(2, { engineering: d as never });
    assert.equal(await healMount(v.id, script), "changed");
    const now = await row(v.id), l = now.layout as unknown as Layout, e = now.energyEstimate as unknown as EnergyEstimate, eng = now.engineering as unknown as EngineeringDesign;
    assert.deepEqual([l.rev, l.mount, l.frontClearM, l.backClearM, l.directions!.map((x) => x.panels)], [LAYOUT_REV, "flush", null, null, [12, 8]]);
    near(e.annual.clean, good.energy.annual.clean, "units, as a new processing gives them");
    assert.ok(e.annual.clean < r.energy.annual.clean * 0.99);
    assert.deepEqual([eng.mounting, eng.rear!.heightM, eng.savedAt, eng.savedBy], ["flush", null, d.savedAt, "Test"]);
    assert.ok(eng.stringShade && eng.groups.every((g) => g.mount === "flush"));
    const f = JSON.parse((await storage().get(now.panelsKey!)).toString()) as PanelsFile;
    assert.ok(f.panels.every((x, i) => x.heightM! < 0.35 && x.shade === r.file.panels[i].shade));
    assert.ok(JSON.parse((await storage().get(v.panelsKey!)).toString()).panels[0].heightM === 4.1, "the file of before stays as it was");
    assert.equal((now.shadingSummary as { shadeArea?: { surfaces: { flush: boolean }[] } }).shadeArea!.surfaces[0].flush, true);
    const site = { ...SITE, latitude: SITE.lat, longitude: SITE.lng, systemSizeKw: null };
    const rear = (x: typeof now) => finalEstimate(site, x as never).estimate!.lossChain!.find((s) => s.key === "bifacial")?.pct ?? 0;
    assert.ok(rear(v) > 4 && rear(now) === 0, `rear gain ${rear(v)} then ${rear(now)}`);
    const project = await db.project.findUniqueOrThrow({ where: { id: p.id } });
    assert.deepEqual([project.structureType, project.structureHeightM], [l.structureType, l.structureHeightM]);
    const ev = await db.projectEvent.findMany({ where: { projectId: p.id, type: "mount.corrected" } });
    assert.equal(ev.length, 1);
    assert.equal(await healMount(v.id, script), null, "once only");

    // an older version keeps codes only: its light is traced again
    const old = await mk(3, { pipelineVersion: 8 }, r.oldFile, r.old);
    assert.equal(await healMount(old.id, script), "changed");
    near(((await row(old.id)).energyEstimate as unknown as EnergyEstimate).annual.clean, good.old.annual.clean, "pipeline 8");

    // measured right before: only the mark and the directions are new
    const right = await mk(4, { layout: { ...flushLayout, rev: undefined } as never }, good.file, good.energy);
    assert.equal(await healMount(right.id, script), "same");
    const same = await row(right.id);
    assert.equal(same.panelsKey, right.panelsKey);
    assert.deepEqual(same.energyEstimate, right.energyEstimate);
    assert.equal((same.layout as unknown as Layout).directions!.length, 2);

    // raised panels with one back under the whole table: the model does not tell it from a small roof, a person decides
    const back = await processed(backedTable("back"), { heightM: 2 }), upLayout = { ...oldLayout, panelCount: 8, tiltDeg: 10, azimuthDeg: 180, structureHeightM: 1.6, frontClearM: 1.6, backClearM: 2.4 };
    const table = await mk(9, { layout: upLayout as never, detectedPanelCount: 8, engineering: { ...savedDesign(back.file), rear: { ...DEFAULT_REAR, heightM: 2 } } as never }, back.file, back.energy);
    await storage().put(table.modelKey!, await glbOf(backedTable("back")), { contentType: "model/gltf-binary" });
    assert.equal(await healMount(table.id, script), "unsure");
    const left = await row(table.id);
    assert.deepEqual([left.energyEstimate, left.engineering, left.panelsKey, left.reportKey], [table.energyEstimate, table.engineering, table.panelsKey, table.reportKey]);
    const ll = left.layout as unknown as Layout;
    assert.deepEqual([ll.mount, ll.frontClearM, ll.mountUnsure, ll.rev, needsReprocessing(left)], ["structure", 1.6, true, LAYOUT_REV, false]);
    assert.equal(await db.projectEvent.count({ where: { projectId: p.id, type: "mount.unsure" } }), 1);
    assert.equal(await healMount(table.id, script), null, "once only");
    // glass drawn smaller than the module's body, on a structure: raised, as it was
    const rim = await processed(backedTable("rim"));
    assert.ok(rim.heights.every((h) => h! > 1.7));
    const rims = await mk(10, { layout: upLayout as never, detectedPanelCount: 8 }, rim.file, rim.energy);
    await storage().put(rims.modelKey!, await glbOf(backedTable("rim")), { contentType: "model/gltf-binary" });
    assert.equal(await healMount(rims.id, script), "same");
    assert.deepEqual((await row(rims.id)).energyEstimate, rims.energyEstimate);

    // what cannot be corrected safely is processed again when the team opens it
    const odd = await mk(5, { energyEstimate: { ...r.energy, annual: { ...r.energy.annual, clean: r.energy.annual.clean * 0.9 } } as never });
    const lost = await mk(6, {});
    await storage().put(lost.modelKey!, Buffer.from("not a model"), { contentType: "model/gltf-binary" });
    for (const [x, how] of [[odd, script], [lost, script], [await mk(7, {}), path.join(dir, "not-there.mjs")]] as const) {
      assert.equal(await healMount(x.id, how), "later");
      const y = await row(x.id);
      assert.equal(needsReprocessing(y), true);
      assert.deepEqual([y.energyEstimate, y.panelsKey], [x.energyEstimate, x.panelsKey]);
      assert.equal(await healMount(x.id, script), null, "not tried again");
    }
    assert.equal(needsReprocessing(now), false);
    // a missing file: tried twice, then processed again when opened
    const gone = await mk(11, {});
    await storage().delete(gone.panelsKey!);
    for (let i = 0; i < 2; i++) await assert.rejects(healMount(gone.id, script));
    assert.equal(await healMount(gone.id, script), "later");
    assert.equal(needsReprocessing(await row(gone.id)), true);

    // processed again (in the browser): the saved design's mounting follows there too
    const again = await mk(8, { engineering: d as never });
    const { finalizeVersion } = await import("@/lib/processing/server"), hours = Array.from({ length: 15 }, (_, i) => 9 + i / 2);
    const summary = { year: 2026, day: 21, hours, months: hours.slice(0, 12).map((_, i) => ({ month: i + 1, shadedPct: 0 })), matrix: hours.slice(0, 12).map(() => hours.map(() => 0)), annualPct: 0, panelCount: 20, panelAreaM2: 50, samplesPerPanel: 64, method: "test" };
    await finalizeVersion(again.id, { glb, snapshots: [], summary, energy: good.energy, layout: flushLayout, panelCount: 20, totalWp: null, panelsFile: good.file, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, log: [] });
    const redone = (await row(again.id)).engineering as unknown as EngineeringDesign;
    assert.deepEqual([redone.mounting, redone.rear!.heightM, redone.groups.map((g) => g.mount)], ["flush", null, ["flush", "flush"]]);
  } finally {
    await db.projectEvent.deleteMany({ where: { projectId: p.id } });
    await db.designVersion.deleteMany({ where: { projectId: p.id } });
    await db.project.delete({ where: { id: p.id } });
    await db.user.delete({ where: { id: u.id } });
    await db.$disconnect();
  }
});
