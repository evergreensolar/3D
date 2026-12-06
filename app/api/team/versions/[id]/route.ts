import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";

/** Lightweight status poll used while a version is processing. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const v = await db.designVersion.findUnique({ where: { id }, select: { status: true, processingError: true, processingLog: true } });
  if (!v) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(v);
}
