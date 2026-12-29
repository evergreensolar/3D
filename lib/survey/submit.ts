// Server side of the phone app's two-level sending (lib/survey/send.ts). The engineer's phone sends the form, the
// customer confirms with a code, files come in parts; once the customer has confirmed and the photos are in, the
// survey goes to the designers (acceptPhoneSurvey), and the videos join it as they arrive.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { z } from "zod";
import type { FieldSubmission, FieldSubmissionFile, Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { storage } from "@/lib/storage";
import { channelsReady, fixedOtpCode, sendCode, sentTo } from "@/lib/notify/otp";
import { dropUpload, joinToFile, receivedParts, saveChunk, startUpload, uploadDir } from "@/lib/chunked-upload";
import { crossCheck, MAX_FILE_BYTES, surveySchema, zodErrors, type SurveyPayload } from "@/lib/erp/schema";
import { acceptPhoneSurvey } from "@/lib/erp/service";
import { isMasterCode } from "@/lib/auth/master-otp";
import { getSurveyFormConfig } from "./slot-config-server";
import { laterLevel, partSize, partsFor, type SubmissionView } from "./send";

const OTP_TTL_MIN = 10, OTP_COOLDOWN_SEC = 45, OTP_PER_HOUR = 5, OTP_TRIES = 5;
const otpHash = (id: string, code: string) => createHmac("sha256", env.sessionSecret).update(`survey:${id}:${code}`).digest("hex");

type Sub = FieldSubmission & { files: FieldSubmissionFile[] };
export type Fail = { ok: false; status: number; error: string; errors?: { field: string; message: string }[] };

const body = z.object({
  formId: z.string().regex(/^[\w-]{6,64}$/, "Bad form id"),
  payload: z.unknown(),
  roofSketch: z.unknown().optional(),
}).strict();

/** The engineer's own submission, with its files (null when it is someone else's or missing). */
export async function ownSubmission(userId: string, id: string): Promise<Sub | null> {
  if (!/^[a-z0-9]{10,40}$/.test(id)) return null;
  return db.fieldSubmission.findFirst({ where: { id, engineerId: userId }, include: { files: true } });
}

export async function view(s: Sub): Promise<SubmissionView> {
  const survey = s.surveyId ? await db.surveyRequest.findUnique({ where: { id: s.surveyId }, select: { code: true } }) : null;
  const files = await Promise.all(s.files.map(async (f) => ({
    slot: f.slot, type: f.type, bytes: f.bytes, parts: f.parts, status: f.status as "AWAITING" | "JOINING" | "STORED",
    received: f.status === "AWAITING" ? await receivedParts(f.uploadId).catch(() => []) : [],
  })));
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return { id: s.id, status: s.status, surveyCode: survey?.code ?? null, otpSentAt: iso(s.otpSentAt), verifiedAt: iso(s.verifiedAt), submittedAt: iso(s.submittedAt), completedAt: iso(s.completedAt), files };
}

const realEmail = (e?: string | null) => (e && !e.endsWith(".invalid") ? e : null);

/**
 * Level 1, step 1: the form arrives (again, if it was changed before the customer confirmed). Checked exactly like a
 * survey from PVERP. The engineer named in it is always the signed-in person, whatever the phone says.
 */
export async function saveSubmission(user: Pick<User, "id" | "name" | "phone" | "erpUserId">, raw: unknown): Promise<{ ok: true; sub: Sub } | Fail> {
  const b = body.safeParse(raw);
  if (!b.success) return { ok: false, status: 400, error: b.error.issues[0]?.message ?? "Invalid data" };
  const given = b.data.payload as { survey?: { engineer?: { mobile?: string } } } | null;
  const withMe = given && typeof given === "object"
    ? { ...given, survey: { ...(given.survey ?? {}), engineer: { erpUserId: user.erpUserId ?? user.id, name: user.name, mobile: user.phone || given.survey?.engineer?.mobile || "" } } }
    : given;
  const p = surveySchema.safeParse(withMe);
  if (!p.success) return { ok: false, status: 422, error: "Some answers are missing or wrong", errors: zodErrors(p.error) };
  await getSurveyFormConfig(); // the admin's current required photos
  const cc = crossCheck(p.data, { phone: true });
  if (cc.errors.length) return { ok: false, status: 422, error: cc.errors[0].message, errors: cc.errors };
  if (cc.tooLarge) return { ok: false, status: 413, error: `${cc.tooLarge.slot} is larger than ${Math.round(cc.tooLarge.maxBytes / 1048576)} MB` };
  const slots = new Set<string>();
  for (const f of p.data.files) {
    if (slots.has(f.slot)) return { ok: false, status: 422, error: `${f.slot} is listed twice` };
    slots.add(f.slot);
    if (!f.sizeBytes) return { ok: false, status: 422, error: `${f.slot} is empty` };
  }
  const sketchJson = b.data.roofSketch === undefined ? null : JSON.stringify(b.data.roofSketch);
  const roofSketch = sketchJson && sketchJson.length <= 300_000 ? (JSON.parse(sketchJson) as Prisma.InputJsonValue) : undefined;
  const data = {
    enquiryNo: p.data.erpSurveyId, payload: p.data as unknown as Prisma.InputJsonValue, roofSketch,
    customerName: p.data.customer.name, customerMobile: p.data.customer.mobile, customerEmail: p.data.customer.email ?? null,
  };

  let sub = await db.fieldSubmission.findUnique({ where: { engineerId_formId: { engineerId: user.id, formId: b.data.formId } }, include: { files: true } });
  if (sub && sub.status !== "DRAFT") return { ok: true, sub }; // the customer has confirmed: the form no longer changes
  if (!sub) {
    const today = await db.fieldSubmission.count({ where: { engineerId: user.id, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
    if (today >= 40) return { ok: false, status: 429, error: "Too many surveys sent today from this account" };
    sub = await db.fieldSubmission.create({ data: { ...data, engineerId: user.id, formId: b.data.formId }, include: { files: true } });
  } else {
    // a changed customer mobile / email: an old code no longer counts
    const contactChanged = sub.customerMobile !== data.customerMobile || sub.customerEmail !== data.customerEmail;
    await db.fieldSubmission.update({ where: { id: sub.id }, data: { ...data, ...(contactChanged ? { otpHash: null, otpId: null, otpExpiresAt: null } : {}) } });
  }
  // files: keep what is unchanged (and what has already arrived), restart what changed, drop what was removed
  const want = new Map(p.data.files.map((f) => [f.slot, f]));
  for (const f of sub.files) {
    const w = want.get(f.slot);
    if (w && w.sizeBytes === f.bytes && w.mimeType === f.mimeType && w.type === f.type) { want.delete(f.slot); continue; }
    await db.fieldSubmissionFile.delete({ where: { id: f.id } });
    await dropUpload(f.uploadId).catch(() => {});
    if (f.storageKey) await storage().delete(f.storageKey).catch(() => {});
  }
  for (const f of want.values())
    await db.fieldSubmissionFile.create({ data: { submissionId: sub.id, slot: f.slot, type: f.type, mimeType: f.mimeType, bytes: f.sizeBytes, parts: partsFor(f.sizeBytes), uploadId: randomUUID() } });
  return { ok: true, sub: (await db.fieldSubmission.findUniqueOrThrow({ where: { id: sub.id }, include: { files: true } })) };
}

/** Level 1, step 2: a code to the customer (WhatsApp, and email when given), to confirm the survey was done. */
export async function sendCustomerCode(s: Sub, engineerName: string): Promise<{ ok: true; sentTo: string; devCode?: string } | Fail> {
  if (s.status !== "DRAFT") return { ok: false, status: 409, error: "The customer has already confirmed this survey" };
  const now = Date.now();
  if (s.otpSentAt) {
    const wait = OTP_COOLDOWN_SEC - Math.floor((now - s.otpSentAt.getTime()) / 1000);
    if (wait > 0) return { ok: false, status: 429, error: `Please wait ${wait} seconds before sending another code` };
  }
  const fresh = !s.otpWindowAt || now - s.otpWindowAt.getTime() > 3600_000;
  if (!fresh && s.otpSends >= OTP_PER_HOUR) return { ok: false, status: 429, error: "Too many codes sent. Try again in an hour." };
  const id = randomUUID();
  const to = { mobile: s.customerMobile, email: realEmail(s.customerEmail) };
  await channelsReady();
  const code = (await fixedOtpCode(to)) ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.fieldSubmission.update({
    where: { id: s.id },
    data: { otpId: id, otpHash: otpHash(id, code), otpExpiresAt: new Date(now + OTP_TTL_MIN * 60_000), otpAttempts: 0, otpSentAt: new Date(now), otpSends: fresh ? 1 : { increment: 1 }, ...(fresh ? { otpWindowAt: new Date(now) } : {}) },
  });
  const who = s.customerName.trim() || "Customer";
  const r = await sendCode({
    template: "survey_otp", code, name: who, minutes: OTP_TTL_MIN, ...to,
    rendered: {
      subject: "Evergreen Solar site survey code",
      text: `Dear ${who}, ${code} is your code to confirm the Evergreen Solar site survey done today by ${engineerName}. Give it to the engineer only if the survey was done at your home. It is valid for ${OTP_TTL_MIN} minutes. — Evergreen Solar`,
      params: [who, code, engineerName, String(OTP_TTL_MIN)],
    },
  });
  if (!r.ok) return { ok: false, status: 502, error: "The code could not be sent right now. Please try again." };
  return { ok: true, sentTo: sentTo(r.channels), devCode: env.devShowOtp ? code : undefined };
}

/** Level 1, step 3: the code the customer read out. Right code → the engineer may leave. */
export async function verifyCustomerCode(s: Sub, code: string, ip?: string): Promise<{ ok: true } | Fail> {
  const r = await checkCode(s, code, ip);
  if (!r.ok && r.status !== 502) wrongTries().set(s.engineerId, [...recentWrong(s.engineerId), Date.now()].slice(-MASTER_TRIES));
  return r;
}

// The master code cannot be guessed: after this many wrong codes in a day it is no longer looked at for that engineer.
// The code sent to the customer still works then (it has its own limit of tries).
const MASTER_TRIES = 15;
const wrongTries = (): Map<string, number[]> => ((globalThis as { __evgMasterWrong?: Map<string, number[]> }).__evgMasterWrong ??= new Map());
const recentWrong = (engineerId: string) => (wrongTries().get(engineerId) ?? []).filter((t) => Date.now() - t < 86_400_000);

async function checkCode(s: Sub, code: string, ip?: string): Promise<{ ok: true } | Fail> {
  if (s.status !== "DRAFT") return { ok: true };
  // The master code (when an admin left it on) confirms without a code being sent, for testing. This is the ONLY place
  // the master code works: never for signing in or forgot password.
  if (recentWrong(s.engineerId).length < MASTER_TRIES && (await isMasterCode(code))) {
    const done = await db.fieldSubmission.updateMany({
      where: { id: s.id, status: "DRAFT" },
      data: { status: "VERIFIED", verifiedAt: new Date(), verifiedIp: ip?.slice(0, 64) ?? null, verifiedByMaster: true, otpHash: null, otpId: null, otpExpiresAt: null },
    });
    if (done.count) await advance(s.id);
    return { ok: true };
  }
  if (!s.otpId || !s.otpHash || !s.otpExpiresAt || s.otpExpiresAt.getTime() < Date.now()) return { ok: false, status: 400, error: "The code has expired. Send a new one." };
  const tried = await db.fieldSubmission.updateMany({ where: { id: s.id, otpId: s.otpId, otpAttempts: { lt: OTP_TRIES } }, data: { otpAttempts: { increment: 1 } } });
  if (!tried.count) return { ok: false, status: 429, error: "Too many wrong tries. Send a new code." };
  const a = Buffer.from(otpHash(s.otpId, code.trim())), b = Buffer.from(s.otpHash);
  if (!/^\d{6}$/.test(code.trim()) || a.length !== b.length || !timingSafeEqual(a, b)) {
    const left = OTP_TRIES - s.otpAttempts - 1;
    return { ok: false, status: 400, error: left > 0 ? `That code is not correct. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong tries. Send a new code." };
  }
  const done = await db.fieldSubmission.updateMany({
    where: { id: s.id, status: "DRAFT", otpId: s.otpId },
    data: { status: "VERIFIED", verifiedAt: new Date(), verifiedIp: ip?.slice(0, 64) ?? null, otpHash: null, otpId: null, otpExpiresAt: null },
  });
  if (done.count) await advance(s.id);
  return { ok: true };
}

const SNIFF: [string, (h: Buffer) => boolean][] = [
  ["image/jpeg", (h) => h[0] === 0xff && h[1] === 0xd8],
  ["image/png", (h) => h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ["image/webp", (h) => h.subarray(0, 4).toString("latin1") === "RIFF" && h.subarray(8, 12).toString("latin1") === "WEBP"],
  ["image/heic", (h) => h.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|mif1|msf1|hevc|avif)/.test(h.subarray(8, 12).toString("latin1"))],
  ["application/pdf", (h) => h.subarray(0, 5).toString("latin1") === "%PDF-"],
  ["video/mp4", (h) => h.subarray(4, 8).toString("latin1") === "ftyp"], // mp4, mov, 3gp
  ["video/webm", (h) => h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3],
];
/** What the first bytes say the file is: a photo slot only takes pictures, a video slot only video, a document a picture or PDF. */
export function fitsSlot(type: string, head: Buffer): boolean {
  const k = SNIFF.find(([, t]) => t(head))?.[0];
  if (!k) return false;
  if (type === "VIDEO") return k.startsWith("video/");
  if (type === "PHOTO") return k.startsWith("image/");
  return k.startsWith("image/") || k === "application/pdf";
}
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/3gpp": "3gp", "application/pdf": "pdf" };

/** One part of one file. The last part joins the file, stores it, and moves the survey on. */
export async function savePart(s: Sub, slot: string, part: number, buf: Buffer): Promise<{ ok: true; stored: boolean } | Fail> {
  const f = s.files.find((x) => x.slot === slot);
  if (!f) return { ok: false, status: 404, error: "This file is not part of the survey" };
  if (f.status === "STORED") return { ok: true, stored: true };
  if (f.status !== "AWAITING") return { ok: false, status: 409, error: "This file is being saved. Try again in a moment." };
  if (!laterLevel(f.type) && s.status === "COMPLETE") return { ok: false, status: 409, error: "This survey is closed" };
  if (!Number.isInteger(part) || part < 0 || part >= f.parts) return { ok: false, status: 400, error: "Bad part number" };
  if (buf.length !== partSize(f.bytes, part)) return { ok: false, status: 400, error: "This part arrived cut short. It will be sent again." };
  if (f.bytes > MAX_FILE_BYTES[f.type as keyof typeof MAX_FILE_BYTES]) return { ok: false, status: 413, error: "File too large" };
  await mkdir(uploadDir(f.uploadId), { recursive: true });
  if (part === 0) await startUpload(f.uploadId); // also clears abandoned uploads
  await saveChunk(f.uploadId, part, buf);
  const got = await receivedParts(f.uploadId);
  if (got.length < f.parts) return { ok: true, stored: false };
  const claim = await db.fieldSubmissionFile.updateMany({ where: { id: f.id, status: "AWAITING" }, data: { status: "JOINING" } });
  if (!claim.count) return { ok: true, stored: false };
  try {
    const j = await joinToFile(f.uploadId, f.parts);
    if (j.bytes !== f.bytes) throw new Error("The file arrived with the wrong size. It will be sent again.");
    if (!fitsSlot(f.type, j.head)) throw new Error(f.type === "VIDEO" ? "This is not a video" : f.type === "PHOTO" ? "This is not a photo" : "Send a photo or a PDF");
    const key = `field-surveys/${s.id}/${f.slot}-${j.sha256.slice(0, 10)}.${EXT[f.mimeType] ?? "bin"}`;
    const st = storage();
    if (st.putFile) await st.putFile(key, j.file, j.bytes, { contentType: f.mimeType });
    else await st.put(key, await readFile(j.file), { contentType: f.mimeType });
    await db.fieldSubmissionFile.update({ where: { id: f.id }, data: { status: "STORED", storageKey: key, sha256: j.sha256, storedAt: new Date() } });
    await dropUpload(f.uploadId).catch(() => {});
  } catch (e) {
    await db.fieldSubmissionFile.update({ where: { id: f.id }, data: { status: "AWAITING" } });
    await dropUpload(f.uploadId).catch(() => {});
    return { ok: false, status: 422, error: e instanceof Error ? e.message : "The file could not be saved" };
  }
  await advance(s.id);
  return { ok: true, stored: true };
}

/**
 * Moves a submission on: confirmed by the customer + every photo / document in → the survey goes to the designers
 * (level 1 done); then each video that arrives is added to it; all in → complete.
 */
export async function advance(id: string) {
  let s = await db.fieldSubmission.findUnique({ where: { id }, include: { files: true } });
  if (!s) return;
  if (s.status === "VERIFIED" && s.files.every((f) => laterLevel(f.type) || f.status === "STORED")) {
    const claim = await db.fieldSubmission.updateMany({ where: { id, status: "VERIFIED", surveyId: null }, data: { status: "SUBMITTED", submittedAt: new Date() } });
    if (claim.count) {
      try {
        const videos = s.files.filter((f) => laterLevel(f.type) && f.status !== "STORED").length;
        const when = s.verifiedAt?.toISOString().slice(0, 16).replace("T", " ");
        const note = (s.verifiedByMaster
          ? `Sent from the survey phone app; confirmed with the master test code at ${when} UTC, not by the customer.`
          : `Sent from the survey phone app; the customer confirmed with the code sent to their mobile at ${when} UTC.`) +
          (videos ? ` ${videos} video${videos === 1 ? "" : "s"} still coming from the engineer.` : "");
        const survey = await acceptPhoneSurvey(s.payload as unknown as SurveyPayload, s.engineerId, s.id,
          s.files.map((f) => ({ slot: f.slot, type: f.type, mimeType: f.mimeType, bytes: f.bytes, storageKey: f.status === "STORED" ? f.storageKey : null, sha256: f.sha256 })), note);
        await db.fieldSubmission.update({ where: { id }, data: { surveyId: survey.id } });
      } catch (e) {
        await db.fieldSubmission.update({ where: { id }, data: { status: "VERIFIED", submittedAt: null } });
        throw e;
      }
    }
    s = await db.fieldSubmission.findUnique({ where: { id }, include: { files: true } });
    if (!s) return;
  }
  if (s.status !== "SUBMITTED" || !s.surveyId) return;
  // videos (or anything) that arrived after the survey went: put them on it
  const on = await db.surveyFile.findMany({ where: { surveyId: s.surveyId }, select: { id: true, slot: true, status: true, storageKey: true } });
  for (const f of s.files.filter((x) => x.status === "STORED" && x.storageKey)) {
    const row = on.find((r) => r.slot === f.slot);
    if (row?.storageKey === f.storageKey) continue;
    const data = { type: f.type, mimeType: f.mimeType, sizeBytes: f.bytes, status: "STORED" as const, storageKey: f.storageKey, storedSha256: f.sha256, storedBytes: f.bytes, uploadedBy: `engineer:${s.engineerId}`, error: null };
    if (row) await db.surveyFile.update({ where: { id: row.id }, data });
    else await db.surveyFile.create({ data: { ...data, surveyId: s.surveyId, slot: f.slot } });
    await db.surveyEvent.create({ data: { surveyId: s.surveyId, status: (await db.surveyRequest.findUniqueOrThrow({ where: { id: s.surveyId }, select: { status: true } })).status, by: `user:${s.engineerId}`, note: `${f.type === "VIDEO" ? "Video" : "File"} ${f.slot} arrived from the phone` } });
  }
  if (s.files.every((f) => f.status === "STORED")) {
    const done = await db.fieldSubmission.updateMany({ where: { id, status: "SUBMITTED" }, data: { status: "COMPLETE", completedAt: new Date() } });
    // everything has arrived: the draft copy is no longer needed
    if (done.count) await db.fieldDraft.deleteMany({ where: { engineerId: s.engineerId, formId: s.formId } }).catch(() => {});
    await db.surveyRequest.update({ where: { id: s.surveyId }, data: { updatedAt: new Date() } }).catch(() => {});
  }
}
