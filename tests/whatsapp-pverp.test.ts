// WhatsApp through PVERP (WHATSAPP_PROVIDER=pverp, lib/notify/pverp-whatsapp.ts) against a local fake PVERP, the admin
// switch (saveConfig into a temporary data folder), the code hidden in the API log, and what it means for sign-in
// codes: with WhatsApp on, a site engineer's code is random and the shared code is refused; the master code never signs in.
// All numbers, names and tokens here are invented.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { stubNextServer } from "./helpers/next-stubs";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "evg-wa-test-"));
const keepEnv = Object.fromEntries(["EVG_DATA_DIR", "WHATSAPP_PROVIDER", "EMAIL_PROVIDER", "OTP_FIXED_CODE", "OTP_MASTER_CODE", "DEV_SHOW_OTP", "PVERP_BASE_URL"].map((k) => [k, process.env[k]]));
process.env.EVG_DATA_DIR = dataDir;
for (const k of ["WHATSAPP_PROVIDER", "EMAIL_PROVIDER", "OTP_FIXED_CODE", "OTP_MASTER_CODE", "DEV_SHOW_OTP", "PVERP_BASE_URL"]) delete process.env[k];
stubNextServer();

const TAG = `wa${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const FAKE_TOKEN = `pverp_evg_fake_${randomBytes(12).toString("hex")}`;
const digits = String(Date.now()).slice(-3);
const num = (i: number) => `+91980000${i}${digits}`; // the invented +91 98000 0xxxx range

// ---------------------------------------------------------------- a fake PVERP
type Seen = { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string };
const seen: Seen[] = [];
let answer: { status: number; body: string } = { status: 200, body: JSON.stringify({ ok: true, messageId: "fake-msg-1" }) };
let server: Server;
let base = "";

// ---------------------------------------------------------------- modules (imported after the env is set)
let M: typeof import("@/lib/notify/pverp-whatsapp");
let O: typeof import("@/lib/notify/otp");
let P: typeof import("@/lib/notify/providers");
let S: typeof import("@/lib/notify/whatsapp-switch");
let C: typeof import("@/lib/config");
let F: typeof import("@/lib/auth/field");
let R: typeof import("@/lib/auth/reset");
let MO: typeof import("@/lib/auth/master-otp");
let TC: typeof import("@/lib/auth/test-code");
let db: typeof import("@/lib/db").db;
let clientId = "", sandboxId = "";
const users: string[] = [];
let prevMaster: { value: unknown } | null = null;

const lastCode = () => {
  const b = JSON.parse(seen.at(-1)!.body) as { template: string; params: string[] };
  assert.equal(b.template, "otp");
  return b.params[1];
};

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(answer.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  ({ db } = await import("@/lib/db"));
  M = await import("@/lib/notify/pverp-whatsapp");
  O = await import("@/lib/notify/otp");
  P = await import("@/lib/notify/providers");
  S = await import("@/lib/notify/whatsapp-switch");
  C = await import("@/lib/config");
  F = await import("@/lib/auth/field");
  R = await import("@/lib/auth/reset");
  MO = await import("@/lib/auth/master-otp");
  TC = await import("@/lib/auth/test-code");
  const { sealToken } = await import("@/lib/erp/pverp");
  assert.equal(C.dataDir(), dataDir, "the config file goes to the temporary folder, never the real one");

  // the oldest connections in the database, so they are the ones picked: a sandbox one (skipped) and the real one
  sandboxId = (await db.erpClient.create({ data: { name: `WA sandbox ${TAG}`, apiKeyHash: `h-sbx-${TAG}`, apiKeyPrefix: "evg_test_wa", signingSecret: "s".repeat(64), baseUrl: base, ...sealToken("pverp_evg_sandbox_fake"), createdAt: new Date("2000-01-01T00:00:00Z") } })).id;
  clientId = (await db.erpClient.create({ data: { name: `WA PVERP ${TAG}`, apiKeyHash: `h-live-${TAG}`, apiKeyPrefix: "evg_live_wa", signingSecret: "s".repeat(64), baseUrl: base, ...sealToken(FAKE_TOKEN), createdAt: new Date("2000-01-02T00:00:00Z") } })).id;
  prevMaster = await db.appSetting.findUnique({ where: { key: MO.MASTER_KEY } });
  // the database may hold other connections (other tests): messages go through the one the switch was turned on for
  process.env[M.PIN_KEY] = clientId;
});

after(async () => {
  server?.close();
  await db.staffOtp.deleteMany({ where: { userId: { in: users } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.apiLog.deleteMany({ where: { erpClientId: { in: [clientId, sandboxId] } } });
  await db.erpClient.deleteMany({ where: { id: { in: [clientId, sandboxId] } } });
  await db.appSetting.deleteMany({ where: { key: MO.MASTER_KEY } });
  if (prevMaster) await db.appSetting.create({ data: { key: MO.MASTER_KEY, value: prevMaster.value as never } });
  await db.notification.deleteMany({ where: { to: { in: [1, 2, 3, 4, 5, 6].map(num) } } });
  rmSync(dataDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(keepEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

test("message body: E.164 'to', template otp with [name, code, minutes]; other messages keep their key, text and params", () => {
  const otp = M.pverpWhatsAppBody({ to: "98000 00001", template: "engineer_otp", text: "Dear Test, 482913 is your code", params: ["Test", "482913", "10"], otp: { name: "Mr. Test Person", code: "482913", minutes: 10 } });
  assert.deepEqual(otp, { to: "+919800000001", template: "otp", text: "Dear Test, 482913 is your code", params: ["Mr. Test Person", "482913", "10"] });
  assert.equal(M.pverpWhatsAppBody({ to: "+919800000001", template: "x", text: "t", params: [], otp: { name: " ", code: "123456", minutes: 5 } }).params[0], "Customer");
  const other = M.pverpWhatsAppBody({ to: "919800000001", template: "report_ready", text: "Your design is ready", params: ["Mrs. Test", "P-1"] });
  assert.deepEqual(other, { to: "+919800000001", template: "report_ready", text: "Your design is ready", params: ["Mrs. Test", "P-1"] });
  assert.throws(() => M.pverpWhatsAppBody({ to: "12345", template: "x", text: "t", params: [] }), /Not a mobile number/);
  assert.equal(O.otpName("Sir/Ma'am"), "Customer");
  assert.equal(O.otpName("Dr. Test"), "Dr. Test");
});

test("only an active, non-sandbox connection with a base URL and a token qualifies", async () => {
  const c = await M.pverpWhatsAppClient({ anyEligible: true });
  assert.equal(c?.id, clientId, "the oldest that qualifies: the older sandbox connection (evg_test_…) is skipped");
  const sbx = await db.erpClient.findUniqueOrThrow({ where: { id: sandboxId } });
  assert.equal(M.canSendThrough(sbx), false, "a sandbox key never sends");
  process.env[M.PIN_KEY] = sandboxId;
  assert.equal(await M.pverpWhatsAppClient(), null, "the chosen connection no longer qualifies: none (never another one)");
  process.env[M.PIN_KEY] = clientId;
  assert.equal((await M.pverpWhatsAppClient())?.id, clientId);
  assert.equal(M.canSendThrough({ active: true, apiKeyPrefix: "evg_live_x", baseUrl: null, erpTokenEnc: c!.erpTokenEnc }), false, "no base URL");
  assert.equal(M.canSendThrough({ active: false, apiKeyPrefix: "evg_live_x", baseUrl: base, erpTokenEnc: c!.erpTokenEnc }), false, "switched off");
  assert.equal(M.canSendThrough({ active: true, apiKeyPrefix: "evg_live_x", baseUrl: base, erpTokenEnc: null }), false, "no token");
  assert.equal(M.canSendThrough({ active: true, apiKeyPrefix: "evg_live_x", baseUrl: base, erpTokenEnc: "not.a.token" }), false, "unreadable token");
});

test("provider pverp posts the right URL, headers and body to PVERP; 2xx is sent", async () => {
  process.env.WHATSAPP_PROVIDER = "pverp";
  const p = P.whatsappProvider();
  assert.equal(p.name, "pverp");
  seen.length = 0;
  answer = { status: 200, body: JSON.stringify({ ok: true, messageId: "fake-msg-1" }) };
  const r = await p.send({ to: num(1), template: "otp", text: "482913 is your verification code", params: ["Mr. Test", "482913", "10"], otp: { name: "Mr. Test", code: "482913", minutes: 10 } });
  assert.equal(r.providerMessageId, "fake-msg-1");
  assert.equal(seen.length, 1);
  const s = seen[0];
  assert.equal(s.method, "POST");
  assert.equal(s.url, "/api/external/evergreen-design/messages/whatsapp");
  assert.equal(s.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.match(String(s.headers["content-type"]), /^application\/json/);
  assert.deepEqual(JSON.parse(s.body), { to: num(1), template: "otp", text: "482913 is your verification code", params: ["Mr. Test", "482913", "10"] });
  answer = { status: 202, body: "" };
  assert.ok((await p.send({ to: num(1), template: "report_ready", text: "Hello", params: [] })).providerMessageId, "202 with no body is sent too");
});

test("a non-2xx answer is a failed message with PVERP's answer; the code is hidden in the API log", async () => {
  process.env.WHATSAPP_PROVIDER = "pverp";
  answer = { status: 422, body: JSON.stringify({ error: "template not approved", echo: "Dear Test, 735190 is your code" }) };
  const since = new Date(Date.now() - 1000);
  await assert.rejects(
    P.whatsappProvider().send({ to: num(2), template: "otp", text: "Dear Test, 735190 is your code", params: ["Test", "735190", "10"], otp: { name: "Test", code: "735190", minutes: 10 } }),
    (e: Error) => /HTTP 422/.test(e.message) && /template not approved/.test(e.message) && !e.message.includes("735190"),
  );
  const logs = await db.apiLog.findMany({ where: { erpClientId: clientId, at: { gte: since } }, orderBy: { at: "desc" } });
  assert.ok(logs.length >= 1);
  const l = logs[0];
  assert.equal(l.status, 422);
  assert.equal(l.ok, false);
  assert.ok(l.reqBody && !l.reqBody.includes("735190") && l.reqBody.includes("••••••"), l.reqBody ?? "");
  assert.ok(!l.resBody?.includes("735190"), "PVERP's echo of the code is hidden too");
  assert.ok(!JSON.stringify(logs).includes(FAKE_TOKEN), "the token is never logged");

  // through the notify layer: the Notification is FAILED with PVERP's answer, without the code
  const { dispatch } = await import("@/lib/notify");
  const [d] = await dispatch({ template: "otp", rendered: { subject: "s", text: "Dear Test, 735190 is your code", params: ["Test", "735190", "10"] }, channels: ["WHATSAPP"], to: { mobile: num(2) }, otp: { name: "Test", code: "735190", minutes: 10 } });
  assert.equal(d.ok, false);
  assert.match(d.error ?? "", /HTTP 422/);
  assert.ok(!(d.error ?? "").includes("735190"));
  answer = { status: 200, body: "{}" };
});

test("PVERP gets at most 15 seconds to answer", () => {
  assert.equal(M.PVERP_WA_TIMEOUT_MS, 15_000);
});

test("whatsappConnected() for pverp stays true when the connection stops qualifying: no fallback to the shared code", async () => {
  process.env.WHATSAPP_PROVIDER = "pverp";
  assert.equal(O.whatsappConnected(), true);
  await db.erpClient.update({ where: { id: clientId }, data: { active: false } });
  try {
    assert.equal(await M.pverpWhatsAppClient(), null, "nothing to send through");
    assert.equal(O.whatsappConnected(), true, "still chosen: codes stay random (fail closed)");
    assert.equal(await O.fixedOtpCode({ mobile: num(3) }), null, "no fixed code comes back for customers");
    assert.equal(await O.fixedLoginCode({ mobile: num(3) }), null, "nor for site engineers");
    await assert.rejects(P.whatsappProvider().send({ to: num(3), template: "otp", text: "x 123456", params: [], otp: { name: "T", code: "123456", minutes: 10 } }), /no active PVERP connection/);
  } finally {
    await db.erpClient.update({ where: { id: clientId }, data: { active: true } });
  }
});

test("the switch: a WHATSAPP_PROVIDER set on the host wins and is shown", async () => {
  (globalThis as unknown as { __evgFromFile?: Set<string> }).__evgFromFile?.delete("WHATSAPP_PROVIDER");
  process.env.WHATSAPP_PROVIDER = "meta"; // as if the host set it
  const st = await S.whatsappSwitchState();
  assert.equal(st.hostForced, "meta");
  assert.equal(st.on, false);
  const r = await S.setWhatsAppViaPverp(true, clientId);
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /WHATSAPP_PROVIDER=meta is set on the server/);
  assert.equal(process.env.WHATSAPP_PROVIDER, "meta", "unchanged");
  delete process.env.WHATSAPP_PROVIDER;
});

test("the switch: on writes WHATSAPP_PROVIDER=pverp with saveConfig (process.env at once); off goes back", async () => {
  delete process.env.WHATSAPP_PROVIDER;
  C.saveConfig({ WHATSAPP_PROVIDER: "console" });
  assert.equal(C.hostEnvValue("WHATSAPP_PROVIDER"), null, "from the file, not the host");
  const on = await S.setWhatsAppViaPverp(true, clientId);
  assert.ok(on.ok, JSON.stringify(on));
  assert.equal(process.env.WHATSAPP_PROVIDER, "pverp");
  assert.equal(JSON.parse(readFileSync(path.join(dataDir, "config.json"), "utf8")).WHATSAPP_PROVIDER, "pverp", "kept in the config file (survives redeploys)");
  assert.equal(O.whatsappConnected(), true);
  assert.equal((on as { state: { client: { id: string } | null } }).state.client?.id, clientId);
  const off = await S.setWhatsAppViaPverp(false);
  assert.ok(off.ok);
  assert.equal(process.env.WHATSAPP_PROVIDER, "console");
  assert.equal(O.whatsappConnected(), false);
  // a provider set before (in the file) comes back
  C.saveConfig({ WHATSAPP_PROVIDER: "webhook" });
  await S.setWhatsAppViaPverp(true, clientId);
  assert.equal(process.env.WHATSAPP_PROVIDER, "pverp");
  await S.setWhatsAppViaPverp(false);
  assert.equal(process.env.WHATSAPP_PROVIDER, "webhook");
  // no qualifying connection: refused
  await db.erpClient.update({ where: { id: clientId }, data: { active: false } });
  const no = await S.setWhatsAppViaPverp(true, clientId);
  assert.equal(no.ok, false);
  await db.erpClient.update({ where: { id: clientId }, data: { active: true } });
  C.saveConfig({ WHATSAPP_PROVIDER: "console" });
});

async function engineer(i: number) {
  const u = await db.user.create({ data: { name: `WA Engineer ${i}`, email: `wa.eng${i}.${TAG}@field.invalid`, phone: num(i), role: "SITE_ENGINEER", passwordHash: "!otp-only", inRotation: false } });
  users.push(u.id);
  return u;
}

test("site engineer sign-in: the master code never signs in; the fixed code only while nothing can reach the engineer", async () => {
  C.saveConfig({ WHATSAPP_PROVIDER: "console" });
  await MO.setMasterSwitch(true, "test");
  process.env.OTP_MASTER_CODE = "424242";
  const u = await engineer(4);
  assert.equal((await F.verifyFieldOtp(u.phone!, "424242")).ok, false, "master code with no code sent: refused");
  assert.ok((await F.sendFieldOtp(u.phone!)).ok);
  assert.equal((await F.verifyFieldOtp(u.phone!, "424242")).ok, false, "master code after a code was sent: refused");
  // nothing connected: the fixed code is how an engineer gets in
  assert.ok((await F.verifyFieldOtp(u.phone!, await TC.testCode())).ok, "nothing can reach the engineer: fixed the shared code works");
  delete process.env.OTP_MASTER_CODE;
});

test("site engineer sign-in with WhatsApp through PVERP: random code by PVERP, the shared code refused (also a fixed code made before)", async () => {
  C.saveConfig({ WHATSAPP_PROVIDER: "console" });
  await MO.setMasterSwitch(true, "test"); // the master code the shared code is on, and still refused
  const u = await engineer(5);
  // a fixed code made while nothing was connected …
  assert.ok((await F.sendFieldOtp(u.phone!)).ok);
  // … then WhatsApp through PVERP is switched on: the shared code no longer works
  assert.ok((await S.setWhatsAppViaPverp(true, clientId)).ok);
  const stale = await F.verifyFieldOtp(u.phone!, await TC.testCode());
  assert.equal(stale.ok, false, "the shared code refused once WhatsApp can reach the engineer");
  assert.equal((await F.verifyFieldOtp(u.phone!, "111222")).ok, false, "an old code too");
  await db.staffOtp.deleteMany({ where: { userId: u.id } }); // past the 45-second wait
  seen.length = 0;
  answer = { status: 200, body: JSON.stringify({ id: "fake-2" }) };
  assert.ok((await F.sendFieldOtp(u.phone!)).ok);
  assert.equal(seen.length, 1, "the code went to PVERP");
  const body = JSON.parse(seen[0].body) as { to: string; template: string; params: string[]; text: string };
  assert.equal(body.to, u.phone);
  assert.equal(body.template, "otp");
  assert.equal(body.params[0], "WA Engineer 5");
  assert.equal(body.params[2], "10", "minutes valid in this flow");
  const code = lastCode();
  assert.match(code, /^\d{6}$/);
  assert.notEqual(code, await TC.testCode());
  assert.ok(body.text.includes(code));
  assert.equal((await F.verifyFieldOtp(u.phone!, await TC.testCode())).ok, false, "master/fixed the shared code refused");
  assert.ok((await F.verifyFieldOtp(u.phone!, code)).ok, "the code PVERP sent signs in");
  const log = await db.apiLog.findFirst({ where: { erpClientId: clientId, what: { contains: "engineer_otp" } }, orderBy: { at: "desc" } });
  assert.ok(log?.reqBody && !log.reqBody.includes(code) && log.reqBody.includes("••••••"), "the code is hidden in the API log");
  await S.setWhatsAppViaPverp(false);
});

test("forgot password never accepts the master code (only the code sent, here through PVERP)", async () => {
  C.saveConfig({ WHATSAPP_PROVIDER: "console" });
  await MO.setMasterSwitch(true, "test");
  const email = `wa.admin.${TAG}@example.invalid`;
  const u = await db.user.create({ data: { name: "WA Reset Tester", email, phone: num(6), role: "ADMIN", passwordHash: await (await import("@/lib/auth/password")).hashPassword("Old-Password-2026"), inRotation: false } });
  users.push(u.id);
  const none = await R.requestPasswordReset(email);
  assert.equal(none.ok, false, "nothing connected: no code at all (never a fixed one)");
  assert.ok((await S.setWhatsAppViaPverp(true, clientId)).ok);
  seen.length = 0;
  const r = await R.requestPasswordReset(email);
  assert.ok(r.ok, JSON.stringify(r));
  const code = lastCode();
  assert.notEqual(code, await TC.testCode());
  const master = await R.resetPassword(email, await TC.testCode(), "Sunroof-2026x");
  assert.equal(master.ok, false, "the master code is refused");
  assert.ok((await R.resetPassword(email, code, "Sunroof-2026x")).ok, "the code sent works");
  await S.setWhatsAppViaPverp(false);
});
