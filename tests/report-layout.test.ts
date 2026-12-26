// Customer PDF layout: the cover page (hero picture, summary table, QR code and the live link) stays on page 1 for
// on-grid and hybrid designs, a long summary continues under a header instead of spilling one line per page, and no
// page of the report is (nearly) blank.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import sharp from "sharp";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { estimateEnergy } from "@/lib/energy/model";
import { finalEstimate } from "@/lib/engineering/yield";
import { projectFinance } from "@/lib/finance/view";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const N = 10;
const south = Array.from({ length: N }, () => facing(180, 15));
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south.map(() => 0.03) });
const months12 = [...Array(12)].map((_, i) => ({ shadedPct: 1 + (i % 4) }));
const summary = {
  annualPct: 2, months: months12, hours: [9, 10, 11, 12, 13, 14, 15, 16], matrix: months12.map(() => [3, 2, 1, 1, 1, 1, 2, 4]),
  method: "Shadows from the 3D model at the real sun position, every 30 minutes from 9 AM to 4 PM on the 21st of each month.", panelAreaM2: 26,
};
// invented customer; a long address so the summary table wraps
const LONG_ADDRESS = "Flat 4B, Second Floor, Imaginary Heights Apartment, 123/45 Example Sarani Road, near the Old Water Tank and the Community Hall, " +
  "Test Para, Sample Nagar, Post Office Demo Bazar, Police Station Nowhere, District Example 24 Parganas, West Bengal 700000, India";

/** The text of each page, in page order: the page's content stream(s), each TJ string decoded. */
function pageTexts(pdf: Buffer): string[][] {
  const raw = pdf.toString("latin1");
  const objs = new Map<number, { start: number; end: number }>();
  const re = /(\d+) 0 obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const end = raw.indexOf("endobj", m.index);
    objs.set(Number(m[1]), { start: m.index, end });
  }
  const body = (n: number) => { const o = objs.get(n)!; return raw.slice(o.start, o.end); };
  const pagesObj = [...objs.keys()].map(body).find((b) => /\/Type \/Pages\b/.test(b))!;
  const kids = [...pagesObj.match(/\/Kids \[([^\]]*)\]/)![1].matchAll(/(\d+) 0 R/g)].map((k) => Number(k[1]));
  return kids.map((k) => {
    const c = body(k).match(/\/Contents (\d+) 0 R/);
    if (!c) return [];
    const o = objs.get(Number(c[1]))!;
    const s = raw.indexOf("stream", o.start);
    const start = s + (raw[s + 6] === "\r" ? 8 : 7), end = raw.lastIndexOf("endstream", o.end);
    let txt: string;
    try { txt = inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { txt = raw.slice(start, end); }
    const lines: string[] = [];
    for (const t of txt.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g)) {
      lines.push([...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    }
    return lines;
  });
}

/** A simple picture with a frame and a dot in the middle (so a crop or a stretch is visible when looking at the PDF). */
const picture = (hue: string) => sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${hue}"/>` +
  `<rect x="6" y="6" width="308" height="188" fill="none" stroke="#fff" stroke-width="4"/><circle cx="160" cy="100" r="40" fill="#fff"/></svg>`,
)).jpeg({ quality: 70 }).toBuffer();

async function build(kind: "ongrid" | "hybrid", o: { address?: string; images?: boolean; checks?: number } = {}) {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  const inv = kind === "ongrid" ? defaultInverters().find((i) => i.model === "MIN 5000TL-X")!
    : defaultHybridInverters().find((i) => i.acKw === 5 && i.topology === "hybrid")!;
  const opts = kind === "ongrid" ? undefined : {
    systemType: "HYBRID" as never,
    battery: defaultBatteries().find((b) => b.model.startsWith("LFP 48 V 100"))!,
    supply: { phase: 1 as const, sanctionedKw: 5, monthlyUnits: 300, backup: null },
  };
  const d = suggestDesign(orientationGroups(south, 0).groups, mod, inv, 1, undefined, opts as never);
  const r = evaluate(d, { ...KOL, energy: E, panelsAvailable: N });
  if (o.checks) { // shaded strings, and as many checks as asked
    const months = Array(12).fill(8), row = (no: number) => ({ no, inverter: 1, mppt: no, panels: 5, shadedPanels: 4, worst: { pos: 2, lossPct: 6 }, panelLossPct: 3, stringLossPct: 8 });
    r.stringShade = { rows: [row(1), row(2)], panelLossPct: 3, stringLossPct: 8, extraPct: 5.2, panelPct: Array(N).fill(3), months, panelLevel: { yearPct: 6, stringPct: 8, months: Array(12).fill(6) } };
    r.checks = Array.from({ length: o.checks }, (_, i) => ({ ...r.checks[i % r.checks.length] }));
  }
  const project = {
    code: "EGS-TEST-0001", customerName: "Test Customer", customerSalutation: "MR", customerMobile: "9800000001", address: o.address ?? LONG_ADDRESS,
    latitude: KOL.lat, longitude: KOL.lng, northOffsetDeg: 0, systemSizeKw: 5.5, shareToken: "x", panelMake: "Waaree", panelModel: "WS-550", panelWattage: 550,
    finance: { tariff: 7.5, tariffEscalationPct: 3, monthlyUnits: 300, exportRate: 2.5, degradationPct: 0.5, years: 25 },
  };
  const eng = { design: d, result: r };
  const f = finalEstimate(project as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: N }, { engineering: eng });
  const fin = projectFinance(project as never, f.estimate, f.kwp, r.battery ?? null);
  const images = o.images === false ? [] : [
    ...await Promise.all(["View from south-east", "View from south-west", "View from north-east", "View from north-west", "Front (south) view", "Side (east) view", "Top view (north up)"]
      .map(async (label, i) => ({ label, kind: "view" as const, jpeg: await picture(["#3b5bdb", "#0e7490", "#15803d", "#b45309", "#7c3aed", "#be123c", "#334155"][i]) }))),
    ...await Promise.all(["Summer (21 Jun), 9 AM", "Summer (21 Jun), 12 noon", "Summer (21 Jun), 3 PM", "Winter (21 Dec), 9 AM", "Winter (21 Dec), 12 noon", "Winter (21 Dec), 3 PM"]
      .map(async (label) => ({ label, kind: "shading" as const, jpeg: await picture("#64748b"), shadedPct: 1.5, shadedPanels: 2 }))),
  ];
  const pdf = await buildReportPdf({
    project: project as never, version: { number: 3, processedAt: new Date() } as never, images, summary: summary as never,
    liveUrl: "https://example.invalid/p/x/live-3d-design-with-a-rather-long-share-token-0123456789", detectedPanelCount: N, energy: E,
    layout: { tiltDeg: 15, azimuthDeg: 180, structureHeightM: 2, structureType: "Elevated" } as never,
    engineering: eng, final: f, finance: fin as never,
  });
  if (process.env.REPORT_LAYOUT_DUMP) (await import("node:fs")).writeFileSync(`${process.env.REPORT_LAYOUT_DUMP}/${kind}${o.address ? "-short" : ""}${o.images === false ? "-noimg" : ""}.pdf`, pdf);
  return { pdf, pages: pageTexts(pdf), r };
}

const HEADER_FOOTER = /^(Evergreen Solar|Rooftop Solar EPC|EGS-TEST-0001 · Version|Page \d+ of \d+)/;
/** Text lines on a page besides the header band and the footer (the page title is the header's last line). */
const bodyLines = (lines: string[]) => lines.filter((l) => l.trim() && !HEADER_FOOTER.test(l)).length - 1;

function checkCover(pages: string[][], what: string, blank = true) {
  const p1 = pages[0].join("\n");
  for (const s of ["Site address", "Annual shading", "See it live in 3D", "Scan with your phone camera", "Live 3D design with sun & shadows"])
    assert.ok(p1.includes(s), `${what}: "${s}" is on page 1`);
  assert.ok(!pages[1].join("\n").includes("Project summary"), `${what}: the summary does not continue on page 2`);
  if (blank) pages.forEach((lines, i) => assert.ok(bodyLines(lines) >= 4, `${what}: page ${i + 1} is nearly blank: ${JSON.stringify(lines)}`));
}

test("hybrid report: the whole summary, the QR code and the live link on page 1; no near-blank pages", async () => {
  const hy = await build("hybrid");
  assert.ok(hy.r.battery?.sim, "the design has a battery");
  const p1 = hy.pages[0].join("\n");
  for (const s of ["Inverter", "Battery", "Backup in a power cut", "Solar share of your use"]) assert.ok(p1.includes(s), `"${s}" on page 1`);
  assert.ok(p1.includes("with the battery") && p1.includes("without)"), "the solar share value is on page 1");
  checkCover(hy.pages, "hybrid");
  // without pictures too (the picture pages are then empty: not checked)
  checkCover((await build("hybrid", { images: false })).pages, "hybrid, no pictures", false);
});

test("on-grid report: everything on page 1 as before; no near-blank pages", async () => {
  const on = await build("ongrid", { address: "12 Example Lane, Kolkata 700000" });
  checkCover(on.pages, "on-grid");
  assert.ok(!on.pages[0].join("\n").includes("Battery"));
  checkCover((await build("ongrid")).pages, "on-grid, long address");
});

test("a summary too long for page 1 continues under a header; the QR code stays on page 1", async () => {
  const huge = Array.from({ length: 4 }, () => LONG_ADDRESS).join(" ");
  const hy = await build("hybrid", { address: huge });
  const p1 = hy.pages[0].join("\n"), p2 = hy.pages[1].join("\n");
  assert.ok(p1.includes("See it live in 3D"), "QR caption on page 1");
  assert.ok(!p2.includes("See it live in 3D"), "QR drawn once");
  assert.ok(p2.includes("Project summary (continued)"), "page 2 carries the continued header");
  assert.ok(p2.includes("Solar share of your use") && p2.includes("Live 3D design with sun & shadows"), "the rest of the table and the link follow");
  assert.ok(!hy.pages[2].join("\n").includes("Project summary"), "one continuation page");
  hy.pages.forEach((lines, i) => assert.ok(bodyLines(lines) >= 4, `page ${i + 1} is nearly blank: ${JSON.stringify(lines)}`));
});

test("the design checks never leave a page with only the last few of them", async () => {
  let moved = 0;
  for (let checks = 3; checks <= 24; checks++) {
    const { pages } = await build("ongrid", { images: false, checks });
    const last = pages.findIndex((x) => x.join("\n").includes("Loss diagram over the whole year")) - 1;
    assert.ok(bodyLines(pages[last]) >= 8, `${checks} checks: ${JSON.stringify(pages[last])}`);
    if (pages[last].findIndex((l) => l === "Design checks") >= 0 && !pages[last].some((l) => l.startsWith("Panel temperature & heat"))) moved++;
  }
  assert.ok(moved > 0, "the case of a few checks running over came up");
});
