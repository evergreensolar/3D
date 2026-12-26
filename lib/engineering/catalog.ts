// Default equipment catalogue. Electrical values are TYPICAL datasheet values for each module class /
// inverter model, good for design; admins should check them against the exact datasheet (Library →
// Modules / Inverters) before quoting a project.
import { datasheetFor, withDatasheet } from "./datasheets";
import type { BatterySpec, InverterSpec, ModuleSpec } from "./types";

type Class = Omit<ModuleSpec, "make" | "model" | "dcr" | "note">;

// Module classes (STC values) — 182 mm / 210R wafer half-cut modules common on Indian rooftops.
const PERC_144: Class[] = [530, 540, 545, 550].map((wp) => {
  const k = (wp - 540) / 10;
  return {
    wp, tech: "Mono PERC", cells: "144 half-cut", voc: +(49.6 + 0.15 * k).toFixed(2), isc: +(13.85 + 0.075 * k).toFixed(2),
    vmp: +(41.6 + 0.2 * k).toFixed(2), imp: +(12.99 + 0.07 * k).toFixed(2), tkVoc: -0.27, tkPmax: -0.35, tkIsc: 0.048,
    lengthMm: 2278, widthMm: 1134, weightKg: 27.5, maxSeriesFuseA: 25, maxSystemV: 1500, warrantyYears: 25,
  };
});
const PERC_SMALL: Class[] = [{ wp: 440, voc: 49.5, isc: 11.35, vmp: 41.3, imp: 10.66 }, { wp: 445, voc: 49.7, isc: 11.42, vmp: 41.5, imp: 10.73 }].map((c) => ({
  ...c, tech: "Mono PERC", cells: "144 half-cut", tkVoc: -0.28, tkPmax: -0.36, tkIsc: 0.05, lengthMm: 2094, widthMm: 1038, weightKg: 23.5,
  maxSeriesFuseA: 20, maxSystemV: 1500, warrantyYears: 25,
}));
const TOPCON_144: Class[] = [570, 575, 580, 585, 590].map((wp) => {
  const k = (wp - 580) / 5;
  return {
    wp, tech: "N-type TOPCon bifacial", cells: "144 half-cut", voc: +(51.4 + 0.2 * k).toFixed(2), isc: +(14.2 + 0.05 * k).toFixed(2),
    vmp: +(42.9 + 0.2 * k).toFixed(2), imp: +(13.53 + 0.05 * k).toFixed(2), tkVoc: -0.25, tkPmax: -0.29, tkIsc: 0.045,
    lengthMm: 2278, widthMm: 1134, weightKg: 32, maxSeriesFuseA: 30, maxSystemV: 1500, warrantyYears: 30,
  };
});
const TOPCON_132: Class[] = [600, 605, 610, 615, 620, 625].map((wp) => {
  const k = (wp - 615) / 5;
  return {
    wp, tech: "N-type TOPCon bifacial", cells: "132 half-cut (210R)", voc: +(49.1 + 0.2 * k).toFixed(2), isc: +(15.95 + 0.05 * k).toFixed(2),
    vmp: +(40.8 + 0.2 * k).toFixed(2), imp: +(15.08 + 0.05 * k).toFixed(2), tkVoc: -0.25, tkPmax: -0.29, tkIsc: 0.045,
    lengthMm: 2382, widthMm: 1134, weightKg: 33, maxSeriesFuseA: 30, maxSystemV: 1500, warrantyYears: 30,
  };
});

// Indian manufacturers (DCR lines available) and a few imported brands (non-DCR).
const INDIAN = ["Waaree", "Adani Solar", "Vikram Solar", "Tata Power Solar", "Premier Energies", "Goldi Solar", "RenewSys", "Saatvik", "Rayzon Solar", "Emmvee"];
const IMPORTED = ["LONGi", "Jinko Solar", "Trina Solar"];

export function defaultModules(): ModuleSpec[] {
  const out: ModuleSpec[] = [];
  const note = "Typical values for this module class — check the exact datasheet.";
  for (const make of INDIAN) {
    for (const c of [...PERC_SMALL, ...PERC_144]) out.push({ ...c, make, model: `${c.tech} ${c.wp} Wp (DCR)`, dcr: true, note });
    for (const c of TOPCON_144) out.push({ ...c, make, model: `TOPCon ${c.wp} Wp (DCR)`, dcr: true, note });
  }
  for (const make of IMPORTED) {
    for (const c of [...PERC_144, ...TOPCON_144, ...TOPCON_132.filter((x) => x.wp >= 610 && x.wp <= 620)]) out.push({ ...c, make, model: `${c.tech.replace("N-type ", "")} ${c.wp} Wp`, dcr: false, note });
  }
  // the large-format TOPCon range used by Evergreen: Premier Energies 600–625 Wp, Waaree 610–620 Wp
  for (const c of TOPCON_132.filter((x) => x.wp !== 605)) out.push({ ...c, make: "Premier Energies", model: `TOPCon ${c.wp} Wp (DCR)`, dcr: true, note });
  for (const c of TOPCON_132.filter((x) => x.wp >= 610 && x.wp <= 620)) out.push({ ...c, make: "Waaree", model: `TOPCon ${c.wp} Wp (DCR)`, dcr: true, note });
  return out;
}

// ---------------------------------------------------------------- real panels (maker's files)
/** Vikram Solar HYPERSOL 630 Wp, exactly as the portal reads the maker's PVsyst file (HYPERSOL VSMDH.66.630.05, DEKRA). */
const VIKRAM_630_PAN: Omit<ModuleSpec, "make" | "model" | "dcr"> = {
  wp: 630, voc: 49.5, isc: 16.05, vmp: 41.6, imp: 15.15, tech: "Mono bifacial", cells: "132 half-cut",
  tkIsc: 0.045, tkVoc: -0.25, tkPmax: -0.28, lengthMm: 2382, widthMm: 1134, weightKg: 32.1, maxSystemV: 1500,
  bifacial: true, bifaciality: 0.801, source: "pan", depthMm: 30, tolLowPct: 0, tolUpPct: 3,
  cellLayout: "Twin half cells", cellMm: [182, 105], nDiodes: 3, frontSurface: "AR-coated glass", dataSource: "DEKRA Testing and Certification",
  iam: [[0, 1], [20, 1], [40, 1], [65, 1], [70, 0.98], [75, 0.96], [80, 0.852], [85, 0.649], [90, 0]],
  lowLight: [[800, 0.39], [600, 0.53], [400, -0.17], [200, -1.26]],
  diode: { rs: 0.169, rsh: 500, rsh0: 22222, rshExp: 5.5, gamma: 1.06, muGamma: -0.0003, ncs: 66, ncp: 2, muIscMa: 7.15 },
  measured: [{ g: 1000, t: 25, voc: 49.5, isc: 16.05, vmp: 41.6, imp: 15.15, pmp: 630.24 }],
  maxSeriesFuseA: 30,
  fromFile: ["wp", "voc", "isc", "vmp", "imp", "cells", "tkIsc", "tkVoc", "tkPmax", "lengthMm", "widthMm", "weightKg", "maxSystemV", "bifacial", "bifaciality",
    "depthMm", "tolLowPct", "tolUpPct", "cellLayout", "cellMm", "nDiodes", "frontSurface", "dataSource", "iam", "lowLight", "diode", "measured"],
};

/** Panel added once to every install from the maker's PAN file and datasheet (lib/engineering/store.ts). Neither file
 *  says whether it is DCR; Evergreen confirmed that the one they buy is. */
export function vikram630(): ModuleSpec {
  const make = "Vikram Solar", model = "HYPERSOL VSMDH.66.630.05";
  return withDatasheet("module", { make, model, dcr: true, ...VIKRAM_630_PAN }, datasheetFor("module", make, model)!);
}

const inv = (o: Omit<InverterSpec, "note"> & { note?: string }): InverterSpec => ({ note: "Typical datasheet values — check before use.", ...o });

const PLACEHOLDER = "Class values (not from this make's datasheet) — import the .OND file or enter the datasheet values before use.";
function gtSeries(make: string, prefix: string): InverterSpec[] {
  const one = (kw: number, mppt: number) => inv({ make, model: `${prefix} ${kw} kW 1-ph`, phase: 1, acKw: kw, maxAcA: +(kw * 1000 / 230 * 1.05).toFixed(1), maxDcV: 550, mpptMinV: 80, mpptMaxV: 500, startV: 100, mpptCount: mppt, stringsPerMppt: 1, maxInputA: 15, maxIscA: 18, effPct: 97.3, maxDcKw: kw * 1.3, nomDcV: 360, note: PLACEHOLDER });
  const three = (kw: number, mppt: number, spm: number) => inv({ make, model: `${prefix} ${kw} kW 3-ph`, phase: 3, acKw: kw, maxAcA: +(kw * 1000 / (Math.sqrt(3) * 415) * 1.05).toFixed(1), maxDcV: 1100, mpptMinV: 180, mpptMaxV: 1000, startV: 200, mpptCount: mppt, stringsPerMppt: spm, maxInputA: spm > 1 ? 26 : 15, maxIscA: spm > 1 ? 32 : 20, effPct: 98.2, maxDcKw: kw * 1.3, nomDcV: 600, note: PLACEHOLDER });
  return [one(3, 1), one(5, 2), one(6, 2), three(8, 2, 1), three(10, 2, 1), three(15, 2, 2), three(20, 2, 2), three(25, 3, 2), three(30, 3, 2), three(50, 4, 3)];
}

export function defaultInverters(): InverterSpec[] {
  return [
    // Single phase, single MPPT
    inv({ make: "Growatt", model: "MIC 2000TL-X", phase: 1, acKw: 2, maxAcA: 9.5, maxDcV: 500, mpptMinV: 50, mpptMaxV: 500, startV: 50, mpptCount: 1, stringsPerMppt: 1, maxInputA: 13, maxIscA: 16.9, effPct: 97.4, maxDcKw: 2.8 }),
    inv({ make: "Growatt", model: "MIC 3000TL-X", phase: 1, acKw: 3, maxAcA: 14, maxDcV: 550, mpptMinV: 65, mpptMaxV: 500, startV: 80, mpptCount: 1, stringsPerMppt: 1, maxInputA: 13, maxIscA: 16.9, effPct: 97.6, maxDcKw: 4.2 }),
    inv({ make: "Solis", model: "Mini 3.6K-4G", phase: 1, acKw: 3.6, maxAcA: 16, maxDcV: 600, mpptMinV: 90, mpptMaxV: 520, startV: 120, mpptCount: 1, stringsPerMppt: 1, maxInputA: 14, maxIscA: 22, effPct: 97.5, maxDcKw: 4.3 }),
    inv({ make: "Sungrow", model: "SG3.0RS-S", phase: 1, acKw: 3, maxAcA: 13.7, maxDcV: 600, mpptMinV: 40, mpptMaxV: 560, startV: 50, mpptCount: 1, stringsPerMppt: 1, maxInputA: 16, maxIscA: 20, effPct: 97.7, maxDcKw: 4.5 }),
    // Single phase, dual MPPT
    inv({ make: "Growatt", model: "MIN 3000TL-X", phase: 1, acKw: 3, maxAcA: 13.6, maxDcV: 550, mpptMinV: 80, mpptMaxV: 550, startV: 100, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 97.6, maxDcKw: 4.5 }),
    inv({ make: "Growatt", model: "MIN 5000TL-X", phase: 1, acKw: 5, maxAcA: 22.7, maxDcV: 550, mpptMinV: 80, mpptMaxV: 550, startV: 100, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 97.9, maxDcKw: 7 }),
    inv({ make: "Growatt", model: "MIN 6000TL-X", phase: 1, acKw: 6, maxAcA: 27.2, maxDcV: 550, mpptMinV: 80, mpptMaxV: 550, startV: 100, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 97.9, maxDcKw: 8.4 }),
    inv({ make: "Solis", model: "S6-GR1P5K", phase: 1, acKw: 5, maxAcA: 25, maxDcV: 600, mpptMinV: 90, mpptMaxV: 520, startV: 120, mpptCount: 2, stringsPerMppt: 1, maxInputA: 16, maxIscA: 22, effPct: 97.7, maxDcKw: 8 }),
    inv({ make: "Huawei", model: "SUN2000-5KTL-L1", phase: 1, acKw: 5, maxAcA: 25, maxDcV: 600, mpptMinV: 90, mpptMaxV: 560, startV: 120, mpptCount: 2, stringsPerMppt: 1, maxInputA: 12.5, maxIscA: 18, effPct: 98.4, maxDcKw: 7.5 }),
    inv({ make: "Sungrow", model: "SG5.0RS", phase: 1, acKw: 5, maxAcA: 22.8, maxDcV: 600, mpptMinV: 40, mpptMaxV: 560, startV: 50, mpptCount: 2, stringsPerMppt: 1, maxInputA: 16, maxIscA: 20, effPct: 97.9, maxDcKw: 7.5 }),
    // Three phase, dual MPPT
    inv({ make: "Growatt", model: "MOD 8KTL3-X", phase: 3, acKw: 8, maxAcA: 13.3, maxDcV: 1100, mpptMinV: 140, mpptMaxV: 1000, startV: 160, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 98.4, maxDcKw: 12 }),
    inv({ make: "Growatt", model: "MOD 10KTL3-X", phase: 3, acKw: 10, maxAcA: 16.7, maxDcV: 1100, mpptMinV: 140, mpptMaxV: 1000, startV: 160, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 98.4, maxDcKw: 15 }),
    inv({ make: "Solis", model: "S5-GR3P10K", phase: 3, acKw: 10, maxAcA: 16, maxDcV: 1100, mpptMinV: 160, mpptMaxV: 850, startV: 180, mpptCount: 2, stringsPerMppt: 2, maxInputA: 22, maxIscA: 34.3, effPct: 98.5, maxDcKw: 14 }),
    inv({ make: "Sungrow", model: "SG10RT", phase: 3, acKw: 10, maxAcA: 16.7, maxDcV: 1100, mpptMinV: 160, mpptMaxV: 1000, startV: 180, mpptCount: 2, stringsPerMppt: 2, maxInputA: 25, maxIscA: 32, effPct: 98.6, maxDcKw: 15 }),
    inv({ make: "Huawei", model: "SUN2000-10KTL-M1", phase: 3, acKw: 10, maxAcA: 16.9, maxDcV: 1100, mpptMinV: 140, mpptMaxV: 980, startV: 200, mpptCount: 2, stringsPerMppt: 2, maxInputA: 22, maxIscA: 30, effPct: 98.6, maxDcKw: 15 }),
    inv({ make: "Growatt", model: "MID 15KTL3-X", phase: 3, acKw: 15, maxAcA: 25, maxDcV: 1100, mpptMinV: 200, mpptMaxV: 1000, startV: 250, mpptCount: 2, stringsPerMppt: 2, maxInputA: 26, maxIscA: 32, effPct: 98.6, maxDcKw: 21 }),
    // Brands used by Evergreen. Placeholder class values until the .OND file / datasheet is imported (Library → Inverters).
    ...gtSeries("PV Blink", "PVB"),
    ...gtSeries("Microtek", "Grid-Tie"),
    inv({ make: "Sungrow", model: "SG20RT", phase: 3, acKw: 20, maxAcA: 33.4, maxDcV: 1100, mpptMinV: 160, mpptMaxV: 1000, startV: 180, mpptCount: 2, stringsPerMppt: 2, maxInputA: 25, maxIscA: 32, effPct: 98.5, maxDcKw: 28 }),
  ];
}

// ---------------------------------------------------------------- hybrid inverters and batteries
// Generic class values only (no maker's figures): the design head enters real models (Deye, Growatt SPH/SPF, Solis,
// Sungrow SH, Luminous / UTL PCUs …) from their datasheets in Library → Inverters / Batteries before quoting.
// Added once to every install (AppSetting "battery-seeded", lib/engineering/store.ts).

export const GENERIC_NOTE = "Typical values – enter the maker's datasheet before quoting";
const GENERIC = "Generic";

/** Hybrid inverters (battery + backup + grid) and an Indian solar PCU, single and three phase. */
export function defaultHybridInverters(): InverterSpec[] {
  const lv = (kw: number, mppt: number, batA: number): InverterSpec => ({
    make: GENERIC, model: `Hybrid ${kw} kW 1-ph (48 V battery)`, phase: 1, acKw: kw, maxAcA: +(kw * 1000 / 230 * 1.05).toFixed(1), acV: 230,
    maxDcV: 500, mpptMinV: 125, mpptMaxV: 425, startV: 150, mpptCount: mppt, stringsPerMppt: 1, maxInputA: 13, maxIscA: 17,
    effPct: 97.6, euroEffPct: 96.5, maxDcKw: +(kw * 1.3).toFixed(1), nomDcV: 370, source: "generic", note: GENERIC_NOTE,
    topology: "hybrid", coupling: "DC",
    battery: { bus: "LV", chems: ["LFP", "LEAD_ACID_TUBULAR", "LEAD_ACID_VRLA"], vMin: 40, vMax: 60, vNom: 48, maxChargeA: batA, maxDischargeA: batA, maxChargeKw: kw, maxDischargeKw: kw, bmsComm: ["CAN", "RS485"], gridCharge: true },
    backup: { kw, peakKva: kw * 2, peakS: 10, switchMs: 4, port: "EPS" },
    exportLimit: true, parallelMax: 1,
  });
  const hv3 = (kw: number): InverterSpec => ({
    make: GENERIC, model: `Hybrid ${kw} kW 3-ph (HV battery)`, phase: 3, acKw: kw, maxAcA: +(kw * 1000 / (Math.sqrt(3) * 415) * 1.05).toFixed(1), acV: 415,
    maxDcV: 1000, mpptMinV: 200, mpptMaxV: 850, startV: 180, mpptCount: 2, stringsPerMppt: 1, maxInputA: 20, maxIscA: 25,
    effPct: 97.6, euroEffPct: 97, maxDcKw: +(kw * 1.3).toFixed(1), nomDcV: 600, source: "generic", note: GENERIC_NOTE,
    topology: "hybrid", coupling: "DC",
    battery: { bus: "HV", chems: ["LFP"], vMin: 160, vMax: 700, maxChargeA: 25, maxDischargeA: 25, maxChargeKw: kw, maxDischargeKw: kw, bmsComm: ["CAN"], gridCharge: true },
    backup: { kw, peakKva: kw * 1.5, peakS: 10, switchMs: 10, port: "EPS" },
    exportLimit: true, parallelMax: 1,
  });
  const pcu: InverterSpec = {
    make: GENERIC, model: "Solar PCU 3 kW 1-ph (48 V lead-acid)", phase: 1, acKw: 3, maxAcA: 13.7, acV: 230,
    // PCUs have a low-voltage PV charge controller: strings of 2–3 panels
    maxDcV: 145, mpptMinV: 60, mpptMaxV: 115, startV: 65, mpptCount: 1, stringsPerMppt: 3, maxInputA: 60, maxIscA: 70,
    effPct: 93, maxDcKw: 3.5, nomDcV: 90, source: "generic", note: GENERIC_NOTE,
    topology: "off-grid-pcu", coupling: "DC",
    battery: { bus: "LV", chems: ["LEAD_ACID_TUBULAR", "LEAD_ACID_VRLA"], vMin: 42, vMax: 58, vNom: 48, maxChargeA: 60, maxDischargeA: 80, maxChargeKw: 3, maxDischargeKw: 3, bmsComm: ["NONE"], gridCharge: true },
    backup: { kw: 3, peakKva: 4.5, peakS: 5, switchMs: 15, port: "UPS" },
    exportLimit: false,
  };
  return [lv(3, 1, 65), lv(5, 2, 120), lv(6, 2, 135), lv(8, 2, 190), hv3(10), pcu];
}

/** Battery modules: 48 V LFP racks, an HV LFP module for series stacks, and tubular lead-acid blocks. */
export function defaultBatteries(): BatterySpec[] {
  const base = { make: GENERIC, source: "generic" as const, note: GENERIC_NOTE };
  const lfp48 = (ah: number): BatterySpec => ({
    ...base, model: `LFP 48 V ${ah} Ah${ah === 100 ? " (rack)" : ""}`, chem: "LFP", bus: "LV", nomV: 51.2, vMin: 44.8, vMax: 57.6, ah, kwh: +(51.2 * ah / 1000).toFixed(2),
    dodPct: 90, maxChargeA: ah / 2, maxDischargeA: ah, rtePct: 95, cycles: 6000, cyclesAtDodPct: 80, calendarYears: 15, calendarRefC: 25,
    warrantyYears: 10, eolPct: 70, selfDischargePctMonth: 2, bms: true, bmsComm: ["CAN", "RS485"], seriesMax: 1, parallelMax: 15, tempMinC: 0, tempMaxC: 50,
  });
  const hv: BatterySpec = {
    ...base, model: "HV LFP module 2.56 kWh", chem: "LFP", bus: "HV", nomV: 51.2, vMin: 44.8, vMax: 57.6, ah: 50, kwh: 2.56,
    dodPct: 90, maxChargeA: 25, maxDischargeA: 50, rtePct: 95, cycles: 6000, cyclesAtDodPct: 80, calendarYears: 15, calendarRefC: 25,
    warrantyYears: 10, eolPct: 70, selfDischargePctMonth: 2, bms: true, bmsComm: ["CAN"], seriesMax: 8, parallelMax: 1, tempMinC: 0, tempMaxC: 50,
  };
  const tubular = (ah: number): BatterySpec => ({
    ...base, model: `Tubular lead-acid 12 V ${ah} Ah (C10)`, chem: "LEAD_ACID_TUBULAR", bus: "LV", nomV: 12, vMin: 10.5, vMax: 14.4, ah, kwh: +(12 * ah / 1000).toFixed(2),
    dodPct: 50, maxChargeA: ah / 10, maxDischargeA: ah / 5, rtePct: 80, cycles: 1500, cyclesAtDodPct: 50, calendarYears: 6, calendarRefC: 27,
    warrantyYears: 5, eolPct: 80, selfDischargePctMonth: 4, bms: false, bmsComm: ["NONE"], seriesMax: 4, parallelMax: 2, tempMinC: -10, tempMaxC: 45, ventilation: true,
  });
  return [lfp48(100), lfp48(200), hv, tubular(150), tubular(200)];
}
