// Inverter auto-suggestion: the inverter whose AC rating is nearest to the DC size (never one so small that DC/AC
// goes above the allowed maximum; settings.inverterRule "SMALLEST" keeps the older rule: the smallest one allowed),
// staying in the family (brand/series) the customer chose, and switching to three-phase above the threshold.
import type { CatalogOption, EngineSettings, InverterPick, Warning } from "./types";

const r2 = (x: number) => Math.round(x * 100) / 100;
const acOf = (o: CatalogOption) => Number(o.spec.acKw ?? 0);
const phaseOf = (o: CatalogOption): 1 | 3 => (Number(o.spec.phase) === 3 ? 3 : 1);
const familyOf = (o: CatalogOption | undefined) => String(o?.spec.family ?? o?.brandKey ?? "");

export function requiredPhase(dcKwp: number, s: EngineSettings, supplyPhase: 1 | 3 | null): 1 | 3 {
  if (dcKwp > s.threePhaseAboveKw + 1e-9) return 3;
  if (supplyPhase === 3 && s.matchSupplyPhase) return 3;
  return 1;
}

/**
 * Best inverter among `pool` for the DC size. "NEAREST" (default): the AC rating closest to the DC kWp among those
 * that are not too small (the smaller one on a tie). "SMALLEST": smallest AC inside [dc/max, dc/min], else the
 * smallest above dc/max.
 */
export function bestFor(pool: CatalogOption[], dcKwp: number, s: EngineSettings): CatalogOption | undefined {
  const sorted = pool.filter((o) => acOf(o) > 0).sort((a, b) => acOf(a) - acOf(b) || a.sort - b.sort);
  const minAc = dcKwp / s.dcAcMax;
  const maxAc = dcKwp / s.dcAcMin;
  if ((s.inverterRule ?? "NEAREST") === "NEAREST") {
    const ok = sorted.filter((o) => acOf(o) >= minAc - 1e-9);
    return ok.reduce<CatalogOption | undefined>((best, o) => (!best || Math.abs(acOf(o) - dcKwp) < Math.abs(acOf(best) - dcKwp) - 1e-9 ? o : best), undefined);
  }
  return sorted.find((o) => acOf(o) >= minAc - 1e-9 && acOf(o) <= maxAc + 1e-9) ?? sorted.find((o) => acOf(o) >= minAc - 1e-9);
}

export function pickInverter(
  options: CatalogOption[],
  dcKwp: number,
  s: EngineSettings,
  o: { manualKey: string | null; familyOf: string | undefined; supplyPhase: 1 | 3 | null;
    /** The package's own inverter stays for sizes up to the package's own kWp, while it is not too small. */
    keep?: { key: string | undefined; upToKwp: number } },
): { pick: InverterPick; warnings: Warning[] } | null {
  const warnings: Warning[] = [];
  const need = requiredPhase(dcKwp, s, o.supplyPhase);
  const minAcKw = r2(dcKwp / s.dcAcMax);
  if (need === 3 && o.supplyPhase === 1) warnings.push({ code: "SUPPLY_PHASE", severity: "warn", slotKey: "inverter", vars: { kw: s.threePhaseAboveKw } });

  const manual = o.manualKey ? options.find((x) => x.key === o.manualKey) : undefined;
  let chosen: CatalogOption | undefined;
  let auto = false;
  if (manual) {
    chosen = manual;
  } else {
    auto = true;
    const fam = familyOf(options.find((x) => x.key === o.familyOf));
    const phaseOk = options.filter((x) => phaseOf(x) === need);
    const inFamily = phaseOk.filter((x) => familyOf(x) === fam);
    const own = o.keep && dcKwp <= o.keep.upToKwp + 1e-9 ? inFamily.find((x) => x.key === o.keep!.key) : undefined;
    chosen = (own && acOf(own) >= dcKwp / s.dcAcMax - 1e-9 ? own : undefined) ?? bestFor(inFamily, dcKwp, s) ?? bestFor(phaseOk, dcKwp, s) ?? bestFor(options, dcKwp, s);
    if (!chosen) {
      // DC too large for every inverter: take the largest one and say so.
      chosen = [...options].sort((a, b) => acOf(b) - acOf(a))[0];
    }
  }
  if (!chosen) return null;
  const acKw = acOf(chosen);
  const ratio = acKw > 0 ? r2(dcKwp / acKw) : 0;
  if (acKw > 0 && ratio > s.dcAcMax + 1e-9) warnings.push({ code: "INVERTER_TOO_SMALL", severity: "warn", slotKey: "inverter", vars: { ratio, max: s.dcAcMax, minAc: minAcKw } });
  if (acKw > 0 && ratio < s.dcAcMin - 1e-9) warnings.push({ code: "INVERTER_OVERSIZED", severity: "info", slotKey: "inverter", vars: { ratio, min: s.dcAcMin } });
  if (phaseOf(chosen) !== need) warnings.push({ code: "INVERTER_PHASE", severity: need === 3 ? "warn" : "info", slotKey: "inverter", vars: { need } });
  return { pick: { optionKey: chosen.key, acKw, phase: phaseOf(chosen), ratio, auto, requiredPhase: need, minAcKw }, warnings };
}
