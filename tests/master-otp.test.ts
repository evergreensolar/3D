// The master test code (lib/auth/master-otp.ts): 111222 by default, switched by an admin, off with OTP_MASTER_CODE=off,
// and on a phone-app survey it confirms without a code being sent (and the survey says so).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { isMasterCode, MASTER_KEY, masterOtpCode, setMasterSwitch } from "@/lib/auth/master-otp";
import { demoRequest, newForm, slotsFor, toPayload } from "@/lib/survey/form";
import { addLeg, close, emptyRoof } from "@/lib/survey/roof-sketch";
import { ownSubmission, saveSubmission, verifyCustomerCode } from "@/lib/survey/submit";

const TAG = `m${Date.now().toString(36)}`;
const prevEnv = process.env.OTP_MASTER_CODE;
let prevRow: { value: unknown } | null = null;
let engId = "";
const subs: string[] = [];

before(async () => {
  delete process.env.OTP_MASTER_CODE;
  prevRow = await db.appSetting.findUnique({ where: { key: MASTER_KEY } });
  await db.appSetting.deleteMany({ where: { key: MASTER_KEY } });
  engId = (await db.user.create({ data: { name: "Master Tester", email: `master.${TAG}@field.invalid`, phone: "9876500011", role: "SITE_ENGINEER", passwordHash: "!otp-only" } })).id;
});
after(async () => {
  if (prevEnv === undefined) delete process.env.OTP_MASTER_CODE; else process.env.OTP_MASTER_CODE = prevEnv;
  await db.fieldSubmission.deleteMany({ where: { id: { in: subs } } });
  await db.user.delete({ where: { id: engId } }).catch(() => {});
  await db.appSetting.deleteMany({ where: { key: MASTER_KEY } });
  if (prevRow) await db.appSetting.create({ data: { key: MASTER_KEY, value: prevRow.value as never } });
});

test("master code: 111222 when never set, off by the admin switch or OTP_MASTER_CODE=off", async () => {
  await setMasterSwitch(true, "test");
  assert.equal(await masterOtpCode(), "111222");
  assert.ok(await isMasterCode(" 111222 "));
  assert.ok(!(await isMasterCode("000000")) && !(await isMasterCode("111111")), "the old codes no longer work");
  assert.ok(!(await isMasterCode("123456")));
  process.env.OTP_MASTER_CODE = "424242";
  assert.ok(await isMasterCode("424242") && !(await isMasterCode("111222")), "another 6-digit value replaces it");
  process.env.OTP_MASTER_CODE = "off";
  assert.equal(await masterOtpCode(), null);
  delete process.env.OTP_MASTER_CODE;
  await setMasterSwitch(false, "test");
  assert.equal(await masterOtpCode(), null);
  assert.ok(!(await isMasterCode("111222")));
});

test("master code: confirms a phone-app survey with no code sent, and only while on", async () => {
  const { request, prefill } = demoRequest({ name: "Master Tester", mobile: "9876500011" });
  const f = newForm({ ...request, enquiryNo: `MASTER-${TAG}` }, prefill);
  let sk = emptyRoof();
  sk = addLeg(sk, 0, 10); sk = addLeg(sk, 90, 6); sk = addLeg(sk, 90, 10); sk = close(sk, 6);
  f.sketch = sk;
  f.customer.gpsAccuracyM = 8;
  f.connection.phase = "SINGLE";
  Object.assign(f.building, { floors: 2, floorHeightM: 3, rccThicknessM: 0.15 });
  f.parapet = { has: true, heightM: 0.8, widthM: 0.15 };
  Object.assign(f.electrical, { earthingSurface: "SOIL", lightningArrester: "STANDARD", dbToRoofDistanceM: 8, acCableM: 15 });
  f.wants.structure = "STANDARD";
  for (const d of slotsFor(f)) if (d.required) f.files[d.slot] = { name: d.slot, type: d.accept === "document" ? "application/pdf" : "image/jpeg", size: 3000, at: new Date().toISOString() };
  const r = await saveSubmission({ id: engId, name: "Master Tester", phone: "9876500011", erpUserId: null }, { formId: f.id, payload: toPayload(f, { id: "x", name: "x", mobile: "9876500011" }) });
  assert.ok(r.ok, JSON.stringify(r));
  subs.push(r.sub.id);
  await setMasterSwitch(false, "test");
  const off = await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, "111222");
  assert.ok(!off.ok, "switched off: 111222 is just a wrong code");
  await setMasterSwitch(true, "test");
  const on = await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, "111222");
  assert.ok(on.ok, JSON.stringify(on));
  const s = (await ownSubmission(engId, r.sub.id))!;
  assert.notEqual(s.status, "DRAFT");
  assert.equal(s.verifiedByMaster, true);
});
