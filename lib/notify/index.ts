import type { Channel } from "@prisma/client";
import { db } from "@/lib/db";
import { smsProvider, whatsappProvider, emailProvider } from "./providers";
import type { Rendered } from "./templates";

export interface Recipient {
  mobile?: string | null;
  email?: string | null;
}

export interface DispatchOptions {
  projectId?: string;
  template: string;
  rendered: Rendered;
  channels: Channel[];
  to: Recipient;
  vars?: Record<string, string>;
  document?: { url: string; filename: string; content?: Buffer };
  /** A one-time code: providers that know an "otp" template (PVERP) use it; never logged in plain text by them. */
  otp?: { name: string; code: string; minutes: number };
}

export interface DispatchResult {
  channel: Channel;
  ok: boolean;
  error?: string;
  notificationId: string;
}

/**
 * SMS is switched off: the portal talks to people on WhatsApp and email only. A request for SMS goes on WhatsApp
 * instead (to the same mobile). SMS_ENABLED=1 brings SMS back for ordinary messages — never for codes, which
 * lib/notify/otp always sends by WhatsApp and email.
 */
export const smsEnabled = () => process.env.SMS_ENABLED === "1" || process.env.SMS_ENABLED === "true";
export function allowedChannels(channels: Channel[]): Channel[] {
  const out = channels.map((c) => (c === "SMS" && !smsEnabled() ? "WHATSAPP" : c));
  return out.filter((c, i) => out.indexOf(c) === i);
}

/** Sends one rendered template over the requested channels and logs each attempt in `Notification`. */
export async function dispatch(o: DispatchOptions): Promise<DispatchResult[]> {
  const results: DispatchResult[] = [];
  for (const channel of allowedChannels(o.channels)) {
    const to = channel === "EMAIL" ? o.to.email : o.to.mobile;
    if (!to) continue;
    const sms = channel === "SMS" ? smsProvider() : null;
    const wa = channel === "WHATSAPP" ? whatsappProvider() : null;
    const mail = channel === "EMAIL" ? emailProvider() : null;
    const provider = (sms ?? wa ?? mail)!;
    const n = await db.notification.create({
      data: { projectId: o.projectId, channel, provider: provider.name, to, template: o.template, body: o.rendered.text },
    });
    try {
      let r;
      if (channel === "SMS") {
        r = await sms!.send({ to, text: o.rendered.text, template: o.template, vars: o.vars });
      } else if (channel === "WHATSAPP") {
        r = await wa!.send({
          to, text: o.rendered.text, template: o.template, params: o.rendered.params,
          document: o.document ? { url: o.document.url, filename: o.document.filename } : undefined,
          otp: o.otp,
        });
      } else {
        r = await mail!.send({
          to, subject: o.rendered.subject, text: o.rendered.text,
          attachments: o.document?.content ? [{ filename: o.document.filename, content: o.document.content, contentType: "application/pdf" }] : undefined,
        });
      }
      await db.notification.update({ where: { id: n.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: r.providerMessageId } });
      results.push({ channel, ok: true, notificationId: n.id });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await db.notification.update({ where: { id: n.id }, data: { status: "FAILED", error } });
      results.push({ channel, ok: false, error, notificationId: n.id });
    }
  }
  return results;
}
