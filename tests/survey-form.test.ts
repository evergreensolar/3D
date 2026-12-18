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
  assert.equal(parsed.data!.additional!["Structure required"], "Man height");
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

// ------------------------------------------------------------------ power cuts & backup (hybrid / off-grid)

import { backupOf, backupPayload, backupShown, BACKUP_SLOT, criticalListW, emptyBackup } from "@/lib/survey/form";
import { criticalKwFrom, defaultBackup, supplyFromPayload } from "@/lib/engineering/supply";

const ENG = { id: "eng-1", name: "Test Engineer", mobile: "9000000002" };

test("survey form backup: a new on-grid form with nothing answered sends no backup block and shows no battery questions", () => {
  const f = filled();
  assert.deepEqual(f.backup, emptyBackup());
  assert.equal(backupShown(f), false);
  const body = toPayload(f, ENG);
  assert.equal(body.backup, undefined);
  assert.ok(!("backup" in JSON.parse(JSON.stringify(body))), "no backup key in the JSON sent");
  assert.ok(!slotsFor(f).some((s) => s.slot === BACKUP_SLOT), "no existing-inverter photo for an on-grid survey");
  assert.equal(supplyFromPayload(surveySchema.parse(body))?.backup ?? null, null);
});

test("survey form backup: a draft saved before the block existed still loads, checks and submits", () => {
  const f = filled() as SurveyForm & { backup?: unknown };
  delete f.backup; // as an older draft in localStorage / on the portal
  const old = JSON.parse(JSON.stringify(f)) as SurveyForm;
  assert.equal(old.backup, undefined);
  assert.deepEqual(backupOf(old), emptyBackup());
  assert.deepEqual(check(old).red, []);
  const body = toPayload(old, ENG);
  assert.equal(body.backup, undefined);
  const parsed = surveySchema.safeParse(body);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3)));
  assert.deepEqual(crossCheck(parsed.data!).errors, []);
  // the same draft as a hybrid: the questions open, and a gentle (orange) reminder only
  old.building.systemType = "HYBRID";
  assert.equal(backupShown(old), true);
  const r = check(old);
  assert.deepEqual(r.red, []);
  assert.ok(r.orange.some((i) => i.step === "electrical" && i.en.startsWith("Backup")));
});

test("survey form backup: shown for hybrid / off-grid or when the site has power cuts", () => {
  const f = filled();
  f.backup = { ...emptyBackup(), cutsPerDay: 2 };
  assert.equal(backupShown(f), true, "power cuts on an on-grid site");
  f.backup = { ...emptyBackup(), cutsPerDay: 0, cutHoursPerDay: 0 };
  assert.equal(backupShown(f), false, "no cuts");
  f.building.systemType = "OFF_GRID";
  assert.equal(backupShown(f), true);
  assert.ok(slotsFor(f).some((s) => s.slot === BACKUP_SLOT && !s.required), "optional photo of the existing inverter / battery");
});

test("survey form backup: hybrid answers map to payload.backup, pass API 1 and reach the design's starting backup need", () => {
  const f = filled();
  f.building.systemType = "HYBRID";
  f.connection.avgMonthlyUnits = 300;
  f.backup = {
    cutsPerDay: 2, cutHoursPerDay: 1.5, cutTimes: ["EVENING", "NIGHT", "EVENING"], backupHoursWanted: 6, criticalLoadW: null,
    criticalLoads: [
      { what: "Fan", watts: 75, qty: 4, hours: 6 }, { what: "Fridge", watts: 200, qty: 1, hours: null },
      { what: "", watts: 100, qty: 1, hours: 2 }, { what: "Heater", watts: null, qty: 1, hours: 2 }, // dropped: no name / no watts
    ],
    existingInverterBattery: true, existingDg: false, batteryLocation: "  Under the stairs ", batteryToInverterM: 3,
  };
  assert.equal(criticalListW(f.backup), 500, "only named loads with watts, as sent");
  const body = toPayload(f, ENG);
  assert.deepEqual(body.backup, {
    cutsPerDay: 2, cutHoursPerDay: 1.5, cutTimes: ["EVENING", "NIGHT"], backupHoursWanted: 6, criticalLoadW: null,
    criticalLoads: [{ what: "Fan", watts: 75, qty: 4, hours: 6 }, { what: "Fridge", watts: 200, qty: 1, hours: 6 }],
    existingInverterBattery: true, existingDg: false, batteryLocation: "Under the stairs", batteryToInverterM: 3,
  });
  const parsed = surveySchema.safeParse(body);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3)));
  assert.equal(parsed.data!.system.type, "HYBRID");
  const sup = supplyFromPayload(parsed.data);
  assert.equal(sup?.systemType, "HYBRID");
  assert.equal(sup?.monthlyUnits, 300);
  assert.equal(criticalKwFrom(sup!.backup), 0.5);
  const need = defaultBackup(sup!.backup);
  assert.equal(need.criticalKw, 0.5);
  assert.equal(need.hours, 6);
  assert.deepEqual(need.cutTimes, ["EVENING", "NIGHT"]);
  assert.equal(sup!.backup!.batteryToInverterM, 3);
});

test("survey form backup: out-of-range answers are dropped, not sent", () => {
  const f = filled();
  f.backup = { ...emptyBackup(), cutsPerDay: 30, cutHoursPerDay: -1, backupHoursWanted: 100, criticalLoadW: 0, batteryToInverterM: 0, batteryLocation: "   " };
  assert.equal(backupPayload(f), undefined, "nothing usable left");
  f.backup.existingDg = false;
  assert.deepEqual(backupPayload(f), { cutsPerDay: null, cutHoursPerDay: null, cutTimes: [], backupHoursWanted: null, criticalLoadW: null, criticalLoads: [], existingInverterBattery: null, existingDg: false, batteryLocation: null, batteryToInverterM: null });
  assert.ok(surveySchema.safeParse(toPayload(f, ENG)).success);
});

test("survey form backup: doubtful backup answers are orange", () => {
  const f = filled();
  f.connection.sanctionedLoadKw = 2;
  f.backup = { ...emptyBackup(), cutHoursPerDay: 20, criticalLoadW: 3000, criticalLoads: [] };
  const r = check(f);
  assert.deepEqual(r.red, []);
  assert.ok(r.orange.some((i) => i.en.includes("20 hours")));
  assert.ok(r.orange.some((i) => i.en.includes("more than the sanctioned load")));
});
