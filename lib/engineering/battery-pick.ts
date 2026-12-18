// Picking a battery for a hybrid / off-grid design in the electrical-design editor and page (pure, tested):
// which Library batteries suit the inverter's battery input, and the bank that carries the backup need best.
import { resolveBackup, sizeBank, suggestBattery } from "./battery";
import { autoStrings, rankInverters, type Supply } from "./calc";
import type { BatterySpec, DesignBackup, EngineeringDesign, InverterSpec, SystemType } from "./types";
import { takesBattery } from "./types";

/** The battery can go on this inverter: it has a battery input of the same bus that charges this chemistry. */
export function batteryFits(spec: Pick<BatterySpec, "chem" | "bus">, inv: Pick<InverterSpec, "topology" | "battery">): boolean {
  const port = inv.battery;
  return takesBattery(inv) && !!port && port.bus === spec.bus && port.chems.includes(spec.chem);
}

/**
 * The battery to start a design with: among those that fit the inverter, the bank that meets the backup need with the
 * least nominal energy, then the fewest modules, then lithium (LFP) first. Null when none fits.
 */
export function pickBattery<T extends { id: string; spec: BatterySpec }>(list: T[], inv: InverterSpec, backup: Pick<DesignBackup, "criticalKw" | "hours" | "criticalLoads">): T | null {
  const fits = list.filter((b) => batteryFits(b.spec, inv));
  if (!fits.length) return null;
  const scored = fits.map((b) => {
    const z = sizeBank(b.spec, inv, backup);
    const n = z.series * z.parallel;
    const met = n * b.spec.kwh >= z.requiredKwh - 1e-6 ? 0 : 1; // capped by the parallel limit: short of the need
    return { b, met, kwh: n * b.spec.kwh, n, lfp: b.spec.chem === "LFP" ? 0 : 1 };
  });
  scored.sort((a, b) => a.met - b.met || a.kwh - b.kwh || a.n - b.n || a.lfp - b.lfp || a.b.spec.model.localeCompare(b.b.spec.model));
  return scored[0].b;
}

/** System types the designer can choose, with a one-line meaning. */
export const SYSTEM_CHOICES: { value: SystemType; label: string; hint: string }[] = [
  { value: "ON_GRID", label: "On-grid", hint: "Solar and the grid, no battery. Stops in a power cut." },
  { value: "HYBRID", label: "Hybrid", hint: "Solar, battery and the grid. Keeps chosen loads running in a power cut." },
  { value: "OFF_GRID", label: "Off-grid", hint: "Solar and battery only, no grid connection." },
];

/** What a switch of system type can draw on: the Library and the survey. */
export interface SwitchContext {
  inverters: { id: string; spec: InverterSpec }[];
  batteries: { id: string; spec: BatterySpec }[];
  supply?: Supply | null;
  /** Monthly units from the project's savings inputs. */
  financeUnits?: number | null;
}
/** Battery, backup, load and export limit set while hybrid, kept for a switch back from on-grid. */
export type Kept = Pick<EngineeringDesign, "battery" | "backup" | "load" | "exportLimitKw">;

const restring = (x: EngineeringDesign): EngineeringDesign => ({ ...x, mppts: autoStrings(x.groups, x.module, x.inverter, x.inverterCount, x.site) });
const panelsKwp = (x: EngineeringDesign) => (x.groups.reduce((a, g) => a + g.count, 0) * x.module.wp) / 1000;

/** A hybrid / off-grid design keeps a battery that suits its inverter: a new one from the Library when it does not. */
export function fitBattery(x: EngineeringDesign, c: SwitchContext): EngineeringDesign {
  if (!x.systemType || x.systemType === "ON_GRID" || !takesBattery(x.inverter)) return x;
  if (x.battery && batteryFits(x.battery.spec, x.inverter)) return x;
  const need = x.backup ?? resolveBackup({}, c.supply?.backup ?? null);
  const b = pickBattery(c.batteries, x.inverter, need);
  return b ? { ...x, battery: suggestBattery({ ...b.spec, id: b.id }, x.inverter, need, { strategy: x.battery?.strategy, runM: x.battery?.runM ?? c.supply?.backup?.batteryToInverterM ?? 2 }) } : x;
}

/**
 * The design with another system type. To on-grid: every battery key goes (the design is exactly as one saved before
 * batteries existed) and is returned in `kept`. To hybrid / off-grid: the kept or survey backup need and load, an
 * inverter that takes a battery (the site's phase first) and a battery that suits it.
 */
export function switchSystem(x: EngineeringDesign, st: SystemType, c: SwitchContext, kept: Kept = {}): { design: EngineeringDesign; kept: Kept } {
  if ((x.systemType ?? "ON_GRID") === st) return { design: x, kept };
  if (st === "ON_GRID") {
    const { systemType: _s, battery, backup, load, exportLimitKw, ...rest } = x;
    return { design: rest, kept: { battery, backup, load, exportLimitKw } };
  }
  let y: EngineeringDesign = { ...x, systemType: st };
  if (!y.backup) y.backup = kept.backup ?? resolveBackup({}, c.supply?.backup ?? null);
  if (!y.load) y.load = kept.load ?? { monthlyUnits: c.supply?.monthlyUnits ?? c.financeUnits ?? null, shape: "RESIDENTIAL", seasonal: true };
  if (!y.battery && kept.battery) y.battery = kept.battery;
  if (st === "HYBRID" && y.exportLimitKw === undefined && kept.exportLimitKw !== undefined) y.exportLimitKw = kept.exportLimitKw;
  if (st === "OFF_GRID") delete y.exportLimitKw;
  if (!takesBattery(y.inverter)) {
    const list = rankInverters(c.inverters, panelsKwp(y), y.groups.length, st).filter((i) => takesBattery(i.spec));
    const phase = c.supply?.phase;
    const best = (phase ? list.find((i) => i.spec.phase === phase) : undefined) ?? list[0];
    if (best) y = restring({ ...y, inverterId: best.id, inverter: { ...best.spec }, inverterCount: best.count, acCores: best.spec.phase === y.inverter.phase ? y.acCores : null });
  }
  return { design: fitBattery(y, c), kept };
}
