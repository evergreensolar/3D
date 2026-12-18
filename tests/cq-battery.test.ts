// Battery backup in the 3D quotation (modules/configurator-quote): the battery slot, the move to a hybrid inverter,
// "waiting for a price" (a battery is never offered before an admin prices it), the CP's 15% on it, the Library sync
// of hybrid inverters, the finance view (payback on the solar part, replacements in the running total) and the
// once-only seeding into existing catalogues.
// Run: DATABASE_URL=mysql://… SESSION_SECRET=… npx tsx --test tests/cq-battery.test.ts (the seeding test is skipped
// without a database).
import test from "node:test";
import assert from "node:assert/strict";
import {
  BATTERY_SLOT, FLAT_CP_PLAN, applyAwaitingPrice, cpEarning, cpGroupOf, financeFor, isAwaitingPrice, isHybridInverter, price, type Catalog,
} from "../modules/configurator-quote/engine";
import { SEED_BATTERIES, SEED_CATALOG, SEED_BRANDS } from "../modules/configurator-quote/seed/catalog";
import { planLibrarySync } from "../modules/configurator-quote/server/library-sync";
import { defaultHybridInverters, defaultInverters, defaultModules } from "../lib/engineering/catalog";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";

const BAT_PRICE = 95000;
/** The seed catalogue with an admin's price on one battery (what saving it on the price screen does). */
function priced(key = "lfp-5", rate = BAT_PRICE): Catalog {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const o = cat.options.find((x) => x.slotKey === BATTERY_SLOT && x.key === key)!;
  o.terms = o.terms.map((t) => ({ ...t, rate }));
  delete o.spec.awaitingPrice;
  return cat;
}
const fin = (cat: Catalog, r: ReturnType<typeof price>) => financeFor(r, cat.settings, { panelIsDcr: true, tariff: null, scheme: "PM_SURYA_GHAR" });

test("seed: the battery slot has 'No battery' as every package's default; every battery waits for a price", () => {
  assert.ok(SEED_CATALOG.slots.some((s) => s.key === BATTERY_SLOT && s.kind === "CHOICE"));
  for (const p of SEED_CATALOG.packages) assert.equal(p.defaults[BATTERY_SLOT], "none", p.key);
  const bats = SEED_BATTERIES.filter((o) => o.key !== "none");
  assert.deepEqual(bats.map((o) => o.key).sort(), ["lfp-10", "lfp-15", "lfp-5", "tubular-150"]);
  for (const o of bats) {
    assert.equal(o.spec.awaitingPrice, true, o.key);
    assert.equal(o.spec.source, "generic");
    assert.match(String(o.spec.note), /Typical values/);
  }
  assert.ok(!isAwaitingPrice(SEED_BATTERIES.find((o) => o.key === "none")));
});

test("no battery: the price is exactly what it was, no battery in the result", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const noSlot: Catalog = { ...structuredClone(SEED_CATALOG), slots: SEED_CATALOG.slots.filter((s) => s.key !== BATTERY_SLOT), options: SEED_CATALOG.options.filter((o) => o.slotKey !== BATTERY_SLOT) };
  for (const kw of [2, 3, 5, 8, 10]) {
    const a = price(cat, { requestedKw: kw, choices: {} });
    const b = price(noSlot, { requestedKw: kw, choices: {} });
    assert.equal(a.total, b.total, `${kw} kW`);
    assert.equal(a.choices.inverter, b.choices.inverter);
    assert.equal(a.choices[BATTERY_SLOT], "none");
    assert.equal(a.battery, undefined);
    assert.equal(a.lines.find((l) => l.slotKey === BATTERY_SLOT)?.amount ?? 0, 0);
    assert.deepEqual(fin(cat, a), fin(noSlot, b));
  }
});

test("a battery waiting for a price is never offered: it is hidden and the quote stays on 'No battery'", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  assert.equal(r.optionStatus[BATTERY_SLOT]["lfp-5"], "HIDDEN");
  assert.equal(r.choices[BATTERY_SLOT], "none");
  assert.equal(r.battery, undefined);
  assert.equal(r.total, price(cat, { requestedKw: 3, choices: {} }).total);
});

test("lfp-5 with a grid-tie inverter: the inverter moves to a hybrid one (BATTERY_NEEDS_HYBRID)", () => {
  const cat = priced();
  const base = price(cat, { requestedKw: 3, choices: {} });
  assert.ok(!isHybridInverter(cat.options.find((o) => o.slotKey === "inverter" && o.key === base.choices.inverter)));
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  assert.equal(r.choices[BATTERY_SLOT], "lfp-5");
  const inv = cat.options.find((o) => o.slotKey === "inverter" && o.key === r.choices.inverter)!;
  assert.ok(isHybridInverter(inv), r.choices.inverter);
  assert.equal(inv.spec.batBus, "LV");
  assert.ok(r.warnings.some((w) => w.code === "BATTERY_NEEDS_HYBRID" && w.slotKey === "inverter"));
  assert.equal(r.battery?.optionKey, "lfp-5");
  assert.equal(r.battery?.kwh, 5.12);
  assert.equal(r.battery?.replaceYear, 10);
  // a manual grid-tie inverter cannot carry the battery either
  const m = price(cat, { requestedKw: 3, inverterMode: "MANUAL", choices: { [BATTERY_SLOT]: "lfp-5", inverter: base.choices.inverter } });
  assert.ok(isHybridInverter(cat.options.find((o) => o.slotKey === "inverter" && o.key === m.choices.inverter)));
});

test("no hybrid inverter in the catalogue: the battery is taken off (NO_HYBRID_INVERTER)", () => {
  const cat = priced();
  cat.options = cat.options.filter((o) => !(o.slotKey === "inverter" && isHybridInverter(o)));
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  assert.equal(r.choices[BATTERY_SLOT], "none");
  assert.equal(r.battery, undefined);
  assert.ok(r.warnings.some((w) => w.code === "NO_HYBRID_INVERTER" && w.slotKey === BATTERY_SLOT));
  assert.equal(r.total, price(cat, { requestedKw: 3, choices: {} }).total);
  // a hybrid that waits for a price does not count either
  const cat2 = priced();
  for (const o of cat2.options) if (o.slotKey === "inverter" && isHybridInverter(o)) o.spec.awaitingPrice = true;
  assert.ok(price(cat2, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } }).warnings.some((w) => w.code === "NO_HYBRID_INVERTER"));
});

test("the battery line is the admin's price (a positive delta); prices a client sends are ignored", async () => {
  const cat = priced();
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  const line = r.lines.find((l) => l.slotKey === BATTERY_SLOT)!;
  assert.equal(line.optionKey, "lfp-5");
  assert.equal(line.amount, BAT_PRICE);
  assert.ok(line.amount > 0);
  const inv = r.lines.find((l) => l.slotKey === "inverter")!;
  assert.ok(inv.amount > 0, "the hybrid inverter adds its difference");
  assert.equal(r.total, price(cat, { requestedKw: 3, choices: {} }).total + BAT_PRICE + inv.amount);
  // the server prices from the catalogue: amounts in what the browser sends are dropped
  const { priceOnServer } = await import("../modules/configurator-quote/server/quotes");
  const p = priceOnServer({ catalog: cat } as never, {
    requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" }, total: 1, battery: { amount: 1 }, lines: [{ slotKey: BATTERY_SLOT, optionKey: "lfp-5", amount: 1 }], price: 1,
  });
  assert.equal(p.result.total, r.total);
  assert.equal(p.result.lines.find((l) => l.slotKey === BATTERY_SLOT)!.amount, BAT_PRICE);
  assert.equal(p.result.battery?.amount, BAT_PRICE);
});

test("CP plan: the battery line earns 15% (upsell); the hybrid switch is an upsell too", () => {
  const cat = priced();
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  const e = cpEarning(cat, r, FLAT_CP_PLAN);
  const bat = e.rows.find((x) => x.key === `${BATTERY_SLOT}:lfp-5`)!;
  assert.equal(bat.base, BAT_PRICE);
  assert.equal(bat.profit, Math.round(BAT_PRICE * 0.15));
  assert.equal(cpGroupOf(bat), "upsell");
  const inv = e.rows.find((x) => x.key.startsWith("inverter:"))!;
  assert.equal(cpGroupOf(inv), "upsell");
  assert.equal(inv.profit, Math.round(inv.base * 0.15));
});

test("bus and chemistry: an LV battery is offered on 1-phase sizes, the HV bank on bigger ones; tubular on an LV hybrid", () => {
  const cat = priced("lfp-15");
  const big = price(cat, { requestedKw: 10, choices: { [BATTERY_SLOT]: "lfp-15" } });
  assert.equal(big.choices[BATTERY_SLOT], "lfp-15");
  assert.equal(cat.options.find((o) => o.slotKey === "inverter" && o.key === big.choices.inverter)!.spec.batBus, "HV");
  const small = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-15" } });
  assert.equal(small.choices[BATTERY_SLOT], "none");
  const tub = priced("tubular-150", 40000);
  const t = price(tub, { requestedKw: 3, choices: { [BATTERY_SLOT]: "tubular-150" } });
  assert.equal(t.choices[BATTERY_SLOT], "tubular-150");
  assert.equal(t.battery?.replaceYear, 5);
});

test("finance: payback leaves the battery out; replacements come off the running total", () => {
  const cat = priced();
  const base = price(cat, { requestedKw: 3, choices: {} });
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  const f0 = fin(cat, base), f = fin(cat, r);
  const b = f.battery!;
  assert.ok(b);
  assert.equal(b.cost, BAT_PRICE); // seed prices include GST
  assert.equal(f.gross, r.total);
  assert.equal(f.subsidy, f0.subsidy, "the subsidy is for the solar part");
  assert.equal(b.pvNet, f.net - BAT_PRICE);
  // payback is the solar part only: the same yearly saving against net minus the battery
  assert.equal(f.yearlySaving, f0.yearlySaving);
  const cum0 = f0.cumulative!;
  const at = cum0.findIndex((c) => c >= b.pvNet);
  assert.ok(f.paybackYears! > at && f.paybackYears! <= at + 1, `${f.paybackYears} vs year ${at + 1}`);
  assert.ok(f.paybackYears! < (cum0.findIndex((c) => c >= f.net) + 1), "much sooner than counting the battery");
  // LFP is replaced in year 10 and 20 of 25: the running total drops by the battery price in those years
  assert.deepEqual(b.replaceYears, [10, 20]);
  assert.equal(b.replaceCost, BAT_PRICE);
  const cum = f.cumulative!;
  assert.equal(cum[8], cum0[8]);
  assert.equal(cum[9], cum0[9] - BAT_PRICE);
  assert.equal(cum[19], cum0[19] - 2 * BAT_PRICE);
  assert.equal(f.lifetimeProfit, f.lifetimeSaving! - f.net - 2 * BAT_PRICE);
  assert.equal(b.usableKwh, 4.61);
  assert.equal(b.backupValueYear, null, "no backup ₹ value unless an admin sets one");
  const withValue = financeFor(r, { ...cat.settings, savings: { ...cat.settings.savings, backupValuePerKwh: 25 } }, { panelIsDcr: true, tariff: null, scheme: "PM_SURYA_GHAR" });
  assert.equal(withValue.battery!.backupValueYear, b.backupUnitsYear * 25);
});

test("admin price rules: a battery at ₹0 keeps waiting; a saved price clears the flag", () => {
  const spec = { kwh: 5.12, needsHybrid: true } as Record<string, unknown>;
  assert.equal(applyAwaitingPrice(BATTERY_SLOT, { ...spec }, [{ rate: 0 }], [{ rate: 0 }]).awaitingPrice, true);
  assert.equal(applyAwaitingPrice(BATTERY_SLOT, { ...spec, awaitingPrice: true }, [{ rate: 90000 }], [{ rate: 0 }]).awaitingPrice, undefined);
  // the same price saved again (another field changed) does not clear it; the price screens drop the flag themselves
  assert.equal(applyAwaitingPrice("inverter", { acKw: 5, awaitingPrice: true }, [{ rate: 70000 }], [{ rate: 70000 }]).awaitingPrice, true);
  assert.equal(applyAwaitingPrice("inverter", { acKw: 5 }, [{ rate: 70000 }], [{ rate: 70000 }]).awaitingPrice, undefined);
  // "no battery" never waits; only `true` is kept
  assert.equal(applyAwaitingPrice(BATTERY_SLOT, { kwh: 0 }, [], undefined).awaitingPrice, undefined);
  assert.equal(applyAwaitingPrice("panels", { awaitingPrice: "yes" }, [{ rate: 1 }]).awaitingPrice, undefined);
});

test("Library sync keeps hybrid inverters as hybrids (spec.hybrid, their own family); new ones wait for a price", () => {
  const row = <T extends { make: string; model: string }>(s: T, i: number, rating: number) => ({ id: `eq${i}`, make: s.make, model: s.model, rating, spec: s, seeded: true, active: true });
  const inverters = [...defaultInverters(), ...defaultHybridInverters()].map((v, i) => row(v, 1000 + i, v.acKw));
  const p = planLibrarySync({ options: SEED_CATALOG.options, packages: SEED_CATALOG.packages, brands: SEED_BRANDS, modules: defaultModules().map((m, i) => row(m, i, m.wp)), inverters });
  const hyb = p.upsert.filter((o) => o.slotKey === "inverter" && o.spec.hybrid === true);
  assert.equal(hyb.length, defaultHybridInverters().length);
  for (const o of hyb) {
    assert.match(String(o.spec.family), /-(hybrid|pcu)$/);
    assert.ok(o.spec.topology === "hybrid" || o.spec.topology === "off-grid-pcu");
    assert.ok(o.spec.batBus === "LV" || o.spec.batBus === "HV");
    assert.ok(Array.isArray(o.spec.batChems));
    assert.ok(isHybridInverter(o));
  }
  // same size as a seeded hybrid: its price is carried over as a suggestion, but a generic ("Typical values") hybrid
  // is never offered before an admin saves a price (decision 8); a datasheet hybrid of that size takes the price
  const h3 = hyb.find((o) => o.spec.acKw === 3 && o.spec.topology === "hybrid")!;
  assert.equal(h3.terms[0].rate, 52000);
  assert.ok(isAwaitingPrice(h3));
  assert.ok(p.placeholders.includes(`inverter:${h3.key}`));
  const real = defaultHybridInverters().find((v) => v.acKw === 3 && v.topology === "hybrid")!;
  const pReal = planLibrarySync({ options: SEED_CATALOG.options, packages: SEED_CATALOG.packages, brands: SEED_BRANDS, modules: defaultModules().map((m, i) => row(m, i, m.wp)),
    inverters: [...defaultInverters().map((v, i) => row(v, 1000 + i, v.acKw)), row({ ...real, make: "Maker", model: "H3", source: "ond", note: undefined }, 2000, 3)] });
  const r3 = pReal.upsert.find((o) => o.spec.equipmentId === "eq2000")!;
  assert.equal(r3.terms[0].rate, 52000);
  assert.ok(!isAwaitingPrice(r3));
  const pcu = hyb.find((o) => o.spec.topology === "off-grid-pcu")!;
  assert.equal(pcu.spec.awaitingPrice, true);
  const h8 = hyb.find((o) => o.spec.acKw === 8)!;
  assert.equal(h8.spec.awaitingPrice, true);
  assert.ok(p.placeholders.includes(`inverter:${h8.key}`));
  // grid-tie Library inverters are not hybrids; an old hybrid is pointed at a hybrid
  assert.ok(p.upsert.filter((o) => o.slotKey === "inverter" && !o.spec.hybrid).every((o) => !isHybridInverter(o)));
  assert.ok(isHybridInverter(p.upsert.find((o) => o.key === p.remap.inverter["hyb-5k"])));
  // a re-sync keeps an admin's price and the cleared flag
  const priced8 = p.upsert.map((o) => (o.key === h8.key ? { ...o, terms: [{ ...o.terms[0], rate: 99000 }], spec: { ...o.spec, awaitingPrice: undefined, pricePlaceholder: undefined } } : o));
  const again = planLibrarySync({ options: [...SEED_CATALOG.options.filter((o) => o.slotKey !== "panels" && o.slotKey !== "inverter"), ...priced8], packages: SEED_CATALOG.packages, brands: SEED_BRANDS, modules: defaultModules().map((m, i) => row(m, i, m.wp)), inverters });
  const h8b = again.upsert.find((o) => o.key === h8.key)!;
  assert.equal(h8b.terms[0].rate, 99000);
  assert.ok(!isAwaitingPrice(h8b));
  // and with the priced catalogue a battery finds the synced hybrid
  const cat = priced();
  cat.options = [...cat.options.filter((o) => o.slotKey !== "inverter"), ...again.upsert.filter((o) => o.slotKey === "inverter"), ...SEED_CATALOG.options.filter((o) => o.slotKey === "inverter" && o.key === "reliance-3.6k")];
  for (const pk of cat.packages) if (again.remap.inverter[pk.defaults.inverter]) pk.defaults.inverter = again.remap.inverter[pk.defaults.inverter];
  const r = price(cat, { requestedKw: 3, choices: { [BATTERY_SLOT]: "lfp-5" } });
  assert.equal(r.choices[BATTERY_SLOT], "lfp-5");
  assert.ok(isHybridInverter(cat.options.find((o) => o.slotKey === "inverter" && o.key === r.choices.inverter)));
});

test("seeding an existing catalogue: adds the slot once, never overwrites an admin's edits", { skip: !process.env.DATABASE_URL }, async (t) => {
  let mods: { db: typeof import("@/lib/db").db; cat: typeof import("@/modules/configurator-quote/server/catalog") };
  try {
    const { db } = await import("@/lib/db");
    await db.$queryRaw`SELECT 1`;
    mods = { db, cat: await import("@/modules/configurator-quote/server/catalog") };
    await mods.cat.seedCatalog(db);
  } catch (e) { t.skip(`no database: ${(e as Error).message}`); return; }
  const { db, cat } = mods;
  const ROLLBACK = new Error("rollback");
  await db.$transaction(async (tx) => {
    const c = tx as unknown as typeof db;
    // an older catalogue: no marker, no battery slot, a package without the battery default, a hybrid not yet marked
    await c.configuratorRule.deleteMany({ where: { type: "MIGRATION", key: "2026-12-battery-slot" } });
    await c.configuratorOption.deleteMany({ where: { slotKey: BATTERY_SLOT } });
    await c.configuratorSlot.deleteMany({ where: { key: BATTERY_SLOT } });
    const pkg = (await c.configuratorPackage.findFirst({ where: { type: "CONFIGURABLE" } }))!;
    const d = { ...(pkg.defaults as Record<string, string>) }; delete d[BATTERY_SLOT];
    await c.configuratorPackage.update({ where: { id: pkg.id }, data: { defaults: d } });
    const hy = await c.configuratorOption.findFirst({ where: { slotKey: "inverter", key: "hyb-5k" } });
    if (hy) { const s = { ...(hy.spec as Record<string, unknown>) }; delete s.hybrid; s.family = "hybrid"; await c.configuratorOption.update({ where: { id: hy.id }, data: { spec: s as never } }); }

    assert.equal(await cat.seedBatterySlot(c), true);
    assert.equal(await c.configuratorSlot.count({ where: { key: BATTERY_SLOT } }), 1);
    let opts = await c.configuratorOption.findMany({ where: { slotKey: BATTERY_SLOT } });
    assert.deepEqual(opts.map((o) => o.key).sort(), SEED_BATTERIES.map((o) => o.key).sort());
    for (const o of opts) assert.equal((o.spec as Record<string, unknown>).awaitingPrice, o.key === "none" ? undefined : true, o.key);
    assert.equal(((await c.configuratorPackage.findUnique({ where: { id: pkg.id } }))!.defaults as Record<string, string>)[BATTERY_SLOT], "none");
    if (hy) assert.equal(((await c.configuratorOption.findUnique({ where: { id: hy.id } }))!.spec as Record<string, unknown>).hybrid, true);
    // once only: a second run changes nothing, even after the admin deletes a battery
    await c.configuratorOption.deleteMany({ where: { slotKey: BATTERY_SLOT, key: "tubular-150" } });
    assert.equal(await cat.seedBatterySlot(c), false);
    assert.equal(await c.configuratorOption.count({ where: { slotKey: BATTERY_SLOT, key: "tubular-150" } }), 0);

    // a catalogue where an admin had already priced and renamed a battery: only what is missing is added
    await c.configuratorRule.deleteMany({ where: { type: "MIGRATION", key: "2026-12-battery-slot" } });
    const lfp = opts.find((o) => o.key === "lfp-5")!;
    const mine = { ...(lfp.spec as Record<string, unknown>) }; delete mine.awaitingPrice;
    await c.configuratorOption.update({ where: { id: lfp.id }, data: { terms: [{ type: "FIXED", rate: 88000 }], spec: mine as never, nameEn: "My battery" } });
    assert.equal(await cat.seedBatterySlot(c), true);
    opts = await c.configuratorOption.findMany({ where: { slotKey: BATTERY_SLOT } });
    assert.ok(opts.some((o) => o.key === "tubular-150"), "the missing battery is added back");
    const kept = opts.find((o) => o.key === "lfp-5")!;
    assert.equal(kept.nameEn, "My battery");
    assert.equal((kept.terms as { rate: number }[])[0].rate, 88000);
    assert.equal((kept.spec as Record<string, unknown>).awaitingPrice, undefined, "the admin's priced battery is not put back to waiting");
    throw ROLLBACK;
  }, { timeout: 30_000 }).catch((e) => { if (e !== ROLLBACK) throw e; });
  await db.$disconnect();
});
