// Downloads a file from a URL the ERP gave us, without letting that URL reach the server's own network:
// https only (http when ERP_ALLOW_HTTP_FILES=true, for testing), every address the host resolves to must be
// public, redirects are followed by hand (max 3) and checked the same way, and the size is capped.
import { lookup } from "node:dns/promises";
import net from "node:net";
import type { ErpClient } from "@prisma/client";
import { logFileFetch } from "./apilog";
import { urlBlocked } from "./guard";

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

/** Whose file it is: the link must be on that ERP's domain (when locked), and the download goes into the API log. */
export interface Via { client: Pick<ErpClient, "id" | "name" | "allowedDomain" | "fileHosts">; what: string }

export async function safeDownload(url: string, maxBytes: number, timeoutMs = 120_000, via?: Via): Promise<{ buf: Buffer; contentType: string | null }> {
  if (!via) return download(url, maxBytes, timeoutMs);
  const t0 = performance.now();
  try {
    const r = await download(url, maxBytes, timeoutMs, via);
    await logFileFetch(via.client, url, via.what, t0, { status: r.status, bytes: r.buf.length });
    return r;
  } catch (e) {
    await logFileFetch(via.client, url, via.what, t0, { error: e instanceof Error ? e.message : String(e), blocked: /not on .* talks to PVERP/.test(String(e)) });
    throw e;
  }
}

async function download(url: string, maxBytes: number, timeoutMs: number, via?: Via): Promise<{ buf: Buffer; contentType: string | null; status: number }> {
  let u = new URL(url);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      const why = via ? urlBlocked(via.client, u.toString(), true) : null;
      if (why) throw new Error(why);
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
      return { buf: Buffer.concat(chunks), contentType: res.headers.get("content-type"), status: res.status };
    }
  } finally {
    clearTimeout(timer);
  }
}
