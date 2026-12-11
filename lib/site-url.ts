// The site's public address (links in WhatsApp / e-mail / PDFs, the ERP API URLs, SSO links, webhooks).
// An admin can set it on the ERP connection page (AppSetting "siteUrl"); that wins over the APP_URL
// environment variable, so moving to a new domain needs no hosting change. Kept in memory for the
// synchronous `env.appUrl`, loaded at server start and on every save.
import { z } from "zod";

const KEY = "siteUrl";
const g = globalThis as unknown as { __evgSiteUrl?: string | null };

/** Admin override, or null (then APP_URL is used). */
export const siteUrlOverride = () => g.__evgSiteUrl ?? null;

/** https://host[:port] only: no path, query, credentials or wildcard. http only for localhost. */
export const siteUrlSchema = z.string().trim().max(200).transform((s, ctx) => {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { ctx.addIssue({ code: "custom", message: "Enter a web address like https://design.example.com" }); return z.NEVER; }
  const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
  if ((u.protocol !== "https:" && !(local && u.protocol === "http:")) || u.username || u.password || !u.hostname.includes(".") && !local) {
    ctx.addIssue({ code: "custom", message: "Use an https:// address with a real domain" }); return z.NEVER;
  }
  return u.origin;
});

export async function loadSiteUrl() {
  const { db } = await import("@/lib/db");
  const row = await db.appSetting.findUnique({ where: { key: KEY } }).catch(() => null);
  const v = siteUrlSchema.safeParse((row?.value as { url?: string } | null)?.url ?? "");
  g.__evgSiteUrl = v.success ? v.data : null;
  return g.__evgSiteUrl;
}

/** Saves (or with null clears) the admin's site address. */
export async function saveSiteUrl(url: string | null) {
  const { db } = await import("@/lib/db");
  if (url === null) { await db.appSetting.deleteMany({ where: { key: KEY } }); g.__evgSiteUrl = null; return null; }
  const v = siteUrlSchema.parse(url);
  await db.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: { url: v } }, update: { value: { url: v } } });
  g.__evgSiteUrl = v;
  return v;
}

/** The address the browser used for this request (for showing "you are on …"), or null. */
export function requestOrigin(h: { get(n: string): string | null }) {
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  if (!host || host.startsWith("0.0.0.0")) return null;
  const proto = (h.get("x-forwarded-proto") ?? "https").split(",")[0].trim();
  try { return new URL(`${proto}://${host}`).origin; } catch { return null; }
}
