import { test } from "node:test";
import assert from "node:assert/strict";
import { check, demoRequest, newForm, slotsFor, toPayload, type SurveyForm } from "@/lib/survey/form";
import { addLeg, addObstacle, close, emptyRoof } from "@/lib/survey/roof-sketch";
import { crossCheck, surveySchema } from "@/lib/erp/schema";

function filled(): SurveyForm {
  const { request, prefill } = demoRequest({ name: "Test Engineer", mobile: "9000000002" });
  const f = newForm(request, prefill);
  let s = emptyRoof();
  s = addLeg(s, 0, 10); s = addLeg(s, 90, 6); s = addLeg(s, 90, 10); s = close(s, 6);
  s = addObstacle(s, { kind: "TANK", x: 2, y: 2, w: 1.25, l: 1.25, h: 1.5, round: true });
  f.sketch = s;
  f.customer.gpsAccuracyM = 8;
  f.connection.phase = "SINGLE";
  Object.assign(f.building, { floors: 2, floorHeightM: 3, rccThicknessM: 0.15 });
  f.parapet = { has: true, heightM: 0.8, widthM: 0.15 };
  f.site.shadowDetails = "no shadow";
  Object.assign(f.electrical, { earthingSurface: "SOIL", lightningArrester: "STANDARD", dbToRoofDistanceM: 8, acCableM: 15 });
  f.wants.structure = "MAN_HEIGHT";
  for (const d of slotsFor(f)) if (d.required) f.files[d.slot] = { name: `${d.slot}.jpg`, type: d.accept === "document" ? "application/pdf" : "image/jpeg", size: 1000, at: new Date().toISOString() };
  return f;
}

test("survey form: a blank form lists what is missing", () => {
  const { request, prefill } = demoRequest({ name: "E" });
  const r = check(newForm(request, prefill));
  for (const step of ["building", "sketch", "electrical", "wants", "files"]) assert.ok(r.red.some((i) => i.step === step), step);
  assert.ok(!r.red.some((i) => i.text.includes("নাম")), "name is pre-filled from the request");
});

test("survey form: PVERP's photo slots, documents, videos and one photo per obstacle", () => {
  const f = filled();
  const slots = slotsFor(f).map((d) => d.slot);
  for (const s of ["EXTRA_INVERTER_POSITION", "EXTRA_PANEL_INSTALLATION", "EXTRA_EARTHING_INSTALLATION", "EXTRA_MAIN_SWITCH_AREA", "EXTRA_LA_POSITION", "EXTRA_ADDITIONAL_4", "ELECTRICITY_BILL", "EXTRA_VIDEO_3", "OBSTACLE_1"]) assert.ok(slots.includes(s), s);
});

test("survey form: a complete form has nothing red and its body passes the API 1 checks", () => {
  const f = filled();
  const r = check(f);
  assert.deepEqual(r.red, []);
  const body = toPayload(f, { id: "eng-1", name: "Test Engineer", mobile: "9000000002" });
  const parsed = surveySchema.safeParse(body);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3)));
  assert.deepEqual(crossCheck(parsed.data!).errors, []);
  assert.equal(parsed.data!.system.structureRequired, "ELEVATED");
  assert.equal(parsed.data!.additional!["Structure required"], "মানুষ-সমান উঁচু (Man height)");
  assert.equal(parsed.data!.roof.edges.length, 4);
  assert.equal(parsed.data!.obstacles[0].kind, "TANK");
});

test("survey form: doubtful values are flagged orange, not red", () => {
  const f = filled();
  f.electrical.acCableM = 3; // shorter than a 6 m building
  f.parapet.heightM = 800; // typed in mm by mistake
  const r = check(f);
  assert.deepEqual(r.red, []);
  assert.ok(r.orange.some((i) => i.text.includes("AC")));
  assert.ok(r.orange.some((i) => i.text.includes("প্যারাপেট")));
});
