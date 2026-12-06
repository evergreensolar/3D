// One adapter per AI provider. Each takes the same prompt and images and returns the parsed Survey JSON
// with the token counts used for the cost. Any thrown error makes the caller try the next provider.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { SYSTEM_PROMPT, schemaHint, strictJsonSchema, surveyJsonSchema, type SurveyJson } from "./survey-json";
import type { ProviderId } from "./settings";

export interface AiImage { slot: string; mimeType: "image/jpeg" | "image/png" | "image/webp"; base64: string }
export interface AiCall { model: string; apiKey: string; timeoutSec: number; effort: "low" | "medium" | "high"; prompt: string; images: AiImage[] }
export interface AiResult { json: SurveyJson; inputTokens: number; outputTokens: number }

const OPENAI_BASE = () => (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

/** Short, key-free error text for the run log. */
export function errText(e: unknown): string {
  if (e instanceof Anthropic.APIError) return `Claude: ${e.message}`.slice(0, 500);
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/(sk-[\w-]{6})[\w-]+/g, "$1…").replace(/(AIza[\w-]{4})[\w-]+/g, "$1…").slice(0, 500);
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutSec: number) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutSec * 1000) });
  const text = await res.text();
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = (data as { error?: { message?: string } } | null)?.error?.message ?? text.slice(0, 200);
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return data as Record<string, unknown>;
}

function parseJsonText(text: string): SurveyJson {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  const r = surveyJsonSchema.safeParse(JSON.parse(t));
  if (!r.success) throw new Error(`Reply did not match the Survey JSON: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return r.data;
}

async function claude(c: AiCall): Promise<AiResult> {
  const client = new Anthropic({ apiKey: c.apiKey, timeout: c.timeoutSec * 1000, maxRetries: 1 });
  const content: Anthropic.ContentBlockParam[] = [];
  for (const img of c.images) {
    content.push({ type: "text", text: `Image ${img.slot}:` });
    content.push({ type: "image", source: { type: "base64", media_type: img.mimeType, data: img.base64 } });
  }
  content.push({ type: "text", text: c.prompt });
  const res = await client.messages.parse({
    model: c.model,
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content }],
    output_config: { format: zodOutputFormat(surveyJsonSchema), effort: c.effort },
  });
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (res.stop_reason === "max_tokens") throw new Error("Claude ran out of output tokens");
  if (!res.parsed_output) throw new Error("Claude returned no Survey JSON");
  return { json: res.parsed_output, inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0), outputTokens: res.usage.output_tokens };
}

async function openai(c: AiCall): Promise<AiResult> {
  const content: unknown[] = [];
  for (const img of c.images) {
    content.push({ type: "text", text: `Image ${img.slot}:` });
    content.push({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: "high" } });
  }
  content.push({ type: "text", text: c.prompt });
  const data = await postJson(`${OPENAI_BASE()}/chat/completions`, { authorization: `Bearer ${c.apiKey}` }, {
    model: c.model,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content }],
    response_format: { type: "json_schema", json_schema: { name: "survey_json", strict: true, schema: strictJsonSchema() } },
    max_completion_tokens: 16000,
  }, c.timeoutSec);
  const choice = (data.choices as { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[] | undefined)?.[0];
  if (choice?.message?.refusal) throw new Error(`OpenAI declined: ${choice.message.refusal}`);
  if (choice?.finish_reason === "length") throw new Error("OpenAI ran out of output tokens");
  if (!choice?.message?.content) throw new Error("OpenAI returned no content");
  const usage = (data.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  return { json: parseJsonText(choice.message.content), inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 };
}

async function gemini(c: AiCall): Promise<AiResult> {
  const parts: unknown[] = [];
  for (const img of c.images) {
    parts.push({ text: `Image ${img.slot}:` });
    parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
  }
  parts.push({ text: c.prompt + schemaHint() });
  const data = await postJson(`${GEMINI_BASE}/models/${encodeURIComponent(c.model)}:generateContent`, { "x-goog-api-key": c.apiKey }, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", maxOutputTokens: 16000 },
  }, c.timeoutSec);
  const cand = (data.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[] | undefined)?.[0];
  const block = (data.promptFeedback as { blockReason?: string } | undefined)?.blockReason;
  if (block) throw new Error(`Gemini blocked the request (${block})`);
  if (cand?.finishReason === "MAX_TOKENS") throw new Error("Gemini ran out of output tokens");
  const text = cand?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new Error(`Gemini returned no content${cand?.finishReason ? ` (${cand.finishReason})` : ""}`);
  const u = (data.usageMetadata ?? {}) as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  return { json: parseJsonText(text), inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
}

export const callProvider = (id: ProviderId, c: AiCall) => (id === "claude" ? claude(c) : id === "openai" ? openai(c) : gemini(c));

/** Model ids the key can use (for the settings page's picker). Also proves the key works. */
export async function listModels(id: ProviderId, apiKey: string): Promise<string[]> {
  const sig = AbortSignal.timeout(20_000);
  if (id === "claude") {
    const client = new Anthropic({ apiKey, timeout: 20_000, maxRetries: 0 });
    const out: string[] = [];
    for await (const m of client.models.list({ limit: 100 })) out.push(m.id);
    return out;
  }
  if (id === "openai") {
    const res = await fetch(`${OPENAI_BASE()}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: sig });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const d = (await res.json()) as { data?: { id: string }[] };
    return (d.data ?? []).map((m) => m.id).filter((m) => /^(gpt|o\d|chatgpt)/.test(m)).sort();
  }
  const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, { headers: { "x-goog-api-key": apiKey }, signal: sig });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const d = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  return (d.models ?? []).filter((m) => m.supportedGenerationMethods?.includes("generateContent")).map((m) => m.name.replace(/^models\//, "")).filter((m) => m.startsWith("gemini")).sort();
}
