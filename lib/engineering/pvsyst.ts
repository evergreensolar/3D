// Reads PVsyst component files: .PAN (PV module) and .OND (inverter). These are text files of
// "Key=Value" lines in nested blocks (PVObject_=pvModule / pvGInverter …). The key set is not formally
// documented and varies between PVsyst versions, so keys are matched case-insensitively and every value
// that is missing or guessed is reported back for the admin to check before saving.
import type { InverterSpec, ModuleSpec } from "./types";

export interface Parsed<T> { kind: "module" | "inverter"; spec: Partial<T>; missing: string[]; guessed: string[] }

function readKeys(text: string) {
  if (/[\x00-\x08\x0e-\x1f]/.test(text.slice(0, 2000))) throw new Error("This looks like an old binary PVsyst file. Open it in PVsyst 6 or later and save it again (text format), or enter the datasheet values by hand.");
  const map = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (v && !map.has(k)) map.set(k, v); // first occurrence wins (outer block)
  }
  return map;
}

const num = (m: Map<string, string>, ...keys: string[]) => {
  for (const k of keys) {
    const v = m.get(k.toLowerCase());
    if (v === undefined) continue;
    const n = Number(v.replace(",", ".").split(/[\s,;]/)[0]);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
};
const str = (m: Map<string, string>, ...keys: string[]) => { for (const k of keys) { const v = m.get(k.toLowerCase()); if (v) return v.replace(/^"|"$/g, ""); } return undefined; };
const r2 = (x: number, d = 2) => +x.toFixed(d);

/** "Point_n=a,b" lines of one block (e.g. the IAM profile), in order. */
function blockPoints(text: string, start: RegExp, end: RegExp): [number, number][] {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => start.test(l));
  if (i < 0) return [];
  const out: [number, number][] = [];
  for (let k = i + 1; k < lines.length && !end.test(lines[k]); k++) {
    const mm = lines[k].trim().match(/^Point_\d+=\s*([-\d.]+)\s*,\s*([-\d.]+)/i);
    if (mm) out.push([Number(mm[1]), Number(mm[2])]);
  }
  return out.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
}

const LAYOUT: Record<string, string> = { sltwinhalfcells: "Twin half cells", slhalfcells: "Half cells", slfullcells: "Full cells", slshingled: "Shingled cells", slthirdcells: "Third cells", slquartercells: "Quarter cells" };
const SURFACE: Record<string, string> = { fsarcoating: "AR-coated glass", fsnormal: "Normal glass", fstextured: "Textured glass", fsmicrotextured: "Micro-textured glass" };

export function parsePvsyst(text: string, fileName = ""): Parsed<ModuleSpec> | Parsed<InverterSpec> {
  const m = readKeys(text);
  const obj = (str(m, "PVObject_") ?? "").toLowerCase();
  const isInv = obj.includes("inverter") || /\.ond$/i.test(fileName) || m.has("pnomconv");
  return isInv ? parseOnd(m) : parsePan(m, text);
}

const K_B = 8.617333e-5; // eV/K

/**
 * Voc temperature coefficient (%/°C) from the PVsyst one-diode model in the file, for .PAN files without
 * muVocSpec (PVsyst then computes it from the model too): Voc is solved at 25 °C and 50 °C with the
 * photocurrent following muISC, the saturation current following T³·exp(−Eg/(γkT)) and the diode factor
 * following muGamma.
 */
export function vocCoefFromModel(p: { voc: number; isc: number; muIscMa?: number; ncs: number; gamma: number; muGamma?: number; rsh?: number; egEv?: number }): number | undefined {
  const eg = p.egEv ?? 1.12;
  const vt = (tC: number) => (K_B * (tC + 273.15)); // kT/q in volts
  const g = (tC: number) => p.gamma + (p.muGamma ?? 0) * (tC - 25);
  const rsh = p.rsh && p.rsh > 0 ? p.rsh : Infinity;
  const a0 = g(25) * p.ncs * vt(25);
  const i0ref = (p.isc - p.voc / rsh) / Math.expm1(p.voc / a0);
  if (!(i0ref > 0)) return undefined;
  const vocAt = (tC: number) => {
    const T = tC + 273.15, Tr = 298.15;
    const iph = p.isc + ((p.muIscMa ?? 0) / 1000) * (tC - 25);
    const i0 = i0ref * (T / Tr) ** 3 * Math.exp((eg / (g(tC) * K_B)) * (1 / Tr - 1 / T));
    const a = g(tC) * p.ncs * vt(tC);
    let v = p.voc; // Newton on f(v) = iph − i0·(e^(v/a) − 1) − v/rsh
    for (let k = 0; k < 50; k++) {
      const e = Math.exp(v / a);
      const f = iph - i0 * (e - 1) - v / rsh;
      const df = -(i0 / a) * e - 1 / rsh;
      const nv = v - f / df;
      if (Math.abs(nv - v) < 1e-7) { v = nv; break; }
      v = nv;
    }
    return v;
  };
  const coef = ((vocAt(50) - p.voc) / 25 / p.voc) * 100;
  return Number.isFinite(coef) && coef < -0.1 && coef > -0.5 ? r2(coef, 3) : undefined;
}

function parsePan(m: Map<string, string>, text = ""): Parsed<ModuleSpec> {
  const missing: string[] = [], guessed: string[] = [];
  const voc = num(m, "Voc"), isc = num(m, "Isc"), vmp = num(m, "Vmp"), imp = num(m, "Imp");
  const muI = num(m, "muISC"), muV = num(m, "muVocSpec"), muP = num(m, "muPmpReq");
  const ncs = num(m, "NCelS"), ncp = num(m, "NCelP");
  const tech = (str(m, "Technol") ?? "").toLowerCase();
  const bif = (num(m, "BifacialityFactor") ?? 0) > 0;
  const spec: Partial<ModuleSpec> = {
    make: str(m, "Manufacturer"), model: str(m, "Model"), wp: num(m, "PNom"),
    voc, isc, vmp, imp,
    tech: (tech.includes("hit") || tech.includes("hjt") ? "HJT" : tech.includes("cdte") ? "CdTe thin film" : tech.includes("poly") ? "Poly" : "Mono") + (bif ? " bifacial" : ""),
    cells: ncs ? `${ncs * (ncp ?? 1)}${(ncp ?? 1) > 1 ? " half-cut" : ""}` : "",
    // PVsyst gives mA/°C and mV/°C; convert to %/°C
    tkIsc: muI !== undefined && isc ? r2(muI / (10 * isc), 3) : undefined,
    tkVoc: muV !== undefined && voc ? r2(muV / (10 * voc), 3) : undefined,
    tkPmax: muP,
    lengthMm: (() => { const h = num(m, "Height"); return h ? Math.round(h < 10 ? h * 1000 : h) : undefined; })(),
    widthMm: (() => { const w = num(m, "Width"); return w ? Math.round(w < 10 ? w * 1000 : w) : undefined; })(),
    weightKg: num(m, "Weight"),
    maxSystemV: num(m, "VMaxIEC", "VMaxUL"),
    bifacial: bif, ...(bif ? { bifaciality: num(m, "BifacialityFactor") } : {}), dcr: false, source: "pan",
  };
  // ---- everything else the file says, used by the yield model and shown in the report
  const mm = (k: string) => { const v = num(m, k); return v !== undefined ? Math.round(v < 10 ? v * 1000 : v) : undefined; };
  const extra: Partial<ModuleSpec> = {
    depthMm: mm("Depth"),
    tolLowPct: num(m, "PNomTolLow") !== undefined ? -Math.abs(num(m, "PNomTolLow")!) : undefined,
    tolUpPct: num(m, "PNomTolUp"),
    cellLayout: LAYOUT[(str(m, "SubModuleLayout") ?? "").toLowerCase()] ?? undefined,
    cellMm: num(m, "CellWidth") && num(m, "CellHeight") ? [mm("CellWidth")!, mm("CellHeight")!] : undefined,
    nDiodes: num(m, "NDiode"),
    frontSurface: SURFACE[(str(m, "FrontSurface") ?? "").toLowerCase()] ?? undefined,
    dataSource: str(m, "DataSource"),
    lidPct: num(m, "LIDLoss"),
  };
  const iam = blockPoints(text, /PVObject_IAM|IAMProfile=/i, /End of (TCubicProfile|PVObject pvIAM)/i).filter(([a, f]) => a >= 0 && a <= 90 && f >= 0 && f <= 1.2);
  if (iam.length >= 3) extra.iam = iam;
  const ll = ([800, 600, 400, 200] as const).map((g) => [g, num(m, `RelEffic${g}`)] as [number, number | undefined]).filter((x): x is [number, number] => x[1] !== undefined);
  if (ll.length) extra.lowLight = ll;
  const gam = num(m, "Gamma"), rs = num(m, "RSerie"), rsh = num(m, "RShunt");
  if (gam !== undefined && rs !== undefined && rsh !== undefined && ncs) {
    extra.diode = { rs, rsh, rsh0: num(m, "Rp_0"), rshExp: num(m, "Rp_Exp"), gamma: gam, muGamma: num(m, "muGamma"), ncs, ncp: ncp ?? 1, muIscMa: muI };
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") (spec as Record<string, unknown>)[k] = v;

  if (spec.tkVoc === undefined && voc && isc) {
    // many PAN files leave out muVocSpec: work it out from the diode model, else from the power coefficient
    const ncsAll = ncs ?? Math.round(voc / 0.72);
    const fromModel = num(m, "Gamma") !== undefined
      ? vocCoefFromModel({ voc, isc, muIscMa: muI, ncs: ncsAll, gamma: num(m, "Gamma")!, muGamma: num(m, "muGamma"), rsh: num(m, "RShunt"), egEv: tech.includes("cdte") ? 1.5 : 1.12 })
      : undefined;
    if (fromModel !== undefined) { spec.tkVoc = fromModel; guessed.push(`Voc temperature coefficient (${fromModel} %/°C, calculated from the PVsyst diode model in the file — check the datasheet)`); }
    else if (muP !== undefined) { spec.tkVoc = r2(muP * 0.85, 3); guessed.push(`Voc temperature coefficient (${spec.tkVoc} %/°C, estimated from the power coefficient — check the datasheet)`); }
  }
  if (spec.tkPmax === undefined) { spec.tkPmax = -0.35; guessed.push("Power temperature coefficient (−0.35 %/°C)"); }
  if (spec.maxSystemV === undefined) { spec.maxSystemV = 1500; guessed.push("Max system voltage (1500 V)"); }
  spec.maxSeriesFuseA = isc ? (isc > 14 ? 30 : 25) : 25; guessed.push(`Max series fuse (${spec.maxSeriesFuseA} A)`);
  guessed.push("NOCT (45 °C)", "DCR — tick it if this module is domestic content");
  for (const [k, label] of [["make", "Manufacturer"], ["model", "Model"], ["wp", "Power (PNom)"], ["voc", "Voc"], ["isc", "Isc"], ["vmp", "Vmp"], ["imp", "Imp"], ["tkVoc", "Voc temperature coefficient"], ["lengthMm", "Length"], ["widthMm", "Width"]] as const) {
    if (spec[k] === undefined || spec[k] === "") missing.push(label);
  }
  return { kind: "module", spec, missing, guessed };
}

function parseOnd(m: Map<string, string>): Parsed<InverterSpec> {
  const missing: string[] = [], guessed: string[] = [];
  const nMppt = num(m, "NbMPPT") ?? (str(m, "MPPTMulti")?.toLowerCase() === "true" ? num(m, "NbInputs") : undefined);
  const inputs = num(m, "NbInputs");
  const iDc = num(m, "IMaxDC");
  const mppt = nMppt ?? 1;
  const mono = (str(m, "MonoTri") ?? "").toLowerCase();
  const pAc = num(m, "PNomConv");
  const spec: Partial<InverterSpec> = {
    make: str(m, "Manufacturer"), model: str(m, "Model"),
    acKw: pAc !== undefined ? (pAc > 1000 ? r2(pAc / 1000) : pAc) : undefined,
    phase: mono.startsWith("tri") ? 3 : mono.startsWith("mono") ? 1 : undefined,
    maxAcA: num(m, "IMaxAC", "INomAC"),
    maxDcV: num(m, "VAbsMax"),
    mpptMinV: num(m, "VMppMin", "VMPPMin"), mpptMaxV: num(m, "VMppMax", "VMPPMax"),
    nomDcV: num(m, "VmppNom", "VNomEff"),
    mpptCount: mppt,
    stringsPerMppt: inputs && mppt ? Math.max(1, Math.round(inputs / mppt)) : 1,
    maxInputA: iDc !== undefined ? r2(iDc / mppt, 1) : undefined,
    effPct: num(m, "EfficMax", "EfficEuro"),
    maxDcKw: (() => { const p = num(m, "PMaxDC", "PNomDC"); return p !== undefined ? (p > 1000 ? r2(p / 1000) : p) : undefined; })(),
    source: "ond",
  };
  const isc = num(m, "IscMax", "ISCMax", "IMaxSC");
  spec.maxIscA = isc !== undefined ? r2(isc / (isc > (spec.maxInputA ?? 0) * 1.6 ? mppt : 1), 1) : spec.maxInputA ? r2(spec.maxInputA * 1.25, 1) : undefined;
  if (isc === undefined) guessed.push("Max Isc per MPPT (1.25 × max input current)");
  const vStart = num(m, "VStart", "VSeuil");
  spec.startV = vStart ?? (spec.mpptMinV !== undefined ? Math.round(spec.mpptMinV * 1.2) : undefined);
  if (vStart === undefined) guessed.push("Start voltage (1.2 × MPPT minimum) — check the datasheet");
  if (nMppt === undefined) guessed.push("Number of MPPTs (1) — check the datasheet");
  if (spec.phase === undefined) { spec.phase = (spec.acKw ?? 0) > 7 ? 3 : 1; guessed.push(`Phase (${spec.phase === 3 ? "three" : "single"})`); }
  if (spec.maxDcKw === undefined && spec.acKw) { spec.maxDcKw = r2(spec.acKw * 1.4); guessed.push("Max PV power (1.4 × AC)"); }
  if (spec.maxAcA === undefined && spec.acKw) { spec.maxAcA = r2((spec.acKw * 1000) / (spec.phase === 3 ? Math.sqrt(3) * 415 : 230) * 1.05, 1); guessed.push("Max AC current"); }
  for (const [k, label] of [["make", "Manufacturer"], ["model", "Model"], ["acKw", "AC power (PNomConv)"], ["maxDcV", "Max DC voltage (VAbsMax)"], ["mpptMinV", "MPPT min (VMppMin)"], ["mpptMaxV", "MPPT max (VMPPMax)"], ["maxInputA", "Max DC current (IMaxDC)"], ["effPct", "Efficiency"]] as const) {
    if (spec[k] === undefined) missing.push(label);
  }
  return { kind: "inverter", spec, missing, guessed };
}
