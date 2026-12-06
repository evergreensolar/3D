// Shading loss string by string. Panels in a string are in series, so they all carry the same current: a
// shaded panel does not just lose its own output — it either holds the current of the whole string down, or
// its bypass diodes switch it out and the string loses that panel's voltage. The inverter's MPPT picks
// whichever of these gives more power. Panel-by-panel shading (the 3D model's shading %) misses this.
//
// Model: every panel has three bypass-diode sections; processing stores, for each month × half-hour, how much
// of each section's current is lost to direct shade (0–4 quarters). Each section works at diffuse light +
// the unshaded share of the beam. A string at current level g keeps every section that can carry g and
// bypasses the rest: P(g) = g × (sections ≥ g); the MPPT finds the best g. Irradiance on each panel's own tilt
// and direction (long-term average weather), weighted by the days in each month.
import { irradianceTable, panelPoa, PROFILE_HOURS, STEP_H } from "@/lib/energy/model";
import type { StringPlan } from "./stringplan";

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const ALBEDO = 0.2;

export interface StringShadeRow {
  no: number; inverter: number; mppt: number; panels: number;
  /** Panels that lose more than 1 % of their own sun to shade over the year. */
  shadedPanels: number;
  /** Wiring position of the most shaded panel and its own loss, %. */
  worst: { pos: number; lossPct: number } | null;
  /** Loss if each panel only lost its own shaded share (what the area shading % suggests), %. */
  panelLossPct: number;
  /** Loss of the string as wired in series (with bypass diodes), %. */
  stringLossPct: number;
}

export interface StringShade {
  rows: StringShadeRow[];
  /** All strings together, % of the unshaded output. */
  panelLossPct: number;
  stringLossPct: number;
  /** Extra loss from series wiring, % of the panel-by-panel output (what the estimate does not hold yet). */
  extraPct: number;
  /** Each panel's own loss to shade over the year, % (panels.json order). */
  panelPct: number[];
}

/**
 * @param plan    string plan of the design (panel → string, in panels.json order)
 * @param panels  panels.json entries (normal and the bypass-section shade codes)
 */
export function stringShading(plan: StringPlan, panels: { normal: number[]; bypass?: string }[], ctx: { lat: number; lng: number; northOffsetDeg: number }): StringShade | null {
  const H = PROFILE_HOURS.length;
  if (!panels.some((p) => p.bypass && p.bypass.length >= 12 * H * 3)) return null;
  const members = plan.strings.map((s) => plan.panels.map((x, i) => (x.string === s.no ? i : -1)).filter((i) => i >= 0).sort((a, b) => plan.panels[a].pos - plan.panels[b].pos));
  const acc = plan.strings.map(() => ({ free: 0, panel: 0, string: 0 }));
  const own = panels.map(() => ({ free: 0, got: 0 }));

  for (let month = 1; month <= 12; month++) {
    const table = irradianceTable(ctx.lat, ctx.lng, ctx.northOffsetDeg, month);
    const w = DAYS[month - 1] * STEP_H;
    table.forEach((irr, h) => {
      if (!irr.up) return;
      const k = ((month - 1) * H + h) * 3;
      members.forEach((idx, si) => {
        const cap: number[] = [];
        let free = 0, panel = 0;
        for (const i of idx) {
          const n = panels[i].normal as [number, number, number];
          const full = panelPoa(n, irr, 0, ALBEDO), diffuse = panelPoa(n, irr, 1, ALBEDO), beam = full - diffuse;
          const code = panels[i].bypass;
          let got = 0;
          for (let s = 0; s < 3; s++) {
            const q = code && code.length >= k + 3 ? Number(code[k + s]) / 4 : 0;
            const c = diffuse + beam * (1 - q);
            cap.push(c);
            got += c / 3;
          }
          free += full; panel += got;
          own[i].free += full * w; own[i].got += got * w;
        }
        // series string with bypass diodes: best current level
        cap.sort((a, b) => b - a);
        let best = 0;
        for (let j = 0; j < cap.length; j++) best = Math.max(best, (cap[j] * (j + 1)) / 3);
        acc[si].free += free * w; acc[si].panel += panel * w; acc[si].string += best * w;
      });
    });
  }

  const pct = (a: number, b: number) => (b > 0 ? Math.round((1 - a / b) * 1000) / 10 : 0);
  const rows: StringShadeRow[] = plan.strings.map((s, si) => {
    const idx = members[si];
    const losses = idx.map((i) => ({ pos: plan.panels[i].pos, lossPct: pct(own[i].got, own[i].free) }));
    const worst = losses.length ? losses.reduce((a, b) => (b.lossPct > a.lossPct ? b : a)) : null;
    return {
      no: s.no, inverter: s.inverter, mppt: s.mppt, panels: idx.length,
      shadedPanels: losses.filter((x) => x.lossPct > 1).length,
      worst: worst && worst.lossPct > 0 ? worst : null,
      panelLossPct: pct(acc[si].panel, acc[si].free),
      stringLossPct: Math.max(pct(acc[si].string, acc[si].free), pct(acc[si].panel, acc[si].free)),
    };
  });
  const T = acc.reduce((a, b) => ({ free: a.free + b.free, panel: a.panel + b.panel, string: a.string + b.string }), { free: 0, panel: 0, string: 0 });
  return {
    rows,
    panelLossPct: pct(T.panel, T.free),
    stringLossPct: pct(T.string, T.free),
    extraPct: T.panel > 0 ? Math.max(0, Math.round((1 - T.string / T.panel) * 1000) / 10) : 0,
    panelPct: own.map((x) => pct(x.got, x.free)),
  };
}
