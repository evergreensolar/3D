// A master one-time code (the shared code of lib/auth/test-code.ts, set on Team → Users) that works ONLY to confirm a survey on the phone app
// (lib/survey/submit.ts), for testing while WhatsApp is not connected. It is never accepted for signing in (site
// engineers, team, customers) or forgot password, nor for customers' design links, approvals or quotations.
//
// Turned on or off by an admin on the Team page (AppSetting "otpMaster"); on when that was never set.
// OTP_MASTER_CODE=off switches it off whatever the setting says; another 6-digit value replaces the shared code.
import { db } from "@/lib/db";
import { envCode, testCode } from "./test-code";

export const MASTER_KEY = "otpMaster";
let cache: { on: boolean; at: number } | null = null;

/** The code whatever the admin's switch says: null when OTP_MASTER_CODE=off. */
export async function masterCodeValue(): Promise<string | null> {
  const v = process.env.OTP_MASTER_CODE?.trim();
  return v === "off" ? null : envCode(v) ?? (await testCode());
}

/** The admin's switch (true when never set). Cached for 30 seconds. */
export async function masterSwitch(): Promise<boolean> {
  if (cache && Date.now() - cache.at < 30_000) return cache.on;
  const row = await db.appSetting.findUnique({ where: { key: MASTER_KEY } }).catch(() => null);
  const on = (row?.value as { on?: unknown } | undefined)?.on !== false;
  cache = { on, at: Date.now() };
  return on;
}

export async function setMasterSwitch(on: boolean, by: string) {
  const value = { on, by, at: new Date().toISOString() };
  await db.appSetting.upsert({ where: { key: MASTER_KEY }, create: { key: MASTER_KEY, value }, update: { value } });
  cache = { on, at: Date.now() };
}

/** The master code now in force, or null when it is off. */
export async function masterOtpCode(): Promise<string | null> {
  return (await masterSwitch()) ? masterCodeValue() : null;
}

/** Whether this is the master code (and the master code is on). */
export async function isMasterCode(code: string): Promise<boolean> {
  const m = await masterOtpCode();
  return !!m && code.trim() === m;
}
