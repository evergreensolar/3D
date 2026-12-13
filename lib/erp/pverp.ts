// How the portal reaches PVERP: its base address (the only thing that changes when PVERP moves, e.g. from an ngrok
// tunnel to its live server), PVERP's own API token, and the time-limited test mode used while PVERP is being built.
import type { ErpClient } from "@prisma/client";
import { decryptKey, encryptKey } from "@/lib/ai/settings";
import { signatureHeaders } from "./sign";

/** Where PVERP answers one design request with its whole site survey, under the base address. */
export const DEFAULT_SURVEY_PATH = "/api/external/evergreen-design/requests/{designId}";

type Base = Pick<ErpClient, "baseUrl">;

/** True while test mode is on: calls in need only the API key, and calls out may go to any https host. */
export const testOpen = (c: Partial<Pick<ErpClient, "testOpenUntil">> | null | undefined, now = new Date()) => !!c?.testOpenUntil && c.testOpenUntil > now;

/** A URL as saved: full ("https://…"), or a path ("/…") under the base address; `fallbackPath` when empty. */
export function resolveUrl(c: Base, value: string | null | undefined, fallbackPath?: string): string | null {
  const v = (value ?? "").trim() || fallbackPath || "";
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v;
  if (!v.startsWith("/") || !c.baseUrl) return null;
  return c.baseUrl.replace(/\/+$/, "") + v;
}

/** {designId} and {erpSurveyId} filled in; with neither, the ERP's survey id is added at the end (older setups). */
export function fillIds(template: string, ids: { designId: string; erpSurveyId: string }): string {
  if (!/\{(designId|erpSurveyId)\}/.test(template)) return `${template.replace(/\/+$/, "")}/${encodeURIComponent(ids.erpSurveyId)}`;
  return template.replaceAll("{designId}", encodeURIComponent(ids.designId)).replaceAll("{erpSurveyId}", encodeURIComponent(ids.erpSurveyId));
}

/** Headers on every call to PVERP: our signature, PVERP's token when set, and the flag ngrok tunnels want. */
export function pverpHeaders(c: Pick<ErpClient, "signingSecret" | "erpTokenEnc">, url: string, body = ""): Record<string, string> {
  const h: Record<string, string> = { ...signatureHeaders(c.signingSecret, body) };
  if (c.erpTokenEnc) {
    try { h.Authorization = `Bearer ${decryptKey(c.erpTokenEnc)}`; } catch { /* SESSION_SECRET changed: token must be entered again */ }
  }
  try { if (/(^|\.)ngrok(-free)?\.(app|io|dev)$/i.test(new URL(url).hostname)) h["ngrok-skip-browser-warning"] = "1"; } catch { /* bad URL fails later */ }
  return h;
}

export const sealToken = (t: string) => ({ erpTokenEnc: encryptKey(t), erpTokenLast4: t.slice(-4) });
