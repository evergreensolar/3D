import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { callerIp, isCloudflare, netOf, visitorIp } from "@/lib/erp/guard";
import { logLogin } from "@/lib/loginlog";
import { allowIp, blockByHand, blockOf, cleanIpEntry, isPrivate, ready, resetShieldMemory, isOffice, noteTeam, offices, strike, unallowIp, unblock } from "@/lib/security/shield";

// TEST-NET-1 addresses: never real visitors.
const A = "192.0.2.11", B = "192.0.2.12", C = "192.0.2.13", RANGE = "192.0.2.64/26";
const ALL = [A, B, C, RANGE, "192.0.2.70", "192.0.2.21", "192.0.2.22", "2001:db8:5:6::/64"];
const clean = async () => {
  await db.ipBlock.deleteMany({ where: { ip: { in: ALL } } });
  await db.ipAllow.deleteMany({ where: { ip: { in: ALL } } });
  await db.securityEvent.deleteMany({ where: { ip: { in: ALL } } });
  await db.loginLog.deleteMany({ where: { ip: { in: ALL } } });
  resetShieldMemory();
};
const settle = () => new Promise((r) => setTimeout(r, 150)); // the log is written in the background

after(async () => { await clean(); await db.$disconnect(); });

test("address entries: one address or a sensible range, nothing else", () => {
  assert.equal(cleanIpEntry(" 203.0.113.7 "), "203.0.113.7");
  assert.equal(cleanIpEntry("203.0.113.0/24"), "203.0.113.0/24");
  assert.equal(cleanIpEntry("[2001:DB8::1]"), "2001:db8::1");
  assert.equal(cleanIpEntry("2001:db8::/48"), "2001:db8::/48");
  for (const bad of ["", "evergreensolar.co.in", "203.0.113.7/4", "0.0.0.0/0", "::/0", "203.0.113.7/24/1", "203.0.113.7/x", "1.2.3", "203.0.113.7; DROP TABLE"]) assert.equal(cleanIpEntry(bad), null, bad);
});

test("private addresses (the server, the hosting's network) are never blocked", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.9", "::1", "100.64.3.4"]) assert.equal(isPrivate(ip), true, ip);
  for (const ip of ["203.0.113.7", "8.8.8.8", "2001:db8::1", "172.32.0.1"]) assert.equal(isPrivate(ip), false, ip);
  assert.equal(blockOf("127.0.0.1"), null);
});

test("suspicious requests add up; at the limit the address is blocked for an hour and logged", async () => {
  await clean();
  assert.equal(await strike(A, "LOGIN_FAIL"), false);
  assert.equal(await strike(A, "SCRIPT"), false);
  assert.equal(await strike(A, "RATE_LIMIT"), false); // 1 + 2 + 3 = 6
  assert.equal(blockOf(A), null);
  assert.equal(await strike(A, "AI_BOT"), true); // 10
  const b = blockOf(A)!;
  assert.equal(b.source, "AUTO");
  assert.ok(b.until! - Date.now() > 59 * 60_000 && b.until! - Date.now() <= 3600_000);
  const row = await db.ipBlock.findUnique({ where: { ip: A } });
  assert.equal(row?.source, "AUTO");
  await settle();
  const kinds = (await db.securityEvent.findMany({ where: { ip: A } })).map((e) => e.kind).sort();
  assert.deepEqual(kinds, ["AI_BOT", "AUTO_BLOCK", "LOGIN_FAIL", "RATE_LIMIT", "SCRIPT"]);
  assert.equal(blockOf(B), null); // only that address
});

test("one probe for wp-admin / .env is enough; a second automatic block lasts 24 hours", async () => {
  await clean();
  assert.equal(await strike(B, "PROBE", { path: "/wp-login.php" }), true);
  await settle();
  await unblock(B, "test");
  assert.equal(blockOf(B), null);
  assert.equal(await strike(B, "PROBE", { path: "/.env" }), true);
  const h = (blockOf(B)!.until! - Date.now()) / 3600_000;
  assert.ok(h > 23.9 && h <= 24, String(h));
});

test("blocks by hand: an address or a range, until unblocked; the never-block list wins", async () => {
  await clean();
  await blockByHand(RANGE, "copying the site", null, "test");
  const b = blockOf("192.0.2.70");
  assert.equal(b?.source, "MANUAL");
  assert.equal(b?.until, null);
  assert.equal(blockOf(A), null); // .11 is outside .64/26
  await allowIp("192.0.2.70", "office", "test");
  assert.equal(blockOf("192.0.2.70"), null);
  assert.equal(await strike("192.0.2.70", "PROBE"), false); // never counted either
  await unallowIp("192.0.2.70", "test");
  assert.equal(blockOf("192.0.2.70")?.source, "MANUAL");
  await unblock(RANGE, "test");
  assert.equal(blockOf("192.0.2.70"), null);
});

test("the lists survive a restart (read back from the database)", async () => {
  await clean();
  await blockByHand(C, "test", 24, "test");
  resetShieldMemory();
  await ready();
  assert.equal(blockOf(C)?.reason, "test");
});

const OFFICE = "192.0.2.21", HOME = "192.0.2.22";
const signIn = (ip: string, userId: string, ok = true) => db.loginLog.create({ data: { kind: "STAFF_PASSWORD", ok, userId, ip } });

test("an office (two of the team signed in there): ordinary use does not lock everybody out, a probe still does", async () => {
  await clean();
  await signIn(OFFICE, "shield-u1"); await signIn(OFFICE, "shield-u1");
  await signIn(HOME, "shield-u1"); await signIn(HOME, "shield-u2", false); // one person, and a failed sign-in: not an office
  resetShieldMemory(); await ready();
  assert.ok(!isOffice(OFFICE) && !isOffice(HOME));
  await signIn(OFFICE, "shield-u2");
  // blocked from before, for wrong codes: lifted once the address is known as an office
  await db.ipBlock.create({ data: { ip: OFFICE, reason: "login fail · CUSTOMER_OTP", source: "AUTO", until: new Date(Date.now() + 86400_000) } });
  resetShieldMemory(); await ready();
  assert.ok(isOffice(OFFICE) && !isOffice(HOME));
  assert.equal(blockOf(OFFICE), null);
  for (let i = 0; i < 99; i++) assert.equal(await strike(OFFICE, "LOGIN_FAIL"), false, String(i));
  assert.equal(await strike(OFFICE, "LOGIN_FAIL"), true, "a hundred within ten minutes is somebody guessing");
  assert.match(blockOf(OFFICE)!.reason, /^office line · login fail/);
  resetShieldMemory(); await ready();
  assert.ok(blockOf(OFFICE), "and that block is kept after a restart");
  await unblock(OFFICE, "test");
  assert.equal(await strike(OFFICE, "PROBE", { path: "/.env" }), true);
  assert.ok(blockOf(OFFICE));
  await unblock(OFFICE, "test");
  await blockByHand(OFFICE, "rate limit test by hand", 1, "test");
  assert.ok(blockOf(OFFICE), "a block by hand always holds");
  for (let i = 0; i < 9; i++) assert.equal(await strike(HOME, "LOGIN_FAIL"), false);
  assert.equal(await strike(HOME, "LOGIN_FAIL"), true, "everywhere else as before");
});

test("an old shared code is refused but not counted as guessing", async () => {
  await clean(); await ready();
  for (let i = 0; i < 15; i++) await logLogin({ kind: "CUSTOMER_OTP", ok: false, ip: A, guess: false });
  assert.equal(blockOf(A), null);
  for (let i = 0; i < 10; i++) await logLogin({ kind: "CUSTOMER_OTP", ok: false, ip: A });
  assert.ok(blockOf(A));
});

test("behind Cloudflare the visitor's own address is used, and only then", () => {
  const of = (h: Record<string, string>) => callerIp({ headers: new Headers(h) });
  assert.ok(isCloudflare("172.68.10.4") && isCloudflare("2400:cb00:12::1") && !isCloudflare("203.0.113.9") && !isCloudflare("104.28.5.5"));
  assert.deepEqual([of({ "x-forwarded-for": "203.0.113.9, 172.68.10.4", "cf-connecting-ip": "203.0.113.9" })].map((x) => [x.ip, x.edge]), [["203.0.113.9", "172.68.10.4"]]);
  // a caller that did not come through Cloudflare cannot name another address
  assert.equal(of({ "x-forwarded-for": "198.51.100.7", "cf-connecting-ip": "203.0.113.9" }).ip, "198.51.100.7");
  assert.equal(of({ "x-forwarded-for": "104.28.5.5", "cf-connecting-ip": "203.0.113.9" }).ip, "104.28.5.5");
  assert.equal(of({ "x-forwarded-for": "172.68.10.4", "cf-connecting-ip": "not an address" }).ip, "172.68.10.4");
  assert.equal(of({ "x-forwarded-for": "172.68.10.4" }).ip, "172.68.10.4");
});

test("people already signed in also show where the office is; a Cloudflare server never is one", async () => {
  await clean(); await ready();
  noteTeam(OFFICE, "shield-u1"); noteTeam(OFFICE, "shield-u1");
  assert.ok(!isOffice(OFFICE));
  noteTeam(OFFICE, "shield-u2");
  assert.ok(isOffice(OFFICE) && offices().some((o) => o.ip === OFFICE && o.people === 2));
  noteTeam("172.68.10.4", "shield-u1"); noteTeam("172.68.10.4", "shield-u2");
  assert.ok(!isOffice("172.68.10.4"));
});

test("IPv6: a new address for every try from one line still adds up, and the line is blocked", async () => {
  await clean(); await ready();
  assert.equal(netOf("2001:DB8:5:6:1:2:3:4"), "2001:db8:5:6::/64");
  assert.equal(netOf("2001:db8:5:6::9"), "2001:db8:5:6::/64");
  assert.equal(netOf("2001:db8::9"), "2001:db8:0:0::/64");
  assert.equal(netOf("::1"), "0:0:0:0::/64");
  assert.equal(netOf("203.0.113.7"), "203.0.113.7");
  assert.equal(netOf("2001:db8:5:6::/64"), "2001:db8:5:6::/64");
  let blocked = false;
  for (let i = 1; i <= 10; i++) blocked = await strike(`2001:db8:5:6::${i}`, "LOGIN_FAIL");
  assert.ok(blocked && blockOf("2001:db8:5:6:aaaa::1") && !blockOf("2001:db8:5:7::1"));
  resetShieldMemory(); await ready();
  assert.equal(blockOf("2001:db8:5:6::77")?.ip, "2001:db8:5:6::/64");
  await unblock("2001:db8:5:6::/64", "test");
  assert.equal(blockOf("2001:db8:5:6::77"), null);
});

test("request limits count the real visitor, not an address the caller writes", () => {
  const of = (h: Record<string, string>) => visitorIp({ headers: new Headers(h) });
  assert.equal(of({ "x-forwarded-for": "203.0.113.200, 198.51.100.7" }), "198.51.100.7");
  assert.equal(of({ "x-forwarded-for": "203.0.113.200, 172.68.10.4", "cf-connecting-ip": "198.51.100.7" }), "198.51.100.7");
  assert.equal(of({ "x-forwarded-for": "198.51.100.7, 10.0.0.2" }), "198.51.100.7"); // the hosting's own proxy last
  assert.equal(of({}), null);
});
