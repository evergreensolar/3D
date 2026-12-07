// Validation for equipment specs and saved electrical designs (API input).
import { z } from "zod";

const n = (min: number, max: number) => z.number().finite().min(min).max(max);
const str = (max = 120) => z.string().trim().min(1).max(max);

export const moduleSpecSchema = z.object({
  make: str(), model: str(), wp: n(50, 1000), tech: str(60), cells: z.string().max(60).default(""),
  voc: n(5, 120), isc: n(1, 30), vmp: n(5, 110), imp: n(1, 30),
  tkVoc: n(-1, 0), tkPmax: n(-1, 0), tkIsc: n(0, 0.2),
  lengthMm: n(500, 3500), widthMm: n(300, 2000), weightKg: n(1, 80),
  maxSeriesFuseA: n(5, 60), maxSystemV: n(600, 1500), dcr: z.boolean(), noct: n(30, 60).optional(), bifacial: z.boolean().optional(), bifaciality: n(0.3, 1).optional(), source: z.string().max(20).optional(), warrantyYears: n(1, 40).optional(), note: z.string().max(300).optional(),
  depthMm: n(1, 200).optional(), tolLowPct: n(-10, 10).optional(), tolUpPct: n(-10, 10).optional(),
  cellLayout: z.string().max(60).optional(), cellMm: z.tuple([n(10, 400), n(10, 400)]).optional(), nDiodes: z.number().int().min(1).max(12).optional(),
  frontSurface: z.string().max(60).optional(), dataSource: z.string().max(120).optional(), lidPct: n(0, 10).optional(),
  iam: z.array(z.tuple([n(0, 90), n(0, 1.2)])).max(30).optional(), lowLight: z.array(z.tuple([n(10, 1100), n(-30, 10)])).max(20).optional(),
  diode: z.object({ rs: n(0, 20), rsh: n(1, 1e6), rsh0: n(1, 1e7).optional(), rshExp: n(0, 50).optional(), gamma: n(0.5, 3), muGamma: n(-0.05, 0.05).optional(), ncs: z.number().int().min(1).max(300), ncp: z.number().int().min(1).max(10).optional(), muIscMa: n(-50, 50).optional() }).optional(),
}).refine((m) => m.vmp < m.voc && m.imp < m.isc, { message: "Vmp must be below Voc and Imp below Isc" });

export const inverterSpecSchema = z.object({
  make: str(), model: str(), phase: z.union([z.literal(1), z.literal(3)]), acKw: n(0.5, 250), maxAcA: n(1, 400),
  maxDcV: n(100, 1500), mpptMinV: n(10, 1000), mpptMaxV: n(50, 1500), startV: n(10, 1000),
  mpptCount: z.number().int().min(1).max(20), stringsPerMppt: z.number().int().min(1).max(10),
  maxInputA: n(1, 100), maxIscA: n(1, 120), effPct: n(80, 99.9), maxDcKw: n(0.5, 400).optional(), nomDcV: n(50, 1500).optional(), source: z.string().max(20).optional(), note: z.string().max(300).optional(),
}).refine((i) => i.mpptMinV < i.mpptMaxV && i.mpptMaxV <= i.maxDcV, { message: "MPPT range must be inside the max DC voltage" });

const vec = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const engineeringSchema = z.object({
  version: z.literal(1),
  moduleId: z.string().nullable(), module: moduleSpecSchema,
  inverterId: z.string().nullable(), inverter: inverterSpecSchema,
  inverterCount: z.number().int().min(1).max(20),
  mppts: z.array(z.object({ strings: z.array(z.object({ segments: z.array(z.object({ group: z.string().max(4), count: z.number().int().min(0).max(60) })).max(8) })).max(12) })).max(200),
  groups: z.array(z.object({ id: z.string().max(4), label: z.string().max(60), tilt: n(0, 90), azimuth: n(0, 360), count: z.number().int().min(0).max(5000), normal: vec })).max(26),
  dcRunM: n(1, 500), acRunM: n(1, 500), acCable: z.enum(["cu", "al", "cu-flex"]).optional(),
  acMm2: n(1, 400).nullable().optional(), acCores: z.string().max(6).nullable().optional(), dcMm2: n(1, 50).nullable().optional(),
  site: z.object({ minC: n(-30, 30), maxAmbC: n(20, 55) }),
  earthing: z.object({ pits: z.number().int().min(3).max(10), laType: z.enum(["conventional", "ese"]), material: z.enum(["copper", "gi"]).optional() }),
  mounting: z.enum(["elevated", "flush"]).optional(),
  rear: z.object({ surface: z.enum(["concrete", "white", "tin", "tiles", "ground", "custom"]), albedo: n(0.05, 0.9), heightM: n(0, 10).nullable() }).optional(),
});
