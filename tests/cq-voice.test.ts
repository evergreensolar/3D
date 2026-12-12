// Voice guide: every question and every catalogue option has a clip, the clip mapping works for Library
// products of any brand, the upgrade suggestions, and (once generated) a static file for every clip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { price, type Selection } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";
import { REQUIRED_STEPS } from "../modules/configurator-quote/ui/QuestionFlow";
import { ECONOMY_INVERTERS, UPSELL, VOICE_SCRIPTS, inverterVoiceBrand, optionKey, questionKey } from "../modules/configurator-quote/voice/scripts";
import { upsells } from "../modules/configurator-quote/voice/upsell";

test("every question step has a clip, the sheet-roof structure its own", () => {
  for (const s of REQUIRED_STEPS) assert.ok(VOICE_SCRIPTS[questionKey(s.slot, false)], s.slot);
  assert.equal(questionKey("structure", true), "q.structureTin");
  assert.ok(VOICE_SCRIPTS.intro && VOICE_SCRIPTS.review && VOICE_SCRIPTS["u.intro"]);
});

test("every seed option of a choice slot maps to a clip", () => {
  for (const o of SEED_CATALOG.options) {
    if (o.slotKey === "net_meter") continue;
    const k = optionKey(o.slotKey, o.key, o.spec, null);
    assert.ok(k && VOICE_SCRIPTS[k], `${o.slotKey}/${o.key} → ${k}`);
  }
});

test("Library products map by type and brand name", () => {
  assert.equal(optionKey("panels", "x", { tech: "N-type TOPCon Bifacial" }), "o.panels.topcon");
  assert.equal(optionKey("panels", "x", { tech: "Mono PERC" }), "o.panels.perc");
  assert.equal(optionKey("panels", "x", {}), "o.panels.any");
  assert.equal(optionKey("inverter", "inv-1", { family: "b_123" }, "PV Blink"), "o.inverter.pvblink");
  assert.equal(optionKey("inverter", "inv-1", { family: "b_9" }, "Sungrow"), "o.inverter.sungrow");
  assert.equal(optionKey("inverter", "inv-1", { family: "b_9" }, "Unknown Make"), "o.inverter.any");
  assert.equal(inverterVoiceBrand(null, "std"), "pvblink");
  assert.equal(optionKey("dc_cable", "finolex6", { sqmm: 6 }), "o.dc_cable.6");
});

test("every upgrade target is a real option with a clip", () => {
  for (const [slot, u] of Object.entries(UPSELL)) {
    assert.ok(SEED_CATALOG.options.some((o) => o.slotKey === slot && o.key === u.upgrade), `${slot}/${u.upgrade}`);
    for (const b of u.basic) assert.ok(SEED_CATALOG.options.some((o) => o.slotKey === slot && o.key === b), `${slot}/${b}`);
    assert.ok(VOICE_SCRIPTS[`u.${slot}`], `u.${slot}`);
  }
  for (const b of ECONOMY_INVERTERS) assert.ok(VOICE_SCRIPTS[`o.inverter.${b}`]);
});

test("the review suggests the add-ons left on their basic choice, with a price, and drops them once taken", () => {
  const sel: Selection = { requestedKw: 3, roofType: "RCC", choices: {} };
  const r = price(SEED_CATALOG, sel);
  const brand = () => undefined;
  const list = upsells(SEED_CATALOG, sel, r, brand);
  const hw = list.find((u) => u.slot === "hardware");
  assert.ok(hw && hw.to === "ss" && (hw.delta ?? 0) > 0);
  assert.ok(!list.some((u) => u.slot === "walkway"), "no walkway on an RCC roof");
  assert.ok(list.some((u) => u.slot === "structure" && u.to === "highrise" && (u.delta ?? 0) > 0), "high-rise frame offered on RCC");
  assert.ok(list.some((u) => u.slot === "la" && u.to === "ese"), "ESE arrester offered");
  assert.ok(list.some((u) => u.slot === "inverter"), "the economy inverter gets a premium suggestion");
  const sel2: Selection = { ...sel, choices: { hardware: "ss" } };
  assert.ok(!upsells(SEED_CATALOG, sel2, price(SEED_CATALOG, sel2), brand).some((u) => u.slot === "hardware"));
  const tin: Selection = { requestedKw: 3, roofType: "TIN_SHED", choices: {} };
  const rt = price(SEED_CATALOG, tin);
  if (rt.choices.walkway === "none") assert.ok(upsells(SEED_CATALOG, tin, rt, brand).some((u) => u.slot === "walkway"));
});

test("every clip listed in the manifest is there, and belongs to a line", () => {
  // A line may have no clip: the caption is then read by the device's own voice until a recording is uploaded
  // in Prices & rules → Voice guide.
  const m = "public/cq-voice/manifest.json";
  if (!existsSync(m)) return;
  const manifest = JSON.parse(readFileSync(m, "utf8")) as Record<string, { en?: string; bn?: string }>;
  for (const [k, v] of Object.entries(manifest)) {
    assert.ok(VOICE_SCRIPTS[k], "clip without a line: " + k);
    for (const l of ["en", "bn"] as const) if (v[l]) assert.ok(existsSync(`public/cq-voice/${l}/${k}.mp3`), `${l}/${k}`);
  }
});
