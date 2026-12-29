import test from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { generatePassword, newPasswordProblem, passwordState, daysUntilExpiry, hasPassword } from "@/lib/auth/password-age";
import { allowedChannels } from "@/lib/notify";
import { codeCanReach, fixedCodeValue, fixedLoginCode, fixedOtpCode, otpName, randomCode } from "@/lib/notify/otp";
import { testCode } from "@/lib/auth/test-code";
import { pdfText, fmtFor } from "@/modules/configurator-quote/server/pdf-text";

const DAY = 86_400_000;
const now = new Date("2026-12-14T10:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * DAY);
const who = (days: number, extra: Partial<{ mustChangePassword: boolean; passwordHash: string }> = {}) => ({ passwordChangedAt: ago(days), createdAt: ago(400), passwordHash: "$2a$11$x", ...extra });

test("password age: fine for 7 days, change from day 7, stops working from day 10", () => {
  assert.equal(passwordState(who(0), now), "OK");
  assert.equal(passwordState(who(6.9), now), "OK");
  assert.equal(passwordState(who(7), now), "CHANGE");
  assert.equal(passwordState(who(9.9), now), "CHANGE");
  assert.equal(passwordState(who(10), now), "EXPIRED");
  assert.equal(passwordState(who(30), now), "EXPIRED");
  assert.equal(daysUntilExpiry(who(8), now), 2);
  assert.equal(daysUntilExpiry(who(12), now), 0);
});

test("password age: admin-set passwords must be changed at once; accounts without a password never age", () => {
  assert.equal(passwordState(who(0, { mustChangePassword: true }), now), "CHANGE");
  assert.equal(passwordState(who(11, { mustChangePassword: true }), now), "EXPIRED");
  assert.equal(passwordState(who(50, { passwordHash: "!otp-only" }), now), "OK");
  assert.equal(hasPassword({ passwordHash: "!otp-only" }), false);
  // never recorded: counts from the account's creation
  assert.equal(passwordState({ passwordChangedAt: null, createdAt: ago(3), passwordHash: "$2a" }, now), "OK");
});

test("new password rules and the generator", () => {
  assert.ok(newPasswordProblem("short1"));
  assert.ok(newPasswordProblem("onlyletters"));
  assert.ok(newPasswordProblem("12345678901"));
  assert.ok(newPasswordProblem("ravi.kumar99", { email: "ravi.kumar@x.in" }));
  assert.ok(newPasswordProblem("password123"));
  assert.equal(newPasswordProblem("Sunroof-2026"), null);
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const p = generatePassword(randomInt);
    assert.equal(p.length, 12);
    assert.equal(newPasswordProblem(p), null, p);
    assert.ok(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p), p);
    assert.ok(!/[O0Il1]/.test(p), `look-alike letter in ${p}`);
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test("SMS is never used unless switched on; a request for it goes on WhatsApp", () => {
  const old = process.env.SMS_ENABLED;
  delete process.env.SMS_ENABLED;
  assert.deepEqual(allowedChannels(["SMS"]), ["WHATSAPP"]);
  assert.deepEqual(allowedChannels(["WHATSAPP", "SMS", "EMAIL"]), ["WHATSAPP", "EMAIL"]);
  process.env.SMS_ENABLED = "1";
  assert.deepEqual(allowedChannels(["WHATSAPP", "SMS"]), ["WHATSAPP", "SMS"]);
  if (old === undefined) delete process.env.SMS_ENABLED; else process.env.SMS_ENABLED = old;
});

test("codes: the shared code only while neither WhatsApp nor email can reach the person; SMS never counts", async () => {
  const keep = { W: process.env.WHATSAPP_PROVIDER, E: process.env.EMAIL_PROVIDER, S: process.env.SMS_PROVIDER, F: process.env.OTP_FIXED_CODE };
  delete process.env.OTP_FIXED_CODE;
  process.env.WHATSAPP_PROVIDER = "console"; process.env.EMAIL_PROVIDER = "console"; process.env.SMS_PROVIDER = "msg91";
  assert.equal(await fixedOtpCode({ mobile: "+919800000000" }), await testCode()); // a real SMS provider does not matter
  process.env.EMAIL_PROVIDER = "smtp";
  assert.equal(await fixedOtpCode({ mobile: "+919800000000" }), await testCode()); // email on, but no address
  assert.equal(await fixedOtpCode({ mobile: "+919800000000", email: "a@b.in" }), null);
  process.env.WHATSAPP_PROVIDER = "meta";
  assert.equal(codeCanReach({ mobile: "+919800000000" }), true);
  assert.equal(await fixedOtpCode({ mobile: "+919800000000" }), null);
  process.env.OTP_FIXED_CODE = "off";
  process.env.WHATSAPP_PROVIDER = "console"; process.env.EMAIL_PROVIDER = "console";
  assert.equal(await fixedOtpCode({}), null);
  for (const [k, v] of [["WHATSAPP_PROVIDER", keep.W], ["EMAIL_PROVIDER", keep.E], ["SMS_PROVIDER", keep.S], ["OTP_FIXED_CODE", keep.F]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("sign-in codes: fixed only while nothing can reach the engineer (a 6-digit OTP_FIXED_CODE too); random codes are never the shared one", async () => {
  const keep = { W: process.env.WHATSAPP_PROVIDER, E: process.env.EMAIL_PROVIDER, F: process.env.OTP_FIXED_CODE };
  delete process.env.OTP_FIXED_CODE;
  process.env.WHATSAPP_PROVIDER = "console"; process.env.EMAIL_PROVIDER = "console";
  assert.equal(await fixedLoginCode({ mobile: "+919800000000" }), await testCode(), "nothing can reach them: they could never sign in otherwise");
  process.env.WHATSAPP_PROVIDER = "meta";
  assert.equal(await fixedLoginCode({ mobile: "+919800000000" }), null);
  process.env.OTP_FIXED_CODE = "424242";
  assert.equal(await fixedOtpCode({ mobile: "+919800000000" }), "424242", "customers: a set test code stays");
  assert.equal(await fixedLoginCode({ mobile: "+919800000000" }), null, "sign-in: not once WhatsApp can reach them");
  assert.equal(await fixedCodeValue(), "424242");
  process.env.OTP_FIXED_CODE = "off";
  assert.equal(await fixedCodeValue(), null);
  delete process.env.OTP_FIXED_CODE;
  // a generator that would give the shared code first: it is skipped
  let n = 0;
  const rigged = () => [604175, 604175, 482913][n++];
  assert.equal(randomCode(rigged, ["604175", null]), "482913");
  assert.equal(otpName("Sir/Ma'am"), "Customer");
  for (const [k, v] of [["WHATSAPP_PROVIDER", keep.W], ["EMAIL_PROVIDER", keep.E], ["OTP_FIXED_CODE", keep.F]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("quotation PDF text exists in English, Bengali and Hindi", () => {
  const en = pdfText("en"), bn = pdfText("bn"), hi = pdfText("hi");
  for (const k of Object.keys(en) as (keyof typeof en)[]) {
    assert.ok(k in bn && k in hi, `missing ${String(k)}`);
  }
  assert.notEqual(en.title(true), hi.title(true));
  assert.notEqual(en.title(true), bn.title(true));
  assert.match(fmtFor("bn").n(1234), /[০-৯]/);
  assert.match(fmtFor("hi").m(150000), /₹/);
  assert.match(fmtFor("en").m(150000), /^Rs\. 1,50,000/);
});
