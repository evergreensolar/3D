// Reads PVsyst component files: .PAN (PV module) and .OND (inverter). These are text files of
// "Key=Value" lines in nested blocks (PVObject_=pvModule / pvGInverter …). The key set is not formally
// documented and varies between PVsyst versions, so keys are matched case-insensitively and every value
// that is missing or guessed is reported back for the admin to check before saving.
import { equipmentMake } from "./equipment-key";
import type { InverterSpec, ModuleSpec } from "./types";
import { datasheetFor, genericTech, withDatasheet } from "./datasheets";
import { acAmps, dcFileIsPerMppt, dcNoteText, euroFromCurve, perMpptFromIsc, phaseFromCurrent, pmaxDcIsOnlyRating, PV_PER_AC, pvNoteText } from "./inverter-data";

/** Which module "guessed" notes a datasheet value settles. */
const MOD_GUESS_KEYS: Record<string, RegExp> = { tkVoc: /^Voc temperature/i, weightKg: /weight/i, maxSeriesFuseA: /^Max series fuse/i, tkPmax: /^Power temperature/i, noct: /^NOCT/i, maxSystemV: /^Max system voltage/i };
/** Which "guessed" notes a datasheet value settles. */
const GUESS_KEYS: Record<string, RegExp> = { maxIscA: /^Max Isc/, startV: /^Start voltage/, mpptCount: /^Number of MPPTs/, phase: /^Phase \(/, maxDcKw: /^Max PV power/, maxAcA: /^Max AC current/, euroEffPct: /^European efficiency/, maxInputA: /^Max input current per MPPT/ };

/** missing: not in the file · guessed: a typical value was used · warnings: the file contradicts itself and was corrected. */
export interface Parsed<T> { kind: "module" | "inverter"; spec: Partial<T>; missing: string[]; guessed: string[]; warnings: string[] }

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
/** "620.0,725.0,850.0": the three voltages of the efficiency curves; the middle one is the nominal. */
const midVoltage = (s?: string) => {
  const v = (s ?? "").split(/[,;]\s*/).map(Number).filter((x) => Number.isFinite(x) && x > 0);
  return v.length >= 3 ? v[1] : v[0];
};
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
  return isInv ? parseOnd(m, text) : parsePan(m, text);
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
    make: equipmentMake(str(m, "Manufacturer") ?? "") || undefined, model: str(m, "Model"), wp: num(m, "PNom"),
    voc, isc, vmp, imp,
    // PVsyst only says "mono"; the cell type is often in the remarks (e.g. "G12R TOPCON solar cell")
    tech: (tech.includes("hit") || tech.includes("hjt") || /\bhjt\b|heterojunction/i.test(text) ? "HJT" : tech.includes("cdte") ? "CdTe thin film" : tech.includes("poly") ? "Poly"
      : /topcon/i.test(text) ? "N-type TOPCon" : /\bperc\b/i.test(text) ? "Mono PERC" : "Mono") + (bif ? " bifacial" : ""),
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
  // operating points measured by the test house: "True,G,T,relEff,Voc,Isc,Imp,Vmp,Pmp" (only the measured ones)
  const measured: NonNullable<ModuleSpec["measured"]> = [];
  {
    const lines = text.split(/\r?\n/);
    const i = lines.findIndex((l) => /^\s*OperPoints/i.test(l));
    for (let k = i + 1; i >= 0 && k < lines.length && !/End of List/i.test(lines[k]); k++) {
      const f = lines[k].trim().replace(/^Point_\d+=/i, "").split(",").map((x) => x.trim());
      if (f.length < 9 || f[0].toLowerCase() !== "true") continue;
      const [g, t, , voc, isc, imp, vmp, pmp] = f.slice(1).map(Number);
      if ([g, t, voc, isc, imp, vmp, pmp].every(Number.isFinite) && voc > 0 && isc > 0 && pmp > 0) measured.push({ g, t, voc, isc, vmp, imp, pmp });
    }
  }
  if (measured.length) extra.measured = measured;
  extra.diodeMaxA = num(m, "IMaxDiode");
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
  // the manufacturer's datasheet (nameplate) wins over the file's STC figures; the file's are kept alongside
  // values read from the file itself (kept over any datasheet values); guessed ones are not
  spec.fromFile = Object.keys(spec).filter((k) => (spec as Record<string, unknown>)[k] !== undefined && !["make", "model", "dcr", "source"].includes(k)
    && !(k === "tech" && genericTech(spec.tech)) && !guessed.some((g) => MOD_GUESS_KEYS[k]?.test(g)));
  const ds = datasheetFor("module", spec.make, spec.model);
  let settledGuesses = guessed;
  if (ds) {
    Object.assign(spec, withDatasheet("module", spec, ds));
    settledGuesses = guessed.filter((g) => !Object.keys(ds.values).some((k) => MOD_GUESS_KEYS[k]?.test(g)));
  }
  for (const [k, label] of [["make", "Manufacturer"], ["model", "Model"], ["wp", "Power (PNom)"], ["voc", "Voc"], ["isc", "Isc"], ["vmp", "Vmp"], ["imp", "Imp"], ["tkVoc", "Voc temperature coefficient"], ["lengthMm", "Length"], ["widthMm", "Width"]] as const) {
    if (spec[k] === undefined || spec[k] === "") missing.push(label);
  }
  return { kind: "module", spec, missing, guessed: settledGuesses, warnings: [] };
}

function parseOnd(m: Map<string, string>, text = ""): Parsed<InverterSpec> {
  const missing: string[] = [], guessed: string[] = [], warnings: string[] = [];
  const nMppt = num(m, "NbMPPT") ?? (str(m, "MPPTMulti")?.toLowerCase() === "true" ? num(m, "NbInputs") : undefined);
  const inputs = num(m, "NbInputs");
  const iDc = num(m, "IMaxDC");
  const mppt = nMppt ?? 1;
  const kw = (k: string) => { const p = num(m, k); return p !== undefined ? (p > 1000 ? r2(p / 1000) : p) : undefined; };
  const pAc = kw("PNomConv"), pMaxAc = kw("PMaxOUT");
  const iNom = num(m, "INomAC"), iMax = num(m, "IMaxAC");
  const vOut = num(m, "VOutConv");

  // ---- single or three phase. The file says so (MonoTri), but some files say "Tri" for a single-phase model:
  // the AC current settles it (single phase: P ÷ 230 V; three phase: P ÷ (√3 × 400 V), a third of that).
  const mono = (str(m, "MonoTri") ?? "").toLowerCase();
  const filePhase: 1 | 3 | undefined = mono.startsWith("tri") ? 3 : mono.startsWith("mono") || mono.startsWith("bi") ? 1 : undefined;
  const byCurrent = pAc && iNom ? phaseFromCurrent(pAc, iNom) : (pMaxAc ?? pAc) && iMax ? phaseFromCurrent((pMaxAc ?? pAc)!, iMax) : undefined;
  let phase = filePhase ?? byCurrent;
  let phaseNote: string | undefined;
  if (filePhase && byCurrent && filePhase !== byCurrent) {
    phase = byCurrent;
    const amps = iNom ?? iMax!, at = iNom ? pAc! : (pMaxAc ?? pAc)!;
    phaseNote = `The file says ${filePhase === 3 ? "three phase (MonoTri=Tri)" : "single phase"}${vOut ? `, ${vOut} V` : ""}, but its AC current ${amps} A at ${at} kW is that of a ${byCurrent === 1 ? "single-phase 230 V" : "three-phase 400 V"} inverter (single phase ${acAmps(at, 1, 230).toFixed(1)} A, three phase ${acAmps(at, 3, 400).toFixed(1)} A). Taken as ${byCurrent === 1 ? "single" : "three"} phase — check the datasheet.`;
    warnings.push(phaseNote);
  }
  const acV = phase === 1 ? (vOut && vOut >= 200 && vOut <= 260 ? vOut : 230) : phase === 3 ? (vOut && vOut >= 360 && vOut <= 440 ? vOut : 415) : undefined;

  // ---- efficiency curve: ProfilPIO points are (DC in W, AC out W)
  const pio = blockPoints(text, /ProfilPIO=/i, /End of TCubicProfile/i).filter(([pin, pout]) => pin > 0 && pout > 0);
  const effCurve = pAc ? pio.map(([pin, pout]) => [r2((pout / (pAc * 1000)) * 100, 1), r2((pout / pin) * 100, 2)] as [number, number]).filter(([l, e]) => l > 0 && l <= 150 && e > 0 && e <= 100) : [];

  const spec: Partial<InverterSpec> = {
    make: str(m, "Manufacturer"), model: str(m, "Model"),
    acKw: pAc,
    phase,
    maxAcA: iMax ?? iNom,
    maxDcV: num(m, "VAbsMax"),
    mpptMinV: num(m, "VMppMin", "VMPPMin"), mpptMaxV: num(m, "VMppMax", "VMPPMax"),
    nomDcV: num(m, "VmppNom") ?? midVoltage(str(m, "VNomEff")),
    mpptCount: mppt,
    stringsPerMppt: inputs && mppt ? Math.max(1, Math.round(inputs / mppt)) : 1,
    maxInputA: iDc !== undefined ? r2(iDc / mppt, 1) : undefined,
    effPct: num(m, "EfficMax", "EfficEuro"),
    maxDcKw: kw("PMaxDC") ?? kw("PNomDC"),
    source: "ond",
  };
  // ---- everything else the file says (shown in the library and the report, used in the calculations)
  const mm = (k: string) => { const v = num(m, k); return v !== undefined && v > 0 ? Math.round(v < 10 ? v * 1000 : v) : undefined; };
  const tanMax = Math.max(Math.abs(num(m, "TanPhiMin") ?? 0), Math.abs(num(m, "TanPhiMax") ?? 0));
  const tr = (str(m, "Transfo") ?? "").toLowerCase();
  const derate = { fullC: num(m, "TPMax"), nomC: num(m, "TPNom"), limC: num(m, "TPLim1"), limKw: kw("PLim1"), offC: num(m, "TPLimAbs") };
  const extra: Partial<InverterSpec> = {
    acV, nomAcA: iNom, maxAcKw: pMaxAc,
    euroEffPct: num(m, "EfficEuro"),
    effCurve: effCurve.length >= 3 ? effCurve : undefined,
    thresholdW: num(m, "PSeuil"),
    derate: Object.values(derate).some((v) => v !== undefined) ? Object.fromEntries(Object.entries(derate).filter(([, v]) => v !== undefined)) as InverterSpec["derate"] : undefined,
    pfMin: tanMax > 0 ? r2(1 / Math.sqrt(1 + tanMax * tanMax), 2) : undefined,
    nightLossW: num(m, "Night_Loss"),
    widthMm: mm("Width"), heightMm: mm("Height"), depthMm: mm("Depth"), weightKg: num(m, "Weight"),
    transformer: tr.startsWith("without") ? "Transformerless" : tr ? "With transformer" : undefined,
    nInputs: inputs, dcTotalA: iDc, nomDcKw: kw("PNomDC"),
    dataSource: str(m, "DataSource"),
    phaseNote,
  };
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") (spec as Record<string, unknown>)[k] = v;

  const isc = num(m, "IscMax", "ISCMax", "IMaxSC");
  if (isc === undefined && dcFileIsPerMppt(iDc, mppt)) {
    // e.g. Deye SUN-5K-G04: IMaxDC=19.5 for 2 MPPTs is the per-MPPT Isc limit (datasheet 13 A input, 19.5 A Isc each), not 9.8 A each
    Object.assign(spec, perMpptFromIsc(iDc!), { dcPerMppt: true });
    spec.dcNote = dcNoteText(iDc!, mppt, spec.maxInputA!);
    warnings.push(spec.dcNote);
  } else {
    spec.maxIscA = isc !== undefined ? r2(isc / (isc > (spec.maxInputA ?? 0) * 1.6 ? mppt : 1), 1) : spec.maxInputA ? r2(spec.maxInputA * 1.25, 1) : undefined;
    if (isc === undefined) guessed.push("Max Isc per MPPT (1.25 × max input current)");
    if (iDc !== undefined && mppt > 1) guessed.push(`Max input current per MPPT (${spec.maxInputA} A = the file's ${iDc} A for all inputs ÷ ${mppt} MPPT; if the datasheet gives ${iDc} A per MPPT, enter that)`);
  }
  const vStart = num(m, "VStart", "VSeuil");
  spec.startV = vStart ?? (spec.mpptMinV !== undefined ? Math.round(spec.mpptMinV * 1.2) : undefined);
  if (vStart === undefined) guessed.push("Start voltage (1.2 × MPPT minimum) — check the datasheet");
  if (nMppt === undefined) guessed.push("Number of MPPTs (1) — check the datasheet");
  if (spec.phase === undefined) { spec.phase = (spec.acKw ?? 0) > 7 ? 3 : 1; spec.acV = spec.phase === 1 ? 230 : 415; guessed.push(`Phase (${spec.phase === 3 ? "three" : "single"})`); }
  if (pmaxDcIsOnlyRating(spec.maxDcKw, spec.acKw)) {
    spec.pvNote = pvNoteText(spec.maxDcKw!, spec.acKw!);
    spec.maxDcKw = r2(spec.acKw! * PV_PER_AC);
    warnings.push(spec.pvNote);
  }
  if (spec.maxDcKw === undefined && spec.acKw) { spec.maxDcKw = r2(spec.acKw * 1.4); guessed.push("Max PV power (1.4 × AC)"); }
  if (spec.maxAcA === undefined && spec.acKw) { spec.maxAcA = r2((spec.acKw * 1000) / (spec.phase === 3 ? Math.sqrt(3) * 415 : 230) * 1.05, 1); guessed.push("Max AC current"); }
  if (spec.euroEffPct === undefined && spec.effCurve) { spec.euroEffPct = euroFromCurve(spec.effCurve); guessed.push(`European efficiency (${spec.euroEffPct} %, worked out from the efficiency curve)`); }
  for (const [k, label] of [["make", "Manufacturer"], ["model", "Model"], ["acKw", "AC power (PNomConv)"], ["maxDcV", "Max DC voltage (VAbsMax)"], ["mpptMinV", "MPPT min (VMppMin)"], ["mpptMaxV", "MPPT max (VMPPMax)"], ["maxInputA", "Max DC current (IMaxDC)"], ["effPct", "Efficiency"]] as const) {
    if (spec[k] === undefined) missing.push(label);
  }
  // values the manufacturer's datasheet gives that the file leaves out or gets wrong
  spec.fromFile = Object.keys(spec).filter((k) => (spec as Record<string, unknown>)[k] !== undefined && !["make", "model", "source"].includes(k)
    && !(k === "maxDcKw" && spec.pvNote) && !guessed.some((g) => GUESS_KEYS[k]?.test(g)));
  const ds = datasheetFor("inverter", spec.make, spec.model);
  if (ds) {
    const pvNote = spec.pvNote;
    Object.assign(spec, withDatasheet("inverter", spec, ds));
    delete spec.pvNote;
    const settled = (g: string) => Object.keys(ds.values).some((k) => GUESS_KEYS[k]?.test(g));
    return { kind: "inverter", spec, missing, guessed: guessed.filter((g) => !settled(g)), warnings: warnings.filter((w) => w !== pvNote) };
  }
  return { kind: "inverter", spec, missing, guessed, warnings };
}
