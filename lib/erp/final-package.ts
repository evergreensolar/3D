// The approved design, as PVERP's sales team needs it: what was designed (panels, inverter, structure with its
// tiers, BOM), how the customer approved it (time, record hash, approval video), and the site survey's written
// details. Made once at approval (job erp_final) into deliverables.pkg and a "final design package" PDF; shown on
// the public approved-design page (/d/<publicToken>) that PVERP opens without a sign-in.
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Approval, DesignVersion, Project } from "@prisma/client";
import { projectDetails } from "@/lib/details";
import { addressCustomer } from "@/lib/notify/address";
import { compassPoint } from "@/lib/scene/sun";
import type { Layout } from "@/lib/scene/layout";
import type { Design } from "@/lib/design/types";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import type { EnergyEstimate } from "@/lib/energy/model";
import { pdfText } from "@/lib/report/engineering";
import { formatIST } from "@/lib/time";
import type { PverpView } from "./pverp-view";
import "@/lib/report/pdf"; // registers pdfkit's standard fonts (bundled hosts cannot find them on disk)

export interface Row { label: string; value: string }
export interface Section { title: string; rows: Row[] }

export interface PackageFacts {
  designId: string; projectCode: string; version: number; customer: string; address: string;
  capacityKw: number | null; panelCount: number | null; annualKwh: number | null;
  module: string | null; inverter: string | null; structure: string | null;
  /** One line per structure table group: tiers, panels, tilt, facing, height. */
  structures: string[];
  system: Row[];
  bom: { item: string; spec: string; qty: number; unit: string }[];
  approval: { at: string; name: string; recordHash: string; consent: string; videoBytes: number } | null;
  /** Electrical engineering: parameters, every loss, generation with and without cleaning. Absent in older packages. */
  electrical?: Electrical | null;
}

export interface LossRow { label: string; pct: number; note: string; inTotal: boolean }
export interface Electrical {
  params: Row[];
  mppts: Row[];
  cables: Row[];
  protection: Row[];
  earthing: Row[];
  losses: LossRow[];
  /** All losses in the total combined (multiplied), %. */
  totalLossPct: number;
  generation: {
    /** kWh a year with the panels cleaned every 1–2 weeks (the figure we quote). */
    cleaned: number; notCleaned: number; perKwp: number;
    months: { month: string; cleaned: number; notCleaned: number; dustPct: number }[];
  } | null;
  /** Why the figures are an estimate and not a promise. */
  caveats: string[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const r1 = (x: number) => Math.round(x * 10) / 10;

export const GENERATION_CAVEATS = [
  "These are engineering estimates, not final or guaranteed figures. Real generation depends on the weather of each year, dust, grid availability and upkeep.",
  "Dust: with cleaning every 1–2 weeks we allow 5 %. Panels left uncleaned lose 15–20 % in the dry months (up to about 24 % in April), more near roads, construction or industry; a single season without cleaning can cost more than every other loss together.",
  "Shade on one panel pulls down its whole string (panels in series carry one current); the string effect is counted above. New shade (a new building, tree growth, a water tank, clothes lines) lowers generation further.",
  "Grid outages and voltage trips stop a grid-tied inverter; a poor monsoon or a hazy winter can give 5–10 % less than an average year. Panels also age about 0.5 % a year.",
  "To stay on the safe side the yearly figure already includes a 5 % margin for a weaker-than-average year, so in most years the system should do a little better than shown.",
];

/** Electrical parameters, the full loss list and conservative generation for the package. */
export function electricalOf(o: { eng: { design: EngineeringDesign; result: EngineeringResult } | null; estimate: EnergyEstimate | null; kwp: number | null; adjusted: number | null }): Electrical | null {
  const { eng, estimate: e } = o;
  if (!eng && !e) return null;
  const r = eng?.result, d = eng?.design, a = e?.assumptions;
  const params: Row[] = [], mppts: Row[] = [], cables: Row[] = [], protection: Row[] = [], earthing: Row[] = [];
  if (r && d) {
    const inv = d.inverter;
    params.push(
      { label: "DC capacity", value: `${r1(r.dcKwp)} kWp (${r.panelsUsed} × ${d.module.wp} Wp)` },
      { label: "AC capacity", value: `${r1(r.acKw)} kW (${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${inv.acKw} kW, ${inv.phase === 3 ? "three phase" : "single phase"})` },
      { label: "DC/AC ratio", value: r.dcAcRatio.toFixed(2) },
      { label: "Inverter DC window", value: `MPPT ${inv.mpptMinV}–${inv.mpptMaxV} V, start ${inv.startV} V, max ${inv.maxDcV} V, ${inv.mpptCount} MPPT, ${inv.effPct} % efficiency` },
      { label: "Panels per string", value: `${r.stringRange.min}–${r.stringRange.max} allowed, ${r.stringRange.rec} recommended` },
    );
    if (d.module.voc != null) params.push({ label: "Module", value: `Voc ${d.module.voc} V, Vmp ${d.module.vmp} V, Isc ${d.module.isc} A, Imp ${d.module.imp} A, ${d.module.tkPmax} %/°C` });
    for (const m of r.mppts.filter((x) => x.strings > 0)) {
      const n = inv.mpptCount || 1;
      mppts.push({ label: `${d.inverterCount > 1 ? `Inverter ${Math.floor(m.index / n) + 1} · ` : ""}MPPT ${(m.index % n) + 1}`, value: `${m.strings} string${m.strings > 1 ? "s" : ""} × up to ${m.seriesMax} panels · ${r1(m.kwp)} kWp · Voc ${Math.round(m.vocCold)} V at the coldest morning · Vmp ${Math.round(m.vmpHot)}–${Math.round(m.vmpCold)} V · ${r1(m.impTotal)} A (Isc ${r1(m.iscTotal)} A)${m.fuseA ? ` · ${m.fuseA} A string fuses` : ""} · ${m.isolatorA} A isolator` });
    }
    for (const c of r.cables) cables.push({ label: c.label, value: [c.spec || `${c.mm2} mm²`, c.lengthM > 0 ? `${c.lengthM} m` : null, c.designA > 0 ? `${r1(c.designA)} A design current, ${c.dropPct.toFixed(2)} % voltage drop` : null].filter(Boolean).join(", ") });
    const pr = r.protection;
    protection.push(...rows([["DC surge protection", pr.dcSpd], ["AC surge protection", pr.acSpd], ["AC breaker", pr.acMcb], ["DC isolator", pr.dcIsolator], ["Residual current", pr.rccb], ["String fuses", pr.fuses]]));
    for (const x of r.earthing) earthing.push({ label: x.pit, value: `${x.purpose}: ${x.connects.join(", ")} (${x.conductor})` });
  }
  const losses: LossRow[] = [];
  if (e && e.annual.noShade > 0) losses.push({ label: "Shade on the panels (3D model, panel by panel)", pct: r1((1 - e.annual.clean / e.annual.noShade) * 100), note: "Ray-traced through the year from the 3D model: parapet, tank, stair room, trees, neighbours", inTotal: true });
  if (r?.stringShade) losses.push({ label: "String effect of shade (series wiring)", pct: r1(r.stringShade.extraPct), note: `A shaded panel limits the current of its whole string: ${r1(r.stringShade.panelLossPct)} % panel by panel becomes ${r1(r.stringShade.stringLossPct)} % as wired`, inTotal: true });
  if (a) losses.push({ label: "Dust with regular cleaning", pct: a.soilingCleanPct, note: "Cleaned every 1–2 weeks; without cleaning see the monthly table (15–24 % in the dry months)", inTotal: true });
  for (const l of r?.losses ?? []) {
    const cable = /cable/i.test(l.label);
    losses.push({ label: l.label, pct: r1(l.pct), note: cable ? `${l.note} · at full sun; the yearly energy share is inside "other losses"` : l.note, inTotal: !cable });
  }
  if (!r && a) losses.push({ label: "Panel temperature, inverter", pct: r1(100 - a.inverterEffPct), note: `${a.inverterEffPct} % inverter efficiency; temperature is inside the hourly model`, inTotal: true });
  if (a) {
    losses.push({ label: "Other losses", pct: a.otherLossPct, note: "Cable energy loss, first-year degradation (LID), grid outages and inverter trips, downtime", inTotal: true });
    if (a.marginPct) losses.push({ label: "Safety margin for a weak year", pct: a.marginPct, note: "Poor monsoon, hazy winter: what a below-average year still gives", inTotal: true });
  }
  if (r?.bifacial?.gainPct) losses.push({ label: "Rear-side gain (bifacial)", pct: -r1(r.bifacial.gainPct), note: `Light reflected from a ${r.bifacial.surface} under the panels`, inTotal: true });
  const keep = losses.filter((l) => l.inTotal).reduce((k, l) => k * (1 - l.pct / 100), 1);
  let generation: Electrical["generation"] = null;
  const kwp = r?.dcKwp ?? o.kwp;
  if (e && kwp) {
    const cleaned = o.adjusted ?? e.annual.clean * kwp;
    const k = e.annual.clean > 0 ? cleaned / (e.annual.clean * kwp) : 1;
    generation = {
      cleaned: Math.round(cleaned), notCleaned: Math.round(e.annual.dirty * kwp * k), perKwp: Math.round(cleaned / kwp),
      months: e.months.map((m, i) => ({ month: MONTHS[i], cleaned: Math.round(m.clean * kwp * k), notCleaned: Math.round(m.dirty * kwp * k), dustPct: e.assumptions.soilingDirtyPct[i] ?? 0 })),
    };
  }
  return { params, mppts, cables, protection, earthing, losses, totalLossPct: r1((1 - keep) * 100), generation, caveats: GENERATION_CAVEATS };
}

export interface SurveySnapshot { readAt: string; sections: Section[]; notes: Row[]; media: string | null }

const m = (x: number) => `${Math.round(x * 100) / 100} m`;

/** Each structure block of a Design Studio design: "2-tier portrait, 2 × 7 panels, 15° facing South, 2.1 m clear". */
export function structureLinesOf(design: Design | null | undefined, layout: Layout | null | undefined): string[] {
  const out: string[] = [];
  for (const b of design?.blocks ?? []) {
    if (b.kind === "param") {
      const panels = b.rows * b.cols - (b.removed?.length ?? 0);
      out.push(`${b.rows}-tier ${b.orientation} table: ${b.rows} × ${b.cols} (${panels} panels of ${b.wp} Wp), ${b.tilt}° tilt facing ${compassPoint(b.facing)}, ${m(b.height)} clear height${b.eastWest ? ", east–west" : ""}`);
    } else out.push(`Ready-made structure from the library${b.repeat > 1 ? ` × ${b.repeat}` : ""}`);
  }
  // collapse identical lines: "2 × …"
  const counts = new Map<string, number>();
  out.forEach((l) => counts.set(l, (counts.get(l) ?? 0) + 1));
  const lines = [...counts].map(([l, n]) => (n > 1 ? `${n} × ${l}` : l));
  if (!lines.length && layout?.panelCount) {
    lines.push(`${layout.structureType}${layout.tables ? `, ${layout.tables} panel table${layout.tables > 1 ? "s" : ""}` : ""}, ${layout.tiltDeg}° tilt facing ${compassPoint(layout.azimuthDeg)}`);
  }
  return lines;
}

export function packageFacts(o: {
  designId: string; project: Project; version: DesignVersion; approval: Approval | null; consent: string | null;
  eng: { design: EngineeringDesign; result: EngineeringResult } | null; annualKwh: number | null; electrical?: Electrical | null;
}): PackageFacts {
  const { project: p, version: v, eng } = o;
  const layout = v.layout as unknown as Layout | null;
  const d = eng?.design;
  const studio = v.designJson as unknown as Design | null;
  return {
    designId: o.designId, projectCode: p.code, version: v.number, customer: addressCustomer(p), address: p.address,
    capacityKw: eng?.result.dcKwp ?? p.systemSizeKw, panelCount: eng?.result.panelsUsed ?? p.panelCount ?? v.detectedPanelCount, annualKwh: o.annualKwh,
    module: d ? `${d.module.make} ${d.module.model} · ${d.module.wp} Wp · ${d.module.tech}` : [p.panelMake, p.panelModel, p.panelWattage ? `${p.panelWattage} Wp` : null].filter(Boolean).join(" ") || null,
    inverter: d ? `${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${d.inverter.make} ${d.inverter.model} · ${d.inverter.acKw} kW · ${d.inverter.phase === 3 ? "three phase" : "single phase"}` : studio?.inverter ? `${studio.inverter.name || "Inverter"} · ${studio.inverter.kw} kW` : null,
    structure: layout?.structureType ?? p.structureType ?? null,
    structures: structureLinesOf(studio, layout),
    system: projectDetails(p, v).filter((r) => r.label !== "Customer" && r.label !== "Address"),
    bom: eng?.result.bom ?? [],
    electrical: o.electrical ?? null,
    approval: o.approval ? { at: o.approval.approvedAt.toISOString(), name: o.approval.customerName, recordHash: `sha256:${o.approval.recordHash}`, consent: o.consent ?? o.approval.consentText, videoBytes: o.approval.videoBytes } : null,
  };
}

const words = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null);
const ft = (v: number | null) => (v == null ? null : `${v} ft`);
const size = (x: { h: number | null; w: number | null }) => (x.h == null && x.w == null ? null : [x.h != null ? `${x.h} ft high` : null, x.w != null ? `${x.w} ft wide` : null].filter(Boolean).join(", "));
const rows = (pairs: [string, string | number | null | undefined][]): Row[] =>
  pairs.filter(([, v]) => v != null && v !== "").map(([label, v]) => ({ label, value: String(v) }));

/** The survey's written details (no file links: PVERP's links expire within minutes). */
export function surveySnapshot(v: PverpView): SurveySnapshot {
  const r = v.report, c = v.customer, s = v.survey, sy = v.system;
  const when = (x: string | null) => { if (!x) return null; const d = new Date(x); return Number.isNaN(d.getTime()) ? x : formatIST(d, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }); };
  const sections: Section[] = [
    { title: "Survey", rows: rows([["Reference", s.reference], ["Type", words(s.type)], ["Status", words(s.status)], ["Scheduled", when(s.scheduled)], ["Completed", when(s.completed)], ["Site in-charge", s.incharge], ["Location", s.lat != null && s.lng != null ? `${s.lat}, ${s.lng}${s.place ? ` (${s.place})` : ""}` : s.place]]) },
    { title: "Customer and connection", rows: rows([["Customer", c.name], ["Type", words(c.type)], ["Site address", c.site], ["DISCOM", c.discom], ["Monthly bill", c.monthlyBill != null ? `Rs. ${c.monthlyBill.toLocaleString("en-IN")}` : null], ["Subsidy", c.subsidy == null ? null : c.subsidy ? "Applied" : "Not applied"], ["System asked", [sy.kw != null ? `${sy.kw} kW` : null, words(sy.type)].filter(Boolean).join(" ") || null], ["Connection", words(sy.connection)], ["Request", v.request.reference]]) },
    { title: "Roof and obstacles", rows: rows([["Roof", r.roofType], ["Slope", r.slope != null ? `${r.slope}°` : null], ["Floors", r.floors != null ? `${r.floors}${r.floorHeight != null ? ` × ${r.floorHeight} ft` : ""}` : null], ["Shadow-free area", r.shadowFreeArea != null ? `${r.shadowFreeArea} sq ft` : null], ["Shade", r.shadowDetails], ["Structure asked", r.structure], ["Parapet wall", size(r.parapet)], ["Water tank", size(r.tank)], ["Staircase room", size(r.stair)]]) },
    { title: "Electrical", rows: rows([["Earthing", [words(r.earthing.type), r.earthing.surface ? `on ${words(r.earthing.surface)!.toLowerCase()}` : null].filter(Boolean).join(" ") || null], ["AC/DC earthing length", ft(r.earthing.length)], ["Earth strip", r.earthing.strip], ["Lightning arrester", r.la.required], ["Extend LA", r.la.extend], ["LA earthing cable", ft(r.la.cable)], ["AC cable", ft(r.cable.ac)], ["DC cable", ft(r.cable.dc)], ["Extra cable", ft(r.cable.extra)]]) },
  ].filter((x) => x.rows.length);
  const notes = rows([["Surveyor's notes", s.notes], ["Remarks", r.remarks], ["With the request", v.request.note], ["About the customer", c.info]]);
  const mc = v.media;
  const media = [[mc.photos.length, "site photo"], [mc.videos.length, "video"], [mc.drawings.length, "drawing"], [mc.documents.length, "document"], [mc.audio.length, "audio note"]]
    .filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}${(n as number) > 1 ? "s" : ""}`).join(", ");
  return { readAt: new Date().toISOString(), sections, notes, media: media ? `${media} (in PVERP)` : null };
}

/** The "final design package" PDF: approval, design, BOM and survey, with the link to the approved-design page. */
export async function packagePdf(f: PackageFacts, survey: SurveySnapshot | null, link: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: `Approved design ${f.designId} (${f.projectCode} v${f.version})`, Author: "Evergreen Solar" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 80, NAVY = "#0f1e45", MUTED = "#6b7280", SUN = "#f5a300", RULE = "#e5e7eb";
  const T = pdfText;
  const room = (h: number) => { if (doc.y + h > doc.page.height - 50) doc.addPage(); };
  const heading = (t: string) => {
    room(40); doc.moveDown(0.6);
    doc.font("Helvetica-Bold").fontSize(12).fill(NAVY).text(T(t), 40, doc.y, { width: W });
    doc.moveTo(40, doc.y + 2).lineTo(40 + W, doc.y + 2).lineWidth(1).strokeColor(SUN).stroke(); doc.moveDown(0.5);
  };
  const row = (label: string, value: string) => {
    const lw = 150, vw = W - lw - 8;
    doc.font("Helvetica-Bold").fontSize(9.5);
    const h = Math.max(doc.heightOfString(T(value), { width: vw }), 12);
    doc.font("Helvetica");
    room(h + 4);
    const y = doc.y;
    doc.fill(MUTED).text(T(label), 40, y, { width: lw });
    doc.font("Helvetica-Bold").fill("#111827").text(T(value), 40 + lw + 8, y, { width: vw });
    doc.y = y + h + 3;
    doc.moveTo(40, doc.y - 1).lineTo(40 + W, doc.y - 1).lineWidth(0.5).strokeColor(RULE).stroke();
  };

  // header
  doc.rect(0, 0, doc.page.width, 92).fill(NAVY);
  doc.font("Helvetica-Bold").fontSize(18).fill("#ffffff").text("Approved solar design", 40, 26, { width: W - 90 });
  doc.font("Helvetica").fontSize(10).fill("#cbd5e1").text(T(`${f.designId} · ${f.projectCode} · design version ${f.version} · ${f.customer}`), 40, 52, { width: W - 90 });
  const qr = await QRCode.toBuffer(link, { margin: 1, width: 160 });
  doc.image(qr, 40 + W - 70, 14, { width: 66 });
  doc.y = 108;
  doc.font("Helvetica").fontSize(9).fill(MUTED).text(T(`3D design, approval video and everything below, without a sign-in: ${link}`), 40, doc.y, { width: W, link });

  heading("Approval");
  if (f.approval) {
    row("Approved by", f.approval.name);
    row("Approved at", formatIST(new Date(f.approval.at), { dateStyle: "medium", timeStyle: "short" }));
    row("How", "On a recorded video with an OTP to the customer's mobile");
    row("Approval record", f.approval.recordHash);
    row("Customer's words", f.approval.consent);
  } else row("Approval", "Recorded in the portal");

  heading("System designed");
  const top: [string, string | null][] = [
    ["Capacity", f.capacityKw != null ? `${f.capacityKw} kWp` : null],
    ["Panels", [f.panelCount != null ? `${f.panelCount} ×` : null, f.module].filter(Boolean).join(" ") || null],
    ["Inverter", f.inverter],
    ["Structure", f.structure],
    ["Yearly generation", f.annualKwh != null ? `about ${f.annualKwh.toLocaleString("en-IN")} kWh with regular cleaning (conservative estimate, not a guarantee)` : null],
  ];
  top.forEach(([l, v]) => v && row(l, v));
  f.structures.forEach((s, i) => row(i ? "" : "Structure tables", s));
  f.system.filter((r) => !["System size", "Panels", "Inverter", "Structure"].includes(r.label)).forEach((r) => row(r.label, r.value));

  const el = f.electrical;
  if (el) {
    if (el.params.length) { heading("Electrical parameters"); el.params.forEach((r) => row(r.label, r.value)); }
    if (el.mppts.length) { heading("Strings and MPPT"); el.mppts.forEach((r) => row(r.label, r.value)); }
    if (el.cables.length) { heading("Cables"); el.cables.forEach((r) => row(r.label, r.value)); }
    if (el.protection.length) { heading("Protection"); el.protection.forEach((r) => row(r.label, r.value)); }
    if (el.earthing.length) { heading("Earthing"); el.earthing.forEach((r) => row(r.label, r.value)); }
    if (el.losses.length) {
      heading("Losses: from sunlight on the panels to units at the meter");
      const cx = [40, 300, 350];
      const line = (a: string, b: string, c: string, bold = false, color = "#111827") => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.8);
        const h = Math.max(doc.heightOfString(T(a), { width: 254 }), doc.heightOfString(T(c), { width: 40 + W - 350 }), 11);
        room(h + 4); const y = doc.y;
        doc.fill(color).text(T(a), cx[0], y, { width: 254 }); doc.text(T(b), cx[1], y, { width: 44, align: "right" }); doc.fill(MUTED).text(T(c), cx[2], y, { width: 40 + W - 350 });
        doc.y = y + h + 3; doc.moveTo(40, doc.y - 1).lineTo(40 + W, doc.y - 1).lineWidth(0.5).strokeColor(RULE).stroke();
      };
      line("Loss", "%", "How it comes about", true, MUTED);
      for (const l of el.losses) line(l.label, l.pct < 0 ? `+${Math.abs(l.pct)}` : String(l.pct), l.inTotal ? l.note : `${l.note} (not added again in the total)`);
      line("All losses together (combined)", String(el.totalLossPct), "Each loss applies to what is left after the ones before it", true);
    }
    const g = el.generation;
    if (g) {
      heading("Generation estimate (conservative)");
      row("Cleaned every 1–2 weeks", `about ${g.cleaned.toLocaleString("en-IN")} kWh a year (${g.perKwp.toLocaleString("en-IN")} kWh per kWp)`);
      row("Never cleaned", `about ${g.notCleaned.toLocaleString("en-IN")} kWh a year (${Math.round((1 - g.notCleaned / Math.max(1, g.cleaned)) * 100)} % less)`);
      const cx = [40, 130, 250, 370];
      doc.font("Helvetica-Bold").fontSize(8.8).fill(MUTED); room(14);
      let y = doc.y; ["Month", "Cleaned (kWh)", "Not cleaned (kWh)", "Dust loss if not cleaned"].forEach((h, i) => doc.text(h, cx[i], y, { width: 115 }));
      doc.y = y + 12;
      for (const mo of g.months) {
        doc.font("Helvetica").fontSize(8.8).fill("#111827"); room(13); y = doc.y;
        doc.text(mo.month, cx[0], y); doc.text(mo.cleaned.toLocaleString("en-IN"), cx[1], y); doc.text(mo.notCleaned.toLocaleString("en-IN"), cx[2], y);
        doc.fill(mo.dustPct >= 15 ? "#b45309" : "#111827").text(`${mo.dustPct} %`, cx[3], y);
        doc.y = y + 12;
      }
    }
    room(110); heading("Please note: estimates, not final figures");
    for (const c of el.caveats) {
      doc.font("Helvetica").fontSize(9); const h = doc.heightOfString(T(c), { width: W - 12 }); room(h + 6);
      const y = doc.y; doc.fill(SUN).text("•", 40, y); doc.fill("#111827").text(T(c), 52, y, { width: W - 12 }); doc.y = y + h + 4;
    }
  }

  if (f.bom.length) {
    heading("Bill of materials");
    doc.font("Helvetica-Bold").fontSize(9).fill(MUTED);
    const cols = [40, 210, 440, 490];
    room(16); let y = doc.y;
    ["Item", "Specification", "Qty", "Unit"].forEach((h, i) => doc.text(h, cols[i], y, { width: (cols[i + 1] ?? 40 + W) - cols[i] - 6 }));
    doc.y = y + 13;
    for (const b of f.bom) {
      doc.font("Helvetica").fontSize(9).fill("#111827");
      const h = Math.max(doc.heightOfString(T(b.spec), { width: 224 }), doc.heightOfString(T(b.item), { width: 164 }), 11);
      room(h + 4); y = doc.y;
      doc.text(T(b.item), cols[0], y, { width: 164 }); doc.text(T(b.spec), cols[1], y, { width: 224 });
      doc.text(String(b.qty), cols[2], y, { width: 44 }); doc.text(T(b.unit), cols[3], y, { width: 60 });
      doc.y = y + h + 3; doc.moveTo(40, doc.y - 1).lineTo(40 + W, doc.y - 1).lineWidth(0.5).stroke(RULE);
    }
  }

  if (survey) {
    for (const s of survey.sections) { heading(`Site survey: ${s.title.toLowerCase()}`); s.rows.forEach((r) => row(r.label, r.value)); }
    if (survey.notes.length) { heading("Site survey: notes"); survey.notes.forEach((r) => row(r.label, r.value)); }
    if (survey.media) { room(20); doc.moveDown(0.3); doc.font("Helvetica").fontSize(9).fill(MUTED).text(T(`Photos and videos: ${survey.media}.`), 40, doc.y, { width: W }); }
  } else {
    heading("Site survey");
    doc.font("Helvetica").fontSize(9.5).fill(MUTED).text("The survey could not be read from PVERP when this package was made; it stays in PVERP.", 40, doc.y, { width: W });
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // the footer sits in the margin; without this pdfkit starts a new page for it
    doc.font("Helvetica").fontSize(8).fill(MUTED).text(T(`Evergreen Solar · ${f.designId} · version ${f.version} · page ${i + 1} of ${pages.count}`), 40, doc.page.height - 30, { width: W, align: "center", lineBreak: false });
  }
  doc.end();
  return done;
}
