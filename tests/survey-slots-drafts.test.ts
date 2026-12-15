// The admin's survey form (lib/survey/slot-config.ts) and phone-app drafts (lib/survey/drafts.ts).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { activeSlots, defaultConfig, newSlotCode, normaliseConfig, rulesFrom } from "@/lib/survey/slot-config";
import { crossCheck, expectedSlots, setSlotRules, slotLabel } from "@/lib/erp/schema";
import { deleteDraft, getDraft, listDrafts, saveDraft } from "@/lib/survey/drafts";
import { demoRequest, newForm } from "@/lib/survey/form";

const TAG = `f${Date.now().toString(36)}`;
const users: string[] = [];
after(async () => {
  setSlotRules({ notRequired: [], alsoRequired: [], obstaclePhoto: "required", labels: {} });
  await db.user.deleteMany({ where: { id: { in: users } } });
});

test("survey form: built-in slots keep their kind and come back; extras get a code", () => {
  const d = defaultConfig();
  const raw = { slots: [{ ...d.slots.find((s) => s.slot === "COMPASS")!, accept: "video", enabled: false }, { slot: "EXTRA_ROOF_TOP", label: "ছাদের উপর", en: "Roof top", accept: "photo", required: true, enabled: true, group: "roof" }, { slot: "../../etc", label: "x", en: "x", accept: "photo", required: true, enabled: true, group: "roof" }], obstaclePhoto: "optional" };
  const c = normaliseConfig(raw);
  assert.equal(c.slots[0].slot, "COMPASS");
  assert.equal(c.slots[0].accept, "photo", "a built-in slot keeps its kind");
  assert.equal(c.slots[1].slot, "EXTRA_ROOF_TOP");
  assert.ok(!c.slots.some((s) => s.slot.includes("..")));
  assert.equal(c.slots.length, d.slots.length + 1, "missing built-ins come back");
  assert.ok(!activeSlots(c).some((s) => s.slot === "COMPASS"), "switched off: not shown");
  assert.equal(newSlotCode("Roof top", c.slots.map((s) => s.slot)), "EXTRA_ROOF_TOP_2");
  assert.match(newSlotCode("  ছাদ  ", []), /^EXTRA_SLOT$/);
});

test("survey form: the server checks follow the admin (loosen for all, extra required only for the phone)", () => {
  const d = defaultConfig();
  const c = normaliseConfig({ ...d, slots: [...d.slots.map((s) => (s.slot === "COMPASS" ? { ...s, enabled: false } : s)), { slot: "EXTRA_ROOF_TOP", label: "ছাদ", en: "Roof top view", accept: "photo", required: true, enabled: true, group: "roof" }], obstaclePhoto: "optional" });
  setSlotRules(rulesFrom(c));
  const files = ["ROOF_CORNER_1", "ROOF_CORNER_2", "ROOF_CORNER_3", "ROOF_CORNER_4", "HORIZON_NORTH", "HORIZON_EAST", "HORIZON_SOUTH", "HORIZON_WEST", "DB_METER", "ELECTRICITY_BILL"]
    .map((slot) => ({ slot, type: slot === "ELECTRICITY_BILL" ? "DOCUMENT" : "PHOTO", mimeType: "image/jpeg", sizeBytes: 1000 }));
  const p = { files, roof: { edges: [1, 2, 3] }, obstacles: [{}] } as never;
  assert.deepEqual(crossCheck(p).errors, [], "no compass, no obstacle photo: fine now");
  assert.ok(crossCheck(p, { phone: true }).errors.some((e) => e.message.includes("EXTRA_ROOF_TOP")), "the phone must send the admin's new required slot");
  assert.ok(!expectedSlots(p).some((e) => e.slot === "COMPASS"));
  assert.equal(slotLabel("EXTRA_ROOF_TOP"), "Roof top view");
  setSlotRules({ notRequired: [], alsoRequired: [], obstaclePhoto: "required", labels: {} });
  assert.ok(crossCheck(p).errors.some((e) => e.message.includes("COMPASS")), "back to the fixed rules");
});

test("survey drafts: saved, listed and read back only by the engineer who saved them", async () => {
  const a = await db.user.create({ data: { name: "Draft A", email: `da.${TAG}@field.invalid`, phone: "9876500021", role: "SITE_ENGINEER", passwordHash: "!otp-only" } });
  const b = await db.user.create({ data: { name: "Draft B", email: `db.${TAG}@field.invalid`, phone: "9876500022", role: "SITE_ENGINEER", passwordHash: "!otp-only" } });
  users.push(a.id, b.id);
  const d = demoRequest({ name: "Draft A", email: "", mobile: "9876500021" });
  const f = newForm({ ...d.request, enquiryNo: `DR-${TAG}` }, d.prefill);
  f.files.EXTRA_INVERTER_POSITION = { name: "x.jpg", type: "image/jpeg", size: 5000, at: new Date().toISOString() };
  const bad = await saveDraft(a.id, { step: "customer", form: { ...f, id: "../x" } });
  assert.ok(!bad.ok);
  const ok = await saveDraft(a.id, { step: "files", form: { ...f, send: { id: "x", status: "DRAFT", surveyCode: null, at: "" } } });
  assert.ok(ok.ok, JSON.stringify(ok));
  const list = await listDrafts(a.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].photos, 1);
  assert.equal(list[0].step, "files");
  assert.deepEqual(await listDrafts(b.id), [], "another engineer sees nothing");
  assert.equal(await getDraft(b.id, f.id), null);
  const back = await getDraft(a.id, f.id);
  assert.equal((back!.form as { customer: { name: string } }).customer.name, "SAMPLE CUSTOMER");
  assert.equal((back!.form as { send?: unknown }).send, undefined, "the send state stays with the phone");
  const big = await saveDraft(a.id, { step: "files", form: { ...f, wants: { notes: "x".repeat(700_000) } } });
  assert.ok(!big.ok && big.status === 413);
  await deleteDraft(a.id, f.id);
  assert.deepEqual(await listDrafts(a.id), []);
});
