// One-time codes go out by WhatsApp (to the mobile number) and by email (when there is an address) — never by SMS.
// Every code in the portal uses this: customer design links, approval, quotation links, field engineers and the
// team's "forgot password". The master test code (lib/auth/master-otp.ts) is not one of these: it only confirms a
// survey on the phone app, and no sign-in or forgot-password path accepts it.
import type { Channel } from "@prisma/client";
import { envCode, isRetiredCode, testCode } from "@/lib/auth/test-code";
import { dispatch } from "./index";
import type { Rendered } from "./templates";

/**
 * A real WhatsApp provider is set (not the console, which only prints to the server log). "pverp" (WhatsApp through
 * PVERP) counts as connected as long as it is chosen, like meta or webhook, even while its PVERP connection does not
 * qualify (then sending fails and the admin page says NOT READY). It never falls back to "not connected": that would
 * quietly bring back the fixed code for site engineers' sign-in and mobile-only sign-in for customers.
 */
export const whatsappConnected = () => { const p = process.env.WHATSAPP_PROVIDER; return !!p && p !== "console"; };

/** Kept for callers that await it before making or checking a code; nothing to wait for (see whatsappConnected). */
export async function channelsReady(): Promise<void> {}
/** A real email provider (SMTP) is set. */
export const emailConnected = () => { const p = process.env.EMAIL_PROVIDER; return !!p && p !== "console"; };

/** Whether a code can reach this person at all (WhatsApp to the mobile, or email to the address). */
export const codeCanReach = (to: { mobile?: string | null; email?: string | null }) =>
  (whatsappConnected() && !!to.mobile) || (emailConnected() && !!to.email);

/**
 * While nothing real is connected (WhatsApp and email both on the console), a customer code could never arrive, so
 * it is the shared code an admin sets on Team → Users (lib/auth/test-code.ts). OTP_FIXED_CODE=off disables that; another 6-digit value replaces it. As soon as WhatsApp (or
 * email, for someone with an address) is connected, codes are random.
 */
export async function fixedOtpCode(to: { mobile?: string | null; email?: string | null } = {}): Promise<string | null> {
  const v = process.env.OTP_FIXED_CODE?.trim();
  if (v === "off") return null;
  return envCode(v) ?? (codeCanReach(to) ? null : testCode());
}

/** The name in a code message: "Mr. Amit Roy" etc., or "Customer" (in place of "Sir/Ma'am" when no salutation is set). */
export const otpName = (address: string) => (!address.trim() || address === "Sir/Ma'am" ? "Customer" : address.trim());

/** The fixed value itself (OTP_FIXED_CODE when it is 6 digits, else the shared code), or null when OTP_FIXED_CODE=off. */
export async function fixedCodeValue(): Promise<string | null> {
  const v = process.env.OTP_FIXED_CODE?.trim();
  return v === "off" ? null : envCode(v) ?? testCode();
}

/**
 * For signing in (site engineers): the fixed code only while NO channel can reach the person at all (else they could
 * never sign in). Unlike fixedOtpCode, a 6-digit OTP_FIXED_CODE does not make it fixed once WhatsApp or email can reach them.
 */
export async function fixedLoginCode(to: { mobile?: string | null; email?: string | null }): Promise<string | null> {
  return codeCanReach(to) ? null : fixedOtpCode(to);
}

/** A random 6-digit code that is never the shared code (`avoid`: fixedCodeValue(), testCode()). */
export function randomCode(rand: (min: number, max: number) => number, avoid: (string | null | undefined)[] = []): string {
  const no = new Set([...avoid].filter(Boolean) as string[]);
  for (;;) {
    const c = String(rand(0, 1_000_000)).padStart(6, "0");
    if (!no.has(c) && !isRetiredCode(c)) return c;
  }
}

/**
 * Sends a code by WhatsApp and email (whichever the person has). ok when at least one went out. `name` (salutation +
 * name, or "Customer") and `minutes` (how long the code is valid in this flow) go to providers with an "otp"
 * template (WhatsApp through PVERP: params [name, code, minutes]).
 */
export async function sendCode(o: { template: string; rendered: Rendered; code: string; name: string; minutes: number; mobile?: string | null; email?: string | null; projectId?: string }) {
  const channels: Channel[] = [...(o.mobile ? (["WHATSAPP"] as const) : []), ...(o.email ? (["EMAIL"] as const) : [])];
  if (!channels.length) return { ok: false, channels: [] as Channel[], error: "No WhatsApp number or email to send the code to" };
  const res = await dispatch({
    projectId: o.projectId, template: o.template, rendered: o.rendered, channels, to: { mobile: o.mobile, email: o.email }, vars: { code: o.code },
    otp: { name: o.name.trim() || "Customer", code: o.code, minutes: o.minutes },
  });
  const sent = res.filter((r) => r.ok).map((r) => r.channel);
  return { ok: sent.length > 0, channels: sent, error: sent.length ? undefined : res[0]?.error ?? "Not sent" };
}

/** "WhatsApp" / "WhatsApp and email" — where a code went, for the person's screen. */
export const sentTo = (ch: Channel[]) => ch.map((c) => (c === "WHATSAPP" ? "WhatsApp" : c === "EMAIL" ? "email" : "SMS")).join(" and ");
