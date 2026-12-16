// The survey form's slots as the admin set them (AppSetting "surveyForm"), with the server-side rules kept in step.
import { db } from "@/lib/db";
import { setSlotRules } from "@/lib/erp/schema";
import { FORM_VERSION, normaliseConfig, rulesFrom, type SurveyFormConfig } from "./slot-config";

export const FORM_KEY = "surveyForm";
let cache: { c: SurveyFormConfig; at: number } | null = null;

/** The admin's form (built-in list when never saved). Cached for 30 seconds; refreshes the server rules. */
export async function getSurveyFormConfig(fresh = false): Promise<SurveyFormConfig> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.c;
  const row = await db.appSetting.findUnique({ where: { key: FORM_KEY } }).catch(() => null);
  const c = normaliseConfig(row?.value, { stored: true });
  cache = { c, at: Date.now() };
  setSlotRules(rulesFrom(c));
  return c;
}

export async function saveSurveyFormConfig(input: { slots: unknown[]; obstaclePhoto: SurveyFormConfig["obstaclePhoto"] }, by: string): Promise<SurveyFormConfig> {
  const c = normaliseConfig({ ...input, by, at: new Date().toISOString() });
  const value = JSON.parse(JSON.stringify({ ...c, v: FORM_VERSION }));
  await db.appSetting.upsert({ where: { key: FORM_KEY }, create: { key: FORM_KEY, value }, update: { value } });
  cache = { c, at: Date.now() };
  setSlotRules(rulesFrom(c));
  return c;
}
