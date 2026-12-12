// Branded quotation PDF (pdfkit, same setup as the design report): customer, system summary, component table
// with brand/spec/warranty, price breakdown, subsidy / net price, savings, terms, validity, and a clickable
// link + QR code to open the same quote in 3D. English only for now: Helvetica has no Bengali glyphs and pdfkit
// does not shape Bengali reliably (see docs/3d-quotation/README.md).
import "server-only";
import PDFDocument from "pdfkit";
import * as pdfkitModule from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import QRCode from "qrcode";
import type { Quote3D, Quote3DVersion } from "@prisma/client";
import { addressCustomer } from "@/lib/notify/address";
import { formatIST } from "@/lib/time";
import { groupIndian, type CatalogOption, type CatalogSlot, type FinanceView, type PriceResult } from "../engine";
import type { CqSettings } from "./settings";

const registerStdFonts = (pdfkitModule as unknown as { registerStdFonts?: (...f: unknown[]) => void }).registerStdFonts;
if (typeof registerStdFonts === "function") registerStdFonts(Helvetica, HelveticaBold);

const NAVY = "#0f1e45", AMBER = "#f59e0b", INK = "#111827", MUTED = "#6b7280", RULE = "#e5e7eb", GREEN = "#12833d";
const rs = (n: number) => `${n < 0 ? "-" : ""}Rs. ${groupIndian(Math.abs(Math.round(n)))}`;
const rsSigned = (n: number) => (n === 0 ? "Included" : `${n > 0 ? "+" : "-"}Rs. ${groupIndian(Math.abs(Math.round(n)))}`);
/** Helvetica (WinAnsi) cannot draw ₹ or Bengali; keep only printable Latin-1. */
const safe = (s: string | undefined | null) => (s ?? "").replace(/₹/g, "Rs. ").replace(/[≈]/g, "~").replace(/[−–—]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "").trim();

interface Snapshot { slots: CatalogSlot[]; options: CatalogOption[]; package?: { name: { en: string } }; structureDesign?: { name: { en: string }; layout?: { en: string } } | null }

export async function buildQuotePdf(o: { quote: Quote3D; version: Quote3DVersion; settings: CqSettings; link: string | null; brands: { key: string; name: string }[] }): Promise<Buffer> {
  const { quote: q, version: v, settings: s } = o;
  const r = v.result as unknown as PriceResult & { finance?: FinanceView };
  const f = r.finance;
  const snap = v.catalogSnapshot as unknown as Snapshot;
  const optionOf = (slot: string) => snap.options.find((x) => x.slotKey === slot && x.key === r.choices[slot]);
  const doc = new PDFDocument({ size: "A4", margin: 40, info: { Title: `Quotation ${q.code}`, Author: s.branding.companyName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 80;
  // Until sales approve it, every page says it is a pre-approval quotation (not final).
  const approved = !!v.finalizedAt;
  const watermark = () => {
    if (approved) return;
    const { width: pw, height: ph } = doc.page;
    doc.save();
    doc.rotate(-35, { origin: [pw / 2, ph / 2] });
    doc.font("Helvetica-Bold").fontSize(54).fillColor("#c2410c").fillOpacity(0.07).text("PRE-APPROVAL QUOTATION", 0, ph / 2 - 30, { width: pw, align: "center", lineBreak: false });
    doc.restore();
    doc.fillOpacity(1);
  };
  watermark();
  doc.on("pageAdded", watermark);

  // ---- header band
  doc.rect(0, 0, doc.page.width, 92).fill(NAVY);
  doc.fillColor("#fff").font("Helvetica-Bold").fontSize(20).text(safe(s.branding.companyName), 40, 26);
  doc.font("Helvetica").fontSize(9).fillColor("#c3cfea").text(safe([s.branding.phone, s.branding.email, s.branding.website].filter(Boolean).join("  |  ")), 40, 52);
  if (s.branding.gstin) doc.text(`GSTIN ${safe(s.branding.gstin)}`, 40, 65);
  doc.font("Helvetica-Bold").fontSize(14).fillColor(AMBER).text(approved ? "SOLAR QUOTATION" : "PRE-APPROVAL QUOTATION", 240, 26, { width: W - 200, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor("#fff").text(`${q.code}  ·  Version ${v.versionNo}${approved ? "  ·  APPROVED" : "  ·  NOT FINAL"}`, 300, 46, { width: W - 260, align: "right" });
  doc.text(`Date ${formatIST(v.createdAt, { dateStyle: "medium" })}`, 300, 59, { width: W - 260, align: "right" });
  if (q.validUntil) doc.text(`Valid until ${formatIST(q.validUntil, { dateStyle: "medium" })}`, 300, 72, { width: W - 260, align: "right" });

  // ---- pre-approval notice
  if (!approved) {
    doc.rect(0, 92, doc.page.width, 15).fill("#fff7ed");
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#c2410c").text("Pre-approval quotation template - not final. It becomes final only when Evergreen Solar's sales team approves it; prices and discounts may change until then.", 40, 96, { width: W, align: "center", lineBreak: false });
  }

  // ---- customer + QR
  let y = 112;
  doc.fillColor(MUTED).fontSize(8).font("Helvetica-Bold").text("PREPARED FOR", 40, y);
  // Salutation + name; with no salutation, just the name (addressCustomer would give "Sir/Ma'am").
  doc.fillColor(INK).fontSize(12).text(safe(q.customerSalutation === "NONE" ? q.customerName : addressCustomer(q)), 40, y + 12);
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(safe([q.customerMobile, q.customerEmail, q.address].filter(Boolean).join("  ·  ")), 40, y + 28, { width: W - 120 });
  if (o.link) {
    const png = await QRCode.toBuffer(o.link, { margin: 1, width: 180 });
    doc.image(png, 40 + W - 86, y - 4, { width: 86 });
    doc.fontSize(7).fillColor(NAVY).text("Customize your quote in 3D", 40 + W - 110, y + 84, { width: 110, align: "center", link: o.link, underline: true });
  }

  // ---- system summary
  y = 200;
  const tiles: [string, string][] = [
    ["System", `${r.kwTier} kW (${r.dcKwp} kWp DC)`],
    ["Panels", `${r.panelCount} x ${r.panelWp} Wp`],
    ["Inverter", r.inverter ? `${r.inverter.acKw} kW ${r.inverter.phase}-phase` : "-"],
    ["Building", r.floors === 0 ? "Ground floor" : `G+${r.floors}`],
  ];
  const tw = W / 4;
  tiles.forEach(([k, val], i) => {
    doc.roundedRect(40 + i * tw + 2, y, tw - 4, 44, 6).fill("#f4f6f9");
    doc.fillColor(MUTED).fontSize(7.5).font("Helvetica-Bold").text(k.toUpperCase(), 48 + i * tw, y + 8, { width: tw - 16 });
    doc.fillColor(INK).fontSize(10.5).text(safe(val), 48 + i * tw, y + 21, { width: tw - 16 });
  });

  // ---- component table
  y += 60;
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(11).text("What is included", 40, y);
  y += 18;
  const cols = [40, 175, 410, 40 + W];
  doc.fontSize(8).fillColor(MUTED).text("COMPONENT", cols[0], y).text("MAKE / SPECIFICATION / WARRANTY", cols[1], y).text("PRICE", cols[2], y, { width: cols[3] - cols[2], align: "right" });
  y += 12;
  doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
  for (const slot of [...snap.slots].sort((a, b) => a.sort - b.sort)) {
    const opt = optionOf(slot.key);
    if (!opt) continue;
    if (slot.key === "walkway" && !["TIN_SHED", "ASBESTOS"].includes(String(r.roofType ?? ""))) continue; // sheet roofs only
    const line = r.lines.find((l) => l.slotKey === slot.key);
    const brand = o.brands.find((b) => b.key === opt.brandKey)?.name;
    const desc = [opt.name.en, brand && !opt.name.en.includes(brand) ? brand : null].filter(Boolean).join(" · ");
    const design = r.structure && r.structure.optionKey === opt.key ? r.structure : null;
    const extra = slot.kind === "PANEL" ? `${r.panelCount} panels` : slot.key === "dc_cable" ? `${r.cableM} m run`
      : slot.key === "la" && r.la && r.la.metres > 0 ? `LA extender ${r.la.units} × ${r.la.unitM} m${r.la.note ? ` (${r.la.note})` : ""}`
      : design ? `Design: ${snap.structureDesign?.name.en ?? `up to ${design.maxPanels} panels`}${snap.structureDesign?.layout ? ` (${snap.structureDesign.layout.en})` : ""}` : "";
    const war = opt.warranty?.en ? `Warranty: ${opt.warranty.en}` : "";
    const text = safe([desc, extra, war].filter(Boolean).join("\n"));
    const nameH = doc.font("Helvetica-Bold").fontSize(9).heightOfString(safe(slot.name.en), { width: cols[1] - cols[0] - 8 });
    const h = Math.max(16, nameH + 6, doc.font("Helvetica").fontSize(8.5).heightOfString(text, { width: cols[2] - cols[1] - 10 }) + 6);
    if (y + h > doc.page.height - 120) { doc.addPage(); y = 50; }
    y += 4;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(safe(slot.name.en), cols[0], y, { width: cols[1] - cols[0] - 8 });
    doc.font("Helvetica").fontSize(8.5).fillColor("#374151").text(text, cols[1], y, { width: cols[2] - cols[1] - 10 });
    const amt = line?.amount ?? 0;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(line?.locked ? MUTED : amt < 0 ? GREEN : INK).text(line?.locked ? "Kit" : rsSigned(amt), cols[2], y, { width: cols[3] - cols[2], align: "right" });
    y += h;
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
  }

  // ---- price breakdown (kept together; moved to a new page only if it does not fit)
  const upgrades = r.lines.reduce((n, l) => n + l.amount, 0);
  const rows: [string, string, string?][] = [
    [`Base price for ${r.dcKwp} kWp (${safe(snap.package?.name.en ?? `${r.kwTier} kW`)})`, rs(r.basePrice)],
    ...(upgrades !== 0 ? [["Upgrades / changes", rsSigned(upgrades)] as [string, string]] : []),
    ...(r.extraPanels.amount !== 0 ? [[r.extraPanels.count > 0 ? `Installation for ${r.extraPanels.count} extra panel(s)` : `Installation: ${-r.extraPanels.count} panel(s) fewer than the package`, rsSigned(r.extraPanels.amount)] as [string, string]] : []),
    ...(r.discount ? [[`Discount (${safe(r.discount.reason)})`, `-${rs(r.discount.amount)}`] as [string, string]] : []),
    ...(r.offers ?? []).filter((o) => o.unlocked).map((o) => [`Free gift: ${safe(o.gift.en)}`, "FREE"] as [string, string]),
    [`Total ${r.tax.display === "EXCLUSIVE" ? "(excl. GST)" : "(incl. GST)"}`, rs(r.tax.display === "EXCLUSIVE" ? r.tax.exclusive : r.tax.inclusive), "bold"],
    [`GST ${r.tax.gstPct}% ${s.engine.pricesIncludeGst ? "(included)" : "(added)"}`, rs(r.tax.gst)],
    ...(r.tax.display === "EXCLUSIVE" ? [["Total incl. GST", rs(r.tax.inclusive), "bold"] as [string, string, string]] : []),
    ...(f && f.subsidy > 0 ? [["PM Surya Ghar subsidy (paid to you by the government)", `-${rs(f.subsidy)}`], ["Net cost after subsidy", rs(f.net), "bold"]] as [string, string, string?][] : []),
  ];
  const blockH = 32 + rows.reduce((n, x) => n + (x[2] ? 18 : 15), 0) + (f && s.engine.savings.enabled ? 32 : 0);
  if (y + blockH > doc.page.height - 42) { doc.addPage(); y = 50; } // bottom margin is 40
  y += 14;
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(11).text("Price", 40, y);
  y += 18;
  for (const [k, val, b] of rows) {
    doc.font(b ? "Helvetica-Bold" : "Helvetica").fontSize(b ? 11 : 9.5).fillColor(INK).text(k, 40, y, { width: W - 140 });
    doc.text(val, 40 + W - 140, y, { width: 140, align: "right" });
    y += b ? 18 : 15;
  }
  if (f && s.engine.savings.enabled) {
    y += 6;
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(
      `Estimated generation ~${groupIndian(f.monthlyUnits)} units a month (${s.engine.savings.unitsPerKwpPerDay} units/kWp/day). Saving ~${rs(f.monthlySaving)} a month at Rs. ${s.engine.savings.tariff}/unit` +
      `${f.paybackYears ? `; pays back in ~${f.paybackYears} years` : ""}.${f.emi ? ` EMI from ${rs(f.emi.monthly)}/month for ${f.emi.months} months at ${f.emi.ratePct}% (indicative).` : ""}`,
      40, y, { width: W });
    y = doc.y + 4;
  }

  // ---- terms + 3D link
  if (y > doc.page.height - 170) { doc.addPage(); y = 50; }
  y += 10;
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(10).text("Terms", 40, y);
  doc.font("Helvetica").fontSize(8.5).fillColor("#374151");
  y += 14;
  for (const term of s.branding.terms) { doc.text(`•  ${safe(term)}`, 40, y, { width: W }); y = doc.y + 2; }
  if (s.engine.subsidy.enabled) { doc.text(`•  ${safe(s.engine.subsidy.note.en)}`, 40, y, { width: W }); y = doc.y + 2; }
  if (o.link) {
    y += 8;
    doc.font("Helvetica-Bold").fillColor(NAVY).fontSize(10).text("Customize your quote in 3D: ", 40, y, { continued: true }).font("Helvetica").fillColor("#2563eb").text(o.link, { link: o.link, underline: true });
  }
  doc.fontSize(7.5).fillColor(MUTED).text(safe(`${s.branding.companyName} · ${s.branding.address}`), 40, doc.page.height - 50, { width: W, align: "center" });
  doc.end();
  return done;
}
