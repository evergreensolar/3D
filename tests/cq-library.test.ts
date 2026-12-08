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
