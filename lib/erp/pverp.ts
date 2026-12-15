// How the portal reaches PVERP: its base address (the only thing that changes when PVERP moves, e.g. from an ngrok
// tunnel to its live server), PVERP's own API token, and the time-limited test mode used while PVERP is being built.
import type { ErpClient } from "@prisma/client";
import { decryptKey, encryptKey } from "@/lib/ai/settings";
import { signatureHeaders } from "./sign";

/** PVERP's address until one is entered on the ERP connection page (PVERP_BASE_URL on the server overrides it). */
export const DEFAULT_PVERP_BASE = "https://20b4-2405-201-801a-9845-1d98-bb2e-88a7-62ed.ngrok-free.app";
export const baseOf = (c: Base) => (c.baseUrl || process.env.PVERP_BASE_URL || DEFAULT_PVERP_BASE).replace(/\/+$/, "");

/** Where PVERP answers one design request with its whole site survey, under the base address. */
export const DEFAULT_SURVEY_PATH = "/api/external/evergreen-design/requests/{designId}";
/** Where the approved design goes (multipart: `data` JSON + `designFiles`), under the same PVERP address. */
export const DESIGN_PUSH_PATH = "/api/external/evergreen-design/requests/{designId}/design";

type Base = Pick<ErpClient, "baseUrl">;

/** True while test mode is on: calls in need only the API key, and calls out may go to any https host. */
export const testOpen = (c: Partial<Pick<ErpClient, "testOpenUntil">> | null | undefined, now = new Date()) => !!c?.testOpenUntil && c.testOpenUntil > now;

/** A URL as saved: full ("https://…"), or a path ("/…") under the base address; `fallbackPath` when empty. */
export function resolveUrl(c: Base, value: string | null | undefined, fallbackPath?: string): string | null {
  const v = (value ?? "").trim() || fallbackPath || "";
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v;
  if (!v.startsWith("/")) return null;
  return baseOf(c) + v;
}

/** {designId} and {erpSurveyId} filled in; with neither, the ERP's survey id is added at the end (older setups). */
export function fillIds(template: string, ids: { designId: string; erpSurveyId: string }): string {
  if (!/\{(designId|erpSurveyId)\}/.test(template)) return `${template.replace(/\/+$/, "")}/${encodeURIComponent(ids.erpSurveyId)}`;
  return template.replaceAll("{designId}", encodeURIComponent(ids.designId)).replaceAll("{erpSurveyId}", encodeURIComponent(ids.erpSurveyId));
}

/** Headers on every call to PVERP: our signature, PVERP's token when set, and the flag ngrok tunnels want. */
export function pverpHeaders(c: Pick<ErpClient, "signingSecret" | "erpTokenEnc"> & Partial<Pick<ErpClient, "signToPverp">>, url: string, body = ""): Record<string, string> {
  // PVERP's token is how PVERP knows the portal; our signature goes along only when asked (or with no token).
  const h: Record<string, string> = !c.erpTokenEnc || c.signToPverp ? { ...signatureHeaders(c.signingSecret, body) } : {};
  if (c.erpTokenEnc) {
    // an API key never holds spaces: one pasted across a line break ("…54e6 7ec4…") is joined again, also for tokens saved before
    try { h.Authorization = `Bearer ${cleanToken(decryptKey(c.erpTokenEnc))}`; } catch { /* SESSION_SECRET changed: token must be entered again */ }
  }
  try { if (/(^|\.)ngrok(-free)?\.(app|io|dev)$/i.test(new URL(url).hostname)) h["ngrok-skip-browser-warning"] = "1"; } catch { /* bad URL fails later */ }
  return h;
}

/** PVERP's token without the spaces and line breaks copying it from a message or PDF can add. */
export const cleanToken = (t: string) => t.replace(/[\s\u200b-\u200d\ufeff]+/g, "");
export const sealToken = (raw: string) => { const t = cleanToken(raw); return { erpTokenEnc: encryptKey(t), erpTokenLast4: t.slice(-4) }; };
