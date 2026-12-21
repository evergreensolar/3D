// One system size (lib/engineering/size.ts): with a saved electrical design, the design's module Wp × the panels, on
// every surface; the stored size follows it (lib/processing/server.ts syncSystemSize, freshReport) except for a
// customer-approved (locked) version. All data invented.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { evaluateSaved } from "@/lib/engineering/yield";
import { designSize, panelsInStrings, stringsNote, systemSize } from "@/lib/engineering/size";
import type { EngineeringDesign } from "@/lib/engineering/types";
import { panelLabel, projectDetails, sizeText } from "@/lib/details";
import { wpFromName } from "@/lib/scene/panels";
import { freshReport, reportRevKey, storedReportStamp, syncSystemSize } from "@/lib/processing/server";
import { REPORT_REV } from "@/lib/processing/version";
import { inflateSync } from "node:zlib";
import { estimateEnergy } from "@/lib/energy/model";
import { evaluate } from "@/lib/engineering/calc";
import { finalEstimate } from "@/lib/engineering/yield";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const mod615 = defaultModules().find((m) => m.make === "Waaree" && m.wp === 615)!;
const mod620 = defaultModules().find((m) => m.make === "Waaree" && m.wp === 620)!;
const inv36 = defaultInverters().find((i) => i.model === "Mini 3.6K-4G")!;
const designFor = (panels: number, m = mod615): EngineeringDesign => {
  const { groups } = orientationGroups(Array.from({ length: panels }, () => facing(180, 15)), 0);
  return suggestDesign(groups, m, inv36);
};
/** The same design with one panel taken out of its strings. */
const oneOut = (d: EngineeringDesign): EngineeringDesign => {
  const c = structuredClone(d);
  const seg = c.mppts.flatMap((m) => m.strings).flatMap((s) => s.segments).find((s) => s.count > 0)!;
  seg.count -= 1;
  return c;
};

const TAG = `ss${Date.now().toString(36)}`;
const ids = { users: [] as string[], projects: [] as string[], keys: [] as string[] };
async function mkProject(n: number, o: { systemSizeKw: number | null; panelWattage?: number | null }) {
  if (!ids.users.length) {
    const u = await db.user.create({ data: { name: "Size Tester", email: `size.${TAG}@test.local`, role: "ADMIN", passwordHash: "x" }, select: { id: true } });
    ids.users.push(u.id);
  }
  const p = await db.project.create({ data: {
    code: `S-${TAG}-${n}`, customerName: "Test Customer", customerMobile: "+919800000042", address: "7 Sample Lane, Testpur", latitude: 22.57, longitude: 88.36,
    northOffsetDeg: 0, shareToken: `ss-${TAG}-${n}`, createdById: ids.users[0], systemSizeKw: o.systemSizeKw, panelCount: 6, panelWattage: o.panelWattage ?? 620,
    panelMake: "Waaree", panelModel: "TOPCon 620 Wp (DCR)",
  } });
  ids.projects.push(p.id);
  return p.id;
}
async function mkVersion(projectId: string, number: number, o: { engineering?: EngineeringDesign | null; panels?: number; locked?: boolean; status?: "READY" | "QUEUED"; stamp?: string } = {}) {
  const reportKey = `tests/${TAG}/${projectId}/v${number}/report.pdf`;
  await storage().put(reportKey, Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
  ids.keys.push(reportKey, reportRevKey(reportKey));
  if (o.stamp != null) await storage().put(reportRevKey(reportKey), Buffer.from(o.stamp), { contentType: "text/plain" });
  const v = await db.designVersion.create({ data: {
    projectId, number, status: o.status ?? "READY", originalKey: `tests/${TAG}/${projectId}/v${number}/original.glb`, originalFormat: "GLB", originalFilename: "test.glb", originalBytes: 10,
    reportKey, lockedAt: o.locked ? new Date() : null, uploadedById: ids.users[0], detectedPanelCount: o.panels ?? 6,
    engineering: (o.engineering ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
  } });
  return { id: v.id, reportKey };
}
const project = (id: string) => db.project.findUniqueOrThrow({ where: { id } });

after(async () => {
  for (const k of ids.keys) await storage().delete(k).catch(() => {});
  await db.projectEvent.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.designVersion.deleteMany({ where: { projectId: { in: ids.projects } } });
  await db.project.deleteMany({ where: { id: { in: ids.projects } } });
  await db.user.deleteMany({ where: { id: { in: ids.users } } });
});

test("the bug: panels named 620 Wp, electrical design with 615 Wp modules gave 3.72 kWp and 3.69 kWp in strings", () => {
  // Design Studio / library structures name each panel with its block's Wp; processing summed those names
  const names = Array.from({ length: 6 }, (_, i) => `Solar Panel 620Wp#${i + 1}`);
  const totalWp = names.reduce((s, n) => s + (wpFromName(n) ?? 0), 0);
  const stored = Math.round(totalWp) / 1000;
  assert.equal(stored, 3.72);
  // the electrical design picked the 615 Wp module: its strings hold 6 × 615 Wp
  const d = designFor(6);
  const v = { engineering: d as unknown, detectedPanelCount: 6, energyEstimate: null, shadingSummary: null, lockedAt: null };
  const ev = evaluateSaved({ latitude: 22.57, longitude: 88.36, northOffsetDeg: 0 }, v as never)!;
  assert.equal(Math.round(ev.result.dcKwp * 100) / 100, 3.69);
  assert.equal(panelsInStrings(d), 6);
  // now one size: the design's module × the panels, no second figure
  const s = systemSize({ systemSizeKw: stored, panelCount: 6 }, v);
  assert.equal(s.kwp, 3.69);
  assert.equal(s.source, "design");
  assert.equal(stringsNote(s), null);
  assert.equal(sizeText({ systemSizeKw: stored, panelCount: 6 }, v), "3.69 kWp");
  assert.equal(panelLabel({ panelCount: 6, panelWattage: 620, panelMake: "Waaree", panelModel: "TOPCon 620 Wp (DCR)" }, v), `6 × 615 Wp · Waaree ${mod615.model}`);
  // processing again (finalizeVersion) sizes from the design with the panels found then
  assert.equal(designSize({ systemSizeKw: stored }, { engineering: d, detectedPanelCount: 6 })!.kwp, 3.69);
});

test("a stored size from before is corrected (and its PDF rebuilt); a module change moves it again", async () => {
  const pid = await mkProject(1, { systemSizeKw: 3.72 });
  // a PDF of the current layout, but made with the old size
  const v = await mkVersion(pid, 1, { engineering: designFor(6), stamp: `${REPORT_REV}\nkw=3.72` });
  assert.deepEqual(await storedReportStamp(v.reportKey), { rev: REPORT_REV, kw: 3.72 });
  let rebuilt = 0;
  assert.equal(await freshReport(v.id, async () => { rebuilt++; }), "rebuilt");
  assert.equal(rebuilt, 1);
  let p = await project(pid);
  assert.equal(p.systemSizeKw, 3.69);
  assert.equal(p.panelWattage, 615);
  assert.equal(p.panelModel, mod615.model);
  const vrow = await db.designVersion.findUniqueOrThrow({ where: { id: v.id } });
  const row = (label: string) => projectDetails(p, vrow).find((r) => r.label === label)?.value;
  assert.equal(row("System size"), "3.69 kWp");
  assert.equal(row("Panels"), `6 × 615 Wp · Waaree ${mod615.model}`);
  // nothing more to do: same size, same panel
  assert.deepEqual(await syncSystemSize(pid), { changed: false, systemSizeKw: 3.69, versionId: v.id });

  // the electrical design is saved again with the 620 Wp module: the size follows without re-processing
  await db.designVersion.update({ where: { id: v.id }, data: { engineering: designFor(6, mod620) as unknown as Prisma.InputJsonValue } });
  const r = await syncSystemSize(pid);
  assert.equal(r.changed, true);
  p = await project(pid);
  assert.equal(p.systemSizeKw, 3.72);
  assert.equal(p.panelWattage, 620);
  // the stored PDF (made with 3.69) no longer matches: rebuilt on the next open even within the retry window
  await storage().put(reportRevKey(v.reportKey), Buffer.from(`${REPORT_REV}\nkw=3.69`), { contentType: "text/plain" });
  assert.equal(await freshReport(v.id, async () => { rebuilt++; }), "rebuilt");
  assert.equal(rebuilt, 2);
  // a PDF made with the project's size is left as it is
  await storage().put(reportRevKey(v.reportKey), Buffer.from(`${REPORT_REV}\nkw=3.72`), { contentType: "text/plain" });
  assert.equal(await freshReport(v.id, async () => { rebuilt++; }), "fresh");
  assert.equal(rebuilt, 2);
});

test("panels left out of the strings: one size for all the panels, the strings as a separate note", async () => {
  const d = oneOut(designFor(7));
  assert.equal(panelsInStrings(d), 6);
  const v = { engineering: d as unknown, detectedPanelCount: 7, lockedAt: null };
  const s = systemSize({ systemSizeKw: 4.34, panelCount: 7 }, v);
  assert.equal(s.kwp, 4.305);
  assert.deepEqual(s.inStrings, { panels: 6, kwp: 3.69 });
  assert.equal(stringsNote(s), "6 of 7 panels in strings · 3.69 kWp");
  assert.equal(sizeText({ systemSizeKw: 4.34, panelCount: 7 }, v), "4.305 kWp (6 of 7 panels in strings · 3.69 kWp)");

  const pid = await mkProject(2, { systemSizeKw: 4.34 });
  await mkVersion(pid, 1, { engineering: d, panels: 7 });
  assert.equal((await syncSystemSize(pid)).changed, true);
  assert.equal((await project(pid)).systemSizeKw, 4.305);
});

test("a customer-approved (locked) version keeps the size and PDF it was approved with", async () => {
  const pid = await mkProject(3, { systemSizeKw: 3.72 });
  const v = await mkVersion(pid, 1, { engineering: designFor(6), locked: true, stamp: "2" });
  let rebuilt = 0;
  assert.equal(await freshReport(v.id, async () => { rebuilt++; }), "locked");
  assert.deepEqual(await syncSystemSize(pid, { rebuild: "wait" }), { changed: false, systemSizeKw: 3.72, versionId: null });
  assert.equal(rebuilt, 0);
  const p = await project(pid);
  assert.equal(p.systemSizeKw, 3.72);
  assert.equal(p.panelWattage, 620);
  const stamp = await storage().get(reportRevKey(v.reportKey));
  assert.equal(stamp.toString("utf8"), "2");
  // shown as approved; the strings that differ from it are a note, as before
  const s = systemSize(p, { engineering: designFor(6), detectedPanelCount: 6, lockedAt: new Date() });
  assert.equal(s.kwp, 3.72);
  assert.equal(s.approved, true);
  assert.equal(stringsNote(s), "3.69 kWp in strings");
});

test("left alone: no electrical design, or a newer version being processed", async () => {
  const none = await mkProject(4, { systemSizeKw: 3.72 });
  await mkVersion(none, 1, { engineering: null });
  assert.equal((await syncSystemSize(none)).changed, false);
  assert.equal((await project(none)).systemSizeKw, 3.72);
  assert.equal(systemSize({ systemSizeKw: 3.72, panelCount: 6 }, { engineering: null, detectedPanelCount: 6 }).kwp, 3.72);

  const busy = await mkProject(5, { systemSizeKw: 3.72 });
  await mkVersion(busy, 1, { engineering: designFor(6) });
  await mkVersion(busy, 2, { status: "QUEUED" });
  assert.equal((await syncSystemSize(busy)).changed, false);
  assert.equal((await project(busy)).systemSizeKw, 3.72);
});

test("the PDF's stamp: older files have only the revision", async () => {
  const pid = await mkProject(6, { systemSizeKw: 3.69 });
  const a = await mkVersion(pid, 1, { stamp: "2" });
  assert.deepEqual(await storedReportStamp(a.reportKey), { rev: 2, kw: undefined });
  const b = await mkVersion(pid, 2, { stamp: `${REPORT_REV}\nkw=` });
  assert.deepEqual(await storedReportStamp(b.reportKey), { rev: REPORT_REV, kw: null });
});

/** Text of page 1 of a PDF (its content stream, each TJ string decoded). */
function page1Text(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  const out: string[] = [];
  let i = 0;
  // first content stream that holds text
  for (;;) {
    const s = raw.indexOf("stream", i);
    if (s < 0) break;
    const start = s + (raw[s + 6] === "\r" ? 8 : 7), end = raw.indexOf("endstream", start);
    let txt = "";
    try { txt = inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { /* not deflated */ }
    for (const t of txt.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g)) out.push([...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    if (out.length) break;
    i = end + 9;
  }
  return out.join(" ").replace(/\s+/g, " ");
}

test("the PDF's cover and summary show the one size", async () => {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
  const run = async (n: number, d: EngineeringDesign) => {
    const south = Array.from({ length: n }, () => facing(180, 15));
    const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south.map(() => 0.02) });
    const r = evaluate(d, { ...KOL, energy: E, panelsAvailable: n });
    // stored from the 620 Wp panel names, as before the fix
    const project = {
      code: "EGS-TEST-0042", customerName: "Test Customer", customerSalutation: "MR", customerMobile: "9800000042", address: "7 Sample Lane, Testpur",
      latitude: KOL.lat, longitude: KOL.lng, northOffsetDeg: 0, systemSizeKw: (n * 620) / 1000, panelCount: n, shareToken: "x", panelMake: "Waaree", panelModel: "TOPCon 620 Wp (DCR)", panelWattage: 620, finance: null,
    };
    const version = { number: 1, processedAt: new Date(), engineering: d, detectedPanelCount: n, lockedAt: null };
    const eng = { design: d, result: r };
    const f = finalEstimate(project as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: n }, { engineering: eng });
    const pdf = await buildReportPdf({
      project: project as never, version: version as never, images: [], summary: { annualPct: 2, months: [], hours: [], matrix: [], method: "test", panelAreaM2: 12 } as never,
      liveUrl: "https://example.invalid/p/x", detectedPanelCount: n, energy: E, layout: { tiltDeg: 15, azimuthDeg: 180, structureHeightM: 2, structureType: "Elevated" } as never,
      engineering: eng, final: f,
    });
    return page1Text(pdf);
  };
  const all = await run(6, designFor(6));
  assert.match(all, /3\.69 kW Rooftop Solar System/);
  assert.match(all, /3\.69 kWp \(6 panels in the design\)/);
  assert.match(all, /6 × 615 Wp · Waaree/);
  assert.ok(!all.includes("3.72"), "the old size is nowhere on page 1");
  assert.ok(!/connected in strings/.test(all), "no second size when every panel is in strings");

  const part = await run(7, oneOut(designFor(7)));
  assert.match(part, /4\.305 kW Rooftop Solar System/);
  assert.match(part, /4\.305 kWp \(7 panels in the design; 6 of 7 panels in strings · 3\.69 kWp\)/);
});

test("no panels found in the model: no size from the design; a design wired for more panels than the model is a note", () => {
  const d = designFor(6);
  assert.equal(designSize({ systemSizeKw: null, panelCount: 0 }, { engineering: d, detectedPanelCount: 0 }), null);
  assert.equal(systemSize({ systemSizeKw: null, panelCount: 0 }, { engineering: d, detectedPanelCount: 0 }).kwp, null);
  // the model now has 5 panels, the saved design still wires 6
  const s = systemSize({ systemSizeKw: 3.1, panelCount: 5 }, { engineering: d, detectedPanelCount: 5 });
  assert.equal(s.kwp, 3.075);
  assert.equal(stringsNote(s), "6 panels in strings, 5 in the model · 3.69 kWp");
});
