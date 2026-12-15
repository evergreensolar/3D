import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { logEvent } from "@/lib/projects";

const body = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  note: z.string().trim().max(300).optional(),
}).strict();

const six = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * The designer corrects the site's latitude / longitude (the survey's point was off). The project and its design
 * request take the new point, and the old one is kept in the project's history and the request's log.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user || user.role === "SALES") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  const { id } = await params;
  if (!(await canAccessProject(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Latitude must be −90 to 90 and longitude −180 to 180" }, { status: 400 });
  const lat = six(parsed.data.lat), lng = six(parsed.data.lng);
  const project = await db.project.findUnique({ where: { id }, select: { latitude: true, longitude: true } });
  if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const from = { lat: project.latitude, lng: project.longitude };
  await db.project.update({ where: { id }, data: { latitude: lat, longitude: lng } });
  const surveys = await db.surveyRequest.findMany({ where: { projectId: id }, select: { id: true, status: true, latitude: true, longitude: true } });
  for (const s of surveys) {
    await db.surveyRequest.update({ where: { id: s.id }, data: { latitude: lat, longitude: lng } });
    await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: `user:${user.id}`, note: `Site location corrected by ${user.name}: ${s.latitude.toFixed(6)}, ${s.longitude.toFixed(6)} → ${lat.toFixed(6)}, ${lng.toFixed(6)}${parsed.data.note ? ` (${parsed.data.note})` : ""}` } });
  }
  await logEvent(id, "project.location", `user:${user.id}`, { from, to: { lat, lng }, note: parsed.data.note ?? null });
  return NextResponse.json({ ok: true, lat, lng });
}
