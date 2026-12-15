// Site engineers: mobile number + one-time code, their own cookie (evg_f), and access only to the surveys
// assigned to them (/field). Team sessions and APIs never accept this cookie.
import "server-only";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { isConfigured } from "@/lib/config";
import { fixedOtpCode, sendCode } from "@/lib/notify/otp";
import { staffTemplates } from "@/lib/notify/templates";
import { signJwt, verifyJwt } from "./jwt";
import { isMasterCode } from "./master-otp";

export const FIELD_COOKIE = "evg_f";
const MAX_AGE = 60 * 60 * 24 * 30; // a month: no sign-in on every roof
const TTL_MIN = 10, COOLDOWN_SEC = 45, MAX_PER_HOUR = 6, MAX_ATTEMPTS = 5;
type Claims = { sub: string; typ: "field" };

/** Engineers made without an email get a placeholder address (…@field.invalid) that must never be mailed. */
const realEmail = (e?: string | null) => (e && !e.endsWith(".invalid") ? e : null);

const hash = (id: string, code: string) => createHmac("sha256", env.sessionSecret).update(`field:${id}:${code}`).digest("hex");

export async function getFieldUser() {
  if (!isConfigured()) return null;
  const c = await verifyJwt<Claims>((await cookies()).get(FIELD_COOKIE)?.value);
  if (!c || c.typ !== "field") return null;
  const u = await db.user.findUnique({ where: { id: c.sub } });
  return u && u.active && u.role === "SITE_ENGINEER" ? u : null;
}

export async function requireFieldUser() {
  await cookies();
  if (!isConfigured()) redirect("/setup");
  const u = await getFieldUser();
  if (!u) redirect("/field/login");
  return u;
}

export async function endFieldSession() {
  (await cookies()).delete(FIELD_COOKIE);
}

/** Sends a code to an engineer's mobile. Unknown numbers get the same answer, so numbers can't be probed. */
export async function sendFieldOtp(mobile: string, ip?: string): Promise<{ ok: true; devCode?: string } | { ok: false; error: string }> {
  const user = await db.user.findFirst({ where: { phone: mobile, role: "SITE_ENGINEER", active: true } });
  if (!user) return { ok: true };
  const recent = await db.staffOtp.findMany({ where: { userId: user.id, purpose: "FIELD", createdAt: { gt: new Date(Date.now() - 3600_000) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (recent[0]) {
    const wait = COOLDOWN_SEC - Math.floor((Date.now() - recent[0].createdAt.getTime()) / 1000);
    if (wait > 0) return { ok: false, error: `Please wait ${wait} seconds before asking for another code.` };
  }
  if (recent.length >= MAX_PER_HOUR) return { ok: false, error: "Too many codes asked for. Try again in an hour." };
  const id = randomUUID();
  const code = fixedOtpCode({ mobile, email: realEmail(user.email) }) ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.staffOtp.create({ data: { id, userId: user.id, mobile, codeHash: hash(id, code), expiresAt: new Date(Date.now() + TTL_MIN * 60_000), ip } });
  // WhatsApp (and email when the engineer has a real address) — never SMS
  const r = await sendCode({ template: "engineer_otp", rendered: staffTemplates.engineerOtp({ name: user.name, code, minutes: TTL_MIN }), code, mobile, email: realEmail(user.email) });
  if (!r.ok) return { ok: false, error: "The code could not be sent right now. Please try again." };
  return { ok: true, devCode: env.devShowOtp ? code : undefined };
}

const WRONG = "That code is not correct, or this number is not set up as a site engineer. Check the number, or ask the admin to add it on the Team page.";

async function startSession(userId: string) {
  const token = await signJwt({ sub: userId, typ: "field" }, MAX_AGE);
  (await cookies()).set(FIELD_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: env.appUrl.startsWith("https://"), path: "/", maxAge: MAX_AGE });
}

export async function verifyFieldOtp(mobile: string, code: string): Promise<{ ok: true; master?: boolean } | { ok: false; error: string }> {
  code = code.trim();
  if (!/^\d{6}$/.test(code)) return { ok: false, error: "Enter the 6-digit code." };
  // The master code (when an admin left it on) signs in any active engineer, even with no code sent.
  if (await isMasterCode(code)) {
    const user = await db.user.findFirst({ where: { phone: mobile, role: "SITE_ENGINEER", active: true } });
    if (!user) return { ok: false, error: WRONG };
    await db.staffOtp.updateMany({ where: { mobile, purpose: "FIELD", consumedAt: null }, data: { consumedAt: new Date() } });
    await startSession(user.id);
    return { ok: true, master: true };
  }
  const c = await db.staffOtp.findFirst({ where: { mobile, purpose: "FIELD", consumedAt: null }, orderBy: { createdAt: "desc" } });
  if (!c) return { ok: false, error: WRONG };
  if (c.expiresAt < new Date()) return { ok: false, error: "The code has expired. Ask for a new one." };
  if (c.attempts >= MAX_ATTEMPTS) return { ok: false, error: "Too many wrong tries. Ask for a new code." };
  await db.staffOtp.update({ where: { id: c.id }, data: { attempts: { increment: 1 } } });
  const a = Buffer.from(hash(c.id, code)), b = Buffer.from(c.codeHash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "That code is not correct." };
  const used = await db.staffOtp.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (used.count !== 1) return { ok: false, error: "This code was already used." };
  const user = await db.user.findUnique({ where: { id: c.userId } });
  if (!user || !user.active || user.role !== "SITE_ENGINEER") return { ok: false, error: "This account is not active." };
  await startSession(user.id);
  return { ok: true };
}
