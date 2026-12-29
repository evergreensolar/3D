// The one shared 6-digit code of the portal, kept in the database and never in the source (this repository can be read
// by others). It is used in two places:
//  - the code of customers, survey confirmation and site engineers while neither WhatsApp nor email can bring them a
//    real one (lib/notify/otp.ts fixedOtpCode);
//  - the master test code, which confirms a survey on the phone app (lib/auth/master-otp.ts).
// An admin sees and changes it on Team → Users. Until one is chosen there, the server makes a random one.
import { randomInt } from "node:crypto";
import { db } from "@/lib/db";

export const TEST_CODE_KEY = "testCode";
/** Codes of earlier versions: they were written in the source, so they are never accepted again. */
const RETIRED = ["000000", "111111", "111222"];
export const isRetiredCode = (code: string) => RETIRED.includes(code.trim());
let cache: { code: string; at: number } | null = null;

/** Why a code may not be used, or null when it is fine. */
export function testCodeProblem(code: string): string | null {
  if (!/^\d{6}$/.test(code)) return "The code must be exactly 6 digits.";
  if (RETIRED.includes(code)) return "This is an old code. Choose a new one.";
  const d = [...code].map(Number), step = d.slice(1).map((x, i) => x - d[i]);
  if (new Set(d).size < 3 || step.every((s) => s === 1) || step.every((s) => s === -1)) return "This code is too easy to guess. Choose another one.";
  return null;
}

/** A code set on the server (OTP_FIXED_CODE, OTP_MASTER_CODE): 6 digits and not an old one, else null. */
export const envCode = (v?: string | null): string | null => { const c = v?.trim() ?? ""; return /^\d{6}$/.test(c) && !RETIRED.includes(c) ? c : null; };

const stored = async () => {
  const c = ((await db.appSetting.findUnique({ where: { key: TEST_CODE_KEY } }))?.value as { code?: unknown } | undefined)?.code;
  return typeof c === "string" && !testCodeProblem(c) ? c : null;
};

/** The code now in force; made at random the first time. Cached for 30 seconds. */
export async function testCode(): Promise<string> {
  if (cache && Date.now() - cache.at < 30_000) return cache.code;
  let code = await stored();
  if (!code) {
    let made = "";
    do made = String(randomInt(0, 1_000_000)).padStart(6, "0"); while (testCodeProblem(made));
    const value = { code: made, by: "system", at: new Date().toISOString() };
    // two requests at once: the first one's code stays, both read it back
    await db.appSetting.create({ data: { key: TEST_CODE_KEY, value } }).catch(() => {});
    code = await stored();
    if (!code) { await db.appSetting.upsert({ where: { key: TEST_CODE_KEY }, create: { key: TEST_CODE_KEY, value }, update: { value } }); code = made; }
  }
  cache = { code, at: Date.now() };
  return code;
}

/** An admin's own code. */
export async function setTestCode(code: string, by: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = code.trim(), error = testCodeProblem(c);
  if (error) return { ok: false, error };
  const value = { code: c, by, at: new Date().toISOString() }, old = await stored();
  await db.appSetting.upsert({ where: { key: TEST_CODE_KEY }, create: { key: TEST_CODE_KEY, value }, update: { value } });
  cache = { code: c, at: Date.now() };
  // sign-in codes site engineers asked for with the old one end here: it must not sign anyone in later
  if (old !== c) await db.staffOtp.updateMany({ where: { purpose: "FIELD", consumedAt: null }, data: { consumedAt: new Date() } });
  return { ok: true };
}
