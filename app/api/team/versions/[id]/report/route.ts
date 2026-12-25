import { NextResponse } from "next/server";
import { publicUrl } from "@/lib/public-url";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { storage } from "@/lib/storage";
import { freshReport } from "@/lib/processing/server";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const v = await db.designVersion.findUnique({ where: { id }, include: { project: { select: { code: true } } } });
  if (!v?.reportKey) return NextResponse.json({ error: "Report not ready" }, { status: 404 });
  await freshReport(v.id); // a PDF made by an older report layout is rebuilt first
  const inline = new URL(req.url).searchParams.has("view");
  const url = await storage().getUrl(v.reportKey, { expiresInSec: 600, sure: true, downloadName: inline ? undefined : `${v.project.code}-design-v${v.number}.pdf` });
  return NextResponse.redirect(publicUrl(req, url));
}
