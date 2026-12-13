import test from "node:test";
import assert from "node:assert/strict";
import { badIpEntries, callerIp, cleanDomain, inboundBlocked, ipInList, urlBlocked } from "@/lib/erp/guard";
import { bodyForLog, redactText } from "@/lib/erp/apilog";

const lock = (o: Partial<{ allowedDomain: string | null; fileHosts: string | null; allowedIps: string | null; ipLock: boolean }> = {}) =>
  ({ allowedDomain: "pverp.com", fileHosts: null, allowedIps: null, ipLock: false, webhookUrl: null, usersUrl: null, surveyUrl: null, ...o });

test("PVERP's domain is cleaned from what the admin types", () => {
  assert.equal(cleanDomain("https://www.PVERP.com/api/x"), "pverp.com");
  assert.equal(cleanDomain("pverp.com."), "pverp.com");
  assert.equal(cleanDomain("*.pverp.co.in"), "pverp.co.in");
  assert.equal(cleanDomain("not a domain"), null);
  assert.equal(cleanDomain("localhost"), null);
});

test("calls out go only to PVERP's domain (and listed file hosts for files)", () => {
  const c = lock({ fileHosts: "files.example-cdn.com" });
  assert.equal(urlBlocked(c, "https://pverp.com/hook"), null);
  assert.equal(urlBlocked(c, "https://api.pverp.com/hook"), null);
  assert.match(urlBlocked(c, "https://evilpverp.com/hook")!, /not on pverp\.com/);
  assert.match(urlBlocked(c, "https://pverp.com.evil.io/x")!, /only talks to PVERP/);
  assert.match(urlBlocked(c, "http://pverp.com/hook")!, /Only https/);
  assert.match(urlBlocked(c, "https://files.example-cdn.com/a.jpg")!, /not on/); // not for API calls
  assert.equal(urlBlocked(c, "https://files.example-cdn.com/a.jpg", true), null); // fine for a file
  assert.equal(urlBlocked(lock({ allowedDomain: null }), "https://anything.example/x"), null); // no domain set: not locked
});

test("caller address: the proxy's entry (rightmost), not what the caller wrote", () => {
  const h = (o: Record<string, string>) => ({ headers: new Headers(o) });
  assert.equal(callerIp(h({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" })).ip, "203.0.113.9");
  assert.equal(callerIp(h({ "x-real-ip": "203.0.113.7" })).ip, "203.0.113.7");
  assert.equal(callerIp(h({ "x-forwarded-for": "::ffff:203.0.113.5" })).ip, "203.0.113.5");
  assert.equal(callerIp(h({})).ip, null);
});

test("address list: single addresses and ranges, bad entries reported", () => {
  assert.ok(ipInList("203.0.113.10", ["203.0.113.10"]));
  assert.ok(ipInList("198.51.100.77", ["198.51.100.0/24"]));
  assert.ok(!ipInList("198.51.101.1", ["198.51.100.0/24"]));
  assert.ok(ipInList("2001:db8::5", ["2001:db8::/32"]));
  assert.deepEqual(badIpEntries("203.0.113.10\n10.0.0.0/4\nhello, 2001:db8::/32"), ["10.0.0.0/4", "hello"]);
});

test("calls in: with the address lock on, only PVERP's addresses get through", async () => {
  assert.equal(await inboundBlocked(lock(), "9.9.9.9"), null); // lock off
  const on = lock({ allowedDomain: null, allowedIps: "203.0.113.10\n198.51.100.0/24", ipLock: true });
  assert.equal(await inboundBlocked(on, "203.0.113.10"), null);
  assert.equal(await inboundBlocked(on, "198.51.100.3"), null);
  assert.match((await inboundBlocked(on, "9.9.9.9"))!, /9\.9\.9\.9 are not accepted/);
  assert.match((await inboundBlocked(on, null))!, /unknown/);
});

test("the log hides keys, tickets, link tokens and signed-link values", () => {
  const key = "evg_live_" + "A".repeat(32);
  assert.ok(!redactText(`Bearer ${key}`).includes("AAAA"));
  assert.equal(redactText("https://files.pverp.com/a.jpg?X-Amz-Signature=abc&exp=1"), "https://files.pverp.com/a.jpg?…");
  assert.equal(redactText("https://design.example.com/sso/abcdefghijklmnopqrstuvwxyz012345"), "https://design.example.com/sso/…");
  assert.equal(redactText("a".repeat(64)), "a".repeat(64)); // a file's sha256 stays readable
  const j = JSON.parse(bodyForLog(JSON.stringify({ customer: { name: "R. Das" }, otp: "123456", accessCode: "AB12CD34", url: "https://x.pverp.com/f?sig=1" }))!);
  assert.deepEqual(j, { customer: { name: "R. Das" }, otp: "…hidden…", accessCode: "…hidden…", url: "https://x.pverp.com/f?…" });
  assert.match(bodyForLog("word ".repeat(8_000), "text/plain")!, /cut: 40000 characters/);
});
