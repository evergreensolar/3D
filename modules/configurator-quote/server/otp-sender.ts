// OTP sender adapter. The default sends through the portal's notify layer (lib/notify/otp): WhatsApp to the
// mobile and email when the customer gave one — never SMS. Providers are chosen by env vars (Meta WhatsApp Cloud
// API / webhook, SMTP; console in dev).
// To plug in another provider for quotes only, implement OtpSender and register it with setOtpSender().
import { sendCode } from "@/lib/notify/otp";
import type { Rendered } from "@/lib/notify/templates";

/** Kept for older callers; codes always go by WhatsApp (+ email), whatever is passed. */
export type OtpChannel = "SMS" | "WHATSAPP";

export interface OtpSender {
  readonly name: string;
  /** Sends the rendered OTP message. Throw (or return ok:false) when it could not be sent. */
  send(o: { to: string; email?: string | null; code: string; channel: OtpChannel; rendered: Rendered; name?: string; minutes?: number }): Promise<{ ok: boolean; error?: string; channels?: string[] }>;
}

/** Default: lib/notify (logged in the Notification table; prints to the server console with *_PROVIDER=console). */
export const notifyOtpSender: OtpSender = {
  name: "notify",
  async send({ to, email, code, rendered, name, minutes }) {
    const r = await sendCode({ template: "quote_otp", rendered, code, name: name ?? rendered.params[0] ?? "Customer", minutes: minutes ?? Number(rendered.params[2] ?? 10), mobile: to, email });
    return { ok: r.ok, error: r.error, channels: r.channels };
  },
};

/** Dev/test sender that only records codes in memory. */
export const memoryOtpSender: OtpSender & { sent: { to: string; code: string }[] } = {
  name: "memory",
  sent: [],
  async send({ to, code }) { this.sent.push({ to, code }); return { ok: true }; },
};

const g = globalThis as unknown as { __cqOtpSender?: OtpSender };
export const otpSender = (): OtpSender => g.__cqOtpSender ?? notifyOtpSender;
export const setOtpSender = (s: OtpSender) => { g.__cqOtpSender = s; };
