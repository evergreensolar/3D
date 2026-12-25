// Admin: change an ERP connection (PATCH) or issue a new key / secret (POST { rotate: "key" | "secret" }).
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { hashKey, isTestKey, newApiKey, newSecret } from "@/lib/erp/sign";
import { syncClient } from "@/lib/erp/sales";
import type { Prisma } from "@prisma/client";
import { badIpEntries, cleanDomain, tooBroadFileHost, urlBlocked } from "@/lib/erp/guard";
import { pverpHeaders, resolveUrl, sealToken } from "@/lib/erp/pverp";
import { erpFetch } from "@/lib/erp/apilog";
import { sendThroughPverp } from "@/lib/notify/pverp-whatsapp";
import { normaliseMobile } from "@/lib/validation";
import { overLimit } from "@/lib/ratelimit";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

const patch = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  webhookUrl: z.string().trim().max(1000).refine((v) => v === "" || /^\/[^\s]*$/.test(v) || /^https?:\/\/[^\s]+$/.test(v)).optional(),
  statusEvents: z.boolean().optional(),
  usersUrl: z.string().trim().max(1000).refine((v) => v === "" || /^\/[^\s]*$/.test(v) || /^https?:\/\/[^\s]+$/.test(v)).optional(),
  /** Where one site survey is read for a design request; {erpSurveyId} is replaced (or the id is added at the end). */
  surveyUrl: z.string().trim().max(1000).refine((v) => v === "" || /^\/[^\s]*$/.test(v) || /^https?:\/\/[^\s]+$/.test(v)).optional(),
  active: z.boolean().optional(),
  /** Lock to PVERP: its domain (every address called and every file link must be on it), more file hosts, caller addresses. */
  allowedDomain: z.string().trim().max(253).optional(),
  fileHosts: z.string().trim().max(2000).optional(),
  allowedIps: z.string().trim().max(4000).optional(),
  ipLock: z.boolean().optional(),
  /** PVERP's base address; URLs above that start with "/" are read from it. */
  baseUrl: z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(v)).optional(),
  /** PVERP's own API token for the portal's calls (stored encrypted); "" keeps the saved one. */
  erpToken: z.string().trim().max(500).optional(),
  clearErpToken: z.boolean().optional(),
  signToPverp: z.boolean().optional(),
  progressEvents: z.boolean().optional(),
  /** Test mode: 0 switches it off, otherwise open for this many days. */
  testOpenDays: z.number().int().min(0).max(30).optional(),
});

async function admin() {
  const u = await getTeamUser();
  return u && u.role === "ADMIN" ? u : null;
}

export async function PATCH(req: Request, { params }: { params: Promise<{ cid: string }> }) {
  if (!(await admin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = patch.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Check the webhook / sales-team / site-survey URL and the lock fields" }, { status: 400 });
  const { webhookUrl, usersUrl, surveyUrl, allowedDomain, fileHosts, allowedIps, baseUrl, erpToken, clearErpToken, testOpenDays, ...rest } = p.data;
  const id = (await params).cid;
  const cur = await db.erpClient.findUnique({ where: { id } });
  if (!cur) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const data: Prisma.ErpClientUpdateInput = { ...rest };
  if (webhookUrl !== undefined) data.webhookUrl = webhookUrl || null;
  if (usersUrl !== undefined) data.usersUrl = usersUrl || null;
  if (surveyUrl !== undefined) data.surveyUrl = surveyUrl || null;
  if (baseUrl !== undefined) data.baseUrl = baseUrl.replace(/\/+$/, "") || null;
  if (erpToken) Object.assign(data, sealToken(erpToken));
  if (clearErpToken) Object.assign(data, { erpTokenEnc: null, erpTokenLast4: null });
  if (testOpenDays !== undefined) data.testOpenUntil = testOpenDays ? new Date(Date.now() + testOpenDays * 86_400_000) : null;
  if (allowedDomain !== undefined) {
    const d = allowedDomain ? cleanDomain(allowedDomain) : null;
    if (allowedDomain && !d) return NextResponse.json({ error: "PVERP's domain: write it like pverp.com" }, { status: 400 });
    data.allowedDomain = d;
  }
  if (fileHosts !== undefined) {
    const list = fileHosts.split(/[\s,;]+/).filter(Boolean);
    const bad = list.filter((h) => !cleanDomain(h));
    if (bad.length) return NextResponse.json({ error: `Not a host name: ${bad.slice(0, 3).join(", ")}` }, { status: 400 });
    const wide = list.map((h) => cleanDomain(h)!).filter(tooBroadFileHost);
    if (wide.length) return NextResponse.json({ error: `Too wide: ${wide.slice(0, 3).join(", ")} would let in anyone's files. Add PVERP's own bucket host, e.g. pverp.s3.ap-south-1.amazonaws.com or <account>.r2.cloudflarestorage.com` }, { status: 400 });
    data.fileHosts = list.map((h) => cleanDomain(h)).join("\n") || null;
  }
  if (allowedIps !== undefined) {
    const bad = badIpEntries(allowedIps);
    if (bad.length) return NextResponse.json({ error: `Not an address or range: ${bad.slice(0, 3).join(", ")}` }, { status: 400 });
    data.allowedIps = allowedIps.split(/[\s,;]+/).filter(Boolean).join("\n") || null;
  }
  // With a domain set, every address the portal calls must be on it.
  const next = { ...cur, ...(data as Partial<typeof cur>) };
  for (const [label, u] of [["PVERP base URL", next.baseUrl], ["Webhook URL", next.webhookUrl], ["Sales-team URL", next.usersUrl], ["Site-survey URL", next.surveyUrl]] as const) {
    const full = u ? resolveUrl(next, u) : null;
    const why = full ? urlBlocked(next, full.replace(/\{\w+\}/g, "x")) : null;
    if (why) return NextResponse.json({ error: `${label}: ${why}` }, { status: 400 });
  }
  if (next.ipLock && !next.allowedIps && !next.allowedDomain) return NextResponse.json({ error: "To accept calls only from PVERP, enter PVERP's domain or its server addresses first" }, { status: 400 });
  await db.erpClient.update({ where: { id }, data });
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request, { params }: { params: Promise<{ cid: string }> }) {
  const me = await admin();
  if (!me) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const { rotate, action, to } = (await req.json().catch(() => ({}))) as { rotate?: string; action?: string; to?: unknown };
  const id = (await params).cid;
  if (action === "testWhatsApp") {
    // A test text (not a code) through PVERP's WhatsApp API with this connection's base URL and token; PVERP's answer as it came.
    if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
    const mobile = normaliseMobile(String(to ?? ""));
    if (!mobile) return NextResponse.json({ error: "Enter a 10-digit mobile number (or +country code)" }, { status: 400 });
    if (overLimit(`wa-test:${me.id}`, 10, 600_000)) return NextResponse.json({ error: "Too many test messages. Wait 10 minutes." }, { status: 429 });
    const c = await db.erpClient.findUnique({ where: { id } });
    if (!c) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!c.erpTokenEnc) return NextResponse.json({ error: "Save PVERP's API token on this connection first" }, { status: 400 });
    const text = "This is a test message from the Evergreen Solar Design Portal, sent through PVERP. No reply is needed. — Team Evergreen Solar";
    try {
      const r = await sendThroughPverp(c, { to: mobile, template: "test", text, params: [] }, "WhatsApp test message");
      return NextResponse.json({ ok: r.ok, status: r.status, url: r.url, said: r.text.slice(0, 1000) || "(empty answer)" });
    } catch (e) {
      return NextResponse.json({ ok: false, status: null, url: null, said: (e as Error).message });
    }
  }
  if (action === "testPverp") {
    // Reads PVERP's design-request list once with the saved base URL and token, and says what PVERP answered.
    const c = await db.erpClient.findUnique({ where: { id } });
    if (!c) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const url = resolveUrl(c, "/api/external/evergreen-design/requests?limit=1")!;
    try {
      const r = await erpFetch(c, url, { headers: { accept: "application/json", "user-agent": "EvergreenDesignPortal/1 (connection test)", ...pverpHeaders(c, url) } }, { what: "Connection test", maxBytes: 200_000 });
      const html = /^\s*</.test(r.text) ? r.text.match(/ERR_NGROK_\d+/)?.[0] ?? "a web page, not JSON" : null;
      return NextResponse.json({ ok: r.ok && !html, status: r.status, url, said: html ? `PVERP answered ${html}` : r.text.slice(0, 300) });
    } catch (e) {
      return NextResponse.json({ ok: false, status: null, url, said: (e as Error).message });
    }
  }
  if (action === "syncUsers") {
    const c = await db.erpClient.findUnique({ where: { id } });
    if (!c) return NextResponse.json({ error: "Not found" }, { status: 404 });
    try { return NextResponse.json(await syncClient(c)); } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 502 }); }
  }
  if (rotate === "key") {
    const c = await db.erpClient.findUnique({ where: { id }, select: { apiKeyPrefix: true } });
    if (!c) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const key = newApiKey(isTestKey(c.apiKeyPrefix)); // a sandbox connection stays a sandbox
    await db.erpClient.update({ where: { id }, data: { apiKeyHash: hashKey(key), apiKeyPrefix: key.slice(0, 13) } });
    return NextResponse.json({ apiKey: key });
  }
  if (rotate === "secret") {
    // the old secret keeps working on calls in for 24 hours (or until the next rotation), so PVERP can switch over
    const c = await db.erpClient.findUnique({ where: { id }, select: { signingSecret: true } });
    if (!c) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const secret = newSecret();
    const until = new Date(Date.now() + 24 * 3600_000);
    await db.erpClient.update({ where: { id }, data: { signingSecret: secret, prevSigningSecret: c.signingSecret, prevSecretUntil: until } });
    return NextResponse.json({ signingSecret: secret, previousValidUntil: until.toISOString() });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
