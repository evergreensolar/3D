import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { ipOf, overLimit } from "@/lib/ratelimit";

const ms = z.number().int().min(0).max(24 * 3600_000);
const body = z.object({
  versionId: z.string().min(1).max(40),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
  bytes: z.number().int().min(0).max(4_000_000_000).nullable(),
  cached: z.boolean(),
  retries: z.number().int().min(0).max(1000),
  downloadMs: ms.nullable(),
  openMs: ms.nullable(),
  totalMs: ms,
  browser: z.string().max(80),
  gpu: z.string().max(200),
  software: z.boolean(),
  cores: z.number().int().min(0).max(1024).nullable(),
  memoryGb: z.number().min(0).max(1024).nullable(),
});

/** One line per opening of the 3D design on a team page (admin Logs → 3D loading). */
export async function POST(req: Request) {
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (overLimit(`viewer-log:${user.id}`, 30, 60 * 60_000)) return NextResponse.json({ ok: true, skipped: true });
  const p = body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  const d = p.data;
  if (!(await canAccessVersion(user, d.versionId))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const v = await db.designVersion.findUnique({ where: { id: d.versionId }, select: { projectId: true } });
  const ip = ipOf(req);
  await db.viewerLoadLog.create({
    data: {
      userId: user.id, who: user.name.slice(0, 180), projectId: v?.projectId ?? null, versionId: d.versionId,
      ok: d.ok, error: d.error ?? null, bytes: d.bytes, cached: d.cached, retries: d.retries,
      downloadMs: d.downloadMs, openMs: d.openMs, totalMs: d.totalMs,
      browser: d.browser, gpu: d.gpu, software: d.software, cores: d.cores, memoryGb: d.memoryGb,
      ip: ip && ip !== "unknown" ? ip.slice(0, 64) : null,
    },
  });
  // kept 60 days
  if (Math.random() < 0.02) await db.viewerLoadLog.deleteMany({ where: { at: { lt: new Date(Date.now() - 60 * 86400_000) } } }).catch(() => {});
  return NextResponse.json({ ok: true });
}
