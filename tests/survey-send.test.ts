// Two-level sending from the survey phone app (lib/survey/submit.ts): the form + photos + the customer's code
// (level 1) put the survey in the designers' queue; the videos (level 2) follow in parts and complete it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { demoRequest, newForm, slotsFor, toPayload, type SurveyForm } from "@/lib/survey/form";
import { addLeg, addObstacle, close, emptyRoof } from "@/lib/survey/roof-sketch";
import { advance, fitsSlot, ownSubmission, savePart, saveSubmission, sendCustomerCode, verifyCustomerCode, view } from "@/lib/survey/submit";
import { PART_BYTES, partsFor } from "@/lib/survey/send";

const TAG = `t${Date.now().toString(36)}`;
let eng: { id: string; name: string; phone: string | null; erpUserId: string | null };
const subs: string[] = [];
const surveys: string[] = [];
const prevFixed = process.env.OTP_FIXED_CODE;

const JPEG = (n: number) => { const b = Buffer.alloc(n, 7); b[0] = 0xff; b[1] = 0xd8; return b; };
const MP4 = (n: number) => { const b = Buffer.alloc(n, 1); b.write("ftypisom", 4, "latin1"); return b; };
const PDF = (n: number) => { const b = Buffer.alloc(n, 32); b.write("%PDF-1.7", 0, "latin1"); return b; };

function filled(videoBytes: number): SurveyForm {
  const { request, prefill } = demoRequest({ name: "Test Engineer", mobile: "9000000002" });
  const f = newForm({ ...request, enquiryNo: `SEND-${TAG}` }, prefill);
  let s = emptyRoof();
  s = addLeg(s, 0, 10); s = addLeg(s, 90, 6); s = addLeg(s, 90, 10); s = close(s, 6);
  s = addObstacle(s, { kind: "TANK", x: 2, y: 2, w: 1.25, l: 1.25, h: 1.5, round: true });
  f.sketch = s;
  f.customer.gpsAccuracyM = 8;
  f.connection.phase = "SINGLE";
  Object.assign(f.building, { floors: 2, floorHeightM: 3, rccThicknessM: 0.15 });
  f.parapet = { has: true, heightM: 0.8, widthM: 0.15 };
  Object.assign(f.electrical, { earthingSurface: "SOIL", lightningArrester: "STANDARD", dbToRoofDistanceM: 8, acCableM: 15 });
  f.wants.structure = "STANDARD";
  for (const d of slotsFor(f)) if (d.required) f.files[d.slot] = { name: d.slot, type: d.accept === "document" ? "application/pdf" : "image/jpeg", size: 3000, at: new Date().toISOString() };
  f.files.EXTRA_VIDEO_1 = { name: "v.mp4", type: "video/mp4", size: videoBytes, at: new Date().toISOString() };
  return f;
}
const bytesFor = (slot: string, type: string, n: number) => (type === "VIDEO" ? MP4(n) : slot === "ELECTRICITY_BILL" ? PDF(n) : JPEG(n));
async function sendFile(sid: string, slot: string) {
  const s = (await ownSubmission(eng.id, sid))!;
  const f = s.files.find((x) => x.slot === slot)!;
  const all = bytesFor(slot, f.type, f.bytes);
  let last: Awaited<ReturnType<typeof savePart>> | null = null;
  for (let p = 0; p < f.parts; p++) last = await savePart((await ownSubmission(eng.id, sid))!, slot, p, all.subarray(p * PART_BYTES, Math.min(f.bytes, (p + 1) * PART_BYTES)));
  return last!;
}

before(async () => {
  process.env.OTP_FIXED_CODE = "123456";
  eng = await db.user.create({ data: { name: "Send Tester", email: `send.${TAG}@field.invalid`, phone: "9876500001", role: "SITE_ENGINEER", passwordHash: "!otp-only" }, select: { id: true, name: true, phone: true, erpUserId: true } });
});
after(async () => {
  process.env.OTP_FIXED_CODE = prevFixed;
  await db.fieldSubmission.deleteMany({ where: { id: { in: subs } } });
  await db.surveyRequest.deleteMany({ where: { id: { in: surveys } } });
  await db.user.delete({ where: { id: eng.id } }).catch(() => {});
});

test("survey send: a file's first bytes must match its slot", () => {
  assert.ok(fitsSlot("PHOTO", JPEG(40)));
  assert.ok(!fitsSlot("PHOTO", MP4(40)));
  assert.ok(fitsSlot("VIDEO", MP4(40)));
  assert.ok(!fitsSlot("VIDEO", PDF(40)));
  assert.ok(fitsSlot("DOCUMENT", PDF(40)));
  assert.ok(!fitsSlot("DOCUMENT", Buffer.from("<html>hello there friend</html>")));
});

test("survey send: level 1 (code + photos) reaches the designers, level 2 (video) completes it", async () => {
  const video = PART_BYTES + 12345; // two parts
  const form = filled(video);
  const r = await saveSubmission(eng, { formId: form.id, payload: toPayload(form, { id: "phone-says-someone-else", name: "Not Me", mobile: "9000000009" }) });
  assert.ok(r.ok, JSON.stringify(r));
  const sub = r.sub;
  subs.push(sub.id);
  assert.equal(sub.status, "DRAFT");
  assert.equal((sub.payload as { survey: { engineer: { name: string } } }).survey.engineer.name, "Send Tester", "the engineer is whoever is signed in");
  assert.equal(sub.files.find((f) => f.slot === "EXTRA_VIDEO_1")!.parts, partsFor(video));

  // another engineer cannot see it
  assert.equal(await ownSubmission("someone-else-id-123", sub.id), null);

  // a wrong code, then the right one; the customer gets one code, not a flood
  const sent = await sendCustomerCode(sub, eng.name);
  assert.ok(sent.ok, JSON.stringify(sent));
  const again = await sendCustomerCode((await ownSubmission(eng.id, sub.id))!, eng.name);
  assert.ok(!again.ok && again.status === 429, "a second code within 45 s is refused");
  const bad = await verifyCustomerCode((await ownSubmission(eng.id, sub.id))!, "999999");
  assert.ok(!bad.ok);

  // photos can go while the customer looks for the code; a wrong kind of file is turned down
  const photos = sub.files.filter((f) => f.type !== "VIDEO").map((f) => f.slot);
  const wrong = await savePart(sub, photos[0], 0, MP4(3000));
  assert.ok(!wrong.ok, "a video in a photo slot is refused");
  const cut = await savePart(sub, photos[0], 0, JPEG(100));
  assert.ok(!cut.ok, "a part of the wrong size is refused");
  for (const slot of photos.slice(0, 3)) assert.ok((await sendFile(sub.id, slot)).ok);

  const ok = await verifyCustomerCode((await ownSubmission(eng.id, sub.id))!, "123456");
  assert.ok(ok.ok, JSON.stringify(ok));
  let now = (await ownSubmission(eng.id, sub.id))!;
  assert.equal(now.status, "VERIFIED", "confirmed, but photos are still missing: not with the designers yet");
  assert.equal(now.surveyId, null);

  // the form no longer changes once the customer has confirmed
  const late = await saveSubmission(eng, { formId: form.id, payload: toPayload({ ...form, customer: { ...form.customer, name: "CHANGED" } }, { id: "x", name: "x", mobile: "9000000002" }) });
  assert.ok(late.ok && late.sub.customerName !== "CHANGED");

  for (const slot of photos.slice(3)) assert.ok((await sendFile(sub.id, slot)).ok);
  now = (await ownSubmission(eng.id, sub.id))!;
  assert.equal(now.status, "SUBMITTED", "level 1 done");
  assert.ok(now.surveyId);
  surveys.push(now.surveyId!);
  const sv = await db.surveyRequest.findUniqueOrThrow({ where: { id: now.surveyId! }, include: { files: true, events: true } });
  assert.equal(sv.engineerId, eng.id);
  assert.equal(sv.customerName, form.customer.name);
  assert.equal(sv.files.find((f) => f.slot === "EXTRA_VIDEO_1")!.status, "AWAITING", "the video is still coming");
  assert.equal(sv.files.filter((f) => f.status === "STORED").length, photos.length);
  assert.ok(sv.events.some((e) => /customer confirmed/i.test(e.note ?? "")));
  assert.ok(["ROUTED_TO_HUMAN", "AI_DRAFTING"].includes(sv.status));

  // level 2: the video, part 2 first (as after a dropped network), then part 1
  const v = now.files.find((f) => f.slot === "EXTRA_VIDEO_1")!;
  const bytes = MP4(video);
  assert.ok((await savePart(now, v.slot, 1, bytes.subarray(PART_BYTES))).ok);
  const mid = await view((await ownSubmission(eng.id, sub.id))!);
  assert.deepEqual(mid.files.find((f) => f.slot === v.slot)!.received, [1], "the phone learns which part already arrived");
  const last = await savePart((await ownSubmission(eng.id, sub.id))!, v.slot, 0, bytes.subarray(0, PART_BYTES));
  assert.ok(last.ok && last.stored);
  now = (await ownSubmission(eng.id, sub.id))!;
  assert.equal(now.status, "COMPLETE");
  const vf = await db.surveyFile.findFirstOrThrow({ where: { surveyId: now.surveyId!, slot: "EXTRA_VIDEO_1" } });
  assert.equal(vf.status, "STORED");
  assert.equal(vf.storedBytes, video);
  await advance(sub.id); // nothing more to do, and no error
});
