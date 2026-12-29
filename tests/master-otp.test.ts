// The master test code (lib/auth/master-otp.ts): the shared code of lib/auth/test-code.ts, switched by an admin, off with OTP_MASTER_CODE=off,
// and on a phone-app survey it confirms without a code being sent (and the survey says so). That is the only place it
// works: it never signs a site engineer in (nor anyone else), and never resets a password.
import "./helpers/stub-next";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { isMasterCode, MASTER_KEY, masterOtpCode, setMasterSwitch } from "@/lib/auth/master-otp";
import { envCode, setTestCode, testCode, testCodeProblem, TEST_CODE_KEY } from "@/lib/auth/test-code";
import { demoRequest, newForm, slotsFor, toPayload } from "@/lib/survey/form";
import { addLeg, close, emptyRoof } from "@/lib/survey/roof-sketch";
import { ownSubmission, saveSubmission, verifyCustomerCode } from "@/lib/survey/submit";
import { sendFieldOtp, verifyFieldOtp } from "@/lib/auth/field";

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
  await db.staffOtp.deleteMany({ where: { userId: engId } });
  await db.user.delete({ where: { id: engId } }).catch(() => {});
  await db.appSetting.deleteMany({ where: { key: MASTER_KEY } });
  if (prevRow) await db.appSetting.create({ data: { key: MASTER_KEY, value: prevRow.value as never } });
});

test("master code: the shared code when never set, off by the admin switch or OTP_MASTER_CODE=off", async () => {
  await setMasterSwitch(true, "test");
  const CODE = await testCode();
  assert.equal(await masterOtpCode(), CODE);
  assert.ok(await isMasterCode(` ${CODE} `));
  for (const old of ["000000", "111111", "111222"]) assert.ok(!(await isMasterCode(old)), `the old code ${old} no longer works`);
  assert.ok(!(await isMasterCode("123456")));
  process.env.OTP_MASTER_CODE = "424242";
  assert.ok(await isMasterCode("424242") && !(await isMasterCode(CODE)), "another 6-digit value replaces it");
  process.env.OTP_MASTER_CODE = "111222";
  assert.ok(!(await isMasterCode("111222")) && (await isMasterCode(CODE)), "an old code left on the server is ignored");
  process.env.OTP_MASTER_CODE = "off";
  assert.equal(await masterOtpCode(), null);
  delete process.env.OTP_MASTER_CODE;
  await setMasterSwitch(false, "test");
  assert.equal(await masterOtpCode(), null);
  assert.ok(!(await isMasterCode(CODE)));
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
  const off = await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, await testCode());
  assert.ok(!off.ok, "switched off: it is just a wrong code");
  await setMasterSwitch(true, "test");
  // guessing: after 15 wrong codes in a day the master code is not looked at any more for this engineer
  const g = globalThis as { __evgMasterWrong?: Map<string, number[]> };
  for (let i = 0; i < 16; i++) assert.ok(!(await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, "000001")).ok);
  assert.ok(!(await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, await testCode())).ok, "too many wrong tries: refused");
  g.__evgMasterWrong!.set(engId, g.__evgMasterWrong!.get(engId)!.map(() => Date.now() - 25 * 3600_000)); // a day later
  const on = await verifyCustomerCode((await ownSubmission(engId, r.sub.id))!, await testCode());
  assert.ok(on.ok, JSON.stringify(on));
  const s = (await ownSubmission(engId, r.sub.id))!;
  assert.notEqual(s.status, "DRAFT");
  assert.equal(s.verifiedByMaster, true);
});

test("master code: never signs a site engineer in, with or without a code sent", async () => {
  const keep = { W: process.env.WHATSAPP_PROVIDER, F: process.env.OTP_FIXED_CODE };
  process.env.WHATSAPP_PROVIDER = "console";
  process.env.OTP_FIXED_CODE = "off"; // random codes, so the shared code can only be the master code here
  await setMasterSwitch(true, "test");
  try {
    assert.ok(await isMasterCode(await testCode()), "the master code is on");
    const none = await verifyFieldOtp("9876500011", await testCode());
    assert.equal(none.ok, false, "no code sent: the master code does not sign in");
    assert.ok((await sendFieldOtp("9876500011")).ok);
    const sent = await verifyFieldOtp("9876500011", await testCode());
    assert.equal(sent.ok, false, "a code was sent: the master code still does not sign in");
  } finally {
    for (const [k, v] of [["WHATSAPP_PROVIDER", keep.W], ["OTP_FIXED_CODE", keep.F]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("shared code: six digits, not an old or easy one; kept in the database, never in the source", async () => {
  for (const bad of ["", "12345", "1234567", "12a456", "000000", "111111", "111222", "123456", "987654", "777777", "121212"]) assert.ok(testCodeProblem(bad), `${bad} is refused`);
  assert.equal(testCodeProblem("482913"), null);
  assert.equal(envCode("111222"), null); assert.equal(envCode(" 482913 "), "482913"); assert.equal(envCode("off"), null);
  const code = await testCode();
  assert.equal(testCodeProblem(code), null, "the random one is a good one");
  assert.equal((await setTestCode("111222", "x")).ok, false);
  assert.equal(await testCode(), code, "a refused code changes nothing");
  assert.ok((await setTestCode(` ${code} `, "Tester")).ok);
  const row = (await db.appSetting.findUniqueOrThrow({ where: { key: TEST_CODE_KEY } })).value as { code: string; by: string };
  assert.equal(row.code, code); assert.equal(row.by, "Tester");
});
