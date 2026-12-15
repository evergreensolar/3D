// Single-line diagram (SLD) layout from an electrical design. Produces simple drawing primitives in a
// fixed coordinate space so the same drawing renders as SVG on screen and with pdfkit in the report.
import type { EngineeringDesign, EngineeringResult } from "./types";
import { acVolts } from "./inverter-data";

export type Pt = [number, number];
export type Tone = "pv" | "dc" | "inv" | "ac" | "grid" | "earth" | "la";
export type SymKind = "fuse" | "switch" | "spd" | "mcb" | "rccb" | "meter";
export type SldItem =
  | { type: "box"; x: number; y: number; w: number; h: number; title: string; lines: string[]; tone: Tone; dashed?: boolean }
  | { type: "wire"; pts: Pt[]; kind: "dc" | "ac" | "earth"; label?: string; labelAt?: Pt }
  | { type: "sym"; kind: SymKind; x: number; y: number; label?: string; vertical?: boolean }
  | { type: "earth"; x: number; y: number; label: string; sub: string }
  | { type: "text"; x: number; y: number; text: string; size?: number; bold?: boolean; anchor?: "start" | "middle" | "end"; color?: string };

export interface Sld { w: number; h: number; items: SldItem[] }

export const SLD_COLORS: Record<Tone | "dc" | "ac" | "earth", string> = {
  pv: "#0f1e45", dc: "#d97706", inv: "#2563eb", ac: "#0f1e45", grid: "#16a34a", earth: "#16a34a", la: "#7c3aed",
};

export function buildSld(d: EngineeringDesign, r: EngineeringResult, title?: { code?: string; customer?: string; date?: string }): Sld {
  const inv = d.inverter, m = d.module, nInv = Math.max(1, d.inverterCount);
  const items: SldItem[] = [];
  const used = r.mppts.filter((x) => x.strings > 0);
  const ROW = 112, TOP = 70;
  const rows = Math.max(1, used.length);
  const W = 1500;
  const busY = TOP + rows * ROW + 40; // earth bus level
  const H = busY + 210;
  const yOf = (k: number) => TOP + k * ROW + 44;
  const fuses = !!r.protection.fuses;

  items.push({ type: "text", x: 20, y: 30, text: "Single line diagram", size: 20, bold: true });
  items.push({ type: "text", x: 20, y: 50, text: `${r.dcKwp.toFixed(2)} kWp DC · ${r.acKw} kW AC · ${r.panelsUsed} × ${m.wp} Wp · ${nInv > 1 ? `${nInv} × ` : ""}${inv.make} ${inv.model}`, size: 12, color: "#66728a" });

  // ---- PV arrays, DCDB and inverter inputs
  const DCDB = { x: 300, w: 250 }, INV = { x: 610, w: 150 };
  items.push({ type: "box", x: DCDB.x, y: TOP - 8, w: DCDB.w, h: rows * ROW + 8, title: "DCDB · IP65", lines: [], tone: "dc", dashed: true });

  used.forEach((mp, k) => {
    const y = yOf(k);
    const segs = d.mppts[mp.index].strings.filter((s) => s.segments.some((x) => x.count > 0));
    const dirs = mp.groups.map((g) => d.groups.find((x) => x.id === g)?.label ?? g).join(" + ");
    const invNo = Math.floor(mp.index / inv.mpptCount) + 1, mpNo = (mp.index % inv.mpptCount) + 1;
    items.push({
      type: "box", x: 20, y: y - 44, w: 230, h: 88, tone: "pv",
      title: `PV array · ${nInv > 1 ? `Inv ${invNo} ` : ""}MPPT ${mpNo}`,
      lines: [
        `${dirs}`,
        `${segs.length} string${segs.length > 1 ? "s" : ""} × ${mp.seriesMax} modules · ${mp.kwp.toFixed(2)} kWp`,
        `Voc(${d.site.minC}°C) ${mp.vocCold.toFixed(0)} V · Isc ${mp.iscTotal.toFixed(1)} A`,
      ],
    });
    // + and − shown as one line (single-line convention)
    let x = 250;
    items.push({ type: "wire", pts: [[x, y], [DCDB.x + 20, y]], kind: "dc", label: `${r.cables[0].mm2} mm²`, labelAt: [258, y - 6] });
    x = DCDB.x + 20;
    if (fuses) { items.push({ type: "sym", kind: "fuse", x: x + 25, y, label: `${mp.fuseA ?? ""} A gPV` }); }
    items.push({ type: "wire", pts: [[x, y], [DCDB.x + 95, y]], kind: "dc" });
    items.push({ type: "sym", kind: "switch", x: DCDB.x + 110, y, label: `${mp.isolatorA} A` });
    items.push({ type: "wire", pts: [[DCDB.x + 125, y], [INV.x, y]], kind: "dc" });
    // SPD to the DC earth bus
    const sx = DCDB.x + 185;
    items.push({ type: "wire", pts: [[sx, y], [sx, y + 18]], kind: "dc" });
    items.push({ type: "sym", kind: "spd", x: sx, y: y + 30, label: "SPD II", vertical: true });
    items.push({ type: "wire", pts: [[sx, y + 42], [sx, busY]], kind: "earth" });
    // module frames / structure to the DC earth bus
    items.push({ type: "wire", pts: [[40 + k * 10, y + 44], [40 + k * 10, busY]], kind: "earth" });
    items.push({ type: "text", x: INV.x - 8, y: y - 6, text: `MPPT ${mpNo}`, size: 10, anchor: "end", color: "#66728a" });
  });

  // ---- inverters
  const invRows: { y0: number; y1: number; mid: number; no: number }[] = [];
  for (let i = 0; i < nInv; i++) {
    const ks = used.map((mp, k) => ({ mp, k })).filter(({ mp }) => Math.floor(mp.index / inv.mpptCount) === i).map(({ k }) => k);
    if (!ks.length) continue;
    const y0 = yOf(ks[0]) - 44, y1 = yOf(ks[ks.length - 1]) + 44;
    invRows.push({ y0, y1, mid: (y0 + y1) / 2, no: i + 1 });
    items.push({
      type: "box", x: INV.x, y: y0, w: INV.w, h: y1 - y0, tone: "inv", title: `Inverter${nInv > 1 ? ` ${i + 1}` : ""}`,
      lines: [inv.make, inv.model, `${inv.acKw} kW · ${inv.phase === 1 ? "1-ph" : "3-ph"}`, `${inv.mpptCount} MPPT · η ${inv.effPct}%`],
    });
    items.push({ type: "wire", pts: [[INV.x + INV.w / 2, y1], [INV.x + INV.w / 2, busY + 70]], kind: "earth" });
  }

  // ---- ACDB, meters, grid
  const AC = { x: 800, w: 190 };
  const top = Math.min(...invRows.map((x) => x.y0)), bot = Math.max(...invRows.map((x) => x.y1));
  items.push({ type: "box", x: AC.x, y: top - 8, w: AC.w, h: Math.max(100, bot - top + 16), title: "ACDB · IP65", lines: [], tone: "ac", dashed: true });
  const outY = (top + bot) / 2;
  invRows.forEach((ir) => {
    items.push({ type: "wire", pts: [[INV.x + INV.w, ir.mid], [AC.x + 20, ir.mid]], kind: "ac", label: `${r.cables[1].mm2} mm² ${d.acCable === "al" ? "Al" : "Cu"}`, labelAt: [INV.x + INV.w + 8, ir.mid - 6] });
    items.push({ type: "sym", kind: "mcb", x: AC.x + 40, y: ir.mid, label: r.protection.acMcb.split(" MCB ")[1]?.split(",")[0] ?? "MCB" });
    items.push({ type: "wire", pts: [[AC.x + 55, ir.mid], [AC.x + 90, ir.mid], [AC.x + 90, outY]], kind: "ac" });
  });
  items.push({ type: "wire", pts: [[AC.x + 90, outY], [AC.x + 110, outY]], kind: "ac" });
  items.push({ type: "sym", kind: "rccb", x: AC.x + 125, y: outY, label: "RCCB" });
  items.push({ type: "wire", pts: [[AC.x + 140, outY], [AC.x + AC.w + 55, outY]], kind: "ac" });
  const ax = AC.x + 162;
  items.push({ type: "wire", pts: [[ax, outY], [ax, outY + 18]], kind: "ac" });
  items.push({ type: "sym", kind: "spd", x: ax, y: outY + 30, label: "SPD II", vertical: true });
  items.push({ type: "wire", pts: [[ax, outY + 42], [ax, busY + 70]], kind: "earth" });
  // ACDB → generation meter → MCB → AC busbar (home load) ← main switch ← consumption (net) meter ← DISCOM
  const gx = AC.x + AC.w + 75;
  items.push({ type: "sym", kind: "meter", x: gx, y: outY, label: "Generation meter" });
  items.push({ type: "wire", pts: [[gx + 20, outY], [gx + 50, outY]], kind: "ac" });
  const mx = gx + 65;
  items.push({ type: "sym", kind: "mcb", x: mx, y: outY, label: `${r.protection.acMcb.split(" MCB ")[1]?.split(",")[0] ?? "MCB"}` });
  const bx = mx + 60;
  items.push({ type: "wire", pts: [[mx + 15, outY], [bx, outY]], kind: "ac" });
  // busbar: heavy vertical bar
  items.push({ type: "wire", pts: [[bx, outY - 34], [bx, outY + 34]], kind: "ac" });
  items.push({ type: "wire", pts: [[bx + 2, outY - 34], [bx + 2, outY + 34]], kind: "ac" });
  items.push({ type: "text", x: bx, y: outY - 42, text: "AC busbar", size: 9.5, anchor: "middle", color: "#334155" });
  items.push({ type: "wire", pts: [[bx, outY + 34], [bx, outY + 62]], kind: "ac" });
  items.push({ type: "box", x: bx - 48, y: outY + 62, w: 96, h: 44, tone: "ac", title: "Home load", lines: ["House DB"] });
  const sx2 = bx + 55;
  items.push({ type: "wire", pts: [[bx + 2, outY], [sx2 - 15, outY]], kind: "ac" });
  items.push({ type: "sym", kind: "switch", x: sx2, y: outY, label: "Main switch" });
  const nx = sx2 + 60;
  items.push({ type: "wire", pts: [[sx2 + 15, outY], [nx - 20, outY]], kind: "ac" });
  items.push({ type: "sym", kind: "meter", x: nx, y: outY, label: "Net meter (bi-dir.)" });
  items.push({ type: "wire", pts: [[nx + 20, outY], [nx + 45, outY]], kind: "ac" });
  items.push({ type: "box", x: nx + 45, y: outY - 40, w: 86, h: 80, tone: "grid", title: "Grid", lines: ["DISCOM LT", `${acVolts(inv)} V`, "50 Hz"] });

  // ---- earth buses and pits
  items.push({ type: "wire", pts: [[30, busY], [DCDB.x + DCDB.w - 20, busY]], kind: "earth", label: `DC earth bus · ${earthTxt(r.cables[2])}`, labelAt: [DCDB.x - 140, busY - 6] });
  items.push({ type: "wire", pts: [[DCDB.x + 60, busY], [DCDB.x + 60, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: DCDB.x + 60, y: busY + 110, label: "E1 · DC earth", sub: "Module frames, structure, DC SPD" });
  items.push({ type: "wire", pts: [[INV.x + INV.w / 2, busY + 70], [ax, busY + 70]], kind: "earth", label: `AC earth bus · ${earthTxt(r.cables[3])}`, labelAt: [INV.x + INV.w / 2 + 10, busY + 64] });
  items.push({ type: "wire", pts: [[INV.x + INV.w + 40, busY + 70], [INV.x + INV.w + 40, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: INV.x + INV.w + 40, y: busY + 110, label: "E2 · AC earth", sub: "Inverter body, ACDB, AC SPD" });
  // lightning arrester with its own pit
  const lx = 140;
  items.push({ type: "box", x: lx - 68, y: busY + 20, w: 136, h: 46, tone: "la", title: "Lightning arrester", lines: [d.earthing.laType === "ese" ? "ESE on mast" : "1 m Cu spike"] });
  items.push({ type: "wire", pts: [[lx, busY + 66], [lx, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: lx, y: busY + 110, label: "E3 · LA earth", sub: `Own down conductor · ${earthTxt(r.cables[4])}` });

  // ---- title block / notes
  const tbx = W - 330, tby = H - 92;
  items.push({ type: "box", x: tbx, y: tby, w: 310, h: 80, tone: "pv", title: title?.code ? `${title.code}${title.customer ? ` · ${title.customer}` : ""}` : "Evergreen Solar", lines: [
    `${r.dcKwp.toFixed(2)} kWp grid-tied rooftop PV · ${title?.date ?? ""}`,
    "Evergreen Solar · Design Portal",
    "Verify on site before construction",
  ] });
  // legend
  ([["dc", "DC (+/−)"], ["ac", "AC"], ["earth", "Protective earth"]] as const).forEach(([k, t], i) => {
    const lx0 = 20 + i * 150;
    items.push({ type: "wire", pts: [[lx0, H - 36], [lx0 + 30, H - 36]], kind: k });
    items.push({ type: "text", x: lx0 + 38, y: H - 32, text: t, size: 10, color: "#334155" });
  });
  items.push({ type: "text", x: 20, y: H - 14, text: "Notes: earth pits are chemical electrodes (IS 3043), each ≤ 5 Ω, tested and recorded at commissioning. Cable sizes for ≤ 1.5 % voltage drop.", size: 10, color: "#66728a" });
  return { w: W, h: H, items };
}

/** Renders the SLD to an SVG string (used by the PDF fallback and for downloads). */
export function sldSvgString(s: Sld) {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const parts: string[] = [];
  for (const it of s.items) parts.push(svgItem(it, esc));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}" font-family="Helvetica, Arial, sans-serif">${parts.join("")}</svg>`;
}

function svgItem(it: SldItem, esc: (t: string) => string): string {
  switch (it.type) {
    case "text":
      return `<text x="${it.x}" y="${it.y}" font-size="${it.size ?? 11}" font-weight="${it.bold ? 700 : 400}" text-anchor="${it.anchor ?? "start"}" fill="${it.color ?? "#0f1e45"}">${esc(it.text)}</text>`;
    case "box": {
      const c = SLD_COLORS[it.tone];
      const lines = it.lines.map((l, i) => `<text x="${it.x + 10}" y="${it.y + 36 + i * 14}" font-size="10.5" fill="#334155">${esc(l)}</text>`).join("");
      return `<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="10" fill="${it.dashed ? "none" : "#fff"}" stroke="${c}" stroke-width="1.5" ${it.dashed ? 'stroke-dasharray="6 5"' : ""}/><text x="${it.x + 10}" y="${it.y + 19}" font-size="12" font-weight="700" fill="${c}">${esc(it.title)}</text>${lines}`;
    }
    case "wire": {
      const c = it.kind === "dc" ? SLD_COLORS.dc : it.kind === "ac" ? SLD_COLORS.ac : SLD_COLORS.earth;
      const pts = it.pts.map((p) => p.join(",")).join(" ");
      const lab = it.label && it.labelAt ? `<text x="${it.labelAt[0]}" y="${it.labelAt[1]}" font-size="9.5" fill="${c}">${esc(it.label)}</text>` : "";
      return `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="${it.kind === "earth" ? 1.3 : 2}" ${it.kind === "earth" ? 'stroke-dasharray="5 4"' : ""}/>${lab}`;
    }
    case "earth":
      return `<g stroke="${SLD_COLORS.earth}" stroke-width="2"><line x1="${it.x - 14}" y1="${it.y}" x2="${it.x + 14}" y2="${it.y}"/><line x1="${it.x - 9}" y1="${it.y + 5}" x2="${it.x + 9}" y2="${it.y + 5}"/><line x1="${it.x - 4}" y1="${it.y + 10}" x2="${it.x + 4}" y2="${it.y + 10}"/></g><text x="${it.x}" y="${it.y + 26}" font-size="11" font-weight="700" text-anchor="middle" fill="${SLD_COLORS.earth}">${esc(it.label)}</text><text x="${it.x}" y="${it.y + 39}" font-size="9.5" text-anchor="middle" fill="#66728a">${esc(it.sub)}</text>`;
    case "sym":
      return symSvg(it, esc);
  }
}

function symSvg(it: Extract<SldItem, { type: "sym" }>, esc: (t: string) => string) {
  const { x, y } = it;
  const lab = it.label ? `<text x="${it.vertical ? x + 14 : x}" y="${it.vertical ? y + 4 : y - 14}" font-size="9.5" text-anchor="${it.vertical ? "start" : "middle"}" fill="#334155">${esc(it.label)}</text>` : "";
  switch (it.kind) {
    case "fuse": return `<rect x="${x - 12}" y="${y - 5}" width="24" height="10" fill="#fff" stroke="${SLD_COLORS.dc}" stroke-width="1.5"/><line x1="${x - 12}" y1="${y}" x2="${x + 12}" y2="${y}" stroke="${SLD_COLORS.dc}"/>${lab}`;
    case "switch": return `<circle cx="${x - 15}" cy="${y}" r="2.5" fill="#0f1e45"/><line x1="${x - 15}" y1="${y}" x2="${x + 12}" y2="${y - 10}" stroke="#0f1e45" stroke-width="2"/><circle cx="${x + 15}" cy="${y}" r="2.5" fill="#0f1e45"/>${lab}`;
    case "mcb": return `<rect x="${x - 15}" y="${y - 9}" width="30" height="18" rx="3" fill="#fff" stroke="#0f1e45" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="9" text-anchor="middle" font-weight="700" fill="#0f1e45">MCB</text>${lab}`;
    case "rccb": return `<rect x="${x - 15}" y="${y - 9}" width="30" height="18" rx="3" fill="#fff" stroke="#0f1e45" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="8" text-anchor="middle" font-weight="700" fill="#0f1e45">RCCB</text>`;
    case "spd": return `<rect x="${x - 8}" y="${y - 12}" width="16" height="24" fill="#fff" stroke="#e11d48" stroke-width="1.5"/><path d="M${x + 3} ${y - 8} L${x - 3} ${y + 1} L${x + 3} ${y + 1} L${x - 3} ${y + 9}" fill="none" stroke="#e11d48" stroke-width="1.5"/>${lab}`;
    case "meter": return `<circle cx="${x}" cy="${y}" r="20" fill="#fff" stroke="#16a34a" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="10" text-anchor="middle" font-weight="700" fill="#16a34a">kWh</text><text x="${x}" y="${y + 36}" font-size="9.5" text-anchor="middle" fill="#334155">${esc(it.label ?? "")}</text>`;
  }
}

const earthTxt = (c: { mm2: number; spec: string }) => (c.spec.includes("GI") ? "19 × 3 GI strip" : `${c.mm2} mm² Cu`);
