// Single-line diagram (SLD) layout from an electrical design. Produces simple drawing primitives in a
// fixed coordinate space so the same drawing renders as SVG on screen and with pdfkit in the report.
import type { EngineeringDesign, EngineeringResult } from "./types";
import { BATTERY_CHEM_LABEL } from "./types";
import { acVolts } from "./inverter-data";
import { breakerOf, earthSize, MAX_DROP_PCT, siteWords, stringsText } from "./ratings";

export type Pt = [number, number];
export type Tone = "pv" | "dc" | "inv" | "ac" | "grid" | "earth" | "la" | "bat";
/** dcbreaker / changeover: hybrid designs only (battery DC breaker, bypass changeover of the backup DB). */
export type SymKind = "fuse" | "switch" | "spd" | "mcb" | "rccb" | "meter" | "dcbreaker" | "changeover";
/** comm: BMS data cable (dashed), hybrid designs only. */
export type WireKind = "dc" | "ac" | "earth" | "comm";
export type SldItem =
  | { type: "box"; x: number; y: number; w: number; h: number; title: string; lines: string[]; tone: Tone; dashed?: boolean }
  | { type: "wire"; pts: Pt[]; kind: WireKind; label?: string; labelAt?: Pt }
  | { type: "sym"; kind: SymKind; x: number; y: number; label?: string; vertical?: boolean; /** Device name inside the symbol when it is not the usual one (MCCB, ELR). */ dev?: string }
  | { type: "earth"; x: number; y: number; label: string; sub: string }
  | { type: "text"; x: number; y: number; text: string; size?: number; bold?: boolean; anchor?: "start" | "middle" | "end"; color?: string };

export interface Sld { w: number; h: number; items: SldItem[] }

export const SLD_COLORS: Record<Tone | WireKind, string> = {
  pv: "#0f1e45", dc: "#d97706", inv: "#2563eb", ac: "#0f1e45", grid: "#16a34a", earth: "#16a34a", la: "#7c3aed", bat: "#0e7490", comm: "#64748b",
};
/** Colour, width and dash pattern of a wire (shared by the SVG, React and PDF renderers). */
export function wireStyle(kind: WireKind): { color: string; width: number; dash: [number, number] | null } {
  return kind === "earth" ? { color: SLD_COLORS.earth, width: 1.3, dash: [5, 4] }
    : kind === "comm" ? { color: SLD_COLORS.comm, width: 1.2, dash: [2, 3] }
    : { color: kind === "dc" ? SLD_COLORS.dc : SLD_COLORS.ac, width: 2, dash: null };
}

export function buildSld(d: EngineeringDesign, r: EngineeringResult, title?: { code?: string; customer?: string; date?: string }): Sld {
  const inv = d.inverter, m = d.module, nInv = Math.max(1, d.inverterCount);
  const items: SldItem[] = [];
  const used = r.mppts.filter((x) => x.strings > 0);
  const ROW = 112, TOP = 70;
  const rows = Math.max(1, used.length);
  const W = 1500;
  const busY = TOP + rows * ROW + 40; // earth bus level
  // hybrid / off-grid with a battery: a battery & backup band under the earth pits (an on-grid drawing is unchanged)
  const bat = r.battery && d.battery ? { res: r.battery, des: d.battery } : null;
  const offGrid = !!bat && d.systemType === "OFF_GRID";
  const H = busY + 210 + (bat ? 155 : 0);
  const yOf = (k: number) => TOP + k * ROW + 44;
  const fuses = !!r.protection.fuses;
  const br = breakerOf(r.protection.acMcb), brMain = r.protection.acMain ? breakerOf(r.protection.acMain) : br;
  const mcbSym = (b: typeof br, x: number, y: number): SldItem => ({ type: "sym", kind: "mcb", x, y, label: `${b.a} A`, ...(b.kind === "MCB" ? {} : { dev: b.kind }) });
  const relay = !/RCCB/.test(r.protection.rccb);
  const words = siteWords(inv, r), asNow = r.rules === undefined;
  // many MPPTs: one earth line for the frames (left of the boxes) and one for the SPDs, not a line through every row
  const joined = asNow && used.length > 2;

  items.push({ type: "text", x: 20, y: 30, text: "Single line diagram", size: 20, bold: true });
  items.push({ type: "text", x: 20, y: 50, text: `${r.dcKwp.toFixed(2)} kWp DC · ${r.acKw} kW AC · ${r.panelsUsed} × ${m.wp} Wp · ${nInv > 1 ? `${nInv} × ` : ""}${inv.make} ${inv.model}`, size: 12, color: "#66728a" });

  // ---- PV arrays, DCDB and inverter inputs
  const DCDB = { x: 300, w: 250 }, INV = { x: 610, w: 150 };
  const FRAME_LINE = 10, SPD_LINE = DCDB.x + DCDB.w - 12, INV_LINE = INV.x + INV.w + 58;
  items.push({ type: "box", x: DCDB.x, y: TOP - 8, w: DCDB.w, h: rows * ROW + 8, title: `DCDB · IP65${r.protection.acMain ? " · one per inverter" : ""}`, lines: [], tone: "dc", dashed: true });

  const mixed = (mp: (typeof used)[number]) => stringsText(d, mp, " × ", r.oldRatings).includes("+");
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
        `${segs.length} string${segs.length > 1 ? "s" : ""}${mixed(mp) ? `: ${stringsText(d, mp)}` : ` × ${mp.seriesMax}`} modules · ${mp.kwp.toFixed(2)} kWp`,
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
    items.push({ type: "wire", pts: joined ? [[sx, y + 42], [sx, y + 48], [SPD_LINE, y + 48]] : [[sx, y + 42], [sx, busY]], kind: "earth" });
    // module frames / structure to the DC earth bus
    items.push({ type: "wire", pts: joined ? [[20, y], [FRAME_LINE, y]] : [[40 + k * 10, y + 44], [40 + k * 10, busY]], kind: "earth" });
    items.push({ type: "text", x: INV.x - 8, y: y - 6, text: `MPPT ${mpNo}`, size: 10, anchor: "end", color: "#66728a" });
  });

  if (joined) {
    items.push({ type: "wire", pts: [[FRAME_LINE, yOf(0)], [FRAME_LINE, busY], [30, busY]], kind: "earth" });
    items.push({ type: "wire", pts: [[SPD_LINE, yOf(0) + 48], [SPD_LINE, busY], [DCDB.x + DCDB.w - 20, busY]], kind: "earth" });
  }

  // ---- inverters
  // y1: the rows' bottom (sets the AC side); yb: the box's drawn bottom, lower when a long model name needs more lines
  const invRows: { y0: number; y1: number; yb: number; mid: number; no: number }[] = [];
  const invKs = Array.from({ length: nInv }, (_, i) => used.map((mp, k) => ({ mp, k })).filter(({ mp }) => Math.floor(mp.index / inv.mpptCount) === i).map(({ k }) => k));
  for (let i = 0; i < nInv; i++) {
    const ks = invKs[i];
    if (!ks.length) continue;
    const y0 = yOf(ks[0]) - 44, y1 = yOf(ks[ks.length - 1]) + 44;
    const next = invKs.slice(i + 1).find((x) => x.length);
    const box: Extract<SldItem, { type: "box" }> = {
      type: "box", x: INV.x, y: y0, w: INV.w, h: y1 - y0, tone: "inv", title: `${bat ? (inv.topology === "off-grid-pcu" ? "Solar PCU" : "Hybrid inverter") : "Inverter"}${nInv > 1 ? ` ${i + 1}` : ""}`,
      lines: [inv.make, inv.model, `${inv.acKw} kW · ${inv.phase === 1 ? "1-ph" : "3-ph"}`, `${inv.mpptCount} MPPT · η ${inv.effPct}%`],
    };
    // the box may grow down to just above the next inverter, or to 20 above the earth bus
    box.h = fitBox(box, next ? yOf(next[0]) - 44 - 10 : busY - 20);
    const yb = y0 + box.h;
    invRows.push({ y0, y1, yb, mid: (y0 + y1) / 2, no: i + 1 });
    items.push(box);
    // an inverter above another one is earthed at its side, so the line does not run through the ones below; the top one
    // draws the line, the others only join it
    items.push({ type: "wire", pts: joined && next ? [[INV.x + INV.w, yb - 12], [INV_LINE, yb - 12], ...(invRows.length > 1 ? [] : [[INV_LINE, busY + 70] as [number, number]])] : [[INV.x + INV.w / 2, yb], [INV.x + INV.w / 2, busY + 70]], kind: "earth" });
  }

  // ---- ACDB, meters, grid
  // larger systems: room for the longer cable size between the inverter and the ACDB
  const AC = { x: joined || (asNow && words.load !== "Home load") ? 825 : 800, w: 190 };
  const top = Math.min(...invRows.map((x) => x.y0)), bot = Math.max(...invRows.map((x) => x.y1));
  items.push({ type: "box", x: AC.x, y: top - 8, w: AC.w, h: Math.max(100, bot - top + 16), title: "ACDB · IP65", lines: [], tone: "ac", dashed: true });
  const outY = (top + bot) / 2;
  invRows.forEach((ir) => {
    items.push({ type: "wire", pts: [[INV.x + INV.w, ir.mid], [AC.x + 20, ir.mid]], kind: "ac", label: `${r.cables[1].mm2} mm² ${d.acCable === "al" ? "Al" : "Cu"}`, labelAt: [INV.x + INV.w + 8, ir.mid - 6] });
    items.push(mcbSym(br, AC.x + 40, ir.mid));
    items.push({ type: "wire", pts: [[AC.x + 55, ir.mid], [AC.x + 90, ir.mid], [AC.x + 90, outY]], kind: "ac" });
  });
  items.push({ type: "wire", pts: [[AC.x + 90, outY], [AC.x + 110, outY]], kind: "ac" });
  items.push({ type: "sym", kind: "rccb", x: AC.x + 125, y: outY, label: relay ? "Earth-leakage relay" : "RCCB", ...(relay ? { dev: "ELR" } : {}) });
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
  items.push(mcbSym(brMain, mx, outY));
  const bx = mx + 60;
  items.push({ type: "wire", pts: [[mx + 15, outY], [bx, outY]], kind: "ac" });
  // busbar: heavy vertical bar
  items.push({ type: "wire", pts: [[bx, outY - 34], [bx, outY + 34]], kind: "ac" });
  items.push({ type: "wire", pts: [[bx + 2, outY - 34], [bx + 2, outY + 34]], kind: "ac" });
  items.push({ type: "text", x: bx, y: outY - 42, text: "AC busbar", size: 9.5, anchor: "middle", color: "#334155" });
  items.push({ type: "wire", pts: [[bx, outY + 34], [bx, outY + 62]], kind: "ac" });
  const loadW = Math.max(96, Math.ceil(textWidth(words.load, 12, true)) + 22);
  items.push({ type: "box", x: bx - loadW / 2, y: outY + 62, w: loadW, h: 44, tone: "ac", title: words.load, lines: [words.db] });
  const sx2 = bx + 55;
  if (offGrid) {
    items.push({ type: "text", x: bx + 14, y: outY + 4, text: "No grid connection (off-grid)", size: 10.5, color: "#66728a" });
  } else {
    items.push({ type: "wire", pts: [[bx + 2, outY], [sx2 - 15, outY]], kind: "ac" });
    items.push({ type: "sym", kind: "switch", x: sx2, y: outY, label: "Main switch" });
    const nx = sx2 + 60;
    items.push({ type: "wire", pts: [[sx2 + 15, outY], [nx - 20, outY]], kind: "ac" });
    items.push({ type: "sym", kind: "meter", x: nx, y: outY, label: "Net meter (bi-dir.)" });
    items.push({ type: "wire", pts: [[nx + 20, outY], [nx + 45, outY]], kind: "ac" });
    items.push({ type: "box", x: nx + 45, y: outY - 40, w: 86, h: 80, tone: "grid", title: "Grid", lines: ["DISCOM LT", `${acVolts(inv)} V`, "50 Hz"] });
  }

  // ---- earth buses and pits
  items.push({ type: "wire", pts: [[30, busY], [DCDB.x + DCDB.w - 20, busY]], kind: "earth", label: `DC earth bus · ${earthTxt(r.cables[2])}`, labelAt: [DCDB.x - 140, busY - 6] });
  items.push({ type: "wire", pts: [[DCDB.x + 60, busY], [DCDB.x + 60, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: DCDB.x + 60, y: busY + 110, label: "E1 · DC earth", sub: "Module frames, structure, DC SPD" });
  // the bus label stands clear of the earth line that comes down from the inverters above
  const sideEarths = joined && invRows.length > 1;
  items.push({ type: "wire", pts: [[INV.x + INV.w / 2, busY + 70], [ax, busY + 70]], kind: "earth", label: `AC earth bus · ${earthTxt(r.cables[3])}`, labelAt: [sideEarths ? INV_LINE + 8 : INV.x + INV.w / 2 + 10, busY + 64] });
  items.push({ type: "wire", pts: [[INV.x + INV.w + 40, busY + 70], [INV.x + INV.w + 40, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: INV.x + INV.w + 40, y: busY + 110, label: "E2 · AC earth", sub: "Inverter body, ACDB, AC SPD" });
  // lightning arrester with its own pit
  const lx = 140;
  items.push({ type: "box", x: lx - 68, y: busY + 20, w: 136, h: 46, tone: "la", title: "Lightning arrester", lines: [d.earthing.laType === "ese" ? "ESE on mast" : "1 m Cu spike"] });
  items.push({ type: "wire", pts: [[lx, busY + 66], [lx, busY + 110]], kind: "earth" });
  items.push({ type: "earth", x: lx, y: busY + 110, label: "E3 · LA earth", sub: `Own down conductor · ${earthTxt(r.cables[4])}` });

  // ---- battery & backup band (hybrid / off-grid with a battery)
  if (bat) {
    // wired to the last (lowest) inverter, so nothing crosses another inverter's inputs
    const invL = invRows[invRows.length - 1];
    const bot0 = invL ? invL.yb : busY - 40;
    const y0 = busY + 170, yw = y0 + 40;
    const B = bat.res, spec = bat.des.spec;
    const pk = `${bat.des.series}×${bat.des.parallel}`;
    const comm = spec.bms ? spec.bmsComm.filter((c) => c !== "NONE") : [];
    const breakerA = B.breaker.match(/(\d+) A/)?.[1] ?? "";
    // battery bank, its DC breaker, and the DC cable up to the inverter's battery port (left of the inverter earth)
    const BX = 360, BW = 200;
    items.push({ type: "box", x: BX, y: y0, w: BW, h: 80, tone: "bat", title: `Battery bank · ${spec.chem === "LFP" ? "LFP" : "lead-acid"}`, lines: [
      `${pk} × ${spec.nomV} V ${spec.ah} Ah · ${trim(B.packV)} V`,
      `${B.nomKwh.toFixed(2)} kWh (${B.usableKwh.toFixed(2)} kWh usable)`,
      comm.length ? `BMS ${comm.join(" / ")}` : BATTERY_CHEM_LABEL[spec.chem],
    ] });
    const dx = INV.x + 30;
    items.push({ type: "wire", pts: [[dx, bot0], [dx, yw], [BX + BW, yw]], kind: "dc", label: `${B.cable.mm2} mm² Cu · ${bat.des.runM} m`, labelAt: [BX + BW + 8, yw + 25] });
    items.push({ type: "sym", kind: "dcbreaker", x: BX + BW + 30, y: yw, label: `${breakerA} A DC` });
    // BMS data cable (dashed) into the inverter
    if (comm.length) {
      items.push({ type: "wire", pts: [[BX + BW, y0 + 14], [BX + BW + 14, y0 + 14], [BX + BW + 14, bot0 + 16], [INV.x + 12, bot0 + 16], [INV.x + 12, bot0]], kind: "comm" });
      items.push({ type: "text", x: BX + BW + 8, y: (bot0 + 16 + y0) / 2, text: `BMS ${comm.join("/")}`, size: 9, anchor: "end", color: SLD_COLORS.comm });
    }
    // battery rack earth → E2
    items.push({ type: "wire", pts: [[BX + 40, y0 + 80], [BX + 40, y0 + 96]], kind: "earth" });
    items.push({ type: "earth", x: BX + 40, y: y0 + 96, label: "Rack → E2", sub: "bonded to the AC earth pit" });
    // backup (EPS) output: MCB → RCCB → (bypass changeover) → backup DB with the critical loads
    const eps = B.eps;
    if (eps) {
      const ex = INV.x + 55;
      items.push({ type: "wire", pts: [[ex, bot0], [ex, yw], [ex + 80, yw]], kind: "ac", label: `EPS · ${eps.cable.mm2} mm² Cu`, labelAt: [ex + 6, y0 + 14] });
      items.push({ type: "sym", kind: "mcb", x: ex + 95, y: yw, label: `${eps.mcbA} A`, ...(eps.dev ? { dev: eps.dev } : {}) });
      items.push({ type: "wire", pts: [[ex + 110, yw], [ex + 150, yw]], kind: "ac" });
      items.push({ type: "sym", kind: "rccb", x: ex + 165, y: yw, label: "RCCB 30 mA" });
      const co = !!r.protection.changeover;
      const cox = ex + 235;
      if (co) {
        items.push({ type: "wire", pts: [[ex + 180, yw], [cox - 15, yw]], kind: "ac" });
        items.push({ type: "sym", kind: "changeover", x: cox, y: yw });
        items.push({ type: "text", x: cox - 6, y: yw + 20, text: "Bypass changeover", size: 9.5, anchor: "middle", color: "#334155" });
        // second way: the house supply (grid) so the critical loads run while the inverter is serviced
        items.push({ type: "wire", pts: [[bx, outY + 106], [bx, y0 - 14], [cox - 15, y0 - 14], [cox - 15, yw - 16]], kind: "ac", label: `Bypass from the ${words.inDb}`, labelAt: [cox + 6, y0 - 20] });
      }
      const dbx = co ? cox + 45 : ex + 215;
      items.push({ type: "wire", pts: [[co ? cox + 15 : ex + 180, yw], [dbx, yw]], kind: "ac" });
      const bk = inv.backup;
      items.push({ type: "box", x: dbx, y: y0, w: 190, h: 80, tone: "bat", title: "Backup DB · critical loads", lines: [
        `${B.backup.criticalKw.toFixed(1)} kW for ${trim(B.backup.hours)} h wanted`,
        `${B.backupHoursGuaranteed.toFixed(1)} h kept · ${B.backupHoursFull.toFixed(1)} h from full`,
        bk ? `Change-over ${bk.switchMs} ms · ${eps.kw} kW ${bk.port}` : `${eps.kw} kW backup`,
      ] });
    }
  }

  // ---- title block / notes
  const tbx = W - 330, tby = H - 92;
  items.push({ type: "box", x: tbx, y: tby, w: 310, h: 80, tone: "pv", title: title?.code ? `${title.code}${title.customer ? ` · ${title.customer}` : ""}` : "Evergreen Solar", lines: [
    `${r.dcKwp.toFixed(2)} kWp ${!bat ? "grid-tied rooftop PV" : offGrid ? "off-grid PV + battery" : "hybrid PV + battery"} · ${title?.date ?? ""}`,
    "Evergreen Solar · Design Portal",
    "Verify on site before construction",
  ] });
  // legend
  ([["dc", "DC (+/−)"], ["ac", "AC"], ["earth", "Protective earth"], ...(bat?.des.spec.bms ? [["comm", "BMS data"] as const] : [])] as const).forEach(([k, t], i) => {
    const lx0 = 20 + i * 150;
    items.push({ type: "wire", pts: [[lx0, H - 36], [lx0 + 30, H - 36]], kind: k });
    items.push({ type: "text", x: lx0 + 38, y: H - 32, text: t, size: 10, color: "#334155" });
  });
  items.push({ type: "text", x: 20, y: H - 14, text: `Notes: earth pits are chemical electrodes (IS 3043), each ≤ 5 Ω, tested and recorded at commissioning. ${asNow && r.cables.slice(0, 2).some((c) => c.dropPct > MAX_DROP_PCT)
    ? `Voltage drop at full sun: DC ${r.cables[0].dropPct.toFixed(2)} %, AC ${r.cables[1].dropPct.toFixed(2)} %.` : `Cable sizes for ≤ ${MAX_DROP_PCT} % voltage drop.`}`, size: 10, color: "#66728a" });
  // every box's text stays inside its box (long model / customer names)
  for (const it of items) if (it.type === "box") it.h = fitBox(it);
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
      const st = wireStyle(it.kind), c = st.color;
      const pts = it.pts.map((p) => p.join(",")).join(" ");
      const lab = it.label && it.labelAt ? `<text x="${it.labelAt[0]}" y="${it.labelAt[1]}" font-size="9.5" fill="${c}">${esc(it.label)}</text>` : "";
      return `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="${st.width}" ${st.dash ? `stroke-dasharray="${st.dash.join(" ")}"` : ""}/>${lab}`;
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
    case "mcb": return `<rect x="${x - 15}" y="${y - 9}" width="30" height="18" rx="3" fill="#fff" stroke="#0f1e45" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="9" text-anchor="middle" font-weight="700" fill="#0f1e45">${it.dev ?? "MCB"}</text>${lab}`;
    case "rccb": return `<rect x="${x - 15}" y="${y - 9}" width="30" height="18" rx="3" fill="#fff" stroke="#0f1e45" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="8" text-anchor="middle" font-weight="700" fill="#0f1e45">${it.dev ?? "RCCB"}</text>`;
    case "spd": return `<rect x="${x - 8}" y="${y - 12}" width="16" height="24" fill="#fff" stroke="#e11d48" stroke-width="1.5"/><path d="M${x + 3} ${y - 8} L${x - 3} ${y + 1} L${x + 3} ${y + 1} L${x - 3} ${y + 9}" fill="none" stroke="#e11d48" stroke-width="1.5"/>${lab}`;
    case "meter": return `<circle cx="${x}" cy="${y}" r="20" fill="#fff" stroke="#16a34a" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="10" text-anchor="middle" font-weight="700" fill="#16a34a">kWh</text><text x="${x}" y="${y + 36}" font-size="9.5" text-anchor="middle" fill="#334155">${esc(it.label ?? "")}</text>`;
    case "dcbreaker": return `<rect x="${x - 15}" y="${y - 9}" width="30" height="18" rx="3" fill="#fff" stroke="${SLD_COLORS.dc}" stroke-width="1.5"/><text x="${x}" y="${y + 4}" font-size="8.5" text-anchor="middle" font-weight="700" fill="${SLD_COLORS.dc}">DC</text>${lab}`;
    case "changeover": return `<circle cx="${x - 15}" cy="${y}" r="2.5" fill="#0f1e45"/><circle cx="${x - 15}" cy="${y - 16}" r="2.5" fill="#0f1e45"/><circle cx="${x + 15}" cy="${y}" r="2.5" fill="#0f1e45"/><line x1="${x + 15}" y1="${y}" x2="${x - 12}" y2="${y - 3}" stroke="#0f1e45" stroke-width="2"/>${lab}`;
  }
}

const trim = (x: number) => String(Math.round(x * 10) / 10);

// ---- text extents (Helvetica metrics, 1/1000 em; the PDF draws the SLD in Helvetica, the screen in a similar sans)
// ASCII 32..126, regular and bold
const HV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HVB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
/** Characters outside ASCII that the SLD uses (the PDF swaps a few for ASCII: ≤ → "<=", Ω → " ohm", η → "eff.", → → "->"). */
const EXTRA: Record<string, [number, number]> = {
  "²": [333, 333], "°": [400, 400], "·": [278, 278], "×": [584, 584], "–": [556, 556], "—": [1000, 1000], "…": [1000, 1000], "−": [584, 584],
  "≤": [1168, 1168], "≥": [1168, 1168], "Ω": [1612, 1612], "η": [1307, 1307], "→": [611, 611], "±": [584, 584], "µ": [556, 611],
};
/** Width of a text in the SLD's font (Helvetica) at `size` points: what the PDF draws; the screen font is close to it. */
export function textWidth(s: string, size: number, bold = false) {
  const t = bold ? HVB : HV;
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c <= 126 ? t[c - 32] : (EXTRA[ch]?.[bold ? 1 : 0] ?? 556);
  }
  return (w * size) / 1000;
}
/** Cuts a text to `maxW` with an ellipsis (whole text when it fits). */
export function ellipsize(s: string, maxW: number, size: number, bold = false) {
  if (textWidth(s, size, bold) <= maxW) return s;
  let t = s;
  while (t.length > 1 && textWidth(`${t.trimEnd()}…`, size, bold) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}
/** Breaks one line to `maxW`: at " (" when both halves fit, else word by word; a word too long for a line is cut. */
export function wrapLine(s: string, maxW: number, size: number, bold = false): string[] {
  if (textWidth(s, size, bold) <= maxW) return [s];
  const p = s.indexOf(" (");
  if (p > 0 && textWidth(s.slice(0, p), size, bold) <= maxW && textWidth(s.slice(p + 1), size, bold) <= maxW) return [s.slice(0, p), s.slice(p + 1)];
  const out: string[] = [];
  let cur = "";
  for (const w of s.split(" ")) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, size, bold) <= maxW || !cur) cur = next;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out.map((l) => ellipsize(l, maxW, size, bold));
}

/** Box text metrics shared by the renderers: title 12 pt bold at +19, lines 10.5 pt from +36 every 14, 10 pt padding. */
export const BOX_TEXT = { pad: 10, titleSize: 12, titleY: 19, lineSize: 10.5, lineY: 36, lineStep: 14, bottom: 8 } as const;
/** Lines a box of height `h` holds. */
const boxCapacity = (h: number) => Math.max(1, Math.floor((h - BOX_TEXT.lineY - BOX_TEXT.bottom) / BOX_TEXT.lineStep) + 1);
/**
 * Keeps a box's text inside it: the title is cut with an ellipsis, a line that is too wide is wrapped onto the next
 * lines while the box (or `growTo`, the lowest bottom it may take) has room, else cut with an ellipsis.
 * Returns the box's new height (grown only as far as needed).
 */
function fitBox(b: Extract<SldItem, { type: "box" }>, growTo?: number) {
  const maxW = b.w - 2 * BOX_TEXT.pad;
  b.title = ellipsize(b.title, maxW, BOX_TEXT.titleSize, true);
  if (b.lines.every((l) => textWidth(l, BOX_TEXT.lineSize) <= maxW)) return b.h;
  const room = boxCapacity(Math.max(b.h, (growTo ?? b.y + b.h) - b.y));
  const wrapped = b.lines.map((l) => wrapLine(l, maxW, BOX_TEXT.lineSize));
  const total = wrapped.reduce((a, x) => a + x.length, 0);
  if (total <= room) b.lines = wrapped.flat();
  else {
    // not enough room for every wrapped line: wrap while the extra lines fit, the last line that fits ends in an ellipsis
    let spare = Math.max(0, room - b.lines.length);
    b.lines = b.lines.flatMap((l, i) => {
      const w = wrapped[i];
      if (w.length === 1) return [l];
      if (w.length - 1 <= spare) { spare -= w.length - 1; return w; }
      const keep = w.slice(0, spare);
      spare = 0;
      return [...keep, ellipsize(w.slice(keep.length).join(" "), maxW, BOX_TEXT.lineSize)];
    });
  }
  const need = BOX_TEXT.lineY + (b.lines.length - 1) * BOX_TEXT.lineStep + BOX_TEXT.bottom;
  return Math.max(b.h, need);
}
const earthTxt = (c: { mm2: number; spec: string }) => (c.spec.includes("GI") ? "19 × 3 GI strip" : `${earthSize(c)} Cu`);
