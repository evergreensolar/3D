import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { allowIp, blockByHand, blockOf, cleanIpEntry, isPrivate, ready, resetShieldMemory, strike, unallowIp, unblock } from "@/lib/security/shield";

// TEST-NET-1 addresses: never real visitors.
const A = "192.0.2.11", B = "192.0.2.12", C = "192.0.2.13", RANGE = "192.0.2.64/26";
const ALL = [A, B, C, RANGE, "192.0.2.70"];
const clean = async () => {
  await db.ipBlock.deleteMany({ where: { ip: { in: ALL } } });
  await db.ipAllow.deleteMany({ where: { ip: { in: ALL } } });
  await db.securityEvent.deleteMany({ where: { ip: { in: ALL } } });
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
