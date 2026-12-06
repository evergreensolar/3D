import test from "node:test";
import assert from "node:assert/strict";
import { surveySchema } from "@/lib/erp/schema";
import { checkDraft, formForAi, strictJsonSchema, surveyJsonSchema, type SurveyJson } from "@/lib/ai/survey-json";
import { applyInput, costOf, decryptKey, encryptKey, monthStartIst, readyProviders, type AiSettings } from "@/lib/ai/settings";
import { errText } from "@/lib/ai/providers";
import { sample } from "./erp.test";

test("AI prompt form leaves out personal details", () => {
  const p = surveySchema.parse(sample());
  const text = JSON.stringify(formForAi(p));
  for (const v of [p.customer.name, p.customer.mobile, p.customer.address]) assert.ok(!text.includes(v), `leaked ${v}`);
});

test("strict JSON schema: every object closed, every key required", () => {
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const o = n as Record<string, unknown>;
    if (o.type === "object" && o.properties) {
      assert.equal(o.additionalProperties, false);
      assert.deepEqual([...(o.required as string[])].sort(), Object.keys(o.properties as object).sort());
    }
    Object.values(o).forEach(walk);
  };
  walk(strictJsonSchema());
});

test("draft checks: closed outline, heights, form obstacles", () => {
  const p = surveySchema.parse(sample());
  const d: SurveyJson = surveyJsonSchema.parse({
    roofOutline: [{ label: "A", x: 0, z: 0 }, { label: "B", x: 10, z: 0 }, { label: "C", x: 10, z: 8 }, { label: "D", x: 0, z: 8 }],
    edges: [{ from: "A", to: "B", lengthM: 10, source: "FORM", confidence: "HIGH" }, { from: "B", to: "C", lengthM: 8, source: "FORM", confidence: "HIGH" }, { from: "C", to: "D", lengthM: 10, source: "SKETCH", confidence: "MEDIUM" }, { from: "D", to: "A", lengthM: 8, source: "SKETCH", confidence: "MEDIUM" }],
    obstacles: p.obstacles.map((o, i) => ({ formIndex: i + 1, kind: o.kind, name: o.name, x: 2, z: 2, widthM: o.widthM, depthM: o.depthM, heightM: o.heightM, heightSource: "MEASURED", confidence: "HIGH", onRoof: true })),
    northBearingDeg: p.roof.northBearingDeg, parapetHeightM: 0.9, usableAreaM2: 60, notes: [], questions: [],
  });
  const c = checkDraft(d, p);
  assert.ok(c.every((x) => x.ok), JSON.stringify(c.filter((x) => !x.ok)));
  const bad = checkDraft({ ...d, obstacles: [], northBearingDeg: (p.roof.northBearingDeg + 90) % 360 }, p);
  assert.ok(bad.some((x) => !x.ok && x.text.includes("not in the draft")));
  assert.ok(bad.some((x) => !x.ok && x.text.includes("North bearing")));
});

test("API keys are stored encrypted and kept when the form leaves them blank", () => {
  process.env.SESSION_SECRET = "test-secret-for-ai-keys-0123456789";
  const enc = encryptKey("sk-ant-abc123456789");
  assert.ok(!enc.includes("abc123"));
  assert.equal(decryptKey(enc), "sk-ant-abc123456789");
  const cur: AiSettings = { draftingEnabled: true, usdToInr: 88, monthlyCapInr: null, claudeEffort: "medium", providers: [
    { id: "claude", enabled: true, priority: 1, model: "claude-opus-5-5", priceInPerM: 4, priceOutPerM: 20, timeoutSec: 180, keyEnc: enc, keyLast4: "6789" },
    { id: "gemini", enabled: false, priority: 2, model: "", priceInPerM: 0, priceOutPerM: 0, timeoutSec: 180, keyEnc: "", keyLast4: "" },
    { id: "openai", enabled: false, priority: 3, model: "", priceInPerM: 0, priceOutPerM: 0, timeoutSec: 180, keyEnc: "", keyLast4: "" },
  ] };
  const next = applyInput(cur, { draftingEnabled: true, usdToInr: 88, monthlyCapInr: null, claudeEffort: "low", providers: [
    { id: "openai", enabled: true, priority: 1, model: "gpt-x", priceInPerM: 1, priceOutPerM: 2, timeoutSec: 60, apiKey: "sk-proj-zzzz9999" },
    { id: "claude", enabled: true, priority: 2, model: "claude-opus-5-5", priceInPerM: 4, priceOutPerM: 20, timeoutSec: 180 },
    { id: "gemini", enabled: false, priority: 3, model: "", priceInPerM: 0, priceOutPerM: 0, timeoutSec: 180, apiKey: "" },
  ] });
  assert.deepEqual(readyProviders(next).map((p) => p.id), ["openai", "claude"]);
  assert.equal(next.providers.find((p) => p.id === "claude")!.keyEnc, enc);
  assert.equal(decryptKey(next.providers.find((p) => p.id === "openai")!.keyEnc), "sk-proj-zzzz9999");
});

test("cost, month start and key-free errors", () => {
  assert.equal(costOf({ priceInPerM: 4, priceOutPerM: 20 }, 50_000, 5_000), 0.3);
  // 1 Dec 2026 00:00 IST = 30 Nov 18:30 UTC
  assert.equal(monthStartIst(new Date("2026-12-07T10:00:00Z")).toISOString(), "2026-11-30T18:30:00.000Z");
  assert.ok(!errText(new Error("Incorrect API key provided: sk-proj-abcdefghijklmnop")).includes("ijklmnop"));
});
