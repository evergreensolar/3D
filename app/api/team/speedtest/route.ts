import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { ipOf, overLimit } from "@/lib/ratelimit";

// Network test (/team/network): bytes down, bytes up and a short log line, to compare one office PC with another.
const MAX_DOWN = 8 * 1024 * 1024;
const MAX_UP = 4 * 1024 * 1024;
let noise: Buffer | null = null; // random, so nothing on the way (proxy, antivirus) can compress it

const NO_STORE = { "cache-control": "no-store, no-transform" };

export async function GET(req: Request) {
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (overLimit(`speedtest:${user.id}`, 200, 60 * 60_000)) return NextResponse.json({ error: "Too many tests — wait a while" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  // the address this computer reaches the portal from (shown to the person testing): IPv4 or IPv6 is a clue
  if (q.get("info")) {
    const ip = (req.headers.get("cf-connecting-ip") || ipOf(req)).slice(0, 64);
    return NextResponse.json({ ip, v6: ip.includes(":") }, { headers: NO_STORE });
  }
  const n = z.coerce.number().int().min(0).max(MAX_DOWN).safeParse(q.get("bytes") ?? 0);
  if (!n.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  noise ??= randomBytes(MAX_DOWN);
  return new Response(new Uint8Array(noise.subarray(0, n.data)), { headers: { ...NO_STORE, "content-type": "application/octet-stream", "content-length": String(n.data) } });
}

export async function PUT(req: Request) {
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (overLimit(`speedtest:${user.id}`, 200, 60 * 60_000)) return NextResponse.json({ error: "Too many tests — wait a while" }, { status: 429 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UP) return NextResponse.json({ error: "Too large" }, { status: 413 });
  // counted as it arrives (nothing kept), and cut off past the limit even when no length was announced
  let bytes = 0;
  const reader = req.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_UP) { await reader.cancel().catch(() => {}); return NextResponse.json({ error: "Too large" }, { status: 413 }); }
    }
  }
  return NextResponse.json({ bytes }, { headers: NO_STORE });
}

const result = z.object({
  kind: z.enum(["network", "upload"]).default("network"),
  ok: z.boolean(),
  summary: z.string().min(1).max(500),
  totalMs: z.number().int().min(0).max(3600_000),
  browser: z.string().max(80),
  cores: z.number().int().min(0).max(1024).nullable(),
  memoryGb: z.number().min(0).max(1024).nullable(),
});

/** The result (or a model upload that gave up), as a line in admin Logs → 3D loading (no project). */
export async function POST(req: Request) {
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (overLimit(`speedtest-log:${user.id}`, 20, 60 * 60_000)) return NextResponse.json({ ok: true, skipped: true });
  const p = result.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  const d = p.data, ip = ipOf(req);
  await db.viewerLoadLog.create({
    data: {
      userId: user.id, who: user.name.slice(0, 180), ok: d.ok, error: `${d.kind === "upload" ? "Upload failed" : "Network test"}: ${d.summary}`, totalMs: d.totalMs,
      browser: d.browser, cores: d.cores, memoryGb: d.memoryGb, ip: ip && ip !== "unknown" ? ip.slice(0, 64) : null,
    },
  });
  return NextResponse.json({ ok: true });
}
