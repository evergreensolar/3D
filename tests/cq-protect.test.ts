// Customer-page protection: previews priced through a pricer give the same figures as the engine, a price on its way
// shows nothing wrong, and the rate limiter counts batches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { price, type Selection } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";
import { upsells } from "../modules/configurator-quote/voice/upsell";
import { overLimit } from "../lib/ratelimit";

const cat = SEED_CATALOG;
const sel: Selection = { requestedKw: 3, roofType: "RCC", floors: 1, choices: {} };
const remote = (s: Selection, o?: { discount?: { amount: number; reason: string } | null }) => { try { return price(cat, s, { discount: o?.discount ?? null }); } catch { return null; } };

test("gift upgrades: the same through a pricer as with the engine; none while prices are on their way", async () => {
  const { upgradesFor } = await import("../modules/configurator-quote/ui/Offers");
  const r0 = price(cat, sel);
  for (const o of r0.offers.filter((x) => !x.unlocked)) {
    assert.deepEqual(upgradesFor(cat, sel, r0, o, null, 2, remote), upgradesFor(cat, sel, r0, o, null));
    assert.deepEqual(upgradesFor(cat, sel, r0, o, null, 2, () => undefined), [], "nothing half-worked-out is shown");
  }
});

test("review upgrades: the same through a pricer; a price on its way keeps the suggestion without a figure", () => {
  const r = price(cat, sel);
  const brand = () => undefined;
  assert.deepEqual(upsells(cat, sel, r, brand, remote), upsells(cat, sel, r, brand));
  const waiting = upsells(cat, sel, r, brand, () => undefined);
  assert.ok(waiting.length >= upsells(cat, sel, r, brand).length);
  assert.ok(waiting.filter((u) => u.to).every((u) => u.delta === null));
});

test("rate limit: counts each request's cost and refuses past the limit, per key", () => {
  const k = `t:${Math.random()}`;
  assert.equal(overLimit(k, 10, 60_000, 6), false);
  assert.equal(overLimit(k, 10, 60_000, 5), true, "6 + 5 is over 10");
  assert.equal(overLimit(k, 10, 60_000, 4), false, "a refused request is not counted");
  assert.equal(overLimit(k, 10, 60_000, 1), true);
  assert.equal(overLimit(`${k}:other`, 10, 60_000, 10), false, "other keys have their own count");
});

test("customer sign-in: automatic = mobile number only until a WhatsApp provider is connected (SMS never counts)", async () => {
  process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";
  const { customerLoginMode } = await import("../modules/configurator-quote/server/customer-auth");
  const keep = { sms: process.env.SMS_PROVIDER, wa: process.env.WHATSAPP_PROVIDER };
  try {
    delete process.env.SMS_PROVIDER; delete process.env.WHATSAPP_PROVIDER;
    assert.equal(customerLoginMode({ customerLogin: "AUTO" }), "MOBILE");
    process.env.WHATSAPP_PROVIDER = "console";
    assert.equal(customerLoginMode({ customerLogin: "AUTO" }), "MOBILE", "console sends nothing");
    process.env.SMS_PROVIDER = "msg91";
    assert.equal(customerLoginMode({ customerLogin: "AUTO" }), "MOBILE", "codes never go by SMS");
    process.env.WHATSAPP_PROVIDER = "meta";
    assert.equal(customerLoginMode({ customerLogin: "AUTO" }), "OTP");
    assert.equal(customerLoginMode({ customerLogin: "MOBILE" }), "MOBILE", "admin's choice wins");
    delete process.env.WHATSAPP_PROVIDER;
    assert.equal(customerLoginMode({ customerLogin: "OTP" }), "OTP");
  } finally {
    if (keep.sms === undefined) delete process.env.SMS_PROVIDER; else process.env.SMS_PROVIDER = keep.sms;
    if (keep.wa === undefined) delete process.env.WHATSAPP_PROVIDER; else process.env.WHATSAPP_PROVIDER = keep.wa;
  }
});
