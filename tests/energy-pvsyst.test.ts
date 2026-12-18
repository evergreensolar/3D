// PVsyst-style base chain (energy model revision 4): loss diagram, P50/P90, ageing, migration of old estimates.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DC_PER_AC_REV4, DEFAULT_ASSUMPTIONS, estimateEnergy, estimateEnergyRev3, instantOutputKw, K_M_REV3_TO_4, MODEL_REV, readEstimate,
  referenceKm, type EnergyEstimate, type PanelGeom,
} from "@/lib/energy/model";
import {
  agingTable, ambientAt, brandemuehlAngles, cellTemp, chainFactor, dayMixture, euroEff, GENERIC_INV_CURVE, iam, inverterStep, LOSS_ORDER,
  ohmicAnnual, p90Factor, pxx, sigmaPct, ucFor,
} from "@/lib/energy/losschain";
import { istDate } from "@/lib/time";
import { SIM_YEAR } from "@/lib/scene/sun";

const D = Math.PI / 180;
const normal = (tilt: number, az = 180): [number, number, number] => [Math.sin(tilt * D) * Math.sin(az * D), Math.cos(tilt * D), -Math.sin(tilt * D) * Math.cos(az * D)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const run = (o: { lat?: number; tilt?: number; az?: number; uc?: number; skyShade?: number; assumptions?: typeof DEFAULT_ASSUMPTIONS } = {}) =>
  estimateEnergy({
    ...KOL, lat: o.lat ?? KOL.lat,
    panels: [{ normal: normal(o.tilt ?? 15, o.az ?? 180), uc: o.uc ?? 29, skyShade: o.skyShade ?? 0 }],
    shadeAt: () => [0], assumptions: o.assumptions,
  });
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

test("Kolkata, one panel south 15°, raised, unshaded: P50 and PR in the PVsyst range", () => {
  const e = run();
  assert.equal(e.rev, MODEL_REV);
  assert.equal(MODEL_REV, 4);
  assert.ok(e.annual.clean >= 1320 && e.annual.clean <= 1390, `P50 ${e.annual.clean} kWh/kWp`);
  assert.ok(e.performanceRatio >= 0.76 && e.performanceRatio <= 0.79, `PR ${e.performanceRatio}`);
  assert.ok(e.annual.dirty < e.annual.clean, "never cleaned gives less");
  assert.ok(e.annual.clean / e.annual.dirty > 1.04, "cleaning is worth several percent");
  assert.equal(e.annual.noShade, e.annual.clean, "no shade: same");
  assert.ok(near(e.annual.p90!, e.annual.clean * p90Factor(), 0.2), "annual P90 from the uncertainty terms");
  assert.equal(e.assumptions.otherLossPct, 0, "no lumped other losses");
  assert.equal(e.assumptions.marginPct, 0, "no hidden margin");
  console.log("Kolkata P50", e.annual.clean, "P90", e.annual.p90, "PR", e.performanceRatio, "normalized", e.normalized);
});

test("loss chain: PVsyst order, each step once, the product from GlobInc reproduces E_Grid", () => {
  const e = run();
  const c = e.lossChain!;
  const keys = c.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length, "no step twice");
  const idx = keys.map((k) => LOSS_ORDER.indexOf(k));
  assert.ok(idx.every((x, i) => x >= 0 && (i === 0 || x > idx[i - 1])), `diagram order: ${keys}`);
  for (const k of ["globHor", "globInc", "farShade", "nearShade", "iam", "soiling", "globEff", "irrLevel", "temperature", "spectral", "lid", "mismatch", "dcOhmic", "eArray", "invEff", "invClip", "acOhmic", "unavailability", "eGrid"] as const) {
    assert.ok(keys.includes(k), `has ${k}`);
  }
  for (const k of ["bifacial", "shadeElec", "quality", "mismatchStrings", "invVoltage", "invThreshold", "invNight"]) assert.ok(!keys.includes(k as never), `${k} is design-only`);
  const get = (k: string) => c.find((s) => s.key === k)!;
  const i0 = keys.indexOf("globInc");
  const product = c.slice(i0 + 1).reduce((v, s) => v * chainFactor(s), get("globInc").value);
  assert.ok(Math.abs(product / e.annual.clean - 1) < 0.005, `product ${product} vs E_Grid ${e.annual.clean}`);
  assert.ok(Math.abs(get("eGrid").value / e.annual.clean - 1) < 0.002, "last level is E_Grid = P50");
  // step sizes in the PVsyst range
  assert.ok(get("iam").pct > 2 && get("iam").pct < 4, `IAM ${get("iam").pct}`);
  assert.ok(get("soiling").pct > 2.5 && get("soiling").pct < 3.5, `soiling ${get("soiling").pct}`);
  assert.ok(get("temperature").pct > 5 && get("temperature").pct < 11, `temperature ${get("temperature").pct}`);
  assert.equal(get("lid").pct, 2);
  assert.equal(get("mismatch").pct, 2);
  assert.equal(get("spectral").pct, 0);
  assert.equal(get("farShade").pct, 0);
  assert.equal(get("unavailability").pct, 2);
  const dc = get("dcOhmic").pct;
  assert.ok(dc > 0.4 * 1.5 && dc < 0.65 * 1.5, `DC ohmic ${dc} ≈ half the STC 1.5 %`);
  assert.ok(get("acOhmic").pct > 0.3 && get("acOhmic").pct < 0.8, `AC ohmic ${get("acOhmic").pct}`);
  assert.ok(get("invEff").pct > 2 && get("invEff").pct < 3.5, `inverter ${get("invEff").pct}`);
  assert.ok(get("invClip").pct < 0.1, "no clipping at DC/AC 1.1");
  assert.equal(get("globInc").unit, "kWh/m2");
  assert.equal(get("eArray").unit, "kWh/kWp");
  for (const s of c) assert.ok(Number.isFinite(s.pct) && Number.isFinite(s.value), `${s.key} finite`);
});

test("months, normalised yields and profiles agree with the yearly figures", () => {
  const e = run();
  const unav = 1 - e.assumptions.unavailabilityPct / 100;
  const n = e.normalized!;
  assert.ok(near(n.lc, n.yr - n.ya, 0.011) && near(n.ls, n.ya - n.yf, 0.011));
  assert.ok(near(n.pr, e.performanceRatio, 0.002));
  const globInc = e.months.reduce((s, m) => s + m.globInc!, 0);
  assert.ok(near(e.performanceRatio, e.annual.clean / globInc, 0.002), "PR = E_Grid / (GlobInc × Pnom)");
  for (const m of e.months) {
    for (const k of ["globHor", "diffHor", "tAmb", "globInc", "globEff", "eArray", "yr", "ya", "yf", "lc", "ls", "pr"] as const) assert.ok(Number.isFinite(m[k]), `month ${m.month} ${k}`);
    assert.ok(m.globEff! < m.globInc! && m.eArray! < m.globEff! && m.clean < m.eArray!, `levels fall through month ${m.month}`);
    assert.ok(m.diffHor! < m.globHor!);
    const day = e.profile[m.month - 1].reduce((s, x) => s + x * 0.5, 0) * m.days * unav;
    assert.ok(Math.abs(day / m.clean - 1) < 0.01, `profile (before unavailability) holds month ${m.month}: ${day} vs ${m.clean}`);
    const dc = e.profileDc![m.month - 1].reduce((s, x) => s + x * 0.5, 0) * m.days;
    assert.ok(Math.abs(dc / m.eArray! - 1) < 0.01, `profileDc holds EArray in month ${m.month}`);
    assert.ok(m.fc! >= 0 && m.fc! <= 1);
  }
  assert.ok(e.months[3].clean > e.months[6].clean, "April > July");
  assert.ok(e.months[6].fc! < e.months[0].fc!, "monsoon July has fewer clear days than January");
  assert.equal(e.profile[0][0], 0, "no output at 5 AM in January");
  assert.ok(e.profileClearDc && e.profileCloudyDc && e.profileClear, "clear and cloudy day profiles stored for the design's inverter stage");
  assert.ok(Math.max(...e.profileClear![5]) <= 1 / e.assumptions.dcAcRef + 1e-9, "AC never above the inverter rating");
});

test("instantOutputKw runs the same chain (clear day = profileClear, no unavailability)", () => {
  const e = run();
  const month = 3, i = e.hours.indexOf(12);
  const kw = instantOutputKw({ ...KOL, date: istDate(SIM_YEAR, month, 21, 12), month, normals: [normal(15)], fractions: [0], kwp: 5, sky: "clear", uc: 29 });
  assert.ok(Math.abs(kw / 5 - e.profileClear![month - 1][i]) < 0.002, `${kw / 5} vs ${e.profileClear![month - 1][i]}`);
  const shaded = instantOutputKw({ ...KOL, date: istDate(SIM_YEAR, month, 21, 12), month, normals: [normal(15)], fractions: [1], kwp: 5, sky: "clear", uc: 29 });
  assert.ok(shaded > 0 && shaded < kw * 0.4, "fully shaded: diffuse only");
  const dirty = instantOutputKw({ ...KOL, date: istDate(SIM_YEAR, month, 21, 12), month, normals: [normal(15)], fractions: [0], kwp: 5, sky: "clear", uc: 29, cleaned: false });
  assert.ok(dirty < kw);
  assert.equal(instantOutputKw({ ...KOL, date: istDate(SIM_YEAR, month, 21, 23), month, normals: [normal(15)], fractions: [0], kwp: 5 }), 0, "night");
});

test("IAM, thermal and inverter helpers", () => {
  assert.ok(near(iam(60), 0.963, 0.0005), `iam(60) ${iam(60)}`);
  assert.equal(iam(0), 1);
  assert.equal(iam(90), 0);
  assert.ok(near(iam(55), (0.987 + 0.963) / 2, 1e-9));
  const b = brandemuehlAngles(15);
  assert.ok(near(b.sky, 57.95, 0.05) && near(b.ground, 81.92, 0.05), JSON.stringify(b));
  // PVsyst thermal: Tc = Ta + 0.9·G·(1 − 0.21)/U
  assert.ok(near(cellTemp(30, 1000, 29), 30 + (0.9 * 1000 * 0.79) / 29, 1e-9));
  assert.ok(cellTemp(30, 800, 20) > cellTemp(30, 800, 25) && cellTemp(30, 800, 25) > cellTemp(30, 800, 29));
  assert.equal(ambientAt(30, 14), 33);
  assert.equal(ambientAt(30, 6), 27);
  assert.equal(ucFor(0.1), 20);
  assert.equal(ucFor(0.34), 20);
  assert.equal(ucFor(0.35), 25);
  assert.equal(ucFor(0.9), 25);
  assert.equal(ucFor(1.0), 29);
  assert.equal(ucFor(2.4), 29);
  assert.equal(ucFor(null), 25);
  assert.ok(near(euroEff(GENERIC_INV_CURVE), 97.25, 0.01), `euro ${euroEff(GENERIC_INV_CURVE)}`);
  const s = inverterStep(1, 1 / 1.5);
  assert.ok(s.clip > 0 && near(s.pac, 1 / 1.5, 1e-9), "clips at the AC rating");
  assert.ok(near(inverterStep(0.5, 1).pac / 0.5, 0.976, 0.002), "half load ≈ 97.6 %");
  assert.ok(inverterStep(0.01, 1).pac / 0.01 < 0.9, "efficiency falls at very low load");
  // DC ohmic over a day: about half the STC fraction
  const bell = Array.from({ length: 29 }, (_, i) => Math.max(0, Math.sin((Math.PI * (i - 2)) / 25)) * 0.8);
  const o = ohmicAnnual(1.5, [{ w: 0.6, p: bell }, { w: 0.4, p: bell.map((x) => x * 0.3) }]);
  assert.ok(o > 0.3 * 1.5 && o < 0.65 * 1.5, `ohmic ${o}`);
  // the weather mixture holds the energy, also when the clear-day share is clamped
  const m = dayMixture(5, 7);
  assert.ok(near(m.wClear * 7 + m.wCloudy * 7 * 0.3, 5, 1e-9) && m.fc > 0 && m.fc < 1);
  const hi = dayMixture(8, 7);
  assert.equal(hi.fc, 1);
  assert.ok(near(hi.wClear * 7 + hi.wCloudy * 2.1, 8, 1e-9), "renormalised when clamped");
});

test("P50 → P90: σ with the climate-dataset term", () => {
  assert.ok(near(sigmaPct(), 6.91, 0.01), `σ ${sigmaPct()}`);
  assert.ok(near(p90Factor(), 0.9114, 0.001), `P90/P50 ${p90Factor()}`);
  const p = pxx(1000);
  assert.ok(near(p.p90 / p.p50, 0.9114, 0.001));
  assert.ok(p.p50 > p.p75 && p.p75 > p.p90 && p.p90 > p.p95);
  assert.ok(near(p.p75, 1000 * (1 - 0.6745 * 0.0691), 0.6) && near(p.p95, 1000 * (1 - 1.645 * 0.0691), 0.6));
  assert.ok(near(pxx(1000, [{ label: "x", pct: 3.5 }, { label: "y", pct: 1 }, { label: "z", pct: 0.5 }, { label: "s", pct: 1 }, { label: "d", pct: 1 }]).sigmaPct, 3.94, 0.01), "PVsyst manual example σ 3.94");
  const e = run();
  assert.equal(e.pxx!.p50, e.annual.clean);
  assert.ok(near(e.pxx!.p90, e.annual.p90!, 0.11));
  assert.equal(e.pxx!.terms.length, e.assumptions.uncertainty.length);
});

test("ageing over 25 years", () => {
  const rows = agingTable(1000);
  assert.equal(rows.length, 25);
  assert.equal(rows[0].factor, 1);
  assert.ok(near(rows[24].factor, 0.8867, 0.0001), `yr25 ${rows[24].factor}`);
  const sum = rows.reduce((s, r) => s + Math.pow(0.995, r.year - 1), 0);
  assert.ok(near(sum, 23.556, 0.001), `sum ${sum}`);
  assert.ok(near(rows[24].cumulative, 23556, 2));
  assert.ok(near(rows[9].withDispersion, rows[9].factor * (1 - 0.0142), 0.0002), "dispersion mismatch 1.42 % at year 10");
  assert.equal(rows[0].warranty, undefined);
  const w = agingTable(1000, { degradationPctYr: 0.7, degr1Pct: 2, degrYrPct: 0.55 });
  assert.ok(near(w[24].factor, Math.pow(0.993, 24), 0.0001));
  assert.ok(near(w[0].warranty!, 0.98, 1e-9) && near(w[24].warranty!, 0.98 - 0.0055 * 24, 1e-6));
  const e = run();
  assert.equal(e.aging!.length, 25);
  assert.ok(near(e.aging![24].kwhPerKwp, e.annual.clean * 0.8867, 0.5));
});

test("site, mounting and sky shading move the figure the right way", () => {
  const kol = run(), sil = run({ lat: 26.72 });
  assert.ok(sil.annual.clean < kol.annual.clean, `Siliguri ${sil.annual.clean} < Kolkata ${kol.annual.clean}`);
  const flush = run({ uc: 20 }), low = run({ uc: 25 });
  assert.ok(flush.annual.clean < low.annual.clean && low.annual.clean < kol.annual.clean, `Uc 20 ${flush.annual.clean} < 25 ${low.annual.clean} < 29 ${kol.annual.clean}`);
  const t = (e: EnergyEstimate) => e.lossChain!.find((s) => s.key === "temperature")!.pct;
  assert.ok(t(flush) > t(kol), "flush runs hotter");
  const sky = run({ skyShade: 0.3 });
  assert.ok(sky.annual.clean < kol.annual.clean * 0.97 && sky.annual.clean > kol.annual.clean * 0.75, `sky-view loss 0.3: ${sky.annual.clean}`);
  assert.ok(sky.annual.noShade > sky.annual.clean, "no-shade case ignores the sky-view loss");
  const ns = sky.lossChain!.find((s) => s.key === "nearShade")!;
  assert.ok(ns.pct > 3 && ns.pct < 20, `near shading ${ns.pct}`);
  assert.ok(sky.performanceRatio < kol.performanceRatio, "PR drops with shade (GlobInc before shading)");
  // DC/AC 1.5 on the base chain clips
  const big = run({ assumptions: { ...DEFAULT_ASSUMPTIONS, dcAcRef: 1.5 } });
  assert.ok(big.lossChain!.find((s) => s.key === "invClip")!.pct > 0.1, "clipping at DC/AC 1.5");
  // weighted panels: an east and a west panel average
  const ew = estimateEnergy({ ...KOL, panels: [{ normal: normal(15, 90), uc: 29 }, { normal: normal(15, 270), uc: 29, weight: 1 }] as PanelGeom[], shadeAt: () => [0, 0] });
  assert.ok(ew.annual.clean < kol.annual.clean);
  const none = estimateEnergy({ ...KOL, panels: [], shadeAt: () => [] });
  assert.ok(Number.isFinite(none.annual.clean) && Number.isFinite(none.performanceRatio) && none.lossChain!.every((s) => Number.isFinite(s.pct)));
});

test("frozen rev 3 → 4 factors match a recompute on the current chain (within 0.2 %)", () => {
  const r = referenceKm();
  r.km.forEach((k, i) => assert.ok(Math.abs(k / K_M_REV3_TO_4[i] - 1) < 0.002, `month ${i + 1}: ${k.toFixed(4)} vs frozen ${K_M_REV3_TO_4[i]}`));
  assert.ok(Math.abs(r.dcPerAc / DC_PER_AC_REV4 - 1) < 0.002, `DC/AC ${r.dcPerAc} vs ${DC_PER_AC_REV4}`);
});

/** A stored rev-3 estimate as processing made it (JSON round trip). */
const rev3 = (lat: number, tilt: number, az: number) =>
  JSON.parse(JSON.stringify(estimateEnergyRev3({ lat, lng: 88.36, northOffsetDeg: 0, panels: [{ normal: normal(tilt, az) }], shadeAt: () => [0] }))) as EnergyEstimate;

test("readEstimate: rev 3 → 4 within 1.5 % of a fresh run; rev 1 and 2 still migrate; rev 4 unchanged", () => {
  for (const [lat, tilt, az] of [[22.57, 15, 180], [22.57, 5, 180], [22.57, 25, 180], [22.57, 15, 90], [22.57, 15, 270], [26.72, 15, 180], [24, 10, 150]]) {
    const old = rev3(lat, tilt, az);
    assert.equal(old.rev, 3);
    const m = readEstimate(old)!;
    const fresh = run({ lat, tilt, az });
    assert.equal(m.rev, 4);
    assert.equal(m.migratedFrom, 3);
    const d = m.annual.clean / fresh.annual.clean - 1;
    assert.ok(Math.abs(d) < 0.015, `${lat} ${tilt}° az ${az}: migrated ${m.annual.clean} vs fresh ${fresh.annual.clean} (${(d * 100).toFixed(2)} %)`);
    assert.ok(Math.abs(m.annual.dirty / fresh.annual.dirty - 1) < 0.02, "never-cleaned too");
    assert.ok(m.annual.dirty < m.annual.clean, "dirty/clean ratio keeps its sign");
    assert.ok(Math.abs(m.performanceRatio - fresh.performanceRatio) < 0.015);
    // the full revision-4 shape, nothing undefined
    for (const k of Object.keys(DEFAULT_ASSUMPTIONS) as (keyof typeof DEFAULT_ASSUMPTIONS)[]) assert.ok(m.assumptions[k] !== undefined, `assumption ${k}`);
    assert.ok(m.lossChain && m.pxx && m.aging && m.normalized && m.profileDc && m.profileClearDc && m.annual.p90);
    const c = m.lossChain!;
    const product = c.slice(c.findIndex((s) => s.key === "globInc") + 1).reduce((v, s) => v * chainFactor(s), c.find((s) => s.key === "globInc")!.value);
    assert.ok(Math.abs(product / m.annual.clean - 1) < 0.005, "migrated chain lands on its E_Grid");
    for (const s of c) assert.ok(Number.isFinite(s.pct) && Number.isFinite(s.value));
    assert.ok(Number.isFinite(instantOutputKw({ lat, lng: 88.36, northOffsetDeg: 0, date: istDate(SIM_YEAR, 3, 21, 12), month: 3, normals: [normal(tilt, az)], fractions: [0], kwp: 3, assumptions: m.assumptions })));
    // idempotent
    assert.equal(readEstimate(m), m, "a current estimate is returned as is");
    assert.deepEqual(readEstimate(JSON.parse(JSON.stringify(m))), JSON.parse(JSON.stringify(m)));
  }
  // rev 2 (other 10 %, dust 3 %, no margin) and rev 1 (also the 7.5 % haze cut missing) of the same system
  const base = rev3(22.57, 15, 180);
  const keep = (p: number) => 1 - p / 100;
  const back = (e: EnergyEstimate, k: number, ghi: number, a: Partial<EnergyEstimate["assumptions"]>, rev: number | undefined): EnergyEstimate => ({
    ...e, rev, assumptions: { ...e.assumptions, ...a },
    months: e.months.map((m) => ({ ...m, clean: m.clean * k, noShade: m.noShade * k, dirty: m.dirty * k, poa: m.poa / ghi })),
    profile: e.profile.map((r) => r.map((x) => x * k)), profileClear: e.profileClear?.map((r) => r.map((x) => x * k * ghi)),
  });
  const k2 = (keep(10) * keep(3)) / (keep(12) * keep(5) * keep(5));
  const r2 = back(base, k2, 1, { otherLossPct: 10, soilingCleanPct: 3, marginPct: 0 }, 2);
  const r1 = back(base, (keep(8) * keep(2)) / (keep(12) * keep(5) * keep(5)) / 0.925, 0.925, { otherLossPct: 8, soilingCleanPct: 2, marginPct: 0 }, undefined);
  const m3 = readEstimate(base)!, m2 = readEstimate(r2)!, m1 = readEstimate(r1)!;
  assert.equal(m2.migratedFrom, 2);
  assert.equal(m1.migratedFrom, 1);
  assert.ok(Math.abs(m2.annual.clean / m3.annual.clean - 1) < 0.002, `rev 2 ${m2.annual.clean} vs rev 3 ${m3.annual.clean}`);
  assert.ok(Math.abs(m1.annual.clean / m3.annual.clean - 1) < 0.002, `rev 1 ${m1.annual.clean} vs rev 3 ${m3.annual.clean}`);
  assert.ok(Math.abs(m1.months[3].poa / m3.months[3].poa - 1) < 0.002, "haze cut applied to rev 1 sunshine");
  // a fresh estimate is never touched
  const fresh = run();
  assert.equal(readEstimate(fresh), fresh);
  assert.equal(readEstimate(null), null);
});
