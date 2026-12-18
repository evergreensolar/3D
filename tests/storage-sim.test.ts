// Hybrid + battery, WP2: load shapes (lib/energy/loadprofile.ts) and the typical-day battery dispatch
// (lib/energy/storage.ts): energy balance, SOC limits, no battery export, TOU window, steady state, cuts, off-grid, life.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMERCIAL_24H, loadProfile, RESIDENTIAL_24H, resolveMonthlyUnits, SEASONAL_INDEX } from "@/lib/energy/loadprofile";
import { batteryLife, inWindow, lowSunRefill, outageFit, outageMask, outageText, simulateStorage, SLOTS, type StorageParams } from "@/lib/energy/storage";
import { storageLosses } from "@/lib/engineering/battery";
import type { StorageFlows } from "@/lib/engineering/types";

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);

/** A sunny bell 06:00–18:00 (kWh per half-hour), peak `kw` × 0.5 h, scaled by month. */
const pvDay = (kw: number, k = 1) => Array.from({ length: SLOTS }, (_, t) => { const h = t / 2 + 0.25; return h > 6 && h < 18 ? kw * k * Math.sin(((h - 6) / 12) * Math.PI) * 0.5 : 0; });
const PV = Array.from({ length: 12 }, (_, m) => pvDay(4.5, m === 11 ? 0.7 : m === 6 ? 0.8 : 1));
const LOAD = loadProfile({ monthlyUnits: 300, shape: "RESIDENTIAL", seasonal: true }).months.map((m) => m.slots);
const LFP_EFF = { ch: 0.97, bc: Math.sqrt(0.95), bd: Math.sqrt(0.95), inv: 0.95 };
const base = (o: Partial<StorageParams> = {}): StorageParams => ({
  enomKwh: 10.24, socMax: 0.95, socMin: 0.1, floor: 0.52, strategy: "BACKUP", chargeKw: 5, dischargeKw: 5, eff: LFP_EFF,
  selfDischargePctMonth: 2, gridChargeToFloor: true, touWindow: [18, 23], grid: true, exportAllowed: true, exportLimitKw: null,
  criticalKw: 1, outage: outageMask({ cutHoursPerDay: 1.5, cutTimes: ["EVENING"] }), ...o,
});

/** pv + import = load served + export + unused + curtailed + losses + ΔSOC. */
function balance(f: StorageFlows) {
  const lhs = f.pvKwh + f.importKwh;
  const rhs = (f.loadKwh - f.shedKwh - f.unservedKwh) + f.exportKwh + f.unusedKwh + f.curtailedKwh + f.chargerLossKwh + f.batteryLossKwh + f.invLossKwh + f.dSocKwh;
  return lhs - rhs;
}

// ---------------------------------------------------------------- load profile

test("load shapes: each sums to 1; the year adds up to 12 × monthly units; summer above winter; peak = busiest hour × 2", () => {
  assert.ok(near(sum(COMMERCIAL_24H), 1, 1e-9));
  assert.ok(near(sum(RESIDENTIAL_24H), 1, 0.01));
  assert.ok(near(sum(SEASONAL_INDEX) / 12, 1, 1e-9));
  const lp = loadProfile({ monthlyUnits: 300, shape: "RESIDENTIAL", seasonal: true });
  const year = lp.months.reduce((s, m) => s + sum(m.slots) * m.days, 0);
  assert.ok(near(year, 3600, 1e-6), `${year}`);
  assert.equal(lp.annualKwh, 3600);
  assert.ok(lp.months[4].dailyKwh > lp.months[0].dailyKwh * 1.4, "May (fans, AC) well above January");
  // evening peak: 19:00–20:00 is the busiest hour of a home
  const may = lp.months[4].slots;
  assert.equal(may.indexOf(Math.max(...may)), 38);
  assert.ok(near(lp.peakKw, Math.max(...lp.months.map((m) => m.slots[38] * 2)) * 2, 1e-9));
  assert.ok(near(lp.avgKw, 3600 / 8760, 1e-9));
  const flat = loadProfile({ monthlyUnits: 300, shape: "COMMERCIAL", seasonal: false });
  assert.ok(flat.months.every((m) => near(m.dailyKwh, flat.months[0].dailyKwh, 1e-9)), "not seasonal = same every day");
  assert.ok(flat.months[0].slots[24] > flat.months[0].slots[4] * 5, "shop: noon well above night");
});

test("monthly units: design → survey → savings inputs → PV-equal (flagged)", () => {
  assert.deepEqual(resolveMonthlyUnits({ design: 250, survey: 300, finance: 400, pvAnnualKwh: 7200 }), { units: 250, source: "design" });
  assert.deepEqual(resolveMonthlyUnits({ design: null, survey: 300, finance: 400 }), { units: 300, source: "survey" });
  assert.deepEqual(resolveMonthlyUnits({ survey: 0, finance: 400 }), { units: 400, source: "finance" });
  assert.deepEqual(resolveMonthlyUnits({ pvAnnualKwh: 7200 }), { units: 600, source: "pv-equal" });
  assert.deepEqual(resolveMonthlyUnits({}), { units: 0, source: "pv-equal" });
});

// ---------------------------------------------------------------- outages

test("outage mask: the default evening cut is 18:30–20:00; windows are centred, night wraps midnight; 0 cuts = none", () => {
  const ev = outageMask({ cutHoursPerDay: 1.5, cutTimes: ["EVENING"] });
  assert.deepEqual(ev.map((x, i) => (x ? i : -1)).filter((i) => i >= 0), [37, 38, 39]);
  assert.equal(outageText(ev), "18:30–20:00");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 2, cutTimes: ["NIGHT"] })), "01:00–03:00");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 8, cutTimes: ["NIGHT"] })), "22:00–06:00", "a run across midnight reads as one");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 2, cutTimes: ["MORNING", "EVENING"] })), "07:30–08:30, 19:00–20:00");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 2, cutsPerDay: 0, cutTimes: ["DAY"] })), "none");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 0 })), "none");
  assert.equal(outageText(new Array(SLOTS).fill(true)), "all day");
  // longer than the window: modelled in full, centred on the window and running past it (never silently cut short)
  assert.equal(outageMask({ cutHoursPerDay: 10, cutTimes: ["MORNING"] }).filter(Boolean).length, 20, "10 h of cuts stay 10 h");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 10, cutTimes: ["EVENING"] })), "14:30–00:30");
  assert.equal(outageText(outageMask({ cutHoursPerDay: 10 })), "14:30–00:30", "no time given = evening");
  // overlapping parts grow at their ends until the day has its hours
  assert.equal(outageMask({ cutHoursPerDay: 20, cutTimes: ["MORNING", "DAY"] }).filter(Boolean).length, 40);
  assert.equal(outageMask({ cutHoursPerDay: 30, cutTimes: ["DAY"] }).filter(Boolean).length, SLOTS, "at most all day");
  assert.deepEqual(outageFit({ cutHoursPerDay: 10, cutTimes: ["EVENING"] }), { fits: false, hours: 10, windowHours: 5 });
  assert.equal(outageFit({ cutHoursPerDay: 1.5, cutTimes: ["EVENING"] }).fits, true);
  assert.equal(outageFit({ cutHoursPerDay: 8, cutTimes: ["NIGHT"] }).fits, true, "a full night across midnight fits");
  assert.ok(inWindow(23.5, [22, 6]) && inWindow(1, [22, 6]) && !inWindow(12, [22, 6]));
});

// ---------------------------------------------------------------- dispatch

test("energy is conserved month by month within 0.1 kWh, for every strategy, with cuts, export limits and off-grid", () => {
  const cases: Partial<StorageParams>[] = [
    {}, { strategy: "SELF_USE", floor: 0.2, gridChargeToFloor: false }, { strategy: "TOU", floor: 0.2 },
    { exportLimitKw: 0.5 }, { exportAllowed: false, exportLimitKw: 0 }, { enomKwh: 2, chargeKw: 1, dischargeKw: 0.6, criticalKw: 1.5 },
    { grid: false, floor: 0.1, gridChargeToFloor: false }, { outage: outageMask({ cutHoursPerDay: 4, cutTimes: ["DAY", "NIGHT"] }) },
  ];
  for (const c of cases) {
    const s = simulateStorage({ pv: PV, load: LOAD, params: base(c) });
    for (const m of s.months) assert.ok(Math.abs(balance(m)) < 0.1, `${JSON.stringify(c)} month ${m.month}: ${balance(m)}`);
    assert.ok(Math.abs(balance(s.annual)) < 0.5, `${JSON.stringify(c)} year: ${balance(s.annual)}`);
    // PV goes only to the load, the battery, the grid or is lost: the battery never exports
    const a = s.annual;
    assert.ok(near(a.pvKwh, a.directKwh + a.batInAcKwh + a.exportKwh + a.unusedKwh + a.curtailedKwh, 1e-6));
    assert.ok(a.exportKwh <= s.noBattery.exportKwh + 1e-6, "never more export than without a battery");
  }
});

test("SOC stays within [min, max]; with the grid up it never goes below the reserve", () => {
  for (const c of [{}, { strategy: "SELF_USE" as const, floor: 0.2 }, { grid: false, floor: 0.1 }, { enomKwh: 3, outage: outageMask({ cutHoursPerDay: 6, cutTimes: ["NIGHT"] }) }]) {
    const p = base(c);
    const s = simulateStorage({ pv: PV, load: LOAD, params: p });
    for (const m of s.months) {
      assert.ok(m.minSocPct >= p.socMin * 100 - 0.1 && m.maxSocPct <= p.socMax * 100 + 0.1, `${JSON.stringify(c)} ${m.month}: ${m.minSocPct}–${m.maxSocPct}`);
      m.socDay.forEach((soc, t) => { if (p.grid && !p.outage[t] && !p.outage[(t + SLOTS - 1) % SLOTS]) assert.ok(soc >= p.floor * 100 - 0.2, `grid up slot ${t}: ${soc}`); });
    }
  }
});

test("with no PV the battery never feeds the grid, even when full", () => {
  const s = simulateStorage({ pv: PV.map((d) => d.map(() => 0)), load: LOAD, params: base({ strategy: "SELF_USE", floor: 0.2, startSoc: 0.95 }) });
  assert.equal(s.annual.exportKwh, 0);
  assert.equal(s.annual.batInAcKwh, 0);
});

test("no battery: E_user = min(PV, load) slot by slot (PVsyst §2.3), and the sim with an empty bank gives the same", () => {
  let direct = 0, exp = 0, imp = 0;
  PV.forEach((d, m) => d.forEach((p, t) => { const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m]; direct += Math.min(p, LOAD[m][t]) * days; exp += Math.max(0, p - LOAD[m][t]) * days; imp += Math.max(0, LOAD[m][t] - p) * days; }));
  const s = simulateStorage({ pv: PV, load: LOAD, params: base({ enomKwh: 0, outage: new Array(SLOTS).fill(false) }) });
  assert.ok(near(s.noBattery.directKwh, direct, 1e-6) && near(s.noBattery.exportKwh, exp, 1e-6) && near(s.noBattery.importKwh, imp, 1e-6));
  assert.ok(near(s.annual.directKwh, direct, 1e-6) && near(s.annual.exportKwh, exp, 1e-6) && near(s.annual.importKwh, imp, 1e-6));
  assert.equal(s.annual.batOutKwh, 0);
  // and a battery moves PV from export to the evening: more self-use, less import
  const b = simulateStorage({ pv: PV, load: LOAD, params: base({ strategy: "SELF_USE", floor: 0.2, gridChargeToFloor: false }) });
  assert.ok(b.annual.selfConsumptionPct > s.noBattery.selfConsumptionPct + 10, `${b.annual.selfConsumptionPct} vs ${s.noBattery.selfConsumptionPct}`);
  assert.ok(b.annual.importKwh < s.annual.importKwh * 0.6);
});

test("TOU discharges only inside its window while the grid is up", () => {
  const p = base({ strategy: "TOU", floor: 0.2, touWindow: [18, 23], outage: new Array(SLOTS).fill(false), selfDischargePctMonth: 0 });
  const s = simulateStorage({ pv: PV, load: LOAD, params: p });
  for (const m of s.months) {
    m.socDay.forEach((soc, t) => {
      const prev = m.socDay[(t + SLOTS - 1) % SLOTS];
      const h = t * 0.5;
      if (!inWindow(h, [18, 23])) assert.ok(soc >= prev - 0.05, `month ${m.month} slot ${t}: ${prev} → ${soc} outside the window`);
    });
    assert.ok(m.batOutKwh > 0, "it does discharge in the evening");
  }
});

test("steady state: each typical day ends where it starts (ΔSOC ≈ 0), reported in the year", () => {
  const p = base();
  const s = simulateStorage({ pv: PV, load: LOAD, params: p });
  for (const m of s.months) assert.ok(Math.abs(m.dSocKwh) <= 0.001 * p.enomKwh * m.days + 1e-9, `month ${m.month}: ${m.dSocKwh}`);
  assert.ok(Math.abs(s.annual.dSocKwh) < 0.15);
  assert.ok(s.annual.efcPerYear > 50 && s.annual.efcPerYear < 365, `${s.annual.efcPerYear}`);
  assert.ok(near(s.annual.efcPerYear, s.annual.throughputKwh / p.enomKwh, 1e-9));
});

test("power cuts: non-critical load is shed; a small bank leaves critical load unserved; off-grid has no grid at all", () => {
  const cut = outageMask({ cutHoursPerDay: 4, cutTimes: ["NIGHT"] });
  const big = simulateStorage({ pv: PV, load: LOAD, params: base({ outage: cut, criticalKw: 0.2 }) });
  assert.ok(big.annual.shedKwh > 0, "loads above the critical kW are switched off in a cut");
  assert.equal(big.annual.unservedKwh, 0);
  assert.equal(big.annual.outageServedPct, 100);
  const small = simulateStorage({ pv: PV, load: LOAD, params: base({ enomKwh: 1, dischargeKw: 0.3, outage: cut, criticalKw: 1 }) });
  assert.ok(small.annual.unservedKwh > 0 && small.annual.outageServedPct < 100);
  const off = simulateStorage({ pv: PV, load: LOAD, params: base({ grid: false, floor: 0.1, gridChargeToFloor: false, exportAllowed: false, outage: new Array(SLOTS).fill(false) }) });
  assert.equal(off.annual.importKwh, 0);
  assert.equal(off.annual.exportKwh, 0);
  assert.equal(off.annual.gridChargeKwh, 0);
  assert.equal(off.annual.shedKwh, 0, "off-grid: the whole load is on the inverter");
  assert.ok(off.annual.curtailedKwh > 0, "surplus with a full battery is lost");
  assert.ok(near(off.annual.outageNeedKwh, off.annual.loadKwh, 1e-6));
  assert.ok(near(off.annual.solarFractionPct, 100 - (off.annual.unservedKwh / off.annual.loadKwh) * 100, 1e-6));
});

test("grid top-up charges only up to the floor, and only when allowed", () => {
  const dull = PV.map((d) => d.map((x) => x * 0.1));
  const on = simulateStorage({ pv: dull, load: LOAD, params: base() });
  const off = simulateStorage({ pv: dull, load: LOAD, params: base({ gridChargeToFloor: false }) });
  assert.ok(on.annual.gridChargeKwh > 0);
  assert.equal(off.annual.gridChargeKwh, 0);
  for (const m of on.months) assert.ok(m.socDay.every((s, t) => s <= 52.1 || dull[m.month - 1][t] > 0 || dull[m.month - 1][(t + SLOTS - 1) % SLOTS] > 0), "no grid charge above the floor");
  // solar fraction leaves out the grid-charged share of the battery's output
  assert.ok(on.annual.solarFractionPct <= ((on.annual.directKwh + on.annual.batOutKwh) / on.annual.loadKwh) * 100 + 1e-9);
});

test("low-sun day: solar alone refills less of the battery at 40 % sun", () => {
  const p = base({ enomKwh: 20 });
  const full = lowSunRefill(PV[11], LOAD[11], p, 1), low = lowSunRefill(PV[11], LOAD[11], p, 0.4);
  assert.ok(full > low, `${full} vs ${low}`);
  assert.ok(low >= 0 && full <= 100);
  const s = simulateStorage({ pv: PV, load: LOAD, params: p });
  assert.deepEqual(s.lowSun!.map((x) => x.month), [12, 7]);
});

test("storage loss block: every key once, after E_Grid, as % of the PV AC output", () => {
  const s = simulateStorage({ pv: PV, load: LOAD, params: base({ exportLimitKw: 0.5 }) });
  const L = storageLosses(s);
  assert.deepEqual(L.map((x) => x.key), ["split", "chargerLoss", "dSoc", "batteryLoss", "invLoss", "unused", "curtailed", "unserved"]);
  assert.equal(new Set(L.map((x) => x.key)).size, L.length);
  const by = Object.fromEntries(L.map((x) => [x.key, x]));
  assert.ok(near(by.chargerLoss.pct, (s.annual.chargerLossKwh / s.annual.pvKwh) * 100, 0.01));
  assert.ok(by.unused.kwh > 0, "the export limit leaves PV unused");
  assert.match(by.split.note, /^Stored \d+ % \/ Direct use \d+ %/);
  assert.match(by.batteryLoss.note, /% of the battery contribution/);
  assert.equal(by.unserved.pct, 0, "unserved load is kWh, not a share of PV");
});

// ---------------------------------------------------------------- life

test("life = min(calendar, cycles); +10 °C halves the calendar life (PVsyst rule)", () => {
  const lfp = { calendarYears: 15, calendarRefC: 25, cycles: 6000, cyclesAtDodPct: 80 };
  const at30 = batteryLife({ ...lfp, tempC: 30, efcPerYear: 250 });
  assert.equal(at30.calendarYears, 10.6);
  assert.equal(at30.cycleYears, 19.2); // 4800 EFC ÷ 250
  assert.equal(at30.years, 10.6);
  assert.equal(at30.limitedBy, "calendar");
  assert.equal(batteryLife({ ...lfp, tempC: 35, efcPerYear: 0 }).calendarYears, 7.5, "10 °C above the reference: half");
  const busy = batteryLife({ ...lfp, tempC: 25, efcPerYear: 600 });
  assert.equal(busy.limitedBy, "cycles");
  assert.equal(busy.years, 8);
  assert.equal(batteryLife({ calendarYears: 6, calendarRefC: 27, cycles: 1500, cyclesAtDodPct: 50, tempC: 30, efcPerYear: 100 }).calendarYears, 4.9);
  assert.equal(batteryLife({ ...lfp, tempC: 25, efcPerYear: 0 }).cycleYears, 50, "no cycling: capped, not Infinity");
});
