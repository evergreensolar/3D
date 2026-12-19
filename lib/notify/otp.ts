// One-time codes go out by WhatsApp (to the mobile number) and by email (when there is an address) — never by SMS.
// Every code in the portal uses this: customer design links, approval, quotation links, field engineers and the
// team's "forgot password".
import type { Channel } from "@prisma/client";
import { dispatch } from "./index";
import type { Rendered } from "./templates";

/** A real WhatsApp provider is set (not the console, which only prints to the server log). */
export const whatsappConnected = () => { const p = process.env.WHATSAPP_PROVIDER; return !!p && p !== "console"; };
/** A real email provider (SMTP) is set. */
export const emailConnected = () => { const p = process.env.EMAIL_PROVIDER; return !!p && p !== "console"; };

/** Whether a code can reach this person at all (WhatsApp to the mobile, or email to the address). */
export const codeCanReach = (to: { mobile?: string | null; email?: string | null }) =>
  (whatsappConnected() && !!to.mobile) || (emailConnected() && !!to.email);

/** The code used while nothing can deliver one (team, customers, survey confirmation). */
export const FIXED_CODE = "111222";

/**
 * While nothing real is connected (WhatsApp and email both on the console), a customer code could never arrive, so
 * it is fixed at 111222 (was 000000). OTP_FIXED_CODE=off disables that; another 6-digit value replaces it. As soon as WhatsApp (or
 * email, for someone with an address) is connected, codes are random.
 */
export function fixedOtpCode(to: { mobile?: string | null; email?: string | null } = {}): string | null {
  const v = process.env.OTP_FIXED_CODE;
  if (v === "off") return null;
  if (v && /^\d{6}$/.test(v)) return v;
  return codeCanReach(to) ? null : FIXED_CODE;
}

/** Sends a code by WhatsApp and email (whichever the person has). ok when at least one went out. */
export async function sendCode(o: { template: string; rendered: Rendered; code: string; mobile?: string | null; email?: string | null; projectId?: string }) {
  const channels: Channel[] = [...(o.mobile ? (["WHATSAPP"] as const) : []), ...(o.email ? (["EMAIL"] as const) : [])];
  if (!channels.length) return { ok: false, channels: [] as Channel[], error: "No WhatsApp number or email to send the code to" };
  const res = await dispatch({ projectId: o.projectId, template: o.template, rendered: o.rendered, channels, to: { mobile: o.mobile, email: o.email }, vars: { code: o.code } });
  const sent = res.filter((r) => r.ok).map((r) => r.channel);
  return { ok: sent.length > 0, channels: sent, error: sent.length ? undefined : res[0]?.error ?? "Not sent" };
}

/** "WhatsApp" / "WhatsApp and email" — where a code went, for the person's screen. */
export const sentTo = (ch: Channel[]) => ch.map((c) => (c === "WHATSAPP" ? "WhatsApp" : c === "EMAIL" ? "email" : "SMS")).join(" and ");
