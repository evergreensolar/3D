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

export function parsePvsyst(text: string, fileName = ""): Parsed<ModuleSpec> | Parsed<InverterSpec> {
  const m = readKeys(text);
  const obj = (str(m, "PVObject_") ?? "").toLowerCase();
  const isInv = obj.includes("inverter") || /\.ond$/i.test(fileName) || m.has("pnomconv");
  return isInv ? parseOnd(m) : parsePan(m);
}

function parsePan(m: Map<string, string>): Parsed<ModuleSpec> {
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
