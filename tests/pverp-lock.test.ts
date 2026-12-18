import test from "node:test";
import assert from "node:assert/strict";
import { badIpEntries, blockedFileHosts, callerIp, cleanDomain, fileHostToAdd, inboundBlocked, ipInList, tooBroadFileHost, urlBlocked } from "@/lib/erp/guard";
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

test("PVERP's base URL: paths are read from it, the design-request path is the default", async () => {
  const { DEFAULT_SURVEY_PATH, fillIds, resolveUrl } = await import("@/lib/erp/pverp");
  const c = { baseUrl: "https://abc.ngrok-free.app/" };
  assert.equal(resolveUrl(c, "", DEFAULT_SURVEY_PATH), "https://abc.ngrok-free.app/api/external/evergreen-design/requests/{designId}");
  assert.equal(resolveUrl(c, "/hooks/evg"), "https://abc.ngrok-free.app/hooks/evg");
  assert.equal(resolveUrl(c, "https://other.example/x"), "https://other.example/x");
  assert.match(resolveUrl({ baseUrl: null }, "/hooks/evg")!, /^https:\/\/.+\/hooks\/evg$/); // the built-in address
  assert.equal(resolveUrl({ baseUrl: null }, "not a url"), null);
  assert.equal(fillIds("https://p.example/requests/{designId}", { designId: "DR-2026-000001", erpSurveyId: "81246CDC" }), "https://p.example/requests/DR-2026-000001");
  assert.equal(fillIds("https://p.example/s/", { designId: "DR-2026-000001", erpSurveyId: "81246CDC" }), "https://p.example/s/81246CDC");
});

test("calls to PVERP carry PVERP's token (kept encrypted) and the ngrok flag", async () => {
  process.env.SESSION_SECRET ??= "x".repeat(40);
  const { pverpHeaders, sealToken } = await import("@/lib/erp/pverp");
  const sealed = sealToken("pverp_evg_test_token_1234");
  assert.ok(!sealed.erpTokenEnc.includes("pverp_evg"));
  assert.equal(sealed.erpTokenLast4, "1234");
  const h = pverpHeaders({ signingSecret: "secret", erpTokenEnc: sealed.erpTokenEnc }, "https://abc.ngrok-free.app/x");
  assert.equal(h.Authorization, "Bearer pverp_evg_test_token_1234");
  assert.equal(h["ngrok-skip-browser-warning"], "1");
  // with the token, our signature is left out unless asked for (PVERP refuses a signature made with another secret)
  assert.equal(h["X-Signature"], undefined);
  assert.match(pverpHeaders({ signingSecret: "secret", erpTokenEnc: sealed.erpTokenEnc, signToPverp: true }, "https://p.example/x")["X-Signature"], /^sha256=/);
  const plain = pverpHeaders({ signingSecret: "secret", erpTokenEnc: null }, "https://pverp.com/x");
  assert.match(plain["X-Signature"], /^sha256=/);
  assert.equal(plain.Authorization, undefined);
  assert.equal(plain["ngrok-skip-browser-warning"], undefined);
  // a token pasted across a line break ("…54e6 7ec4…") is joined: PVERP refuses one with a space (HTTP 401)
  const spaced = sealToken(" pverp_evg_abc123 def456\n789 ");
  assert.equal(spaced.erpTokenLast4, "6789");
  assert.equal(pverpHeaders({ signingSecret: "secret", erpTokenEnc: spaced.erpTokenEnc }, "https://p.example/x").Authorization, "Bearer pverp_evg_abc123def456789");
  // and one saved with the space before this fix is sent without it
  const { encryptKey } = await import("@/lib/ai/settings");
  assert.equal(pverpHeaders({ signingSecret: "secret", erpTokenEnc: encryptKey("pverp_evg_old 1234") }, "https://p.example/x").Authorization, "Bearer pverp_evg_old1234");
});

test("test mode: any address may call, any host may be called, until it ends", async () => {
  const soon = new Date(Date.now() + 3600_000), past = new Date(Date.now() - 1000);
  const on = lock({ allowedIps: "203.0.113.10", ipLock: true, testOpenUntil: soon } as never);
  assert.equal(await inboundBlocked(on, "9.9.9.9"), null);
  assert.equal(urlBlocked({ allowedDomain: "pverp.com", fileHosts: null, testOpenUntil: soon }, "https://abc.ngrok-free.app/x"), null);
  assert.match(urlBlocked({ allowedDomain: "pverp.com", fileHosts: null, testOpenUntil: past }, "https://abc.ngrok-free.app/x")!, /not on pverp\.com/);
  assert.match((await inboundBlocked(lock({ allowedIps: "203.0.113.10", ipLock: true, testOpenUntil: past } as never), "9.9.9.9"))!, /not accepted/);
});

test("files are found anywhere in PVERP's answer, whatever its layout", async () => {
  const { filesAnywhere } = await import("@/lib/erp/live");
  const f = filesAnywhere({ data: { roofPhotos: ["https://f.pverp.com/a.jpg", "https://f.pverp.com/b.jpg"], video: { url: "https://f.pverp.com/w.mp4", label: "Walk around" }, bill: "https://f.pverp.com/bill.pdf", website: "https://pverp.com" } });
  assert.deepEqual(f.map((x) => [x.slot, x.type]), [["ROOF_PHOTOS_1", "PHOTO"], ["ROOF_PHOTOS_2", "PHOTO"], ["WALK_AROUND", "VIDEO"], ["BILL", "DOCUMENT"]]);
});

test("approved design goes to {base}/api/external/evergreen-design/requests/{designId}/design", async () => {
  const { designPushUrl } = await import("../lib/erp/service");
  assert.equal(designPushUrl({ baseUrl: "https://pverp.example.com/" }, "DR-2026-000002"), "https://pverp.example.com/api/external/evergreen-design/requests/DR-2026-000002/design");
});

test("each portal status maps to PVERP's progress event", async () => {
  const { progressEvent } = await import("../lib/erp/service");
  assert.equal(progressEvent("ROUTED_TO_HUMAN"), "design.received");
  assert.equal(progressEvent("AI_DRAFTING"), "design.in_progress");
  assert.equal(progressEvent("DESIGN_HEAD_REVIEW"), "design.in_progress");
  assert.equal(progressEvent("SENT_TO_CUSTOMER"), "design.sent_to_customer");
  assert.equal(progressEvent("REVISION"), "design.customer_rejected");
  assert.equal(progressEvent("APPROVED"), "design.customer_approved");
  assert.equal(progressEvent("CANCELLED"), "design.cancelled");
  assert.equal(progressEvent("FINAL_READY"), null);
});

test("sandbox keys start with evg_test_ and keep that on rotation", async () => {
  const { newApiKey, isTestKey } = await import("../lib/erp/sign");
  assert.match(newApiKey(), /^evg_live_/);
  assert.match(newApiKey(true), /^evg_test_/);
  assert.equal(isTestKey(newApiKey(true).slice(0, 13)), true);
  assert.equal(isTestKey(newApiKey().slice(0, 13)), false);
});

test("structure tables are described with their tiers", async () => {
  const { structureLinesOf } = await import("../lib/erp/final-package");
  const block = { id: "a", kind: "param", x: 0, z: 0, facing: 180, rows: 2, cols: 3, orientation: "portrait", tilt: 15, height: 2.1, wp: 550, panelL: 2.2, panelW: 1.1, rowGap: 0, colGap: 0, removed: [] };
  const lines = structureLinesOf({ blocks: [block, { ...block, id: "b" }] } as never, null);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^2 × 2-tier portrait table: 2 × 3 \(6 panels of 550 Wp\), 15° tilt facing S/);
});

test("electrical summary: P50 / P90 generation, losses from the loss chain, dust scenario and caveats", async () => {
  const { electricalOf } = await import("@/lib/erp/final-package");
  const { DEFAULT_ASSUMPTIONS } = await import("@/lib/energy/model");
  const { chainFromValues, p90Factor } = await import("@/lib/energy/losschain");
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, days: 30, clean: 100, dirty: 100 * (1 - DEFAULT_ASSUMPTIONS.soilingDirtyPct[i] / 100) / 0.97, noShade: 102, poa: 140 }));
  const sum = (k: "clean" | "dirty" | "noShade") => months.reduce((t, m) => t + m[k], 0);
  // a revision-4 chain (per kWp a year): 2 % shade, 3 % dust, … to E_Grid
  const v: Record<string, number> = { globHor: 1650, globInc: 1740 };
  const steps: [string, number][] = [["nearShade", 0.98], ["iam", 0.97], ["soiling", 0.97], ["globEff", 1], ["irrLevel", 0.987], ["temperature", 0.92], ["lid", 0.98], ["mismatch", 0.98], ["dcOhmic", 0.993], ["eArray", 1], ["invEff", 0.973], ["invClip", 1], ["acOhmic", 0.995], ["unavailability", 0.98], ["eGrid", 1]];
  let x = v.globInc;
  for (const [k, f] of steps) { x *= f; v[k] = x; }
  const lossChain = chainFromValues(v, { nearShade: { source: "ray-traced" }, soiling: { source: "pvsyst" } });
  const p50 = sum("clean");
  const e = {
    hours: [], months, profile: [], annual: { clean: p50, dirty: sum("dirty"), noShade: sum("noShade"), p90: p50 * p90Factor() },
    performanceRatio: 0.76, assumptions: DEFAULT_ASSUMPTIONS, method: "", rev: 4, lossChain,
  };
  const el = electricalOf({ eng: null, estimate: e as never, kwp: 3, adjusted: null })!;
  assert.equal(el.generation!.cleaned, 3600);
  assert.ok(el.generation!.notCleaned < el.generation!.cleaned);
  assert.ok(el.generation!.p90! < el.generation!.cleaned, "poor year (P90) below the expected year (P50)");
  assert.equal(el.generation!.p90, Math.round(3600 * p90Factor()));
  assert.equal(el.generation!.months[3].dustPct, 24, "April dust without cleaning");
  assert.ok(el.losses.some((l) => /Dust/.test(l.label) && l.pct === 3));
  assert.ok(!el.losses.some((l) => /margin/i.test(l.label)), "no hidden margin");
  assert.equal(el.losses.filter((l) => /shad/i.test(l.label) && !/string/i.test(l.label)).length, 1, "shade once");
  assert.ok(el.totalLossPct > 18 && el.totalLossPct < 26, `total ${el.totalLossPct}`);
  assert.ok(el.caveats.some((c) => /not final or guaranteed/.test(c)) && el.caveats.some((c) => /15–20 %/.test(c)));
  assert.ok(el.caveats.some((c) => /P50/.test(c) && /P90/.test(c)));
  assert.ok(!el.caveats.some((c) => /margin for a weaker/.test(c)));
  assert.ok(el.caveats.some((c) => /allow about 3 %/.test(c)), "dust allowance from the soiling setting");
  // an estimate converted from an older model carries the note
  const old = electricalOf({ eng: null, estimate: { ...e, migratedFrom: 3 } as never, kwp: 3, adjusted: null })!;
  assert.ok(old.caveats.some((c) => /re-process the design/.test(c)));
});

test("PVERP's file links on S3 / R2: blocked by default with the lock on, and the exact host to add is named", () => {
  const s3 = "https://pverp.s3.ap-south-1.amazonaws.com/pverp-prod/x/site-surveys/panel-1.jpg?X-Amz-Signature=redacted";
  const r2 = "https://evergreen.example-account.r2.cloudflarestorage.com/pverp-prod/x/video_1.mp4?X-Amz-Signature=redacted";
  const c = lock();
  assert.match(urlBlocked(c, s3, true)!, /pverp\.s3\.ap-south-1\.amazonaws\.com is not on pverp\.com/);
  assert.match(urlBlocked(c, r2, true)!, /not on pverp\.com/);
  assert.deepEqual(blockedFileHosts(c, [s3, s3, r2, "https://pverp.com/f/a.jpg", "http://other.example/x.jpg"]), [
    { host: "pverp.s3.ap-south-1.amazonaws.com", add: "pverp.s3.ap-south-1.amazonaws.com", count: 2 },
    { host: "evergreen.example-account.r2.cloudflarestorage.com", add: "example-account.r2.cloudflarestorage.com", count: 1 },
  ]);
  assert.equal(fileHostToAdd("bucket.acc123.r2.cloudflarestorage.com"), "acc123.r2.cloudflarestorage.com");
  // once the admin adds exactly those, they open; other buckets stay locked out
  const open = lock({ fileHosts: "pverp.s3.ap-south-1.amazonaws.com\nexample-account.r2.cloudflarestorage.com" });
  assert.equal(urlBlocked(open, s3, true), null);
  assert.equal(urlBlocked(open, r2, true), null);
  assert.deepEqual(blockedFileHosts(open, [s3, r2]), []);
  assert.match(urlBlocked(open, "https://someone-else.s3.ap-south-1.amazonaws.com/x.jpg", true)!, /not on/);
  assert.match(urlBlocked(open, "https://other.another-account.r2.cloudflarestorage.com/x.jpg", true)!, /not on/);
  // a path-style link on S3's shared host, or an address: no entry could let it in (the settings refuse it)
  assert.deepEqual(blockedFileHosts(c, ["https://s3.ap-south-1.amazonaws.com/pverp/x.jpg", "https://203.0.113.5/x.jpg"]), [
    { host: "s3.ap-south-1.amazonaws.com", add: null, count: 1 }, { host: "203.0.113.5", add: null, count: 1 },
  ]);
  // not locked (no domain): nothing is blocked
  assert.deepEqual(blockedFileHosts(lock({ allowedDomain: null }), [s3, r2]), []);
});

test("file hosts that would let in anyone's files are never allowed", () => {
  for (const h of ["amazonaws.com", "s3.amazonaws.com", "s3.ap-south-1.amazonaws.com", "s3-ap-south-1.amazonaws.com", "r2.cloudflarestorage.com", "cloudflarestorage.com", "r2.dev", "storage.googleapis.com", "blob.core.windows.net", "cloudfront.net"])
    assert.ok(tooBroadFileHost(h), h);
  for (const h of ["pverp.s3.ap-south-1.amazonaws.com", "example-account.r2.cloudflarestorage.com", "files.example-cdn.com", "d111111abcdef8.cloudfront.net"])
    assert.ok(!tooBroadFileHost(h), h);
  // stored before this check: ignored, the lock stays on
  assert.match(urlBlocked(lock({ fileHosts: "amazonaws.com" }), "https://anyone.s3.amazonaws.com/x.jpg", true)!, /not on pverp\.com/);
});
