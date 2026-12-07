// OTP sender adapter. The default sends through the portal's notify layer (lib/notify), which already has
// console (dev), MSG91 / Twilio SMS and Meta WhatsApp Cloud API / webhook providers chosen by env vars.
// To plug in another provider for quotes only, implement OtpSender and register it with setOtpSender().
import "server-only";
import { dispatch } from "@/lib/notify";
import type { Rendered } from "@/lib/notify/templates";

export type OtpChannel = "SMS" | "WHATSAPP";

export interface OtpSender {
  readonly name: string;
  /** Sends the rendered OTP message. Throw (or return ok:false) when it could not be sent. */
  send(o: { to: string; code: string; channel: OtpChannel; rendered: Rendered }): Promise<{ ok: boolean; error?: string }>;
}

/** Default: lib/notify (logged in the Notification table; prints to the server console with *_PROVIDER=console). */
export const notifyOtpSender: OtpSender = {
  name: "notify",
  async send({ to, code, channel, rendered }) {
    const [r] = await dispatch({ template: "quote_otp", rendered, channels: [channel], to: { mobile: to }, vars: { code } });
    return r ? { ok: r.ok, error: r.error } : { ok: false, error: "No recipient" };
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
