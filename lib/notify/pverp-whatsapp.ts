// WhatsApp through PVERP (WHATSAPP_PROVIDER=pverp): the portal asks PVERP to send the message, with the same base
// address and API token as the rest of the PVERP link (Design requests → ERP connection):
//   POST {PVERP base URL}/api/external/evergreen-design/messages/whatsapp
//   Authorization: Bearer <PVERP API token>, Content-Type: application/json
//   { "to": "+91…", "template": "otp", "text": "…", "params": [name, code, minutes] }
// One-time codes go as template "otp" with params [salutation + name (or "Customer"), code, minutes valid]; any other
// message goes with its own template key, its full text and its params. A 2xx answer is "sent"; anything else is
// "failed" with PVERP's answer kept. The call is in the API log, with the code replaced by dots.
import type { ErpClient } from "@prisma/client";
import { db } from "@/lib/db";
import { decryptKey } from "@/lib/ai/settings";
import { erpFetch, hideSecrets } from "@/lib/erp/apilog";
import { pverpHeaders, resolveUrl } from "@/lib/erp/pverp";
import { normaliseMobile } from "@/lib/validation";
import type { SendResult, WhatsAppMessage, WhatsAppProvider } from "./types";

export const PVERP_WHATSAPP_PATH = "/api/external/evergreen-design/messages/whatsapp";
export const PVERP_WA_TIMEOUT_MS = 15_000;

/** A connection that may send: active, not a sandbox (evg_test_…) key, a base address and a readable PVERP token. */
export function canSendThrough(c: Pick<ErpClient, "active" | "apiKeyPrefix" | "baseUrl" | "erpTokenEnc">): boolean {
  if (!c.active || c.apiKeyPrefix.startsWith("evg_test_") || !c.erpTokenEnc) return false;
  if (!c.baseUrl && !process.env.PVERP_BASE_URL) return false;
  try { return !!decryptKey(c.erpTokenEnc); } catch { return false; } // SESSION_SECRET changed: the token must be entered again
}

/** Set by the admin's switch: the connection it was switched on for (WHATSAPP_PVERP_CLIENT in the runtime config). */
export const PIN_KEY = "WHATSAPP_PVERP_CLIENT";

/**
 * The connection PVERP WhatsApp goes through, or null: the one the switch was turned on for while it qualifies (none
 * when it no longer does, so messages never go to another connection unasked); with no such choice, the oldest one
 * that qualifies.
 */
export async function pverpWhatsAppClient(o: { anyEligible?: boolean } = {}): Promise<ErpClient | null> {
  const pin = o.anyEligible ? "" : process.env[PIN_KEY]?.trim();
  const list = await db.erpClient.findMany({ where: { active: true, erpTokenEnc: { not: null }, ...(pin ? { id: pin } : {}) }, orderBy: { createdAt: "asc" } });
  return list.find(canSendThrough) ?? null;
}

/** The JSON PVERP is sent for one message. */
export function pverpWhatsAppBody(m: WhatsAppMessage): { to: string; template: string; text: string; params: string[] } {
  const to = normaliseMobile(m.to);
  if (!to) throw new Error(`Not a mobile number: ${m.to.replace(/\d(?=\d{2})/g, "•")}`);
  const text = m.text + (m.document ? `\n${m.document.filename}: ${m.document.url}` : "");
  if (m.otp) return { to, template: "otp", text, params: [m.otp.name.trim() || "Customer", m.otp.code, String(m.otp.minutes)] };
  return { to, template: m.template, text, params: m.params };
}

/** Sends one message through a given connection; the answer as PVERP gave it (for the admin's test button too). */
export async function sendThroughPverp(c: ErpClient, m: WhatsAppMessage, what = "WhatsApp message"): Promise<{ status: number; ok: boolean; text: string; url: string }> {
  const url = resolveUrl(c, PVERP_WHATSAPP_PATH)!;
  const body = JSON.stringify(pverpWhatsAppBody(m));
  const hide = m.otp ? [m.otp.code] : [];
  const r = await erpFetch(c, url, {
    method: "POST", body, timeoutMs: PVERP_WA_TIMEOUT_MS,
    headers: { "content-type": "application/json", accept: "application/json", "user-agent": "EvergreenDesignPortal/1 (whatsapp)", ...pverpHeaders(c, url, body) },
  }, { what, hide, maxBytes: 200_000 });
  return { status: r.status, ok: r.status >= 200 && r.status < 300, text: hideSecrets(r.text, hide), url };
}

export class PverpWhatsApp implements WhatsAppProvider {
  name = "pverp";
  async send(m: WhatsAppMessage): Promise<SendResult> {
    const c = await pverpWhatsAppClient();
    if (!c) throw new Error("WhatsApp through PVERP: no active PVERP connection with a base URL and PVERP's API token");
    const hide = m.otp ? [m.otp.code] : [];
    let r;
    try {
      r = await sendThroughPverp(c, m, m.otp ? `WhatsApp code (${m.template})` : `WhatsApp: ${m.template}`);
    } catch (e) {
      const msg = e instanceof Error ? (e.name === "TimeoutError" ? `no answer within ${PVERP_WA_TIMEOUT_MS / 1000} seconds` : e.message) : String(e);
      throw new Error(hideSecrets(`PVERP WhatsApp: ${msg}`, hide));
    }
    if (!r.ok) throw new Error(`PVERP WhatsApp: HTTP ${r.status}: ${r.text.slice(0, 300) || "(empty answer)"}`);
    let id: string | undefined;
    try {
      const j = JSON.parse(r.text) as Record<string, unknown>;
      const v = j.messageId ?? j.id ?? (j.data as Record<string, unknown> | undefined)?.messageId ?? (j.data as Record<string, unknown> | undefined)?.id;
      if (typeof v === "string" || typeof v === "number") id = String(v).slice(0, 190);
    } catch { /* not JSON: still sent */ }
    return { providerMessageId: id ?? `pverp-${Date.now()}` };
  }
}
