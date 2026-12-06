// AI provider settings (admin): which providers run, in which order, which model, the price per million
// tokens used for the cost figures, and the API keys. Keys are stored encrypted (AES-256-GCM, key derived
// from SESSION_SECRET) and are never sent back to the browser — only the last 4 characters.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";

export const PROVIDERS = ["claude", "gemini", "openai"] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: "Claude (Anthropic)", gemini: "Gemini (Google)", openai: "ChatGPT (OpenAI)" };

export interface ProviderSetting {
  id: ProviderId;
  enabled: boolean;
  /** 1 = tried first. */
  priority: number;
  model: string;
  /** USD per 1 million input / output tokens, from the vendor's price page. */
  priceInPerM: number;
  priceOutPerM: number;
  timeoutSec: number;
  /** Encrypted API key ("" = none). */
  keyEnc: string;
  keyLast4: string;
}

export interface AiSettings {
  /** RCC surveys go to AI drafting automatically when they arrive. */
  draftingEnabled: boolean;
  usdToInr: number;
  /** Stop AI runs for the month after this much is spent (INR). null = no cap. */
  monthlyCapInr: number | null;
  /** Claude effort level (deeper thinking costs more). */
  claudeEffort: "low" | "medium" | "high";
  providers: ProviderSetting[];
}

const DEFAULTS: AiSettings = {
  draftingEnabled: false,
  usdToInr: 88,
  monthlyCapInr: 5000,
  claudeEffort: "medium",
  providers: [
    // Claude Opus 5.5 list price: $4 / $20 per million tokens
    { id: "claude", enabled: false, priority: 1, model: "claude-opus-5-5", priceInPerM: 4, priceOutPerM: 20, timeoutSec: 180, keyEnc: "", keyLast4: "" },
    // Gemini / OpenAI: pick the model with "Load models" and enter its price from the vendor's price page
    { id: "gemini", enabled: false, priority: 2, model: "", priceInPerM: 0, priceOutPerM: 0, timeoutSec: 180, keyEnc: "", keyLast4: "" },
    { id: "openai", enabled: false, priority: 3, model: "", priceInPerM: 0, priceOutPerM: 0, timeoutSec: 180, keyEnc: "", keyLast4: "" },
  ],
};

const key = () => createHash("sha256").update(`${process.env.SESSION_SECRET ?? ""}:ai-provider-keys`).digest();

export function encryptKey(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function decryptKey(s: string): string {
  if (!s) return "";
  const [iv, tag, enc] = s.split(".").map((x) => Buffer.from(x, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export async function getAiSettings(): Promise<AiSettings> {
  const row = await db.appSetting.findUnique({ where: { key: "ai" } });
  const v = (row?.value ?? {}) as Partial<AiSettings>;
  const providers = DEFAULTS.providers.map((d) => ({ ...d, ...(v.providers?.find((p) => p.id === d.id) ?? {}) }));
  return { ...DEFAULTS, ...v, providers: providers.sort((a, b) => a.priority - b.priority) };
}

export async function saveAiSettings(s: AiSettings) {
  await db.appSetting.upsert({ where: { key: "ai" }, create: { key: "ai", value: s as never }, update: { value: s as never } });
}

/** Providers that can run, in priority order. */
export const readyProviders = (s: AiSettings) => s.providers.filter((p) => p.enabled && p.keyEnc && p.model).sort((a, b) => a.priority - b.priority);

/** What the settings page may see (no keys). */
export const publicSettings = (s: AiSettings) => ({
  ...s,
  providers: s.providers.map(({ keyEnc, ...p }) => ({ ...p, hasKey: !!keyEnc })),
});

/** Body of the settings form. apiKey: undefined = keep, "" = remove, text = replace. */
export const settingsInput = z.object({
  draftingEnabled: z.boolean(),
  usdToInr: z.number().min(1).max(500),
  monthlyCapInr: z.number().min(0).max(10_000_000).nullable(),
  claudeEffort: z.enum(["low", "medium", "high"]),
  providers: z.array(z.object({
    id: z.enum(PROVIDERS),
    enabled: z.boolean(),
    priority: z.number().int().min(1).max(9),
    model: z.string().trim().max(120).regex(/^[\w.\-:/@]*$/, "Model name: letters, digits, . - _ : / only"),
    priceInPerM: z.number().min(0).max(1000),
    priceOutPerM: z.number().min(0).max(1000),
    timeoutSec: z.number().int().min(20).max(900),
    apiKey: z.string().trim().max(500).optional(),
  })).length(3),
});

export function applyInput(cur: AiSettings, input: z.infer<typeof settingsInput>): AiSettings {
  return {
    draftingEnabled: input.draftingEnabled, usdToInr: input.usdToInr, monthlyCapInr: input.monthlyCapInr, claudeEffort: input.claudeEffort,
    providers: input.providers.map((p) => {
      const old = cur.providers.find((x) => x.id === p.id)!;
      const keyEnc = p.apiKey === undefined ? old.keyEnc : p.apiKey ? encryptKey(p.apiKey) : "";
      const keyLast4 = p.apiKey === undefined ? old.keyLast4 : p.apiKey ? p.apiKey.slice(-4) : "";
      return { id: p.id, enabled: p.enabled, priority: p.priority, model: p.model, priceInPerM: p.priceInPerM, priceOutPerM: p.priceOutPerM, timeoutSec: p.timeoutSec, keyEnc, keyLast4 };
    }).sort((a, b) => a.priority - b.priority),
  };
}

export const costOf = (p: Pick<ProviderSetting, "priceInPerM" | "priceOutPerM">, inTok: number, outTok: number) => (inTok * p.priceInPerM + outTok * p.priceOutPerM) / 1e6;

/** Start of the current calendar month in India, as a UTC Date. */
export function monthStartIst(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000);
}

export async function spentThisMonthInr() {
  const r = await db.aiRun.aggregate({ where: { createdAt: { gte: monthStartIst() } }, _sum: { costInr: true } });
  return r._sum.costInr ?? 0;
}

/** Can new surveys be routed to AI right now? (switched on, a provider ready, budget left) */
export async function aiAvailable(s?: AiSettings): Promise<{ ok: boolean; why?: string }> {
  s ??= await getAiSettings();
  if (!s.draftingEnabled) return { ok: false, why: "AI drafting is switched off" };
  if (!readyProviders(s).length) return { ok: false, why: "No AI provider has a key and model" };
  if (s.monthlyCapInr != null && (await spentThisMonthInr()) >= s.monthlyCapInr) return { ok: false, why: "This month's AI budget is used up" };
  return { ok: true };
}

