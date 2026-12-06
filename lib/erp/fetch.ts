// Downloads a file from a URL the ERP gave us, without letting that URL reach the server's own network:
// https only (http when ERP_ALLOW_HTTP_FILES=true, for testing), every address the host resolves to must be
// public, redirects are followed by hand (max 3) and checked the same way, and the size is capped.
import { lookup } from "node:dns/promises";
import net from "node:net";

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("ff");
}

async function checkUrl(u: URL) {
  const allowHttp = process.env.ERP_ALLOW_HTTP_FILES === "true";
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) throw new Error("File URL must be https");
  if (allowHttp) return; // test setups may serve files from localhost
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("File URL points to a private network address");
}

export async function safeDownload(url: string, maxBytes: number, timeoutMs = 120_000): Promise<{ buf: Buffer; contentType: string | null }> {
  let u = new URL(url);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      await checkUrl(u);
      const res = await fetch(u, { redirect: "manual", signal: ctl.signal, headers: { "user-agent": "EvergreenDesignPortal/1 (survey files)" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= 3) throw new Error("Too many redirects");
        u = new URL(res.headers.get("location")!, u);
        continue;
      }
      if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > maxBytes) throw new Error(`File is larger than ${Math.round(maxBytes / 1048576)} MB`);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { await reader.cancel(); throw new Error(`File is larger than ${Math.round(maxBytes / 1048576)} MB`); }
        chunks.push(value);
      }
      return { buf: Buffer.concat(chunks), contentType: res.headers.get("content-type") };
    }
  } finally {
    clearTimeout(timer);
  }
}
