import test, { after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { defaultInverters, defaultModules, vikram630 } from "@/lib/engineering/catalog";
import { datasheetCheck, datasheetChanges, datasheetFor } from "@/lib/engineering/datasheets";
import { equipmentKey } from "@/lib/engineering/equipment-key";
import { parsePvsyst } from "@/lib/engineering/pvsyst";
import { moduleSpecSchema } from "@/lib/engineering/schema";
import { ensureCatalog, hasModule, listEquipment, type EquipmentRow } from "@/lib/engineering/store";
import { isNType, moduleEtaPct } from "@/lib/engineering/module-model";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";
import { SEED_BRANDS, SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";
import { planLibrarySync } from "../modules/configurator-quote/server/library-sync";

after(async () => { await db.$disconnect(); });

// the technical lines of the maker's PAN (HYPERSOL VSMDH.66.630.05, DEKRA)
const PAN = `PVObject_=pvModule
  PVObject_Commercial=pvCommercial
    Manufacturer=VIKRAM SOLAR LIMITED
    Model=HYPERSOL VSMDH.66.630.05
    DataSource=DEKRA Testing and Certification
    Width=1.134
    Height=2.382
    Depth=0.030
    Weight=32.100
  End of PVObject pvCommercial
  Technol=mtSiMono
  NCelS=66
  NCelP=2
  NDiode=3
  SubModuleLayout=slTwinHalfCells
  FrontSurface=fsARCoating
  GRef=1000
  TRef=25.0
  PNom=630.0
  PNomTolLow=0.00
  PNomTolUp=3.00
  BifacialityFactor=0.801
  Isc=16.050
  Voc=49.50
  Imp=15.150
  Vmp=41.60
  muISC=7.15
  muVocSpec=-123.8
  muPmpReq=-0.280
  RShunt=500
  Rp_0=22222
  Rp_Exp=5.50
  RSerie=0.169
  Gamma=1.060
  muGamma=-0.0003
  VMaxIEC=1500
  VMaxUL=1500
  CellWidth=0.182
  CellHeight=0.105
  RelEffic800=0.39
  RelEffic600=0.53
  RelEffic400=-0.17
  RelEffic200=-1.26
  PVObject_IAM=pvIAM
    IAMMode=UserProfile
    IAMProfile=TCubicProfile
      Point_1=0.0,1.00000
      Point_2=20.0,1.00000
      Point_3=40.0,1.00000
      Point_4=65.0,1.00000
      Point_5=70.0,0.98000
      Point_6=75.0,0.96000
      Point_7=80.0,0.85200
      Point_8=85.0,0.64900
      Point_9=90.0,0.00000
    End of TCubicProfile
  End of PVObject pvIAM
  OperPoints, list of=5 tOperPoint
    Point_1=True,1000,25.0,0.00,49.50,16.050,15.150,41.60,630.24
    Point_2=False,800,25.0,0.39,0.00,0.000,0.000,0.00,506.23
  End of List OperPoints
End of PVObject pvModule
`;

test("Vikram 630 Wp: the built-in panel is what the portal reads from the maker's PAN, with the datasheet's gaps filled", () => {
  const p = parsePvsyst(PAN, "HYPERSOL_VSMDH.66.630.05.PAN");
  const m = vikram630();
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x)); // -0 in the file is 0
  assert.deepEqual(plain({ ...p.spec, dcr: true }), plain(m));
  assert.deepEqual([m.make, m.model, m.wp], ["Vikram Solar", "HYPERSOL VSMDH.66.630.05", 630]);
  assert.deepEqual([m.voc, m.isc, m.vmp, m.imp, m.tkVoc, m.tkPmax], [49.5, 16.05, 41.6, 15.15, -0.25, -0.28]);
  assert.deepEqual([m.noct, m.maxSeriesFuseA, m.degr1Pct, m.degrYrPct, m.warrantyYears, m.productWarrantyYears, m.windPa, m.snowPa], [45, 30, 1, 0.4, 30, 12, 2400, 5400]);
  assert.equal(m.dcr, true, "confirmed by the team; the files do not say");
  assert.ok(isNType(m));
  assert.ok(Math.abs(moduleEtaPct(m)! - 23.32) < 0.02, "the datasheet's efficiency");
  const r = moduleSpecSchema.safeParse(m);
  assert.ok(r.success, JSON.stringify(r.error?.issues));
  assert.deepEqual(r.data, m, "nothing is lost when it is saved again in the Library");
});

test("Vikram HYPERSOL datasheet: the PAN matches it; other sizes and other makers' names are looked up right", () => {
  const m = vikram630(), ds = datasheetFor("module", m.make, m.model)!;
  assert.deepEqual(datasheetCheck("module", m, ds).filter((r) => !r.ok), []);
  assert.deepEqual(datasheetChanges("module", m, ds), []);
  for (const wp of [615, 620, 625, 630, 635, 640]) {
    const v = datasheetFor("module", "VIKRAM SOLAR LIMITED", `HYPERSOL VSMDH.66.${wp}.05`)!.values;
    assert.ok(Math.abs(v.vmp! * v.imp! - wp) < 2, `${wp}: Vmp × Imp = ${v.vmp! * v.imp!}`);
  }
  assert.equal(datasheetFor("module", "Vikram Solar", "HYPERSOL VSMDH.66.650.05"), null);
  assert.equal(datasheetFor("module", "Vikram Solar", "TOPCon 590 Wp (DCR)"), null);
});

test("Vikram 630 Wp: not added twice, however the maker is written", () => {
  const m = vikram630();
  assert.ok(hasModule([{ make: "VIKRAM SOLAR LIMITED", model: "Hypersol VSMDH.66.630.05" }], m));
  assert.ok(!hasModule([{ make: "Vikram Solar", model: "HYPERSOL VSMDH.66.625.05" }, { make: "", model: m.model }, { make: "Waaree", model: m.model }], m));
});

test("importing the maker's PAN again finds the panel, also when it was saved under the long name, and keeps its DCR tick", async () => {
  (globalThis as { React?: unknown }).React = await import("react"); // the page's JSX needs it outside Next
  const { rowsFrom } = await import("@/app/team/library/BulkImport");
  for (const make of ["VIKRAM SOLAR LIMITED", "Vikram Solar"]) {
    const spec = { ...vikram630(), make };
    const [r, ...more] = rowsFrom([{ name: "HYPERSOL_VSMDH.66.630.05.PAN", text: PAN }], [{ id: "x", kind: "module", make, model: spec.model, rating: 630, seeded: false, active: true, spec }] as never);
    assert.equal(more.length, 0);
    assert.notEqual(r.status, "new", make);
    assert.equal(r.spec.dcr, true, make);
  }
  assert.equal(equipmentKey({ make: "VIKRAM SOLAR LIMITED", model: "A " }), equipmentKey({ make: "vikram solar", model: "a" }));
  assert.notEqual(equipmentKey({ make: "Waaree", model: "A" }), equipmentKey({ make: "Vikram Solar", model: "A" }));
});

test("Vikram 630 Wp is in the Library once, and does not come back after the team deletes it", async () => {
  await ensureCatalog();
  assert.ok(await db.appSetting.findUnique({ where: { key: "vikram-630-seeded" } }));
  const n = (await listEquipment<ModuleSpec>("module", true)).filter((x) => hasModule([x], vikram630())).length;
  assert.ok(n <= 1, `${n} copies`);
});

test("quote page: the Vikram 630 Wp waits for an admin's price; saving one offers it, and a re-sync keeps it", () => {
  const row = <T extends { make: string; model: string }>(s: T, i: number, rating: number): EquipmentRow<T> => ({ id: `e${i}`, make: s.make, model: s.model, rating, spec: s, seeded: true, active: true });
  const modules = [vikram630(), ...defaultModules()].map((m, i) => row<ModuleSpec>(m, i, m.wp));
  const inverters = defaultInverters().map((v, i) => row<InverterSpec>(v, 1000 + i, v.acKw * 1000));
  const input = { options: SEED_CATALOG.options, packages: SEED_CATALOG.packages, brands: SEED_BRANDS, modules, inverters };
  const first = planLibrarySync(input);
  const waiting = first.upsert.filter((o) => o.slotKey === "panels" && o.spec.awaitingPrice);
  assert.deepEqual(waiting.map((o) => o.spec.equipmentId), ["e0"], "only this panel waits");
  assert.ok(!Object.values(first.remap.panels).includes(waiting[0].key), "nothing is moved to a panel without a price");
  assert.ok(!planLibrarySync({ ...input, modules: modules.slice(0, 1) }).upsert.some((o) => o.slotKey === "panels" && o.spec.awaitingPrice), "the only panel does not wait");
  const rest = SEED_CATALOG.options.filter((o) => o.slotKey !== "panels" && o.slotKey !== "inverter");
  const again = planLibrarySync({ ...input, options: [...rest, ...first.upsert] });
  assert.equal(again.upsert.find((o) => o.key === waiting[0].key)!.spec.awaitingPrice, true, "still waiting after a re-sync");
  const priced = first.upsert.map((o) => (o.key === waiting[0].key ? { ...o, terms: [{ ...o.terms[0], rate: 11000 }], spec: { ...o.spec, awaitingPrice: undefined, pricePlaceholder: undefined } } : o));
  const now = planLibrarySync({ ...input, options: [...rest, ...priced] }).upsert.find((o) => o.key === waiting[0].key)!;
  assert.deepEqual([now.spec.awaitingPrice, now.terms[0].rate], [undefined, 11000]);
});
