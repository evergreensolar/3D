// A master one-time code (111222 by default; was 111111) that works ONLY to confirm a survey on the phone app
// (lib/survey/submit.ts), for testing while WhatsApp is not connected. It is never accepted for signing in (site
// engineers, team, customers) or forgot password, nor for customers' design links, approvals or quotations.
//
// Turned on or off by an admin on the Team page (AppSetting "otpMaster"); on when that was never set.
// OTP_MASTER_CODE=off switches it off whatever the setting says; another 6-digit value replaces 111222.
import { db } from "@/lib/db";

export const MASTER_KEY = "otpMaster";
const DEFAULT_CODE = "111222";
let cache: { on: boolean; at: number } | null = null;

/** What the env allows: null when OTP_MASTER_CODE=off, else the code. */
export function masterEnvCode(): string | null {
  const v = process.env.OTP_MASTER_CODE?.trim();
  if (v === "off") return null;
  return v && /^\d{6}$/.test(v) ? v : DEFAULT_CODE;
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
  const code = masterEnvCode();
  return code && (await masterSwitch()) ? code : null;
}

/** Whether this is the master code (and the master code is on). */
export async function isMasterCode(code: string): Promise<boolean> {
  const m = await masterOtpCode();
  return !!m && code.trim() === m;
}
