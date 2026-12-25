import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { storage } from "@/lib/storage";

export const runtime = "nodejs";

/** The object's model file: a fixed address kept in designs, sent on to a freshly signed link each time (?link=1: the link as JSON). */
export async function GET(req: Request, { params }: { params: Promise<{ oid: string }> }) {
  if (!(await getTeamUser())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { oid } = await params;
  if (!/^[a-z0-9]{10,40}$/i.test(oid)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const o = await db.studioObject.findUnique({ where: { id: oid }, select: { modelKey: true } });
  if (!o?.modelKey) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const url = await storage().getUrl(o.modelKey, { expiresInSec: 3600 });
  if (new URL(req.url).searchParams.get("link") === "1") return NextResponse.json({ url }, { headers: { "cache-control": "private, no-store" } });
  const res = NextResponse.redirect(new URL(url, req.url), 302);
  res.headers.set("cache-control", "private, no-store");
  return res;
}
