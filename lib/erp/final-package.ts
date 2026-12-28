// The approved design, as PVERP's sales team needs it: what was designed (panels, inverter, structure with its
// tiers, BOM), how the customer approved it (time, record hash, approval video), and the site survey's written
// details. Made once at approval (job erp_final) into deliverables.pkg and a "final design package" PDF; shown on
// the public approved-design page (/d/<publicToken>) that PVERP opens without a sign-in.
import { shadeView } from "@/lib/energy/shade-view";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Approval, DesignVersion, Project } from "@prisma/client";
import { directionText, projectDetails, versionLayout } from "@/lib/details";
import { addressCustomer } from "@/lib/notify/address";
import { compassPoint } from "@/lib/scene/sun";
import type { Layout } from "@/lib/scene/layout";
import type { Design } from "@/lib/design/types";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import { stringsNote, systemSize } from "@/lib/engineering/size";
import type { EnergyAssumptions, EnergyEstimate } from "@/lib/energy/model";
import { chainFactor, p90Factor, PXX_P99_NOTE, PXX_PR_NOTE, pxxRows, type LossKey, type LossStep } from "@/lib/energy/losschain";
import { pdfText } from "@/lib/report/engineering";
import { stringsText } from "@/lib/engineering/ratings";
import { formatIST } from "@/lib/time";
import type { PverpView } from "./pverp-view";
import "@/lib/report/pdf"; // registers pdfkit's standard fonts (bundled hosts cannot find them on disk)

export interface Row { label: string; value: string }
export interface Section { title: string; rows: Row[] }

export interface PackageFacts {
  designId: string; projectCode: string; version: number; customer: string; address: string;
  capacityKw: number | null; panelCount: number | null;
  /** When the strings do not hold every panel: "6 of 7 panels in strings · 3.69 kWp" (the units a year are for these). */
  stringsNote?: string;
  /** The kWp in the strings, given only with that note: units a year ÷ this = the specific yield. */
  capacityInStringsKw?: number;
  /** Units a year: P50, expected in an average year (the design's figure for the kWp in strings). */
  annualKwh: number | null;
  /** Poor year, 1 in 10 (P90), units a year; performance ratio. Absent in older packages. */
  annualP90Kwh?: number | null;
  performanceRatio?: number | null;
  /** Set when the figures were converted from an older model revision (re-process the design for final figures). */
  migratedFrom?: number | null;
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
  /** All losses in the total combined (multiplied), %: from the sunlight on the panel plane to the meter (1 − PR). */
  totalLossPct: number;
  generation: {
    /** kWh a year with the panels cleaned every 1–2 weeks: P50, expected in an average year (the figure we quote). */
    cleaned: number; notCleaned: number; perKwp: number;
    /** Poor year, 1 in 10 (P90), kWh a year, and the performance ratio. Absent in older packages. */
    p90?: number; performanceRatio?: number | null;
    /** P50, P75, P90, P95 and P99: kWh a year and the performance ratio of each. Absent in older packages. */
    pxx?: { key: string; kwh: number; pr: number | null }[];
    /** Units lost to shade, % of what the system would make without it: year and worst month, strings counted as wired. Absent in older packages. */
    shade?: { yearPct: number; worstMonth: string; worstPct: number };
    months: { month: string; cleaned: number; notCleaned: number; dustPct: number }[];
  } | null;
  /** Why the figures are an estimate and not a promise. */
  caveats: string[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const r1 = (x: number) => Math.round(x * 10) / 10;
/** kWp to the watt, as the system size is shown everywhere (3.69, 4.305). */
const kwp2 = (x: number) => Math.round(x * 1000) / 1000;

/** Loss rows of the package, by chain step (customer-readable; every step once, shade once). */
const ERP_LABEL: Partial<Record<LossKey, string>> = {
  farShade: "Far shading / horizon",
  nearShade: "Shade on the panels (3D model, panel by panel)",
  iam: "Reflection at the glass (incidence angle)",
  soiling: "Dust with regular cleaning",
  bifacial: "Rear-side gain (bifacial)",
  irrLevel: "Low light (weak sun)",
  temperature: "Panel temperature",
  spectral: "Spectral correction",
  shadeElec: "String effect of shade (series wiring)",
  quality: "Module quality (power tolerance)",
  lid: "First-year settling of the panels (LID)",
  mismatch: "Module mismatch",
  mismatchStrings: "Mismatch between strings / directions",
  dcOhmic: "DC cables (over the year)",
  invEff: "Inverter conversion",
  invClip: "Inverter clipping (output above its rating)",
  invVoltage: "String voltage (start-up, MPPT range)",
  invThreshold: "Inverter power threshold",
  invNight: "Inverter night consumption",
  acOhmic: "AC cable (over the year)",
  unavailability: "Grid outages and downtime",
};
const ERP_NOTE: Partial<Record<LossKey, string>> = {
  nearShade: "Ray-traced through the year from the 3D model: parapet, tank, stair room, trees, neighbours (direct and sky light)",
  soiling: "Cleaned every 1–2 weeks; without cleaning see the monthly table (15–24 % in the dry months)",
  temperature: "Hot panels make less power (PVsyst thermal model)",
  lid: "Panels settle a little in their first weeks in the sun",
  unavailability: "Grid outages, voltage trips of the inverter and maintenance, about 7 days a year",
};
/** Steps listed only when they do something (the chain keeps them, at 0). */
const ONLY_IF_ANY = new Set<LossKey>(["farShade", "spectral", "bifacial", "shadeElec", "quality", "mismatchStrings", "invVoltage", "invThreshold", "invNight"]);

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Why the figures are an estimate: dust from the estimate's soiling setting, P50 / P90, a converted estimate. */
export function generationCaveats(o: { assumptions?: Partial<EnergyAssumptions> | null; p90Pct?: number | null; migratedFrom?: number | null; degradationPctYr?: number | null; stringEffect?: boolean } = {}): string[] {
  const a = o.assumptions ?? {};
  const clean = a.soilingCleanPct ?? 3;
  const cm = a.soilingCleanMonthlyPct?.length ? a.soilingCleanMonthlyPct : null;
  const dirty = a.soilingDirtyPct?.length ? a.soilingDirtyPct : null;
  const worst = dirty ? dirty.indexOf(Math.max(...dirty)) : -1;
  const p90Pct = o.p90Pct ?? Math.round((1 - p90Factor(a.uncertainty)) * 1000) / 10;
  return [
    "These are engineering estimates, not final or guaranteed figures. Real generation depends on the weather of each year, dust, grid availability and upkeep.",
    `Dust: with cleaning every 1–2 weeks we allow about ${clean} % over the year${cm ? ` (${Math.min(...cm)}–${Math.max(...cm)} % by month: pre-monsoon dust, monsoon rain)` : ""}. Panels left uncleaned lose 15–20 % in the dry months${dirty && worst >= 0 ? ` (up to about ${dirty[worst]} % in ${MONTH_NAMES[worst]})` : ""}, more near roads, construction or industry; a single season without cleaning can cost more than every other loss together.`,
    `Shade on one panel pulls down its whole string (panels in series carry one current)${o.stringEffect === false ? "" : "; the string effect is counted above"}. New shade (a new building, tree growth, a water tank, clothes lines) lowers generation further.`,
    `The yearly figure is P50: the expected generation of an average year, so half of all years give more and half less. In a poor year, 1 in 10 (P90), expect about ${p90Pct} % less (weather from year to year and the uncertainty of the weather data and the model). There is no hidden margin. The first-year settling of the panels (LID), cable losses and grid outages are already counted; panels then age about ${o.degradationPctYr ?? a.degradationPctYr ?? 0.5} % a year.`,
    ...(o.migratedFrom ? ["Figures converted from the older model; re-process the design for final figures."] : []),
  ];
}

/** The caveats with the default assumptions (kept for older callers). */
export const GENERATION_CAVEATS = generationCaveats();

/**
 * Electrical parameters, the loss list and the generation for the package. `estimate` should be the final estimate
 * (lib/engineering/yield.ts finalEstimate: per kWp, with the design's loss chain) and `adjusted` its units a year
 * (P50); the losses then come from its chain, every step once.
 */
export function electricalOf(o: { eng: { design: EngineeringDesign; result: EngineeringResult } | null; estimate: EnergyEstimate | null; kwp: number | null; adjusted: number | null; p90?: number | null; pxx?: boolean }): Electrical | null {
  const { eng, estimate: e } = o;
  if (!eng && !e) return null;
  const r = eng?.result, d = eng?.design, a = e?.assumptions;
  const params: Row[] = [], mppts: Row[] = [], cables: Row[] = [], protection: Row[] = [], earthing: Row[] = [];
  if (r && d) {
    const inv = d.inverter;
    params.push(
      { label: "DC capacity", value: `${kwp2(r.dcKwp)} kWp (${r.panelsUsed} × ${d.module.wp} Wp)` },
      { label: "AC capacity", value: `${r1(r.acKw)} kW (${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${inv.acKw} kW, ${inv.phase === 3 ? "three phase" : "single phase"})` },
      { label: "DC/AC ratio", value: r.dcAcRatio.toFixed(2) },
      { label: "Inverter DC window", value: `MPPT ${inv.mpptMinV}–${inv.mpptMaxV} V, start ${inv.startV} V, max ${inv.maxDcV} V, ${inv.mpptCount} MPPT, ${inv.effPct} % efficiency` },
      { label: "Panels per string", value: `${r.stringRange.min}–${r.stringRange.max} allowed, ${r.stringRange.rec} recommended` },
    );
    if (d.module.voc != null) params.push({ label: "Module", value: `Voc ${d.module.voc} V, Vmp ${d.module.vmp} V, Isc ${d.module.isc} A, Imp ${d.module.imp} A, ${d.module.tkPmax} %/°C` });
    for (const m of r.mppts.filter((x) => x.strings > 0)) {
      const n = inv.mpptCount || 1;
      mppts.push({ label: `${d.inverterCount > 1 ? `Inverter ${Math.floor(m.index / n) + 1} · ` : ""}MPPT ${(m.index % n) + 1}`, value: `${m.strings} string${m.strings > 1 ? "s" : ""}${stringsText(d, m, " × ", r.oldRatings).includes("+") ? `: ${stringsText(d, m)} panels` : ` × up to ${m.seriesMax} panels`} · ${kwp2(m.kwp)} kWp · Voc ${Math.round(m.vocCold)} V at the coldest morning · Vmp ${Math.round(m.vmpHot)}–${Math.round(m.vmpCold)} V · ${r1(m.impTotal)} A (Isc ${r1(m.iscTotal)} A)${m.fuseA ? ` · ${m.fuseA} A string fuses` : ""} · ${m.isolatorA} A isolator` });
    }
    for (const c of r.cables) cables.push({ label: c.label, value: [c.spec || `${c.mm2} mm²`, c.lengthM > 0 ? `${c.lengthM} m` : null, c.designA > 0 ? `${r1(c.designA)} A design current, ${c.lengthM > 0 ? `${c.dropPct.toFixed(2)} % voltage drop at full sun` : "voltage drop not worked out (length not entered)"}` : null].filter(Boolean).join(", ") });
    const pr = r.protection;
    protection.push(...rows([["DC surge protection", pr.dcSpd], ["AC surge protection", pr.acSpd], ["AC breaker", pr.acMcb], ["Common AC breaker", pr.acMain], ["DC isolator", pr.dcIsolator], ["Residual current", pr.rccb], ["String fuses", pr.fuses],
      ["Battery breaker", pr.batteryBreaker], ["Backup breaker", pr.backupMcb], ["Backup residual current", pr.backupRccb], ["Bypass changeover", pr.changeover]]));
    for (const x of r.earthing) earthing.push({ label: x.pit, value: `${x.purpose}: ${x.connects.join(", ")} (${x.conductor})` });
  }
  const losses: LossRow[] = [];
  // the loss chain: the final estimate's (the design's), else the result's own; every step once
  const chain: LossStep[] = e?.lossChain?.length ? e.lossChain : r?.chain?.length ? r.chain : [];
  if (chain.length) {
    for (const s of chain) {
      if (s.kind === "level" || (ONLY_IF_ANY.has(s.key) && Math.abs(s.pct) < 0.005)) continue;
      const lossPct = (1 - chainFactor(s)) * 100; // gains negative
      const plain = s.key === "nearShade" || s.key === "soiling" || s.key === "unavailability";
      losses.push({ label: ERP_LABEL[s.key] ?? s.label, pct: r1(lossPct), note: (plain ? ERP_NOTE[s.key] : s.note || ERP_NOTE[s.key]) ?? "", inTotal: true });
    }
  } else {
    // an estimate without a chain (older figures): the design's loss list, shade once
    const designShade = (r?.losses ?? []).some((l) => /shad/i.test(l.label) && !/string/i.test(l.label));
    if (e && e.annual.noShade > 0 && !designShade) losses.push({ label: "Shade on the panels (3D model, panel by panel)", pct: r1((1 - e.annual.clean / e.annual.noShade) * 100), note: "Ray-traced through the year from the 3D model: parapet, tank, stair room, trees, neighbours", inTotal: true });
    if (a && !(r?.losses ?? []).some((l) => /dust/i.test(l.label))) losses.push({ label: "Dust with regular cleaning", pct: a.soilingCleanPct, note: "Cleaned every 1–2 weeks; without cleaning see the monthly table (15–24 % in the dry months)", inTotal: true });
    for (const l of r?.losses ?? []) losses.push({ label: l.label, pct: r1(l.pct), note: l.note, inTotal: true });
    if (!r && a) losses.push({ label: "Inverter", pct: r1(100 - a.inverterEffPct), note: `${a.inverterEffPct} % inverter efficiency; temperature is inside the hourly model`, inTotal: true });
    if (a?.otherLossPct) losses.push({ label: "Other losses", pct: a.otherLossPct, note: "Cable energy loss, first-year degradation (LID), grid outages and inverter trips, downtime", inTotal: true });
    if (!r && a?.marginPct) losses.push({ label: "Allowance for a weak year (older estimate)", pct: a.marginPct, note: "Older estimates held this allowance; re-process the design for the P50 figure", inTotal: true });
  }
  // the total from the chain itself (= 1 − PR), not from the rows rounded to 0.1 %
  const start = chain.find((s) => s.key === "globInc")?.value, end = chain.find((s) => s.key === "eGrid")?.value;
  const keep = start && end ? end / start : losses.filter((l) => l.inTotal).reduce((k, l) => k * (1 - l.pct / 100), 1);
  let generation: Electrical["generation"] = null;
  const kwp = r?.dcKwp ?? o.kwp;
  let p90Pct: number | null = null;
  const sv = shadeView(e);
  if (e && kwp) {
    const cleaned = o.adjusted ?? e.annual.clean * kwp;
    const k = e.annual.clean > 0 ? cleaned / (e.annual.clean * kwp) : 1;
    const k90 = o.p90 != null && cleaned > 0 ? o.p90 / cleaned : e.annual.p90 && e.annual.clean > 0 ? e.annual.p90 / e.annual.clean : p90Factor(a?.uncertainty);
    p90Pct = Math.round((1 - k90) * 1000) / 10;
    generation = {
      cleaned: Math.round(cleaned), notCleaned: Math.round(e.annual.dirty * kwp * k), perKwp: Math.round(cleaned / kwp),
      p90: Math.round(cleaned * k90), performanceRatio: Number.isFinite(e.performanceRatio) ? Math.round(e.performanceRatio * 1000) / 1000 : null,
      ...(o.pxx ? { pxx: pxxRows(e, a?.uncertainty).map((x) => ({ key: x.key, kwh: x.key === "P90" ? Math.round(cleaned * k90) : Math.round(cleaned === Math.round(e.annual.clean * kwp) ? x.perKwp * kwp : cleaned * x.ofP50), pr: x.pr })) } : {}),
      ...(sv?.electrical ? { shade: { yearPct: sv.yearPct, worstMonth: MONTHS[sv.worst.month - 1], worstPct: sv.worst.pct } } : {}),
      months: e.months.map((m, i) => ({ month: MONTHS[i], cleaned: Math.round(m.clean * kwp * k), notCleaned: Math.round(m.dirty * kwp * k), dustPct: e.assumptions.soilingDirtyPct[i] ?? 0 })),
    };
  }
  const stringEffect = losses.some((l) => /string effect/i.test(l.label)) || !!r?.stringShade;
  const caveats = generationCaveats({ assumptions: a, p90Pct, migratedFrom: e?.migratedFrom ?? null, stringEffect, degradationPctYr: e?.aging && e.aging.length > 1 ? Math.round((1 - e.aging[1].factor / e.aging[0].factor) * 10000) / 100 : null });
  return { params, mppts, cables, protection, earthing, losses, totalLossPct: r1((1 - keep) * 100), generation, caveats };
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
    lines.push(`${layout.structureType}${layout.tables ? `, ${layout.tables} panel table${layout.tables > 1 ? "s" : ""}` : ""}, ${(layout.directions?.length ?? 0) > 1 ? directionText(layout) : `${layout.tiltDeg}° tilt facing ${compassPoint(layout.azimuthDeg)}`}`);
  }
  return lines;
}

export function packageFacts(o: {
  designId: string; project: Project; version: DesignVersion; approval: Approval | null; consent: string | null;
  eng: { design: EngineeringDesign; result: EngineeringResult } | null; annualKwh: number | null; electrical?: Electrical | null;
  annualP90Kwh?: number | null; performanceRatio?: number | null; migratedFrom?: number | null;
}): PackageFacts {
  const { project: p, version: v, eng } = o;
  const layout = versionLayout(p, v);
  const d = eng?.design;
  const studio = v.designJson as unknown as Design | null;
  // the size the customer approved, as on every page (lib/engineering/size.ts); the units are for the kWp in the strings
  const s = systemSize(p, v), note = stringsNote(s);
  return {
    designId: o.designId, projectCode: p.code, version: v.number, customer: addressCustomer(p), address: p.address,
    capacityKw: s.kwp ?? eng?.result.dcKwp ?? null, panelCount: s.panels ?? eng?.result.panelsUsed ?? null, ...(note ? { stringsNote: note } : {}), ...(note && s.inStrings ? { capacityInStringsKw: kwp2(s.inStrings.kwp) } : {}), annualKwh: o.annualKwh,
    ...(o.annualP90Kwh != null ? { annualP90Kwh: o.annualP90Kwh } : {}),
    ...(o.performanceRatio != null ? { performanceRatio: o.performanceRatio } : {}),
    ...(o.migratedFrom ? { migratedFrom: o.migratedFrom } : {}),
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
    ["Capacity", f.capacityKw != null ? `${f.capacityKw} kWp${f.stringsNote ? ` (${f.stringsNote})` : ""}` : null],
    ["Panels", [f.panelCount != null ? `${f.panelCount} ×` : null, f.module].filter(Boolean).join(" ") || null],
    ["Inverter", f.inverter],
    ["Structure", f.structure],
    ["Yearly generation", f.annualKwh != null ? `about ${f.annualKwh.toLocaleString("en-IN")} kWh expected in an average year (P50), with regular cleaning; an estimate, not a guarantee` : null],
    ["Poor year, 1 in 10", f.annualP90Kwh != null ? `at least about ${f.annualP90Kwh.toLocaleString("en-IN")} kWh (P90)` : null],
    ["Performance ratio", f.performanceRatio != null ? f.performanceRatio.toFixed(2) : null],
    ["Note", f.migratedFrom ? "Figures converted from the older model; re-process the design for final figures." : null],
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
      line("All losses together (combined)", String(el.totalLossPct), "Each loss applies to what is left after the ones before it; from the sunlight on the panels to the meter", true);
    }
    const g = el.generation;
    if (g) {
      heading("Generation estimate (P50, average year)");
      row("Cleaned every 1–2 weeks", `about ${g.cleaned.toLocaleString("en-IN")} kWh a year (${g.perKwp.toLocaleString("en-IN")} kWh per kWp), expected in an average year (P50)`);
      if (g.p90 != null) row("Poor year, 1 in 10 (P90)", `at least about ${g.p90.toLocaleString("en-IN")} kWh a year`);
      if (g.shade) row("Lost to shade", `${g.shade.yearPct} % of the units a year, ${g.shade.worstPct} % in ${g.shade.worstMonth} (counted above)`);
      if (g.performanceRatio != null) row("Performance ratio", `${g.performanceRatio.toFixed(3)} (units at the meter ÷ sunlight on the panels × kWp)`);
      if (g.pxx) row("P50 to P99", `${g.pxx.map((x) => `${x.key} ${x.kwh.toLocaleString("en-IN")} kWh${x.pr !== null ? ` (PR ${x.pr.toFixed(3)})` : ""}`).join(" · ")}. ${PXX_PR_NOTE} ${PXX_P99_NOTE}`);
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
