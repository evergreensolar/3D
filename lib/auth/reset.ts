// "Forgot password" for team members who sign in with a password: a 6-digit code by WhatsApp (to the phone on the
// account) and email, then a new password. Codes are HMAC-hashed, single use, expire in 10 minutes, at most 5
// tries each, a 60-second gap and 5 codes an hour per account. A reset code is never the fixed test code: when no
// WhatsApp or email service can reach the person, no code is made and they ask an admin instead. The master test code
// (lib/auth/master-otp.ts) is never accepted here either: only the code sent for this reset.
import "server-only";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { hashPassword, verifyPassword } from "./password";
import { newPasswordProblem } from "./password-age";
import { channelsReady, codeCanReach, fixedCodeValue, randomCode, sendCode, emailConnected, whatsappConnected } from "@/lib/notify/otp";
import { testCode } from "./test-code";
import { passwordAdminsOnly } from "@/lib/erp/sso";
import { staffTemplates } from "@/lib/notify/templates";

const TTL_MIN = 10, COOLDOWN_SEC = 60, MAX_PER_HOUR = 5, MAX_ATTEMPTS = 5;
const hash = (id: string, code: string) => createHmac("sha256", env.sessionSecret).update(`reset:${id}:${code}`).digest("hex");

/** Accounts that may set a password this way (active staff who use the password form). */
async function resettable(email: string) {
  const u = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!u || !u.active || u.role === "SITE_ENGINEER") return null;
  if (u.role !== "ADMIN" && (await passwordAdminsOnly())) return null; // they open the portal from PVERP
  return u;
}

const SENT = "If this email belongs to a team account, a 6-digit code is on its way by WhatsApp and/or email.";

export type ResetSend = { ok: true; message: string; devCode?: string } | { ok: false; error: string };

/** Step 1. The same answer for unknown emails, so accounts can't be probed. */
export async function requestPasswordReset(email: string, ip?: string): Promise<ResetSend> {
  await channelsReady();
  if (!whatsappConnected() && !emailConnected()) {
    return { ok: false, error: "Codes can't be sent yet (no WhatsApp or email service is connected). Please ask an admin to reset your password." };
  }
  const u = await resettable(email);
  if (!u) return { ok: true, message: SENT };
  const to = { mobile: u.phone, email: u.email };
  if (!codeCanReach(to)) return { ok: true, message: SENT };
  const recent = await db.staffOtp.findMany({ where: { purpose: "RESET", userId: u.id, createdAt: { gt: new Date(Date.now() - 3600_000) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (recent[0]) {
    const wait = COOLDOWN_SEC - Math.floor((Date.now() - recent[0].createdAt.getTime()) / 1000);
    if (wait > 0) return { ok: false, error: `Please wait ${wait} seconds before asking for another code.` };
  }
  if (recent.length >= MAX_PER_HOUR) return { ok: false, error: "Too many codes asked for. Try again in an hour, or ask an admin." };
  const id = randomUUID();
  const code = randomCode(randomInt, [await fixedCodeValue(), await testCode()]); // never the shared code
  await db.staffOtp.create({ data: { id, purpose: "RESET", userId: u.id, mobile: u.phone ?? "", codeHash: hash(id, code), expiresAt: new Date(Date.now() + TTL_MIN * 60_000), ip } });
  const r = await sendCode({ template: "password_reset", rendered: staffTemplates.passwordReset({ name: u.name, code, minutes: TTL_MIN }), code, name: u.name, minutes: TTL_MIN, mobile: whatsappConnected() ? u.phone : null, email: emailConnected() ? u.email : null });
  if (!r.ok) return { ok: false, error: "The code could not be sent right now. Please try again, or ask an admin." };
  return { ok: true, message: SENT, devCode: env.devShowOtp && !env.isProd ? code : undefined };
}

/** Step 2. Checks the code and sets the new password (starts a fresh 7-day clock). */
export async function resetPassword(email: string, code: string, password: string): Promise<{ ok: true; userId: string; who: string } | { ok: false; error: string }> {
  const u = await resettable(email);
  const c = u ? await db.staffOtp.findFirst({ where: { purpose: "RESET", userId: u.id, consumedAt: null }, orderBy: { createdAt: "desc" } }) : null;
  if (!u || !c || c.expiresAt < new Date()) return { ok: false, error: "The code has expired or is not valid. Ask for a new one." };
  const counted = await db.staffOtp.updateMany({ where: { id: c.id, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
  if (counted.count !== 1) return { ok: false, error: "Too many wrong tries. Ask for a new code." };
  const a = Buffer.from(hash(c.id, code.trim())), b = Buffer.from(c.codeHash);
  if (!/^\d{6}$/.test(code.trim()) || a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "That code is not correct." };
  const bad = newPasswordProblem(password, { email: u.email, name: u.name });
  if (bad) {
    await db.staffOtp.update({ where: { id: c.id }, data: { attempts: { decrement: 1 } } }); // a weak password is not a wrong code
    return { ok: false, error: bad };
  }
  if (await verifyPassword(password, u.passwordHash)) {
    await db.staffOtp.update({ where: { id: c.id }, data: { attempts: { decrement: 1 } } });
    return { ok: false, error: "Choose a password you have not used just now." };
  }
  const used = await db.staffOtp.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (used.count !== 1) return { ok: false, error: "This code was already used. Ask for a new one." };
  await db.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: false } });
  // any other open reset codes for this account stop working
  await db.staffOtp.updateMany({ where: { purpose: "RESET", userId: u.id, consumedAt: null }, data: { consumedAt: new Date() } });
  return { ok: true, userId: u.id, who: `${u.name} <${u.email}>` };
}
