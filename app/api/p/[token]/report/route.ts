import { NextResponse } from "next/server";
import { publicUrl } from "@/lib/public-url";
import { db } from "@/lib/db";
import { hasCustomerSession } from "@/lib/auth/session";
import { customerVersion } from "@/lib/projects";
import { storage } from "@/lib/storage";
import { freshReport } from "@/lib/processing/server";

/** Customer PDF download (needs a verified session). */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const project = await db.project.findUnique({ where: { shareToken: token } });
  if (!project || !(await hasCustomerSession(project))) return NextResponse.redirect(publicUrl(req, `/p/${token}`));
  const v = await customerVersion(project.id);
  if (!v?.reportKey) return NextResponse.json({ error: "Report not ready" }, { status: 404 });
  await freshReport(v.id); // a PDF made by an older report layout is rebuilt first
  const url = await storage().getUrl(v.reportKey, { expiresInSec: 600, sure: true, downloadName: `${project.code}-design-v${v.number}.pdf` });
  return NextResponse.redirect(publicUrl(req, url));
}
