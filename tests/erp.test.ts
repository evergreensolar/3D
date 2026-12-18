import test from "node:test";
import assert from "node:assert/strict";
import { crossCheck, expectedSlots, surveyHash, surveySchema, zodErrors } from "@/lib/erp/schema";
import { routeSurvey } from "@/lib/erp/routing";
import { checkSignature, signBody, signatureHeaders } from "@/lib/erp/sign";
import { currentOwner, customerStatus, nextRetry, statusFromProject } from "@/lib/erp/status";
import { isPrivateIp } from "@/lib/erp/fetch";

const SLOTS = ["ROOF_CORNER_1", "ROOF_CORNER_2", "ROOF_CORNER_3", "ROOF_CORNER_4", "HORIZON_NORTH", "HORIZON_EAST", "HORIZON_SOUTH", "HORIZON_WEST", "COMPASS", "DB_METER", "OBSTACLE_1"];
const file = (slot: string, type = "PHOTO", url = `https://erp.example/f/${slot}?sig=1`) => ({ slot, type, url, mimeType: "image/jpeg", sizeBytes: 1000, sha256: "a".repeat(64) });

export function sample(): Record<string, unknown> {
  return {
    erpSurveyId: "81246CDC", erpProjectId: "PRJ-2026-0412",
    customer: { name: "Customer Name", mobile: "9830012345", email: null, address: "Full site address, 700001", lat: 22.5958, lng: 88.2636 },
    system: { type: "ON_GRID", capacityKw: 3.1, structureRequired: "STANDARD" },
    roof: { type: "RCC", floors: 2, floorHeightM: 2.44, parapetHeightM: 0.9, slopeDeg: 0, northBearingDeg: 12, edges: [{ label: "A", lengthM: 10.2 }, { label: "B", lengthM: 4.7 }], diagonals: [] },
    obstacles: [{ kind: "STAIR", name: "Staircase room", widthM: 3.7, depthM: 2.6, heightM: 2.4, heightSource: "MEASURED", distanceFromCornerM: { corner: "A", alongEdgeM: 0, inwardM: 0 } }],
    survey: { scheduledAt: "2026-09-12T05:30:00+05:30", completedAt: "2026-09-15T22:12:00+05:30", engineer: { erpUserId: "E-117", name: "Engineer Name", mobile: "9700012345" } },
    electrical: { earthingSurface: "SOIL", lightningArrester: "STANDARD", dbToRoofDistanceM: 14 },
    files: [...SLOTS.map((s) => file(s)), file("SKETCH", "SKETCH"), { ...file("ELECTRICITY_BILL", "DOCUMENT") }, { ...file("WALKAROUND", "VIDEO"), mimeType: "video/mp4" }],
  };
}

test("a complete survey passes; zeros and missing values are rejected with field paths", () => {
  const ok = surveySchema.safeParse(sample());
  assert.ok(ok.success, JSON.stringify(ok.error?.issues));
  assert.equal(ok.data!.customer.mobile, "+919830012345");
  assert.deepEqual(crossCheck(ok.data!).errors, []);

  const bad = sample() as { roof: Record<string, unknown>; system: Record<string, unknown>; customer: Record<string, unknown> };
  bad.roof.parapetHeightM = 0; // "0 ft" defaults are what the old report sends
  bad.system.capacityKw = 0;
  bad.customer.lat = 0;
  const r = surveySchema.safeParse(bad);
  assert.ok(!r.success);
  const fields = zodErrors(r.error!).map((e) => e.field);
  for (const f of ["roof.parapetHeightM", "system.capacityKw", "customer.lat"]) assert.ok(fields.includes(f), `${f} in ${fields}`);

  const noPar = sample() as { roof: Record<string, unknown> };
  noPar.roof.parapetHeightM = null; // not applicable is allowed
  assert.ok(surveySchema.safeParse(noPar).success);
});

test("required photo slots: corners, horizons, one per obstacle; sketch unless 3+ edges", () => {
  const p = surveySchema.parse(sample());
  const missing = { ...p, files: p.files.filter((f) => f.slot !== "HORIZON_SOUTH" && f.slot !== "OBSTACLE_1" && f.slot !== "SKETCH") };
  const msgs = crossCheck(missing).errors.map((e) => e.message).join(" | ");
  assert.match(msgs, /HORIZON_SOUTH/);
  assert.match(msgs, /OBSTACLE_1/);
  assert.match(msgs, /SKETCH/); // only 2 edges in the form
  const withEdges = { ...missing, roof: { ...p.roof, edges: [...p.roof.edges, { label: "C", lengthM: 10.2 }, { label: "D", lengthM: 4.7 }] } };
  assert.doesNotMatch(crossCheck(withEdges).errors.map((e) => e.message).join(" "), /SKETCH/);
  const big = { ...p, files: p.files.map((f) => (f.slot === "WALKAROUND" ? { ...f, sizeBytes: 400 * 1024 * 1024 } : f)) };
  assert.equal(crossCheck(big).tooLarge?.slot, "WALKAROUND");
  assert.equal(expectedSlots(p).filter((s) => s.required).length, 11 + 1 + 1); // fixed + sketch + obstacle
});

test("idempotency hash ignores the short-lived file URLs but not the content", () => {
  const a = surveySchema.parse(sample());
  const b = surveySchema.parse({ ...sample(), files: (sample().files as ReturnType<typeof file>[]).map((f) => ({ ...f, url: f.url + "&new=2" })).reverse() });
  assert.equal(surveyHash(a), surveyHash(b));
  const c = surveySchema.parse({ ...sample(), system: { type: "ON_GRID", capacityKw: 3.2, structureRequired: "STANDARD" } });
  assert.notEqual(surveyHash(a), surveyHash(c));
});

test("routing by roof type", () => {
  const p = surveySchema.parse(sample());
  assert.deepEqual([routeSurvey({ ...p, roof: { ...p.roof, type: "TIN_SHED" } }).route, routeSurvey({ ...p, roof: { ...p.roof, type: "TIN_SHED" } }).reason], ["HUMAN", "TIN_SHED"]);
  assert.equal(routeSurvey({ ...p, roof: { ...p.roof, type: "ASBESTOS" } }).reason, "ROOF_NOT_SUPPORTED");
  const simple = routeSurvey(p, true);
  assert.deepEqual([simple.route, simple.reason, simple.mandatoryReview], ["AI", "RCC_SIMPLE", false]);
  const tree = routeSurvey({ ...p, obstacles: [...p.obstacles, { ...p.obstacles[0], kind: "TREE" }] }, true);
  assert.deepEqual([tree.route, tree.reason, tree.mandatoryReview], ["AI", "RCC_COMPLEX", true]);
  // while AI drafting is off, AI-eligible surveys go to the designer queue
  const off = routeSurvey(p, false);
  assert.deepEqual([off.route, off.aiEligible], ["HUMAN", true]);
});

test("HMAC signature: valid, tampered, old timestamp", () => {
  const secret = "s3cret", body = '{"a":1}', now = Date.UTC(2026, 8, 15, 12);
  const h = signatureHeaders(secret, body, now);
  assert.equal(checkSignature(secret, h["X-Timestamp"], h["X-Signature"], Buffer.from(body), now), null);
  assert.match(checkSignature(secret, h["X-Timestamp"], h["X-Signature"], Buffer.from('{"a":2}'), now)!, /does not match/);
  assert.match(checkSignature(secret, h["X-Timestamp"], h["X-Signature"], Buffer.from(body), now + 6 * 60_000)!, /5 minutes/);
  // documented example: HMAC-SHA256("secret", "1700000000.{}")
  assert.equal(signBody("secret", 1700000000, "{}"), "sha256=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163");
});

test("status follows the project; owner and customer status", () => {
  assert.equal(statusFromProject("UPLOADED"), "DESIGN_IN_PROGRESS");
  assert.equal(statusFromProject("REVISED"), "SENT_TO_CUSTOMER");
  assert.equal(statusFromProject("COMMENTS_PENDING"), "REVISION");
  assert.equal(statusFromProject("APPROVED"), "APPROVED");
  assert.equal(customerStatus(null), "NOT_SENT");
  assert.equal(customerStatus({ status: "MEETING_BOOKED", sentToCustomerAt: new Date() }), "MEETING_BOOKED");
  assert.deepEqual(currentOwner("WAITING_ENGINEER", { engineer: { name: "E", erpUserId: "E-1" } }), { role: "SITE_ENGINEER", name: "E", erpUserId: "E-1" });
  assert.equal(currentOwner("DESIGN_IN_PROGRESS", { designer: { name: "Ananya" } })?.name, "Ananya");
  assert.equal(currentOwner("APPROVED", {}), null);
});

test("webhook retries 1 min → 24 h, then stop; private addresses blocked", () => {
  const t = 0;
  assert.equal(nextRetry(1, t)!.getTime(), 60_000);
  assert.equal(nextRetry(6, t)!.getTime(), 1440 * 60_000);
  assert.equal(nextRetry(7, t), null);
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"]) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ["8.8.8.8", "103.21.244.1", "2606:4700::1111"]) assert.ok(!isPrivateIp(ip), ip);
});

test("optional extras: connection details, notes and the ERP's other form fields are kept", () => {
  const full = sample() as Record<string, unknown> & { electrical: Record<string, unknown> };
  full.electrical = { ...full.electrical, discom: "WBSEDCL", consumerNumber: "123456789", sanctionedLoadKw: 5, connectionPhase: "SINGLE", meterType: "Net meter", averageMonthlyUnitsKwh: 320, inverterLocation: "Ground floor stair wall", acCableRunM: 12 };
  full.notes = "Owner wants panels away from the water tank.";
  full.additional = { "Roof access": "Through the staircase", "Shadow at 3 pm": true, "Panels the customer prefers": ["Waaree", "Premier"], "Load details": { "AC units": 2, "Pump HP": 1.5 } };
  const r = surveySchema.safeParse(full);
  assert.ok(r.success, JSON.stringify(r.error?.issues));
  assert.equal(r.data!.electrical.discom, "WBSEDCL");
  assert.deepEqual(r.data!.additional!["Load details"], { "AC units": 2, "Pump HP": 1.5 });
  assert.notEqual(surveyHash(r.data!), surveyHash(surveySchema.parse(sample()))); // extras are part of the content

  const zero = sample() as { electrical: Record<string, unknown> };
  zero.electrical.sanctionedLoadKw = 0;
  assert.ok(zodErrors(surveySchema.safeParse(zero).error!).some((e) => e.field === "electrical.sanctionedLoadKw"));
  const deep = sample() as Record<string, unknown>;
  deep.additional = { a: { b: { c: 1 } } }; // only one level of grouping
  assert.ok(!surveySchema.safeParse(deep).success);
  const huge = sample() as Record<string, unknown>;
  huge.additional = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, i]));
  assert.ok(!surveySchema.safeParse(huge).success);
});

test("design request: only list fields, survey address from a template, live files shown from the ERP's links", async () => {
  const { designRequestSchema, surveyUrlFor, liveSlotViews } = await import("@/lib/erp/live");
  const req = {
    erpSurveyId: "81246CDC", erpProjectId: "PRJ-2026-0412",
    customer: { name: "Customer Name", mobile: "9830012345", address: "12 Lake Road, Howrah 711101", lat: 22.5958, lng: 88.2636 },
    system: { capacityKw: 3.3 }, roof: { type: "RCC", floors: 2 }, note: "Customer wants it this week",
  };
  const ok = designRequestSchema.safeParse(req);
  assert.ok(ok.success, JSON.stringify(ok.error?.issues));
  assert.equal(ok.data!.customer.mobile, "+919830012345");
  const bad = designRequestSchema.safeParse({ ...req, system: { capacityKw: 0 }, roof: { type: "THATCH" } });
  assert.deepEqual(zodErrors(bad.error!).map((e) => e.field).sort(), ["roof.type", "system.capacityKw"]);

  assert.equal(surveyUrlFor("https://erp.example/api/surveys/{erpSurveyId}/full", "A B"), "https://erp.example/api/surveys/A%20B/full");
  assert.equal(surveyUrlFor("https://erp.example/api/surveys/", "81246CDC"), "https://erp.example/api/surveys/81246CDC");

  const parsed = surveySchema.parse(sample());
  const views = liveSlotViews({ ok: true, raw: sample(), parsed, issues: [], fetchedAt: new Date(), files: parsed.files.map((f) => ({ slot: f.slot, type: f.type, url: f.slot === "COMPASS" ? null : f.url ?? null, mimeType: f.mimeType })) });
  const compass = views.find((v) => v.slot === "COMPASS")!;
  assert.equal(compass.state, "missing");
  assert.equal(views.find((v) => v.slot === "ROOF_CORNER_1")!.url, "https://erp.example/f/ROOF_CORNER_1?sig=1"); // straight from the ERP
  // JSON that is not in the agreed format still shows whatever files it lists
  const loose = liveSlotViews({ ok: true, raw: {}, parsed: null, issues: [], fetchedAt: new Date(), files: [{ slot: "ROOF_PHOTO", type: "PHOTO", url: "https://erp.example/x.jpg", mimeType: "image/jpeg" }] });
  assert.deepEqual(loose.map((v) => [v.slot, v.state]), [["ROOF_PHOTO", "stored"]]);
});

// ------------------------------------------------------------------ optional backup block (hybrid / off-grid)

test("backup block: optional and additive — a survey without it parses and hashes exactly as before", async () => {
  const { surveyHash: hash } = await import("@/lib/erp/schema");
  const plain = surveySchema.parse(sample());
  assert.equal(plain.backup, undefined);
  assert.ok(!("backup" in plain), "no backup key added to an older survey");
  assert.equal(hash(surveySchema.parse({ ...sample(), backup: undefined })), hash(plain));
  const withNull = surveySchema.safeParse({ ...sample(), backup: null });
  assert.ok(withNull.success, "null = not asked");
  // every field optional
  const empty = surveySchema.safeParse({ ...sample(), backup: {} });
  assert.ok(empty.success);
});

test("backup block: a hybrid survey's power cuts and loads are kept; bad values are refused with field paths", async () => {
  const { backupRows } = await import("@/lib/erp/schema");
  const { supplyFromPayload } = await import("@/lib/engineering/supply");
  const backup = {
    cutsPerDay: 2, cutHoursPerDay: 1.5, cutTimes: ["EVENING", "EVENING", "NIGHT"], backupHoursWanted: 4, criticalLoadW: null,
    criticalLoads: [{ what: "Fan", watts: 75, qty: 4, hours: 4 }, { what: "Fridge", watts: 200, qty: 1, hours: 4 }],
    existingInverterBattery: true, existingDg: false, batteryLocation: "Under the stairs", batteryToInverterM: 2,
  };
  const s = { ...sample(), system: { type: "HYBRID", capacityKw: 5.5, structureRequired: "STANDARD" }, backup };
  const ok = surveySchema.safeParse(s);
  assert.ok(ok.success, JSON.stringify(ok.error?.issues));
  assert.deepEqual(ok.data!.backup!.cutTimes, ["EVENING", "NIGHT"], "a time listed twice counts once");
  assert.equal(ok.data!.backup!.criticalLoads!.length, 2);
  assert.deepEqual(crossCheck(ok.data!).errors, []);
  // what the electrical design reads from it
  const sup = supplyFromPayload(ok.data);
  assert.equal(sup?.systemType, "HYBRID");
  assert.equal(sup?.backup?.backupHoursWanted, 4);
  assert.equal(sup?.backup?.criticalLoads.reduce((t, l) => t + l.watts * l.qty, 0), 500);
  // the team page rows
  const rows = Object.fromEntries(backupRows(ok.data!.backup));
  assert.equal(rows["Power cuts a day"], "2");
  assert.equal(rows["Cuts usually"], "evening, night");
  assert.equal(rows["Loads to keep on"], "4 × Fan 75 W for 4 h, Fridge 200 W for 4 h");
  assert.equal(rows["Has a generator (DG)"], "No");
  assert.equal(rows["Critical load"], undefined, "unanswered rows are left out");
  assert.deepEqual(backupRows(undefined), []);

  const bad = surveySchema.safeParse({ ...s, backup: { ...backup, cutsPerDay: 25, cutTimes: ["LUNCH"], criticalLoadW: 0, criticalLoads: [{ what: "", watts: -5, qty: 1.5, hours: 30 }], batteryToInverterM: 0 } });
  assert.ok(!bad.success);
  const fields = zodErrors(bad.error!).map((e) => e.field);
  for (const f of ["backup.cutsPerDay", "backup.cutTimes[0]", "backup.criticalLoadW", "backup.criticalLoads[0].what", "backup.criticalLoads[0].watts", "backup.criticalLoads[0].qty", "backup.criticalLoads[0].hours", "backup.batteryToInverterM"]) assert.ok(fields.includes(f), `${f} in ${fields}`);
  assert.ok(!surveySchema.safeParse({ ...s, backup: { criticalLoads: Array.from({ length: 41 }, () => ({ what: "Fan", watts: 75, qty: 1, hours: 1 })) } }).success, "at most 40 loads");
});

test("backup block: a design request may carry it; the designer's note gets one line, older requests are unchanged", async () => {
  const { backupNote, designRequestSchema } = await import("@/lib/erp/live");
  const req = {
    erpSurveyId: "81246CDC", customer: { name: "Customer Name", mobile: "9830012345", address: "12 Lake Road, Howrah 711101", lat: 22.5958, lng: 88.2636 },
    system: { type: "HYBRID", capacityKw: 5 }, roof: { type: "RCC" },
  };
  const plain = designRequestSchema.parse(req);
  assert.ok(!("backup" in plain));
  assert.equal(backupNote(plain.backup), null);
  const withB = designRequestSchema.parse({ ...req, backup: { cutsPerDay: 1, backupHoursWanted: 4, criticalLoadW: 1000 } });
  assert.equal(backupNote(withB.backup), "Backup: Power cuts a day 1 · Backup wanted 4 h · Critical load 1000 W");
  assert.ok(!designRequestSchema.safeParse({ ...req, backup: { cutsPerDay: -1 } }).success);
});
