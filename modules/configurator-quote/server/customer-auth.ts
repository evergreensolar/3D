// Customer access to a quote link: registered mobile → OTP (primary) or the optional per-quote access code.
// Codes are stored as HMACs, single use, rate limited, and the quote locks after repeated failures.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import type { Quote3D } from "@prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { signJwt, verifyJwt } from "@/lib/auth/jwt";
import { channelsReady, fixedOtpCode, otpName, whatsappConnected } from "@/lib/notify/otp";
import { addressCustomer } from "@/lib/notify/address";
import { normaliseMobile } from "@/lib/validation";
import { getSettings, type CqSettings } from "./settings";
import { otpSender, type OtpChannel } from "./otp-sender";
import { quoteMessages } from "./messages";
import { logQuoteEvent } from "./quotes";

const SESSION_DAYS = 30;
export const quoteCookieName = (quoteId: string) => `evg_q_${quoteId}`;
type Claims = { qid: string; mob: string; typ: "quote" };
type Meta = { ip?: string; userAgent?: string };

const hmac = (id: string, code: string) => createHmac("sha256", env.sessionSecret).update(`quote:${id}:${code}`).digest("hex");

export type AuthResult = { ok: true; resendInSec?: number; devCode?: string; sentTo?: string[] } | { ok: false; error: string; code: string; retryInSec?: number };

// A wrong mobile number is counted per quote + IP in memory (no DB row is created for it).
const g = globalThis as unknown as { __cqMobileMiss?: Map<string, number[]> };
const misses = () => (g.__cqMobileMiss ??= new Map());

function lockedResult(q: Quote3D): AuthResult | null {
  if (q.otpLockedUntil && q.otpLockedUntil > new Date()) {
    const mins = Math.ceil((q.otpLockedUntil.getTime() - Date.now()) / 60000);
    return { ok: false, code: "LOCKED", error: `Too many wrong attempts. Please try again in ${mins} minutes.`, retryInSec: mins * 60 };
  }
  return null;
}

function mobileMatches(q: Quote3D, input: string, meta: Meta): AuthResult | null {
  const key = `${q.id}:${meta.ip ?? "?"}`;
  const now = Date.now();
  const list = (misses().get(key) ?? []).filter((t: number) => now - t < 3600_000);
  if (list.length >= 10) return { ok: false, code: "RATE", error: "Too many attempts. Please try again later." };
  if (normaliseMobile(input) !== q.customerMobile) {
    list.push(now);
    misses().set(key, list);
    return { ok: false, code: "MOBILE", error: "This mobile number is not registered for this quotation." };
  }
  return null;
}

export async function sendQuoteOtp(q: Quote3D, mobileInput: string, channel: OtpChannel, meta: Meta): Promise<AuthResult> {
  const s = await getSettings();
  const locked = lockedResult(q) ?? mobileMatches(q, mobileInput, meta);
  if (locked) return locked;
  const recent = await db.quote3DOtp.findMany({ where: { quoteId: q.id, createdAt: { gt: new Date(Date.now() - 3600_000) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (recent[0]) {
    const wait = s.otp.cooldownSec - Math.floor((Date.now() - recent[0].createdAt.getTime()) / 1000);
    if (wait > 0) return { ok: false, code: "COOLDOWN", error: `Please wait ${wait} seconds before requesting another code.`, retryInSec: wait };
  }
  if (recent.length >= s.otp.maxPerHour) return { ok: false, code: "RATE", error: "Too many codes requested. Please try again in an hour." };

  const id = randomUUID();
  await channelsReady();
  const code = (await fixedOtpCode({ mobile: q.customerMobile, email: q.customerEmail })) ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.quote3DOtp.create({ data: { id, quoteId: q.id, mobile: q.customerMobile, codeHash: hmac(id, code), expiresAt: new Date(Date.now() + s.otp.ttlMin * 60_000), ip: meta.ip } });
  const lang = q.language === "en" ? "en" : "bn";
  const r = await otpSender().send({ to: q.customerMobile, email: q.customerEmail, code, channel: "WHATSAPP", rendered: quoteMessages.otp(q, { code, minutes: s.otp.ttlMin, lang }), name: otpName(addressCustomer(q)), minutes: s.otp.ttlMin }).catch((e) => ({ ok: false, error: String(e) }));
  await logQuoteEvent(q.id, "OTP_SENT", "customer", { channel: "channels" in r && r.channels?.length ? r.channels.join("+") : "WHATSAPP", ok: r.ok }, meta);
  if (!r.ok) return { ok: false, code: "SEND", error: "We could not send the code right now. Please try again shortly." };
  return { ok: true, resendInSec: s.otp.cooldownSec, sentTo: "channels" in r ? r.channels : undefined, devCode: env.devShowOtp ? code : undefined };
}

/** Checks the code only; on success the route starts the customer session (cookie). */
export async function verifyQuoteOtp(q: Quote3D, mobileInput: string, code: string, meta: Meta): Promise<AuthResult> {
  const s = await getSettings();
  const locked = lockedResult(q) ?? mobileMatches(q, mobileInput, meta);
  if (locked) return locked;
  const c = await db.quote3DOtp.findFirst({ where: { quoteId: q.id, consumedAt: null }, orderBy: { createdAt: "desc" } });
  if (!c || c.expiresAt < new Date() || c.mobile !== q.customerMobile) return { ok: false, code: "EXPIRED", error: "The code has expired. Please request a new one." };
  // Count the attempt atomically so parallel guesses cannot exceed maxAttempts.
  const counted = await db.quote3DOtp.updateMany({ where: { id: c.id, attempts: { lt: s.otp.maxAttempts } }, data: { attempts: { increment: 1 } } });
  if (counted.count !== 1) return { ok: false, code: "ATTEMPTS", error: "Too many wrong attempts. Please request a new code." };
  const a = Buffer.from(hmac(c.id, code.trim()));
  const b = Buffer.from(c.codeHash);
  if (!/^\d{6}$/.test(code.trim()) || a.length !== b.length || !timingSafeEqual(a, b)) {
    const tried = (await db.quote3DOtp.findUnique({ where: { id: c.id }, select: { attempts: true } }))?.attempts ?? s.otp.maxAttempts;
    const left = s.otp.maxAttempts - tried;
    await logQuoteEvent(q.id, "OTP_FAILED", "customer", { left }, meta);
    if (left <= 0) await maybeLock(q.id, s.otp.lockAfterFailedCodes, s.otp.lockMinutes);
    return { ok: false, code: "WRONG", error: left > 0 ? `That code is not correct. ${left} attempt${left === 1 ? "" : "s"} left.` : "Too many wrong attempts. Please request a new code." };
  }
  const used = await db.quote3DOtp.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (used.count !== 1) return { ok: false, code: "USED", error: "This code was already used. Please request a new one." };
  await logQuoteEvent(q.id, "OTP_VERIFIED", "customer", {}, meta);
  return { ok: true };
}

/** Locks OTP for the quote when the last N codes (within an hour) were all used up by wrong attempts. */
async function maybeLock(quoteId: string, n: number, minutes: number) {
  const s = await getSettings();
  const last = await db.quote3DOtp.findMany({ where: { quoteId, createdAt: { gt: new Date(Date.now() - 3600_000) } }, orderBy: { createdAt: "desc" }, take: n, select: { attempts: true, consumedAt: true } });
  if (last.length >= n && last.every((x) => !x.consumedAt && x.attempts >= s.otp.maxAttempts)) {
    await db.quote3D.update({ where: { id: quoteId }, data: { otpLockedUntil: new Date(Date.now() + minutes * 60_000) } });
    await logQuoteEvent(quoteId, "OTP_LOCKED", "system", { minutes });
  }
}

/**
 * True while a real WhatsApp provider is connected, so a code can reach every customer (all have a mobile; an email
 * is optional, so email alone is not enough). SMS never counts: codes are not sent by SMS.
 */
export function otpProviderConnected() {
  return whatsappConnected();
}

/** How customers open a quotation now: "OTP" (a code) or "MOBILE" (the registered mobile number only). */
export function customerLoginMode(s: Pick<CqSettings, "customerLogin">): "OTP" | "MOBILE" {
  const m = s.customerLogin ?? "AUTO";
  if (m === "OTP" || m === "MOBILE") return m;
  return otpProviderConnected() ? "OTP" : "MOBILE";
}

/** Sign-in with the registered mobile number only (customerLogin "MOBILE", or "AUTO" with no WhatsApp provider). */
export async function verifyMobileOnly(q: Quote3D, mobileInput: string, meta: Meta): Promise<AuthResult> {
  const s = await getSettings();
  await channelsReady();
  if (customerLoginMode(s) !== "MOBILE") return { ok: false, code: "DISABLED", error: "Please sign in with the code sent to your mobile." };
  const locked = lockedResult(q) ?? mobileMatches(q, mobileInput, meta);
  if (locked) return locked;
  await logQuoteEvent(q.id, "MOBILE_VERIFIED", "customer", {}, meta);
  return { ok: true };
}

/** Optional access code (behind the accessCodeEnabled setting). */
export async function verifyAccessCode(q: Quote3D, mobileInput: string, code: string, meta: Meta): Promise<AuthResult> {
  const s = await getSettings();
  if (!s.accessCodeEnabled || !q.accessCodeHash) return { ok: false, code: "DISABLED", error: "Please sign in with the code sent to your mobile." };
  const locked = lockedResult(q) ?? mobileMatches(q, mobileInput, meta);
  if (locked) return locked;
  const ok = await bcrypt.compare(code.trim().toUpperCase(), q.accessCodeHash);
  if (!ok) {
    const key = `ac:${q.id}`;
    const list = (misses().get(key) ?? []).filter((t: number) => Date.now() - t < 3600_000);
    list.push(Date.now());
    misses().set(key, list);
    if (list.length >= s.otp.maxAttempts * s.otp.lockAfterFailedCodes) await db.quote3D.update({ where: { id: q.id }, data: { otpLockedUntil: new Date(Date.now() + s.otp.lockMinutes * 60_000) } });
    await logQuoteEvent(q.id, "ACCESS_CODE_FAILED", "customer", {}, meta);
    return { ok: false, code: "WRONG", error: "That access code is not correct." };
  }
  await logQuoteEvent(q.id, "ACCESS_CODE_VERIFIED", "customer", {}, meta);
  return { ok: true };
}

/** Generates a new 8-character access code for a quote (shown once to the salesperson). */
export async function newAccessCode(quoteId: string): Promise<string> {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = Array.from({ length: 8 }, () => alphabet[randomInt(0, alphabet.length)]).join("");
  await db.quote3D.update({ where: { id: quoteId }, data: { accessCodeHash: await bcrypt.hash(code, 10) } });
  return code;
}

export async function startQuoteSession(q: Pick<Quote3D, "id" | "customerMobile">) {
  const token = await signJwt({ qid: q.id, mob: q.customerMobile, typ: "quote" }, SESSION_DAYS * 86400);
  (await cookies()).set(quoteCookieName(q.id), token, {
    httpOnly: true, sameSite: "lax", secure: env.appUrl.startsWith("https://"), path: "/", maxAge: SESSION_DAYS * 86400,
  });
}

/** True when this browser holds a verified session for any quote (for files every quote shares, e.g. 3D models). */
export async function hasAnyQuoteSession() {
  for (const c of (await cookies()).getAll()) {
    if (!c.name.startsWith("evg_q_")) continue;
    const v = await verifyJwt<Claims>(c.value);
    if (v?.typ === "quote" && `evg_q_${v.qid}` === c.name) return true;
  }
  return false;
}

/** True when this browser verified the quote's current mobile number. Changing the number ends old sessions. */
export async function hasQuoteSession(q: Pick<Quote3D, "id" | "customerMobile">) {
  const c = await verifyJwt<Claims>((await cookies()).get(quoteCookieName(q.id))?.value);
  return !!c && c.typ === "quote" && c.qid === q.id && c.mob === q.customerMobile;
}
