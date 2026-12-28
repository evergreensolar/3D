// Generates the customer-facing design report PDF (runs in the worker).
import PDFDocument from "pdfkit";
import * as pdfkitModule from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";

// Register the fonts explicitly: some hosts (e.g. Hostinger) bundle server code into one file,
// and pdfkit then cannot find its built-in font files on disk.
const registerStdFonts = (pdfkitModule as unknown as { registerStdFonts?: (...f: unknown[]) => void }).registerStdFonts;
if (typeof registerStdFonts !== "function") throw new Error("pdfkit.registerStdFonts is missing — check the pdfkit version");
registerStdFonts(Helvetica, HelveticaBold);
import { printLogo, LOGO_ASPECT } from "@/lib/brand/logo";
import QRCode from "qrcode";
import type { Project, DesignVersion } from "@prisma/client";
import type { ShadingSummary } from "@/lib/scene/shading";
import { addressCustomer } from "@/lib/notify/address";
import { formatIST, MONTHS } from "@/lib/time";
import type { EnergyEstimate } from "@/lib/energy/model";
import type { Layout } from "@/lib/scene/layout";
import { structureLines, panelLabel } from "@/lib/details";
import { stringsNote, systemSize } from "@/lib/engineering/size";
import { compassPoint } from "@/lib/scene/sun";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import { engineeringPages, pdfText, socChart } from "./engineering";
import { planFromPanels } from "@/lib/engineering/stringplan";
import { discomFor } from "@/lib/engineering/connection";
import { adjustedYield } from "@/lib/engineering/calc";
import { finalEstimate, type FinalEstimate } from "@/lib/engineering/yield";
import { chainFactor, p90Factor, yearPr, type LossKey, type LossStep } from "@/lib/energy/losschain";
import { estimateAssumptions } from "@/lib/engineering/sim";
import { ROUGH_NOTE, SHADE_LIMITS, shadeSentence, shadeView } from "@/lib/energy/shade-view";
import { DEFAULT_BACKUP_VALUE_PER_KWH, LOST_TO, lostUnits, type FinanceInputs, type FinanceResult } from "@/lib/finance/model";

export interface ReportImage {
  label: string;
  kind: "view" | "shading";
  jpeg: Buffer;
  shadedPct?: number;
  shadedPanels?: number;
}

const GREEN = "#0f1e45"; // brand navy (name kept for the existing call sites)
const AMBER = "#f59e0b";
const INK = "#111827";
const MUTED = "#6b7280";
const RULE = "#e5e7eb";
const BAR = "#3b5bdb";
const CLEAN = "#2563eb";
const DIRTY = "#b45309";
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

/** What the report shows for generation: one estimate (per kWp), the kWp it is for, P50 and P90 units a year. */
export interface ReportFinal {
  estimate: EnergyEstimate;
  kwp: number | null;
  annualKwh: number | null;
  p90Kwh: number | null;
  source: "design" | "base";
}

/**
 * The report's one generation figure: the final estimate (lib/engineering/yield.ts) — with a saved electrical design,
 * the design's P50 for the kWp in its strings; without one, the estimate for the system size. Every page (summary,
 * generation, savings, electrical pages) uses it. An estimate that cannot be put through it (an incomplete one, as in
 * old tests) falls back to the design factor on the estimate as it stands.
 */
export function reportFinal(o: {
  project: Pick<Project, "latitude" | "longitude" | "northOffsetDeg" | "systemSizeKw"> & { finance?: unknown };
  energy: EnergyEstimate;
  engineering?: { design: EngineeringDesign; result: EngineeringResult } | null;
  final?: FinalEstimate | null;
}): ReportFinal {
  const pack = (f: FinalEstimate): ReportFinal | null => (f.estimate ? { estimate: f.estimate, kwp: f.kwp, annualKwh: f.annualKwh, p90Kwh: f.p90Kwh, source: f.source } : null);
  if (o.final) { const r = pack(o.final); if (r) return r; }
  try {
    const f = finalEstimate(o.project, { engineering: null, energyEstimate: o.energy as never, shadingSummary: null, detectedPanelCount: null }, { engineering: o.engineering ?? null });
    const r = pack(f);
    if (r) return r;
  } catch { /* an incomplete estimate: below */ }
  const E = o.energy;
  const k90 = p90Factor(estimateAssumptions(E).uncertainty);
  let kwp = o.project.systemSizeKw ?? null, scale = 1, source: ReportFinal["source"] = "base";
  if (o.engineering) {
    try {
      const y = adjustedYield(E, o.engineering.result, o.engineering.design.inverter);
      if (y && y.base > 0 && o.engineering.result.dcKwp > 0) { kwp = o.engineering.result.dcKwp; scale = y.adjusted / y.base; source = "design"; }
    } catch { /* no yield */ }
  }
  const estimate: EnergyEstimate = scale === 1 ? E : {
    ...E,
    months: E.months.map((m) => ({ ...m, clean: m.clean * scale, dirty: m.dirty * scale, noShade: m.noShade * scale })),
    annual: { clean: E.annual.clean * scale, dirty: E.annual.dirty * scale, noShade: E.annual.noShade * scale },
  };
  const annual = kwp ? Math.round(estimate.annual.clean * kwp) : null;
  return { estimate, kwp, annualKwh: annual, p90Kwh: annual !== null ? Math.round((estimate.annual.p90 ?? estimate.annual.clean * k90) * kwp!) : null, source };
}

/** The customer's loss summary, seven lines (eight with bifacial panels that get light from below): sunlight on the panels → … → the meter, each group's share of what reached it. */
const SUMMARY_GROUPS: { label: string; keys: LossKey[] }[] = [
  { label: "Shade from the roof and its surroundings", keys: ["farShade", "nearShade", "shadeElec"] },
  { label: "Glass reflection and dust", keys: ["iam", "soiling"] },
  { label: "Light on the rear side of the panels (bifacial)", keys: ["bifacial"] },
  { label: "Heat (panels make less when hot)", keys: ["temperature"] },
  { label: "Panels and DC wiring (weak sun, settling, mismatch, cables)", keys: ["irrLevel", "spectral", "quality", "lid", "mismatch", "mismatchStrings", "dcOhmic"] },
  { label: "Inverter and AC wiring", keys: ["invEff", "invClip", "invVoltage", "invThreshold", "invNight", "acOhmic"] },
  { label: "Grid availability (outages, trips, upkeep)", keys: ["unavailability"] },
];
/** `p50`: the year's own unrounded figure, so the last line is the same number as everywhere else in the report. */
export function lossSummary(chain: LossStep[], p50?: number): { start: number; rows: { label: string; pct: number; after: number }[]; end: number } | null {
  const at = (key: LossKey) => chain.find((s) => s.key === key);
  const gi = at("globInc"), eg = at("eGrid");
  if (!gi || !eg || !(gi.value > 0)) return null;
  const end = p50 ?? eg.value;
  let v = gi.value;
  const groups = SUMMARY_GROUPS.filter((g) => g.keys[0] !== "bifacial" || Math.abs(at("bifacial")?.pct ?? 0) >= 0.05);
  const rows = groups.map((g, i) => {
    const k = chain.filter((s) => g.keys.includes(s.key)).reduce((t, s) => t * chainFactor(s), 1);
    // the array's and the meter's energy are the chain's own values, not the product of rounded percentages
    v = i === groups.length - 1 ? end : g.keys.includes("dcOhmic") ? at("eArray")?.value ?? v * k : v * k;
    return { label: g.label, pct: (1 - k) * 100, after: v };
  });
  return { start: gi.value, rows, end };
}

export async function buildReportPdf(o: {
  project: Project;
  version: DesignVersion;
  images: ReportImage[];
  summary: ShadingSummary;
  liveUrl: string;
  detectedPanelCount: number;
  energy: EnergyEstimate;
  layout: Layout;
  engineering?: { design: EngineeringDesign; result: EngineeringResult } | null;
  /** panels.json entries, for the string layout drawing. */
  panels?: { center: number[]; normal: number[]; tris: number[] }[] | null;
  /** Bill savings from the saved tariff and consumption (worked out from `final`'s figures). */
  finance?: { inputs: FinanceInputs; result: FinanceResult } | null;
  /** The one generation figure (lib/engineering/yield.ts finalEstimate); worked out here when not given. */
  final?: FinalEstimate | null;
}): Promise<Buffer> {
  const { project: p, version: v, summary } = o;
  // the one system size (lib/engineering/size.ts): the electrical design's module Wp × the panels
  const S = systemSize(p, v);
  const sNote = stringsNote(S);
  const F = reportFinal({ project: p, energy: o.energy, engineering: o.engineering, final: o.final });
  // the design's battery (hybrid / off-grid only; absent for an on-grid design)
  const BAT = o.engineering?.result.battery && o.engineering.design.battery ? o.engineering.result.battery : null;
  const FE = F.estimate;
  const migratedNote = FE.migratedFrom ? "Figures converted from the older model; re-process the design for final figures." : null;
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: `Solar design report ${p.code} v${v.number}`, Author: "Evergreen Solar" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));

  const pageW = doc.page.width - 80; // content width
  // the lowest y body text may reach: the footer sits below it (pdfkit would start a page of its own past its margin)
  const pageBottom = () => doc.page.height - 45;
  /** A tile's big figure on one line: the font shrinks (down to 10 pt) rather than wrap onto the text under it. */
  const tileValue = (val: string, x: number, y: number, w: number, size: number) => {
    doc.font("Helvetica-Bold").fontSize(size);
    let fs = size;
    while (fs > 10 && doc.widthOfString(val) > w) doc.fontSize(--fs);
    doc.text(val, x, y + (size - fs) * 0.7, { width: w, lineBreak: false });
  };
  const qr = await QRCode.toBuffer(o.liveUrl, { margin: 1, width: 360, color: { dark: "#052e16" } });
  const views = o.images.filter((i) => i.kind === "view");
  const shades = o.images.filter((i) => i.kind === "shading");

  // The logo is embedded once and drawn on every page (a Buffer given to doc.image is embedded again each time:
  // that made the report several MB and slow to build).
  const logoBuf = printLogo();
  const logo = logoBuf ? (doc as unknown as { openImage(src: Buffer): PDFKit.Mixins.ImageSrc }).openImage(logoBuf) : null;
  const header = (title: string) => {
    const w = doc.page.width - 80;
    // White band with the company logo; the title on the right; green + amber rules under it.
    if (logo) doc.image(logo, 40, 8, { height: 54 });
    else doc.fill(GREEN).font("Helvetica-Bold").fontSize(16).text("Evergreen Solar", 40, 18);
    doc.fill(MUTED).font("Helvetica").fontSize(8.5).text("Rooftop Solar EPC  ·  West Bengal", 40 + 54 * LOGO_ASPECT + 10, 42, { lineBreak: false });
    doc.fill(GREEN).font("Helvetica-Bold").fontSize(11).text(pdfText(title), 40, 28, { width: w, align: "right" });
    doc.rect(0, 66, doc.page.width, 2.5).fill(GREEN);
    doc.rect(0, 68.5, doc.page.width, 2).fill(AMBER);
    doc.fill(INK);
    doc.y = 84;
  };

  // ---------------- Page 1: project summary
  header(`Design report · ${p.code} · Version ${v.number}`);
  doc.font("Helvetica-Bold").fontSize(20).text(`${S.kwp ? `${S.kwp} kW ` : ""}Rooftop Solar System`, 40, doc.y);
  doc.moveDown(0.2).font("Helvetica").fontSize(11).fill(MUTED)
    .text(`Prepared for ${addressCustomer(p)}  ·  ${formatIST(v.processedAt ?? new Date(), { dateStyle: "long" })}`);
  doc.fill(INK).moveDown(0.8);

  const SV = shadeView(FE); // power lost to shade, as on every page
  const rows: [string, string][] = [
    ["Customer", `${addressCustomer(p)}`],
    ["Mobile", p.customerMobile],
    ["Site address", p.address],
    ["Site coordinates", `${p.latitude.toFixed(5)}° N, ${p.longitude.toFixed(5)}° E`],
    ["System size", `${S.kwp ? `${S.kwp} kWp (` : ""}${o.detectedPanelCount} panels in the design${sNote ? `; ${sNote}` : ""}${S.kwp ? ")" : ""}`],
    ["Panels", pdfText(panelLabel(p, v))],
    ...(o.engineering ? [["Inverter", pdfText(`${o.engineering.design.inverterCount > 1 ? `${o.engineering.design.inverterCount} × ` : ""}${o.engineering.design.inverter.make} ${o.engineering.design.inverter.model} · ${o.engineering.design.inverter.acKw} kW · ${o.engineering.design.inverter.mpptCount} MPPT`)] as [string, string]] : []),
    ["Tilt & direction", o.detectedPanelCount ? `${o.layout.tiltDeg}° facing ${compassPoint(o.layout.azimuthDeg)} (${o.layout.azimuthDeg}°)` : "No panels found in the model"],
    ...(o.detectedPanelCount ? structureLines(o.layout).map((x) => [x.label === "Structure" ? "Mounting structure" : x.label, pdfText(x.value)] as [string, string]) : [["Mounting structure", o.layout.structureType] as [string, string]]),
    ["Expected generation (P50, average year)", !o.detectedPanelCount ? "Not available (no panels found)" : F.annualKwh !== null ? `about ${n0(F.annualKwh)} units (kWh) per year${F.kwp && S.kwp && Math.abs(F.kwp - S.kwp) > 0.005 ? ` (for the ${F.kwp.toFixed(2)} kWp connected in strings)` : ""}` : `about ${n0(FE.annual.clean)} units per kWp per year`],
    ...(o.detectedPanelCount ? [["Poor year, 1 in 10 (P90)", F.p90Kwh !== null ? `at least about ${n0(F.p90Kwh)} units (kWh)` : `at least about ${n0(FE.annual.p90 ?? FE.annual.clean * p90Factor(estimateAssumptions(FE).uncertainty))} units per kWp`] as [string, string]] : []),
    ...(o.detectedPanelCount && migratedNote ? [["Note", migratedNote] as [string, string]] : []),
    ...(o.detectedPanelCount && SV?.electrical ? [["Lost to shade", SV.none ? "practically nothing" : `about ${SV.yearPct}% of the units a year${SV.worst.pct >= 1 ? `, most in ${MONTHS[SV.worst.month - 1]} (${SV.worst.pct}%)` : ""}; already counted above`] as [string, string]] : []),
    [SV?.electrical ? "Panel area in shade (9 AM–4 PM)" : "Annual shading (9 AM–4 PM)", `${summary.annualPct}% of panel area on average`],
    // hybrid / off-grid with a battery (an on-grid summary is unchanged)
    ...(BAT ? [
      ["Battery", pdfText(`${BAT.nomKwh.toFixed(2)} kWh ${o.engineering!.design.battery!.spec.chem === "LFP" ? "lithium (LFP)" : "lead-acid"} (${BAT.usableKwh.toFixed(1)} kWh usable)`)],
      o.engineering!.design.systemType === "OFF_GRID"
        ? ["Battery alone, from full", pdfText(`${BAT.backupHoursFull.toFixed(1)} hours at ${BAT.backup.criticalKw.toFixed(1)} kW (lights, fans, fridge, router)`)]
        : ["Backup in a power cut", pdfText(`${BAT.backupHoursGuaranteed.toFixed(1)}–${BAT.backupHoursFull.toFixed(1)} hours at ${BAT.backup.criticalKw.toFixed(1)} kW (lights, fans, fridge, router)`)],
      ...(BAT.sim ? [["Solar share of your use", `${Math.round(BAT.sim.annual.solarFractionPct)}% with the battery (${Math.round(BAT.sim.noBattery.solarFractionPct)}% without)`] as [string, string]] : []),
    ] as [string, string][] : []),
  ];

  // The summary table is measured first and the hero picture sized so that picture, table, QR code and live link
  // all fit on page 1 (a hybrid summary has more rows). If even the smallest picture leaves too little room (a very
  // long address), the table continues on a "Project summary (continued)" page: nothing is left to pdfkit's own page
  // breaks, which put each stray line on a page of its own.
  const keyW = 140, valW = pageW - 300; // label | value | QR column (130) on the right
  const rowHs = rows.map(([k, val]) => Math.max(16,
    doc.font("Helvetica").fontSize(10).heightOfString(val, { width: valW }) + 6,
    doc.fontSize(9).heightOfString(k, { width: keyW }) + 6));
  const tableH = rowHs.reduce((a, b) => a + b, 0);
  const QR_BLOCK = 160;
  const linkLead = "Live 3D design with sun & shadows: ";
  const linkH = doc.font("Helvetica").fontSize(9).heightOfString(linkLead + o.liveUrl, { width: pageW });
  const bottom = pageBottom();

  const hero = views[0];
  if (hero) {
    const y0 = doc.y;
    const labelH = doc.font("Helvetica").fontSize(8).heightOfString(hero.label, { width: pageW });
    const maxH = pageW * 0.625, minH = pageW * 0.38;
    const room = bottom - y0 - (4 + labelH + 6) - Math.max(tableH, QR_BLOCK) - 10 - linkH;
    const heroH = Math.max(minH, Math.min(maxH, room));
    // keep the picture's shape: fill the box (cropping at most a fifth of its height), centred when it is narrower
    const img = (doc as unknown as { openImage(src: Buffer): PDFKit.Mixins.ImageSrc & { width: number; height: number } }).openImage(hero.jpeg);
    const aspect = img.width > 0 && img.height > 0 ? img.width / img.height : 1.6;
    const boxW = Math.min(pageW, heroH * aspect * 1.25);
    const x = 40 + (pageW - boxW) / 2;
    doc.save().rect(x, y0, boxW, heroH).clip();
    doc.image(img, x, y0, { cover: [boxW, heroH], align: "center", valign: "center" });
    doc.restore();
    doc.font("Helvetica").fontSize(8).fill(MUTED).text(hero.label, x, y0 + heroH + 4, { width: boxW, align: "right" }).fill(INK);
    doc.y = y0 + heroH + 4 + labelH + 6;
  } else doc.moveDown(0.6);

  const tableTop = doc.y;
  // QR block on the right of the table (page 1 only)
  const qrX = 40 + pageW - 130;
  doc.image(qr, qrX, tableTop, { width: 130 });
  doc.font("Helvetica-Bold").fontSize(9).fill(GREEN).text("See it live in 3D", qrX, tableTop + 134, { width: 130, align: "center" });
  doc.font("Helvetica").fontSize(7.5).fill(MUTED).text("Scan with your phone camera", qrX, tableTop + 146, { width: 130, align: "center" });
  let y = tableTop, firstPage = true, pageTop = -1;
  const continued = () => { doc.addPage(); header("Project summary (continued)"); firstPage = false; return (pageTop = doc.y); };
  rows.forEach(([k, val], i) => {
    if (y + rowHs[i] > bottom && y !== pageTop) y = continued();
    const h = Math.min(rowHs[i], bottom - y); // a value taller than a whole page is cut short (with "...")
    doc.font("Helvetica").fontSize(9).fill(MUTED).text(k, 40, y + 3, { width: keyW, height: h - 3, ellipsis: true });
    doc.font("Helvetica").fontSize(10).fill(INK).text(val, 180, y + 3, { width: valW, height: h - 3, ellipsis: true });
    y += h;
    doc.moveTo(40, y).lineTo(40 + pageW - 160, y).lineWidth(0.5).strokeColor(RULE).stroke();
  });
  let linkY = (firstPage ? Math.max(y, tableTop + QR_BLOCK) : y) + 10;
  if (linkY + linkH > bottom) linkY = continued();
  doc.font("Helvetica").fontSize(9).fill(INK).text(linkLead, 40, linkY, { width: pageW, continued: true })
    .fill(GREEN).text(o.liveUrl, { link: o.liveUrl, underline: true });
  doc.fill(INK);

  // ---------------- Page 2: model views
  doc.addPage();
  header("3D model views");
  const gridImg = (img: ReportImage, x: number, yy: number, w: number) => {
    const h = w * 0.625;
    doc.image(img.jpeg, x, yy, { width: w, height: h });
    doc.rect(x, yy, w, h).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font("Helvetica-Bold").fontSize(9).fill(INK).text(img.label, x, yy + h + 4, { width: w });
    if (img.shadedPct !== undefined) {
      doc.font("Helvetica").fontSize(8.5).fill(MUTED)
        .text(`${img.shadedPct}% of panel area shaded · ${img.shadedPanels} panel${img.shadedPanels === 1 ? "" : "s"} affected`, x, yy + h + 16, { width: w });
    }
    doc.fill(INK);
    return h + 34;
  };
  {
    // remaining views in a 2-column grid (4 sides, front, side, top)
    const rest = views.slice(1);
    const half = (pageW - 12) / 2;
    let yy = doc.y;
    for (let i = 0; i < rest.length; i += 2) {
      if (yy + half * 0.625 + 34 > pageBottom()) { doc.addPage(); header("3D model views (continued)"); yy = doc.y; }
      const h1 = gridImg(rest[i], 40, yy, half);
      const h2 = rest[i + 1] ? gridImg(rest[i + 1], 40 + half + 12, yy, half) : 0;
      yy += Math.max(h1, h2) + 2;
    }
  }

  // ---------------- Page 3: shading snapshots
  doc.addPage();
  header("Shading at key times");
  doc.font("Helvetica").fontSize(9.5).fill(MUTED)
    .text("Panels highlighted in orange are partly shaded and in red mostly shaded at that moment. Shadows are computed from the real sun position at the site.", 40, doc.y, { width: pageW });
  doc.fill(INK).moveDown(0.6);
  {
    const colW2 = (pageW - 12) / 2;
    let yy = doc.y;
    // Summer left column, winter right column; rows = 9 AM, 12, 3 PM
    const summer = shades.filter((s) => s.label.startsWith("Summer"));
    const winter = shades.filter((s) => s.label.startsWith("Winter"));
    for (let i = 0; i < 3; i++) {
      if (yy + colW2 * 0.625 + 34 > pageBottom()) { doc.addPage(); header("Shading at key times (continued)"); yy = doc.y; }
      const hs = summer[i] ? gridImg(summer[i], 40, yy, colW2) : 0;
      const hw = winter[i] ? gridImg(winter[i], 40 + colW2 + 12, yy, colW2) : 0;
      yy += Math.max(hs, hw) + 4;
    }
  }

  // ---------------- Page 4: monthly summary
  doc.addPage();
  header("Yearly shading summary");
  if (o.detectedPanelCount && SV?.electrical) {
    // what shade costs in units comes first; the panel area in shade below is not the loss
    doc.font("Helvetica-Bold").fontSize(13).fill(INK).text("Units lost to shade, by month", 40, doc.y);
    const hrs = SV.hours && SV.hours.shadeWorst > 0 ? ` In ${MONTHS[SV.hours.worstMonth - 1]} shade lies on at least one panel ${SV.hours.shadeWorst} of ${SV.hours.sunWorst} hours of sun a day (${SV.hours.shadeYear} hours a day over the year)${SV.touched ? `; it touches ${SV.touched.n} of ${SV.touched.of} panels` : ""}.` : "";
    doc.moveDown(0.3).font("Helvetica").fontSize(9).fill(MUTED)
      .text(SV.none ? shadeSentence(SV) : `Shade costs about ${SV.yearPct}% of the units a year${SV.worst.pct >= 1 ? `, most in ${MONTHS[SV.worst.month - 1]} (${SV.worst.pct}%)` : ""}. Panels in a string carry one current, so a thin shadow on one panel can hold back the whole string: this is counted${FE.series?.stringing === "typical" ? " for a usual stringing until the electrical design is saved" : ""}, on clear and cloudy days, with the inverter at its best working point.${hrs}${SV.rough ? ` ${ROUGH_NOTE}` : ""}`, { width: pageW });
    doc.moveDown(0.5);
    if (!SV.none) {
      const cw = pageW / 13, y0 = doc.y;
      [...MONTHS, "Year"].forEach((m, i) => {
        const pct = i < 12 ? SV.months[i] : SV.yearPct;
        if (pct >= SHADE_LIMITS.good) doc.rect(40 + i * cw + 1, y0 - 3, cw - 2, 27).fill(pct > SHADE_LIMITS.high ? "#ffe4e6" : "#fef3c7");
        doc.font("Helvetica").fontSize(8).fill(MUTED).text(m, 40 + i * cw, y0, { width: cw, align: "center", lineBreak: false });
        doc.font("Helvetica-Bold").fontSize(8.5).fill(INK).text(`${pct}%`, 40 + i * cw, y0 + 11, { width: cw, align: "center", lineBreak: false });
      });
      doc.y = y0 + 36;
    }
  }
  doc.font("Helvetica-Bold").fontSize(13).fill(INK).text("Share of panel area in shade, by month (9 AM – 4 PM)", 40, doc.y);
  doc.moveDown(0.3).font("Helvetica").fontSize(9).fill(MUTED).text(summary.method, { width: pageW });
  doc.fill(INK).moveDown(0.8);

  // Bar chart: single series, recessive grid, value labels on bars only where meaningful.
  const chartX = 70, chartY = doc.y + 6, chartW = pageW - 40, chartH = SV?.electrical && !SV.none ? 150 : 200;
  const maxV = Math.max(10, Math.ceil(Math.max(...summary.months.map((m) => m.shadedPct)) / 5) * 5);
  doc.font("Helvetica").fontSize(8).fill(MUTED);
  for (let t = 0; t <= 4; t++) {
    const val = (maxV * t) / 4;
    const gy = chartY + chartH - (chartH * t) / 4;
    doc.moveTo(chartX, gy).lineTo(chartX + chartW, gy).lineWidth(0.5).strokeColor(t === 0 ? "#9ca3af" : RULE).stroke();
    doc.text(`${val % 1 ? val.toFixed(1) : val}%`, chartX - 34, gy - 4, { width: 28, align: "right" });
  }
  const slot = chartW / 12;
  const bw = slot * 0.56;
  summary.months.forEach((m, i) => {
    const h = (chartH * m.shadedPct) / maxV;
    const x = chartX + i * slot + (slot - bw) / 2;
    if (h > 0.5) doc.roundedRect(x, chartY + chartH - h, bw, h + 0.01, Math.min(3, h / 2)).fill(BAR);
    doc.fill(INK).fontSize(8).text(`${m.shadedPct}`, x - 6, chartY + chartH - h - 11, { width: bw + 12, align: "center" });
    doc.fill(MUTED).text(MONTHS[i], x - 6, chartY + chartH + 5, { width: bw + 12, align: "center" });
  });
  doc.fill(INK);
  doc.y = chartY + chartH + 30;

  // Hour × month table
  doc.font("Helvetica-Bold").fontSize(11).text("Detail: % panel area shaded by time of day", 40, doc.y);
  doc.moveDown(0.4);
  const hours = summary.hours.filter((h) => Number.isInteger(h));
  const hIdx = hours.map((h) => summary.hours.indexOf(h));
  const tx = 40, cw = (pageW - 50) / (hours.length + 1);
  let ty = doc.y;
  doc.font("Helvetica-Bold").fontSize(8).fill(MUTED).text("Month", tx, ty, { width: 50 });
  hours.forEach((h, j) => doc.text(h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`, tx + 50 + j * cw, ty, { width: cw, align: "center" }));
  doc.text("Avg", tx + 50 + hours.length * cw, ty, { width: cw, align: "center" });
  ty += 13;
  summary.matrix.forEach((row, mi) => {
    if (mi % 2 === 0) doc.rect(tx, ty - 2, pageW, 12).fill("#f9fafb");
    doc.fill(INK).font("Helvetica").fontSize(8).text(MONTHS[mi], tx + 2, ty, { width: 48 });
    hIdx.forEach((k, j) => doc.text(`${row[k]}`, tx + 50 + j * cw, ty, { width: cw, align: "center" }));
    doc.font("Helvetica-Bold").text(`${summary.months[mi].shadedPct}`, tx + 50 + hours.length * cw, ty, { width: cw, align: "center" });
    ty += 12;
  });
  doc.y = ty + 12;
  const notes = [
    `Panels found in the 3D model: ${o.detectedPanelCount}. Total panel area analysed: ${summary.panelAreaM2} m².`,
    "Shading here means the panel surface does not receive direct sunlight at that moment because an object (parapet, water tank, stair room, neighbouring building, tree, another panel row) blocks the sun. Diffuse light and weather are not included. The area in shade is not the loss of units.",
    "This report is generated from the design model and is indicative. The installation follows the design version approved by the customer.",
  ];
  doc.font("Helvetica").fontSize(8.5).fill(MUTED);
  notes.forEach((n) => {
    if (doc.y + doc.heightOfString(`•  ${n}`, { width: pageW }) > pageBottom()) { doc.addPage(); header("Yearly shading summary (continued)"); doc.font("Helvetica").fontSize(8.5).fill(MUTED); }
    doc.text(`•  ${n}`, 40, doc.y, { width: pageW }).moveDown(0.3);
  });

  // ---------------- Page 5: generation estimate
  {
    const E = FE, k = F.kwp ?? 1, unit = F.kwp ? "units" : "units per kWp";
    const p90 = F.p90Kwh !== null ? F.p90Kwh : (E.annual.p90 ?? E.annual.clean * p90Factor(estimateAssumptions(E).uncertainty)) * k;
    doc.addPage();
    header("Expected generation");
    doc.font("Helvetica-Bold").fontSize(13).fill(INK).text(`Estimated electricity generation${F.kwp ? ` of the ${+F.kwp.toFixed(2)} kWp system` : ""}`, 40, doc.y);
    doc.moveDown(0.6);
    const tiles: [string, string, string][] = [
      ["Per year, expected (P50, average year)", n0(E.annual.clean * k), `${unit}, panels cleaned regularly`],
      ["Poor year, 1 in 10 (P90)", n0(p90), `${unit} at least`],
      ["Per year, never cleaned", n0(E.annual.dirty * k), `${unit} (${n0((E.annual.clean - E.annual.dirty) * k)} less)`],
      ["Average per day", ((E.annual.clean * k) / 365).toFixed(1), unit],
      ["Lost to shade per year", n0((E.annual.noShade - E.annual.clean) * k), SV?.electrical ? `${unit} (${SV.yearPct}% of possible)` : unit],
      ["Performance ratio (PR)", yearPr(E)?.toFixed(2) ?? "-", "share of the sunlight on the panels that reaches your meter"],
    ];
    const tw = (pageW - 2 * 10) / 3, ty0 = doc.y;
    tiles.forEach(([label, val, u], i) => {
      const x = 40 + (i % 3) * (tw + 10), ty = ty0 + Math.floor(i / 3) * 66;
      doc.roundedRect(x, ty, tw, 58, 6).fill(i === 0 ? "#fff7e6" : "#f5f7fb");
      doc.fill(MUTED).font("Helvetica").fontSize(8).text(label, x + 8, ty + 8, { width: tw - 16 });
      doc.fill(INK); tileValue(val, x + 8, ty + 21, tw - 16, 16);
      doc.fill(MUTED).font("Helvetica").fontSize(7.5).text(u, x + 8, ty + 41, { width: tw - 16, lineBreak: false });
    });
    doc.y = ty0 + 2 * 66 + 8;

    if (o.detectedPanelCount === 0 || !(E.annual.clean > 0)) {
      doc.font("Helvetica").fontSize(11).fill("#92400e").text(
        "No solar panels were recognised in the 3D model, so generation cannot be estimated. " +
        "In SketchUp, make each panel a component named \"Solar Panel ...\" (or name the glass material \"Solar Panel\"), then upload again.",
        40, doc.y, { width: pageW },
      );
    } else {
    const ls = E.lossChain?.length ? lossSummary(E.lossChain, E.annual.clean) : null;
    const a = estimateAssumptions(E);
    const cleanTxt = a.soilingCleanMonthlyPct?.length
      ? `about ${a.soilingCleanPct}% dust loss over the year, ${Math.min(...a.soilingCleanMonthlyPct)}-${Math.max(...a.soilingCleanMonthlyPct)}% by month`
      : `${a.soilingCleanPct}% dust loss`;
    const k90 = E.annual.clean > 0 ? p90 / (E.annual.clean * k) : p90Factor(a.uncertainty);
    const genNotes = [
      E.method,
      `Cleaned: panels washed every 1-2 weeks (${cleanTxt}). Not cleaned: dust loss ${Math.min(...a.soilingDirtyPct)}-${Math.max(...a.soilingDirtyPct)}% depending on the month; monsoon rain partly cleans the panels.`,
      `Expected (P50) is the generation of an average year: half of all years give more, half less. In a poor year, 1 in 10 (P90), it is at least ${n0(p90)} ${unit} (${Math.round((1 - k90) * 1000) / 10}% less), from the year-to-year weather and the uncertainty of the weather data and the model. Performance ratio ${yearPr(E)?.toFixed(3) ?? "-"}. The first-year settling of the panels (LID) is included; panels age about ${a.degradationPctYr}% a year after that.`,
      ...(migratedNote ? [migratedNote] : []),
    ];
    // The page holds the chart, the month table, the loss lines and the notes. When the notes would run a few lines
    // past the bottom, the chart is made a little shorter so they stay on this page (no page with one line on it).
    let ch = 120;
    {
      const headH = doc.font("Helvetica-Bold").fontSize(11).heightOfString("Units by month");
      const lossH = ls ? doc.font("Helvetica-Bold").fontSize(10).heightOfString("Where the sunlight goes (average year)") + 3 + (ls.rows.length + 2) * 11 + 6 : 0;
      doc.font("Helvetica").fontSize(8);
      const notesH = genNotes.reduce((t, n) => t + doc.heightOfString(`•  ${pdfText(n)}`, { width: pageW }) + doc.currentLineHeight(true) * 0.25, 0);
      const over = doc.y + headH + 10 + ch + 24 + 13 + 13 * 12 + 8 + lossH + notesH - pageBottom();
      if (over > 0 && over <= 50) ch -= Math.ceil(over) + 2;
    }
    // grouped bars: cleaned vs not cleaned
    doc.font("Helvetica-Bold").fontSize(11).fill(INK).text("Units by month", 40, doc.y);
    const ly = doc.y - 11;
    doc.rect(40 + pageW - 170, ly + 2, 8, 8).fill(CLEAN); doc.fill(INK).font("Helvetica").fontSize(8.5).text("Cleaned regularly", 40 + pageW - 158, ly + 2);
    doc.rect(40 + pageW - 75, ly + 2, 8, 8).fill(DIRTY); doc.fill(INK).text("Not cleaned", 40 + pageW - 63, ly + 2);
    const cx = 75, cy = doc.y + 10, cw = pageW - 40;
    const maxV = Math.max(...E.months.map((m) => m.clean * k));
    const raw = maxV / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), stp = (raw / mag <= 1 ? 1 : raw / mag <= 2 ? 2 : raw / mag <= 5 ? 5 : 10) * mag;
    const topV = Math.ceil(maxV / stp) * stp;
    doc.font("Helvetica").fontSize(8).fill(MUTED);
    for (let v = 0; v <= topV + 1e-9; v += stp) {
      const gy = cy + ch - (ch * v) / topV;
      doc.moveTo(cx, gy).lineTo(cx + cw, gy).lineWidth(0.5).strokeColor(v === 0 ? "#9ca3af" : RULE).stroke();
      doc.fill(MUTED).text(n0(v), cx - 38, gy - 4, { width: 32, align: "right" });
    }
    const slot = cw / 12, bw = slot * 0.3;
    E.months.forEach((m, i) => {
      const x = cx + i * slot + (slot - 2 * bw - 2) / 2;
      const hc = (ch * m.clean * k) / topV, hd = (ch * m.dirty * k) / topV;
      doc.roundedRect(x, cy + ch - hc, bw, hc, Math.min(2.5, hc / 2)).fill(CLEAN);
      doc.roundedRect(x + bw + 2, cy + ch - hd, bw, hd, Math.min(2.5, hd / 2)).fill(DIRTY);
      doc.fill(MUTED).fontSize(8).text(MONTHS[i], x - 6, cy + ch + 4, { width: 2 * bw + 14, align: "center" });
    });
    doc.y = cy + ch + 24;

    // table
    const cols = ["Month", "Cleaned", "Not cleaned", "Per day (cleaned)", "Sunlight after shade (kWh/m²)"];
    const cwid = [70, 90, 90, 110, pageW - 360];
    let ty = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fill(MUTED);
    let xx = 40;
    cols.forEach((c, i) => { doc.text(c, xx, ty, { width: cwid[i], align: i ? "right" : "left" }); xx += cwid[i]; });
    ty += 13;
    const rowsE = [...E.months.map((m, i) => [MONTHS[i], n0(m.clean * k), n0(m.dirty * k), ((m.clean * k) / m.days).toFixed(1), m.poa.toFixed(0)]),
      ["Year", n0(E.annual.clean * k), n0(E.annual.dirty * k), ((E.annual.clean * k) / 365).toFixed(1), n0(E.months.reduce((s2, m) => s2 + m.poa, 0))]];
    rowsE.forEach((r, ri) => {
      if (ri % 2 === 0) doc.rect(40, ty - 2, pageW, 12).fill("#f9fafb");
      doc.fill(INK).font(ri === 12 ? "Helvetica-Bold" : "Helvetica").fontSize(8);
      xx = 40;
      r.forEach((c, i) => { doc.text(String(c), xx, ty, { width: cwid[i], align: i ? "right" : "left" }); xx += cwid[i]; });
      ty += 12;
    });
    doc.y = ty + 8;
    // where the sunlight goes: a few lines from the sunlight on the panels to the meter
    if (ls) {
      doc.font("Helvetica-Bold").fontSize(10).fill(INK).text("Where the sunlight goes (average year)", 40, doc.y);
      let ly2 = doc.y + 3;
      const line = (label: string, pct: string, val: string, bold = false) => {
        doc.fill(bold ? INK : MUTED).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8).text(label, 40, ly2, { width: 300, lineBreak: false });
        doc.fill(bold ? INK : pct.startsWith("+") ? "#15803d" : "#b91c1c").text(pct, 340, ly2, { width: 60, align: "right", lineBreak: false });
        doc.fill(INK).text(val, 410, ly2, { width: pageW - 370, align: "right", lineBreak: false });
        ly2 += 11;
      };
      line("Sunlight on the panels (what a perfect system would make)", "", `${n0(ls.start * k)} ${unit}`, true);
      ls.rows.forEach((r) => line(`- ${r.label}`, Math.abs(r.pct) < 0.05 ? "0.0 %" : r.pct > 0 ? `-${r.pct.toFixed(1)} %` : `+${(-r.pct).toFixed(1)} %`, `${n0(r.after * k)} ${unit}`));
      line("Units at your meter, average year (P50)", "", `${n0(E.annual.clean * k)} ${unit}`, true);
      doc.y = ly2 + 6;
    }
    doc.font("Helvetica").fontSize(8).fill(MUTED);
    genNotes.forEach((t) => {
      // a long method text must not spill onto a page without its header
      if (doc.y + doc.heightOfString(`•  ${pdfText(t)}`, { width: pageW }) > pageBottom()) { doc.addPage(); header("Expected generation (continued)"); doc.font("Helvetica").fontSize(8).fill(MUTED); }
      doc.text(`•  ${pdfText(t)}`, 40, doc.y, { width: pageW }).moveDown(0.25);
    });
    }
  }

  // ---------------- Your solar + battery day (hybrid / off-grid with a battery and an energy estimate)
  if (BAT?.sim && o.detectedPanelCount) {
    const sim = BAT.sim, a = sim.annual;
    const offGrid = o.engineering!.design.systemType === "OFF_GRID";
    doc.addPage();
    header("Your solar + battery day");
    doc.font("Helvetica-Bold").fontSize(13).fill(INK).text("How your home is powered with the battery", 40, doc.y);
    doc.moveDown(0.6);
    const tiles: [string, string, string][] = [
      offGrid
        ? ["Battery alone, from full", `${BAT.backupHoursFull.toFixed(1)} h`, `at ${BAT.backup.criticalKw.toFixed(1)} kW of lights, fans, fridge`]
        : ["Backup in a power cut", `${BAT.backupHoursGuaranteed.toFixed(1)}-${BAT.backupHoursFull.toFixed(1)} h`, `at ${BAT.backup.criticalKw.toFixed(1)} kW of lights, fans, fridge`],
      ["Your use met by solar", `${Math.round(a.solarFractionPct)}%`, `${Math.round(sim.noBattery.solarFractionPct)}% without the battery`],
      ["Solar used at home", `${Math.round(a.selfConsumptionPct)}%`, offGrid ? "the rest cannot be used" : "the rest goes to the grid"],
      ["Battery life", `about ${Math.round(BAT.life.years)} years`, `replace around year ${Math.max(1, Math.floor(BAT.life.years))}`],
    ];
    const tw = (pageW - 3 * 10) / 4, ty0 = doc.y;
    tiles.forEach(([label, val, u], i) => {
      const x = 40 + i * (tw + 10);
      doc.roundedRect(x, ty0, tw, 58, 6).fill(i === 0 ? "#e0f2fe" : "#f5f7fb");
      doc.fill(MUTED).font("Helvetica").fontSize(8).text(label, x + 8, ty0 + 8, { width: tw - 16 });
      doc.fill(INK); tileValue(val, x + 8, ty0 + 21, tw - 16, 15);
      doc.fill(MUTED).font("Helvetica").fontSize(7.5).text(u, x + 8, ty0 + 41, { width: tw - 16 });
    });
    doc.y = ty0 + 74;

    // monthly: where the home's units come from (solar / battery / grid) and the solar sent to the grid
    doc.font("Helvetica-Bold").fontSize(11).fill(INK).text("Units by month: where your home's power comes from", 40, doc.y);
    const cx = 75, cy = doc.y + 22, cw = pageW - 40, ch = 130;
    const parts = sim.months.map((m) => [m.directKwh, m.batOutKwh, Math.max(0, m.importKwh - m.gridChargeKwh)]);
    const cols = ["#f59e0b", "#0e7490", "#94a3b8"], EXP = "#86efac";
    const maxV = Math.max(1, ...parts.map((x) => x.reduce((s2, v) => s2 + v, 0)), ...sim.months.map((m) => m.exportKwh));
    const raw = maxV / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), stp = (raw / mag <= 1 ? 1 : raw / mag <= 2 ? 2 : raw / mag <= 5 ? 5 : 10) * mag;
    const topV = Math.ceil(maxV / stp) * stp;
    doc.font("Helvetica").fontSize(8);
    for (let val = 0; val <= topV + 1e-9; val += stp) {
      const gy = cy + ch - (ch * val) / topV;
      doc.moveTo(cx, gy).lineTo(cx + cw, gy).lineWidth(0.5).strokeColor(val === 0 ? "#9ca3af" : RULE).stroke();
      doc.fill(MUTED).text(n0(val), cx - 38, gy - 4, { width: 32, align: "right" });
    }
    const slot = cw / 12, bw = slot * 0.36;
    parts.forEach((pp, i) => {
      const x = cx + i * slot + (slot - 2 * bw - 2) / 2;
      let yy = cy + ch;
      pp.forEach((val, j) => { const hh = (ch * val) / topV; if (hh > 0.2) doc.rect(x, yy - hh, bw, hh).fill(cols[j]); yy -= hh; });
      const he = (ch * sim.months[i].exportKwh) / topV;
      if (he > 0.2) doc.rect(x + bw + 2, cy + ch - he, bw, he).fill(EXP);
      doc.fill(MUTED).fontSize(8).text(MONTHS[i], x - 6, cy + ch + 4, { width: 2 * bw + 14, align: "center" });
    });
    {
      let lx = cx;
      ([["Solar, directly", cols[0]], ["From the battery", cols[1]], ["From the grid", cols[2]], ...(offGrid ? [] : [["Solar sent to the grid", EXP]])] as [string, string][]).forEach(([t, col]) => {
        doc.rect(lx, cy - 14, 9, 7).fill(col);
        doc.fill(INK).font("Helvetica").fontSize(8).text(t, lx + 12, cy - 15, { lineBreak: false });
        lx += 24 + doc.widthOfString(t);
      });
    }
    doc.y = cy + ch + 26;

    doc.font("Helvetica-Bold").fontSize(11).fill(INK).text("The battery's charge through a typical day", 40, doc.y);
    const sy = doc.y + 22;
    socChart(doc, sim, { x: 75, y: sy, w: pageW - 120, h: 110, average: "Average day of the year", floorLabel: offGrid ? "lowest" : BAT.strategy === "BACKUP" ? "kept for cuts" : "daily floor" });
    doc.y = sy + 130;

    const loads = o.engineering!.design.backup?.criticalLoads?.length
      ? o.engineering!.design.backup!.criticalLoads!.map((l) => `${l.qty > 1 ? `${l.qty} ` : ""}${l.what}`.toLowerCase()).join(", ")
      : "lights, fans, the fridge and the Wi-Fi router";
    const lines = [
      offGrid ? `With no sun, a full battery keeps ${loads} (about ${BAT.backup.criticalKw.toFixed(1)} kW) running for about ${BAT.backupHoursFull.toFixed(1)} hours.` : `In a power cut the battery keeps ${loads} (about ${BAT.backup.criticalKw.toFixed(1)} kW) running for about ${BAT.backupHoursGuaranteed.toFixed(1)} hours - up to ${BAT.backupHoursFull.toFixed(1)} hours when it is full.${o.engineering!.design.inverter.backup ? ` The inverter switches over in about ${o.engineering!.design.inverter.backup.switchMs} ms, so the lights do not go off.` : ""}`,
      offGrid ? `The battery is charged from solar every day and may be used down to ${Math.round(BAT.socMinPct)}%.` : BAT.strategy === "BACKUP" ? `Part of the battery (down to ${Math.round(BAT.reservePct)}%) is always kept for power cuts; the rest is used every evening for your home.` : `The battery is used every day from solar; in a power cut it gives what is left in it.`,
      `With the battery, solar meets about ${Math.round(a.solarFractionPct)}% of your electricity use (${Math.round(sim.noBattery.solarFractionPct)}% without it), ${offGrid ? `and about ${n0(a.unservedKwh)} units a year of your use cannot be supplied (${n0(sim.noBattery.importKwh)} without the battery).` : `and you buy about ${n0(a.importKwh)} units a year from the grid instead of ${n0(sim.noBattery.importKwh)}.`}`,
      `Battery life: about ${Math.round(BAT.life.years)} years (${BAT.life.limitedBy === "calendar" ? "by age; keep it in a cool place" : "by daily use"}); plan to replace it around year ${Math.max(1, Math.floor(BAT.life.years))}. Warranty ${o.engineering!.design.battery!.spec.warrantyYears} years.`,
      offGrid
        ? "This system is not connected to the grid: solar and the battery supply the home. Heavy loads on cloudy days may need to be cut."
        : BAT.exportAllowed === false
          ? "This system does not send units to the grid: the battery stores the daytime surplus for the evening, so it raises the bill saving as well as giving power during cuts."
          : a.unusedKwh >= 1
            ? `Units above the export limit of ${o.engineering!.design.exportLimitKw} kW cannot go to the grid: about ${n0(a.unusedKwh)} units a year are lost once the battery is full. The battery stores part of the surplus, so it raises the bill saving as well as giving power during cuts.`
          : "With yearly net metering, units sent to the grid already count in full on the bill, so the battery adds little bill saving: its value is power during cuts.",
      `Figures are for typical days of each month${offGrid ? "" : ` with the power cuts given (${BAT.backup.cuts})`}; real cuts and cloudy spells vary. The ${estimateAssumptions(FE).unavailabilityPct}% allowed for downtime and repairs is not taken off here; the generation and savings pages count it. The battery's losses do not reduce the solar generation shown on the other pages.`,
    ];
    doc.font("Helvetica").fontSize(9).fill(INK);
    lines.forEach((t) => {
      if (doc.y + doc.heightOfString(`•  ${pdfText(t)}`, { width: pageW }) > pageBottom()) { doc.addPage(); header("Your solar + battery day (continued)"); doc.font("Helvetica").fontSize(9).fill(INK); }
      doc.text(`•  ${pdfText(t)}`, 40, doc.y, { width: pageW }).moveDown(0.3);
    });
  }

  // ---------------- Bill savings (tariff & consumption; no price)
  if (o.finance && o.detectedPanelCount) {
    const { inputs: fi, result: fr } = o.finance;
    const rs = (x: number) => `Rs. ${n0(x)}`;
    const rsL = (x: number) => (Math.abs(x) >= 100000 ? `Rs. ${(x / 100000).toFixed(2)} lakh` : rs(x));
    doc.addPage();
    header("Electricity bill savings");
    doc.font("Helvetica-Bold").fontSize(13).fill(INK).text("What the system saves on your electricity bill", 40, doc.y);
    doc.moveDown(0.6);
    const tiles: [string, string, string][] = [
      ["Saving a month", rs(fr.monthlySaving), "first year, average"],
      ["Saving a year", rs(fr.firstYearSaving), `at Rs. ${fi.tariff}/unit today`],
      [`Saving in ${fr.years.length} years`, rsL(fr.totalSaving), `tariff rising ${fi.tariffEscalationPct}%/year`],
      fr.offsetPct !== null ? ["Use covered by solar", `${fr.offsetPct}%`, `${n0(fr.coveredUnits ?? fr.firstYearUnits)} of ${n0((fi.monthlyUnits ?? 0) * 12)} units`] : ["Units a year", n0(fr.firstYearUnits), "from solar"],
    ];
    const tw = (pageW - 3 * 10) / 4, ty0 = doc.y;
    tiles.forEach(([label, val, u], i) => {
      const x = 40 + i * (tw + 10);
      doc.roundedRect(x, ty0, tw, 58, 6).fill(i === 0 ? "#ecfbf2" : "#f5f7fb");
      doc.fill(MUTED).font("Helvetica").fontSize(8).text(label, x + 8, ty0 + 8, { width: tw - 16 });
      doc.fill(INK); tileValue(val, x + 8, ty0 + 21, tw - 16, 15);
      doc.fill(MUTED).font("Helvetica").fontSize(7.5).text(u, x + 8, ty0 + 41, { width: tw - 16 });
    });
    doc.y = ty0 + 74;
    if (fr.billNow !== null && fr.billAfter !== null) {
      const og = fr.settlement === "OFF_GRID";
      doc.font("Helvetica-Bold").fontSize(11).fill(INK).text(og ? "Monthly use at the tariff (off-grid: no bill)" : "Monthly bill (energy charge)", 40, doc.y);
      const by = doc.y + 6, bw = pageW - 200;
      ([[og ? "All use" : "Today", fr.billNow, "#94a3b8"], [og ? "Not solar" : "With solar", Math.max(0, fr.billAfter), "#16a34a"]] as [string, number, string][]).forEach(([k, val, c], i) => {
        const yy = by + i * 20;
        doc.font("Helvetica").fontSize(9).fill(MUTED).text(k, 40, yy + 2, { width: 80 });
        doc.roundedRect(120, yy, Math.max(3, (bw * val) / Math.max(1, fr.billNow!)), 12, 3).fill(c);
        doc.font("Helvetica-Bold").fontSize(9).fill(INK).text(rs(val), 128 + bw, yy + 2, { width: 70 });
      });
      doc.y = by + 46;
    }
    // monthly table
    const cols = ["Month", "Solar units", "Units used", "Bill today", "Bill with solar", "Saving"];
    const cwid = [70, 85, 85, 90, 100, pageW - 430];
    let ty = doc.y + 4, xx = 40;
    doc.font("Helvetica-Bold").fontSize(8).fill(MUTED);
    cols.forEach((c, i) => { doc.text(c, xx, ty, { width: cwid[i], align: i ? "right" : "left" }); xx += cwid[i]; });
    ty += 13;
    const bill = (x: number | null) => (x === null ? "-" : x < 0 ? `credit ${rs(-x)}` : rs(x));
    const sum = (k: "billWithout" | "billWith" | "saving") => fr.months.reduce((a, m) => a + (m[k] ?? 0), 0);
    const mrows = [...fr.months.map((m) => [MONTHS[m.month - 1], n0(m.generation), m.use === null ? "-" : n0(m.use), bill(m.billWithout), bill(m.billWith), rs(m.saving)]),
      ["Year", n0(fr.firstYearUnits), fi.monthlyUnits ? n0(fi.monthlyUnits * 12) : "-", fi.monthlyUnits ? rs(sum("billWithout")) : "-", fi.monthlyUnits ? bill(sum("billWith")) : "-", rs(sum("saving"))]];
    mrows.forEach((r, ri) => {
      if (ri % 2 === 0) doc.rect(40, ty - 2, pageW, 12).fill("#f9fafb");
      doc.fill(INK).font(ri === 12 ? "Helvetica-Bold" : "Helvetica").fontSize(8);
      xx = 40;
      r.forEach((c, i) => { doc.text(String(c), xx, ty, { width: cwid[i], align: i ? "right" : "left" }); xx += cwid[i]; });
      ty += 12;
    });
    doc.y = ty + 10;
    // savings over the years: every 5th year
    doc.font("Helvetica-Bold").fontSize(11).fill(INK).text("Savings over the years", 40, doc.y);
    ty = doc.y + 4; xx = 40;
    const ycols = ["Year", "Solar units", "Bill without solar", "Bill with solar", "Saving", "Total saved"];
    const ywid = [60, 85, 105, 100, 85, pageW - 435];
    doc.font("Helvetica-Bold").fontSize(8).fill(MUTED);
    ycols.forEach((c, i) => { doc.text(c, xx, ty, { width: ywid[i], align: i ? "right" : "left" }); xx += ywid[i]; });
    ty += 13;
    fr.years.filter((r) => r.year === 1 || r.year % 5 === 0 || r.year === fr.years.length).forEach((r, ri) => {
      if (ri % 2 === 0) doc.rect(40, ty - 2, pageW, 12).fill("#f9fafb");
      doc.fill(INK).font("Helvetica").fontSize(8);
      xx = 40;
      [String(r.year), n0(r.generation), rs(r.billWithout), rs(Math.max(0, r.billWith)), rs(r.saving), rsL(r.cumulative)].forEach((c, i) => { doc.text(c, xx, ty, { width: ywid[i], align: i ? "right" : "left" }); xx += ywid[i]; });
      ty += 12;
    });
    doc.y = ty + 10;
    doc.font("Helvetica-Bold").fontSize(10).fill("#15803d")
      .text(`Cleaner air: about ${fr.co2TonnesYear} tonnes of CO2 avoided a year - like planting ${n0(fr.treesEquivalent)} trees - and ${n0(fr.coalTonnesLife)} tonnes of coal not burnt in ${fr.years.length} years.`, 40, doc.y, { width: pageW });
    doc.moveDown(0.5).font("Helvetica").fontSize(8).fill(MUTED);
    [
      `Without solar this electricity would cost about ${rsL(fr.billWithoutTotal)} over ${fr.years.length} years.`,
      `Tariff Rs. ${fi.tariff}/unit rising ${fi.tariffEscalationPct}% a year; ${fr.settlement === "OFF_GRID"
        ? `off-grid, no grid and no export: each solar unit the site uses (directly or from the battery) is valued at the tariff${fr.split ? ` (first year: ${n0(fr.split.selfUsedUnits)} units used${fi.monthlyUnits ? ` of ${n0(fi.monthlyUnits * 12)} needed` : ""})` : ""}; "Bill with solar" is the use solar cannot supply, at the tariff; surplus PV once the battery is full is lost; `
        : fr.settlement === "NO_EXPORT"
          ? `no export (zero-export limit or solar PCU): units used at home save the tariff, settled each month; surplus PV once the battery is full is lost, not credited${fr.split ? ` (first year: ${n0(fr.split.selfUsedUnits)} used at home${fr.split.importedUnits !== null ? `, ${n0(fr.split.importedUnits)} bought from the grid` : ""}, from the battery simulation)` : ""}; `
          : !fr.meteringMode
        ? (fi.monthlyUnits ? `use ${n0(fi.monthlyUnits)} units a month; units beyond the year's use credited at Rs. ${fi.exportRate}/unit (net metering); ` : "every solar unit counted at the tariff; ")
        : fr.meteringMode === "GROSS"
          ? `gross metering: every solar unit sold at Rs. ${fi.exportRate}/unit${fi.monthlyUnits ? `, use of ${n0(fi.monthlyUnits)} units a month bought at the tariff` : ""}; `
          : `net billing: units used at home save the tariff, units sent to the grid earn Rs. ${fi.exportRate}/unit, settled each month${fr.split ? ` (first year: ${n0(fr.split.selfUsedUnits)} used at home, ${n0(fr.split.exportedUnits)} sent to the grid, ${fr.split.from === "battery" ? "from the battery simulation" : fr.split.from === "profile" ? "from the solar day against a home's use" : "each month on its own"})` : ""}; `}panel output falls ${fi.degradationPct}% a year. Fixed/demand charges and taxes on the bill are not included.`,
      ...(lostUnits(fr) > 0 ? [`The savings count the ${n0(fr.coveredUnits!)} units used at home or sent to the grid in year 1. The other ${n0(lostUnits(fr))} units are lost ${LOST_TO}.`] : []),
      ...(fr.battery && fr.settlement === "OFF_GRID" ? [`Battery: off-grid, every unit it supplies is already in the saving above (no separate backup value). Replace the battery around year ${fr.battery.replaceYear}${fr.battery.replacementCost ? ` (about ${rsL(fr.battery.replacementCost)} each time); over ${fr.years.length} years, saving - replacements = about ${rsL(fr.battery.netBenefitTotal)}` : ""}.`] : []),
      ...(fr.battery && fr.settlement !== "OFF_GRID" ? [`Battery: it carries about ${n0(fr.battery.backupUnits)} units a year in power cuts, worth about ${rs(fr.battery.backupValueYear)} a year at Rs. ${fi.backupValuePerKwh ?? DEFAULT_BACKUP_VALUE_PER_KWH}/unit (the cost of a diesel set or inverter battery for the same power); this is not in the bill saving above. Replace the battery around year ${fr.battery.replaceYear}${fr.battery.replacementCost ? ` (about ${rsL(fr.battery.replacementCost)} each time); over ${fr.years.length} years, bill saving + backup value - replacements = about ${rsL(fr.battery.netBenefitTotal)}` : ""}.`] : []),
      `Generation is the expected figure of an average year (P50) with regular cleaning: ${n0(fr.firstYearUnits)} units in year 1. In a poor year, 1 in 10 (P90), it can be about ${Math.round((1 - (F.annualKwh && F.p90Kwh ? F.p90Kwh / F.annualKwh : p90Factor(estimateAssumptions(FE).uncertainty))) * 100)}% lower; actual savings vary with weather, use and tariff changes.`,
      ...(fi.monthlyUnits && !fr.meteringMode && !fr.settlement ? ["The month table settles each month on its own; with net metering, units left over in one month carry forward, so the yearly saving above can be a little higher than the sum of the months."] : []),
    ].forEach((t) => {
      if (doc.y + doc.heightOfString(`•  ${pdfText(t)}`, { width: pageW }) > pageBottom()) { doc.addPage(); header("Electricity bill savings (continued)"); doc.font("Helvetica").fontSize(8).fill(MUTED); }
      doc.text(`•  ${pdfText(t)}`, 40, doc.y, { width: pageW }).moveDown(0.25);
    });
  }

  // ---------------- Electrical design: strings, SLD, earthing, BOM
  if (o.engineering) {
    engineeringPages({
      doc, header, code: p.code, customer: addressCustomer(p), date: formatIST(v.processedAt ?? new Date(), { dateStyle: "medium" }),
      energy: o.detectedPanelCount ? o.energy : null, colors: { INK, MUTED, RULE, BRAND: GREEN, ACCENT: AMBER },
      final: o.detectedPanelCount ? F : null,
      plan: o.panels?.length ? planFromPanels(o.panels, o.engineering.design, p.northOffsetDeg) : null,
      discom: discomFor(p.latitude, p.longitude),
      unitsYear: o.detectedPanelCount ? F.annualKwh : null,
    }, o.engineering.design, o.engineering.result);
  }

  // Footer on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fw = doc.page.width - 80;
    doc.font("Helvetica").fontSize(7.5).fill(MUTED)
      .text(`${p.code} · Version ${v.number} · Generated ${formatIST(new Date())}`, 40, doc.page.height - 28, { width: fw / 2, lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, 40 + fw / 2, doc.page.height - 28, { width: fw / 2, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}
