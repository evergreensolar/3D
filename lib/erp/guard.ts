// Lock to PVERP: the portal talks to PVERP and to nobody else.
//  - Out: every address the portal calls (webhook, site-survey, sales-team URL) and every file link it opens or
//    shows must be on the connection's domain (or a subdomain), or on one of the extra file hosts.
//  - In: with the address lock on, a call is accepted only from the listed addresses / ranges, or from an address
//    that PVERP's own host names point to. The API key and the signature are still checked on every call.
import { lookup } from "node:dns/promises";
import net from "node:net";
import type { ErpClient } from "@prisma/client";
import { resolveUrl, testOpen } from "./pverp";

export type LockFields = Pick<ErpClient, "allowedDomain" | "fileHosts" | "allowedIps" | "ipLock" | "webhookUrl" | "usersUrl" | "surveyUrl"> & Partial<Pick<ErpClient, "baseUrl" | "testOpenUntil">>;

const splitList = (s: string | null | undefined) => (s ?? "").split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** "https://www.PVERP.com/x" or "pverp.com." → "pverp.com"; null when it is not a host name. */
export function cleanDomain(input: string): string | null {
  let d = input.trim().toLowerCase();
  if (!d) return null;
  if (/^[a-z]+:\/\//.test(d)) { try { d = new URL(d).hostname; } catch { return null; } }
  d = d.replace(/^\*\./, "").replace(/\.$/, "").replace(/^www\./, "");
  return /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : null;
}

export const hostOn = (host: string, domain: string) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === domain || h.endsWith(`.${domain}`);
};

/**
 * A file host so wide that anyone can keep files under it (all of S3, all of R2, a whole CDN): never a valid extra file
 * host, or the lock would open to everybody's buckets. PVERP's own bucket host ("pverp.s3.ap-south-1.amazonaws.com")
 * or R2 account host ("<account>.r2.cloudflarestorage.com") is fine.
 */
export function tooBroadFileHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return /^(amazonaws\.com|s3\.amazonaws\.com|s3[.-][a-z0-9-]+\.amazonaws\.com|s3\.dualstack\.[a-z0-9-]+\.amazonaws\.com|[a-z0-9-]+\.amazonaws\.com|cloudflarestorage\.com|r2\.cloudflarestorage\.com|r2\.dev|cloudfront\.net|googleapis\.com|storage\.googleapis\.com|googleusercontent\.com|blob\.core\.windows\.net|core\.windows\.net|digitaloceanspaces\.com|[a-z0-9-]+\.digitaloceanspaces\.com|backblazeb2\.com|wasabisys\.com|[a-z0-9-]+\.wasabisys\.com|cloudinary\.com|res\.cloudinary\.com|firebasestorage\.app|appspot\.com)$/.test(h);
}

/** Hosts the portal may call or open files on; null = not locked (no domain set). Too-wide file hosts are ignored. */
export function allowedHosts(c: Pick<ErpClient, "allowedDomain" | "fileHosts">, files = false): string[] | null {
  if (!c.allowedDomain) return null;
  return [c.allowedDomain, ...(files ? splitList(c.fileHosts).map((h) => cleanDomain(h)).filter((h): h is string => !!h && !tooBroadFileHost(h)) : [])];
}

/**
 * The extra file host an admin would add for a blocked file link: PVERP's R2 account host for Cloudflare R2
 * ("bucket.account.r2.cloudflarestorage.com" → "account.r2.cloudflarestorage.com"), else the link's exact host
 * (an S3 bucket host such as "pverp.s3.ap-south-1.amazonaws.com" is PVERP's bucket alone).
 */
export function fileHostToAdd(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  const r2 = h.match(/([a-z0-9-]+)\.r2\.cloudflarestorage\.com$/);
  return r2 ? `${r2[1]}.r2.cloudflarestorage.com` : h;
}

/**
 * File links the lock does not open, by host, with the exact entry an admin would add to "Other hosts PVERP keeps
 * photos / files on". Only https links on a host that is not allowed are listed (an http link stays refused). `add` is
 * null when no entry could let it in: a shared host the settings refuse (a path-style S3 link on
 * "s3.ap-south-1.amazonaws.com"), an IP address or a name that is not a host name.
 */
export function blockedFileHosts(c: Pick<ErpClient, "allowedDomain" | "fileHosts"> & Partial<Pick<ErpClient, "testOpenUntil">>, urls: string[]): { host: string; add: string | null; count: number }[] {
  const out = new Map<string, { host: string; add: string | null; count: number }>();
  for (const u of urls) {
    if (!urlBlocked(c, u, true)) continue;
    let url: URL;
    try { url = new URL(u); } catch { continue; }
    if (url.protocol !== "https:") continue;
    const host = url.hostname.toLowerCase();
    const want = fileHostToAdd(host);
    const d = cleanDomain(want); // what the settings would store for it
    const add = d && !tooBroadFileHost(d) ? d : null;
    const e = out.get(add ?? `!${host}`) ?? { host, add, count: 0 };
    e.count++;
    out.set(add ?? `!${host}`, e);
  }
  return [...out.values()];
}

/** Why a URL may not be called, or null when it may. */
export function urlBlocked(c: Pick<ErpClient, "allowedDomain" | "fileHosts"> & Partial<Pick<ErpClient, "testOpenUntil">>, url: string, files = false): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return "Not a valid address"; }
  const hosts = allowedHosts(c, files);
  if (!hosts) return null;
  if (testOpen(c)) return /^https?:$/.test(u.protocol) ? null : "Only http(s) addresses are called"; // test mode: any host (e.g. an ngrok tunnel)
  if (u.protocol !== "https:" && process.env.ERP_ALLOW_HTTP_FILES !== "true") return `Only https addresses are called (${u.protocol.replace(":", "")} refused)`;
  return hosts.some((d) => hostOn(u.hostname, d)) ? null : `${u.hostname} is not on ${hosts.join(" / ")} — the portal only talks to PVERP`;
}

// ------------------------------------------------------------------ addresses of calls in

/**
 * Cloudflare's own servers (https://www.cloudflare.com/ips/). When the address the proxy saw is one of them, the visitor
 * is behind it: many visitors share it, and it must never be blocked or counted as one person.
 */
const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20",
  "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];
/** People who use Cloudflare's WARP app come from here: an address of their own, not a server in front of the portal. */
const WARP = ["104.28.0.0/16"];
export const isCloudflare = (ip: string) => ipInList(ip, CLOUDFLARE) && !ipInList(ip, WARP);

/**
 * The caller's address. The proxy in front of the app appends the address it saw to X-Forwarded-For, so the
 * entry TRUST_PROXY_HOPS from the right (default 1: the last one) is the one a caller cannot fake. When that is a
 * Cloudflare server, Cloudflare's CF-Connecting-IP (which it always writes itself) says who the visitor is; `edge` is
 * then the Cloudflare address. The header is ignored on requests that did not come through Cloudflare.
 */
export function callerIp(req: { headers: Headers }): { ip: string | null; chain: string | null; edge?: string } {
  const fwd = req.headers.get("x-forwarded-for");
  const real = req.headers.get("x-real-ip")?.trim() || null;
  const list = (fwd ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const hops = Math.max(1, Number(process.env.TRUST_PROXY_HOPS) || 1);
  const ip = list.length ? list[Math.max(0, list.length - hops)] : real;
  const cf = req.headers.get("cf-connecting-ip")?.trim() || null;
  const chain = [fwd ? `x-forwarded-for: ${fwd}` : null, real ? `x-real-ip: ${real}` : null, cf ? `cf-connecting-ip: ${cf}` : null].filter(Boolean).join(" · ") || null;
  const seen = ip ? normIp(ip) : null, visitor = cf ? normIp(cf) : null;
  const behind = !!seen && !!visitor && net.isIP(visitor) > 0 && visitor !== seen && isCloudflare(seen);
  return { ip: behind ? visitor : seen, chain: chain ? chain.slice(0, 500) : null, ...(behind ? { edge: seen! } : {}) };
}

const normIp = (ip: string) => {
  const v = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(v) ? v.slice(7) : v;
};

/**
 * What one internet line is counted by: an IPv4 address as it is; for IPv6 its /64, because one home or server owns the
 * whole /64 and can use a new address for every request.
 */
export function netOf(ip: string): string {
  if (ip.includes("/") || net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const n = b.length + (tail?.includes(".") ? 1 : 0);
  const all = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - n)).fill("0"), ...b];
  return `${all.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(":")}::/64`;
}

/** Loopback, private and link-local addresses: the server itself and the hosting's own network. */
const PRIVATE_RANGES = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"];
export const isPrivate = (ip: string): boolean => ipInList(ip, PRIVATE_RANGES); // one list, built once (ipInList keeps it)

/**
 * The visitor's address for request limits: callerIp's, which cannot be faked. Only when that is a server in between
 * (the hosting's own network, or Cloudflare without saying for whom) the first X-Forwarded-For entry is used, so that
 * visitors are not all counted as one.
 */
export function visitorIp(req: { headers: Headers }): string | null {
  const { ip } = callerIp(req);
  if (ip && !isPrivate(ip) && !isCloudflare(ip)) return ip;
  const first = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip")?.trim();
  return first ? normIp(first) : ip;
}

/** Entries the address list accepts: an IPv4 / IPv6 address or a CIDR range. Returns the bad ones. */
export function badIpEntries(list: string): string[] {
  return splitList(list).filter((e) => {
    const [a, bits] = e.split("/");
    const t = net.isIP(a);
    if (!t) return true;
    if (bits === undefined) return false;
    const n = Number(bits);
    return !/^\d+$/.test(bits) || n < (t === 4 ? 8 : 16) || n > (t === 4 ? 32 : 128);
  });
}

function buildBlockList(list: string[]): net.BlockList {
  const bl = new net.BlockList();
  for (const e of list) {
    const [a, bits] = e.split("/");
    const et = net.isIP(a);
    if (!et) continue;
    try {
      if (bits === undefined) bl.addAddress(a, et === 4 ? "ipv4" : "ipv6");
      else bl.addSubnet(a, Number(bits), et === 4 ? "ipv4" : "ipv6");
    } catch { /* skip a bad entry */ }
  }
  return bl;
}

// The same few lists are checked on every request (private ranges, the trusted list, each blocked range), so each
// list is built once and kept. The lists change rarely; the cache is emptied when it grows past a few hundred.
const gl = globalThis as unknown as { __evgIpLists?: Map<string, net.BlockList> };
function blockListOf(list: string[]): net.BlockList {
  const cache = (gl.__evgIpLists ??= new Map());
  const key = list.join("\n");
  let bl = cache.get(key);
  if (!bl) {
    if (cache.size >= 500) cache.clear();
    bl = buildBlockList(list);
    cache.set(key, bl);
  }
  return bl;
}

export function ipInList(ip: string, list: string[]): boolean {
  const v = normIp(ip);
  const t = net.isIP(v);
  if (!t) return false;
  return blockListOf(list).check(v, t === 4 ? "ipv4" : "ipv6");
}

const g = globalThis as unknown as { __erpDns?: Map<string, { at: number; ips: string[] }> };
const dnsCache = () => (g.__erpDns ??= new Map());

/** Addresses PVERP's own host names point to: its domain and the hosts of its URLs on that domain (5-minute cache). */
export async function pverpAddresses(c: LockFields): Promise<string[]> {
  if (!c.allowedDomain) return [];
  const hosts = new Set<string>([c.allowedDomain, `www.${c.allowedDomain}`]);
  for (const u of [c.baseUrl, c.webhookUrl, c.usersUrl, c.surveyUrl]) {
    try { const h = new URL(resolveUrl({ baseUrl: c.baseUrl ?? null }, u)!.replace(/\{\w+\}/g, "x")).hostname.toLowerCase(); if (hostOn(h, c.allowedDomain)) hosts.add(h); } catch { /* no URL */ }
  }
  const out = new Set<string>();
  for (const h of hosts) {
    const hit = dnsCache().get(h);
    let ips: string[] | null = hit && Date.now() - hit.at < 300_000 ? hit.ips : null;
    if (!ips) {
      ips = await lookup(h, { all: true }).then((r) => r.map((x) => normIp(x.address)), () => []);
      if (dnsCache().size > 200) dnsCache().clear();
      dnsCache().set(h, { at: Date.now(), ips });
    }
    for (const ip of ips) out.add(ip);
  }
  return [...out];
}

/** Why a call from `ip` is refused for this connection, or null when it is accepted. */
export async function inboundBlocked(c: LockFields, ip: string | null): Promise<string | null> {
  if (!c.ipLock || testOpen(c)) return null;
  if (!ip) return "The caller's address is unknown, and this API accepts calls only from PVERP's servers";
  if (ipInList(ip, splitList(c.allowedIps))) return null;
  if ((await pverpAddresses(c)).includes(normIp(ip))) return null;
  return `Calls from ${ip} are not accepted: this API answers only PVERP's servers. Ask Evergreen to allow this address if it is PVERP's.`;
}
