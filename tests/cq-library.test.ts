// Library → configurator sync plan (modules/configurator-quote/server/library-sync.ts, pure part).
import { test } from "node:test";
import assert from "node:assert/strict";
import { planLibrarySync } from "../modules/configurator-quote/server/library-sync";
import { SEED_CATALOG, SEED_BRANDS } from "../modules/configurator-quote/seed/catalog";
import { defaultModules, defaultInverters } from "../lib/engineering/catalog";

const row = <T extends { make: string; model: string }>(s: T, i: number, rating: number) => ({ id: `eq${i}`, make: s.make, model: s.model, rating, spec: s, seeded: true, active: true });
const modules = defaultModules().map((m, i) => row(m, i, m.wp));
const inverters = defaultInverters().map((v, i) => row(v, 1000 + i, v.acKw));
const input = { options: SEED_CATALOG.options, packages: SEED_CATALOG.packages, brands: SEED_BRANDS, modules, inverters };

test("Library sync: every Library panel/inverter becomes an option; kit items stay; old ones are remapped", () => {
  const p = planLibrarySync(input);
  assert.equal(p.upsert.filter((o) => o.slotKey === "panels").length, modules.length);
  assert.equal(p.upsert.filter((o) => o.slotKey === "inverter").length, inverters.length);
  const kit = new Set(SEED_CATALOG.packages.filter((x) => x.type === "FIXED_KIT").flatMap((x) => [x.defaults.panels, x.defaults.inverter]));
  assert.ok(p.remove.every((r) => !kit.has(r.key)), "kit-locked options are kept");
  assert.ok(p.remove.some((r) => r.key === "mono550"));
  // the old default 550 Wp panel is pointed at a 550 Wp Library panel
  const to = p.upsert.find((o) => o.key === p.remap.panels.mono550)!;
  assert.equal(to.spec.wp, 550);
  // every option has an equipment id and a price; prices never negative
  for (const o of p.upsert) {
    assert.ok(o.spec.equipmentId);
    assert.ok(o.terms.every((t) => t.rate >= 0));
  }
  // Waaree is an existing brand → reused, not duplicated
  assert.ok(!p.brands.some((b) => b.name.toLowerCase() === "waaree"));
});

test("Library sync: a re-sync keeps keys and prices an admin set", () => {
  const first = planLibrarySync(input);
  const edited = first.upsert.map((o, i) => (i === 0 ? { ...o, terms: o.terms.map((t) => ({ ...t, rate: 12345 })), spec: { ...o.spec, pricePlaceholder: undefined } } : o));
  const again = planLibrarySync({ ...input, options: [...SEED_CATALOG.options.filter((o) => o.slotKey !== "panels" && o.slotKey !== "inverter"), ...edited] });
  const same = again.upsert.find((o) => o.key === edited[0].key)!;
  assert.equal(same.terms[0].rate, 12345);
  assert.ok(!again.placeholders.includes(`${same.slotKey}:${same.key}`));
  assert.equal(again.upsert.length, first.upsert.length);
});

test("Library sync: hiding a panel in the Library removes its option and points defaults at Premier 550", () => {
  const first = planLibrarySync(input);
  // the old default lands on Premier Energies 550 Wp (DCR)
  const def = first.upsert.find((o) => o.key === first.remap.panels.mono550)!;
  assert.equal(def.brandKey, "premier");
  assert.equal(def.spec.wp, 550);
  // hide a Waaree 550 in the Library → its option goes, anything using it moves to a 550 Wp Premier panel
  const waaree = first.upsert.find((o) => o.slotKey === "panels" && o.brandKey === "waaree" && o.spec.wp === 550)!;
  const fewer = modules.filter((m) => m.id !== waaree.spec.equipmentId);
  const again = planLibrarySync({ ...input, modules: fewer, options: [...SEED_CATALOG.options.filter((o) => o.slotKey !== "panels" && o.slotKey !== "inverter"), ...first.upsert] });
  assert.ok(again.remove.some((r) => r.key === waaree.key));
  const to = again.upsert.find((o) => o.key === again.remap.panels[waaree.key])!;
  assert.equal(to.spec.wp, 550);
  assert.equal(again.upsert.filter((o) => o.slotKey === "panels").length, fewer.length);
});

test("Library sync: hybrid inverters stay hybrids (spec.hybrid, own family); new ones wait for an admin's price", async () => {
  const { defaultHybridInverters } = await import("../lib/engineering/catalog");
  const hyb = defaultHybridInverters().map((v, i) => row(v, 2000 + i, v.acKw));
  const p = planLibrarySync({ ...input, inverters: [...inverters, ...hyb] });
  const out = p.upsert.filter((o) => o.slotKey === "inverter" && o.spec.hybrid === true);
  assert.equal(out.length, hyb.length);
  for (const o of out) {
    assert.match(String(o.spec.family), /-(hybrid|pcu)$/);
    assert.ok(["LV", "HV"].includes(String(o.spec.batBus)));
  }
  // the grid-tie ones are unchanged
  assert.ok(p.upsert.filter((o) => o.slotKey === "inverter" && !o.spec.hybrid).every((o) => o.spec.awaitingPrice === undefined && !String(o.spec.family).endsWith("-hybrid")));
  // generic ("Typical values") hybrids always wait for an admin's price, even one matched to a seeded hybrid of its
  // size (that price is carried over as a suggestion only); a datasheet hybrid of that size is offered at it
  assert.ok(out.every((o) => o.spec.awaitingPrice === true));
  assert.ok(out.some((o) => o.terms[0].rate > 0 && o.spec.pricePlaceholder === true));
  const h = defaultHybridInverters().find((v) => v.acKw === 3 && v.topology === "hybrid")!;
  const real = planLibrarySync({ ...input, inverters: [...inverters, row({ ...h, make: "Maker", model: "H3", source: "ond", note: undefined }, 3000, 3)] });
  const r = real.upsert.find((o) => o.spec.equipmentId === "eq3000")!;
  assert.ok(r.spec.awaitingPrice === undefined && r.terms[0].rate > 0);
});
