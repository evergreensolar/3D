import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { isEquipmentKind, ratingFor, specSchemaFor } from "@/lib/engineering/schema";

import { scheduleLibraryResync } from "@/modules/configurator-quote/server/library-sync";

export const runtime = "nodejs";

const body = z.object({ active: z.boolean().optional(), spec: z.unknown().optional() });

/** Admin: edit the datasheet values of a module / inverter / battery, or hide / show it. */
export async function PATCH(req: Request, { params }: { params: Promise<{ eid: string }> }) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const { eid } = await params;
  const row = await db.equipment.findUnique({ where: { id: eid } });
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Invalid data" }, { status: 400 });
  const data: { active?: boolean; spec?: object; make?: string; model?: string; rating?: number; seeded?: boolean } = {};
  if (p.data.active !== undefined) data.active = p.data.active;
  if (p.data.spec !== undefined) {
    if (!isEquipmentKind(row.kind)) return NextResponse.json({ error: "Unknown equipment kind" }, { status: 400 });
    const s = specSchemaFor(row.kind).safeParse(p.data.spec);
    if (!s.success) return NextResponse.json({ error: s.error.issues[0]?.message ?? "Invalid values" }, { status: 400 });
    const spec = s.data as { make: string; model: string; wp?: number; acKw?: number; kwh?: number };
    Object.assign(data, { spec: s.data, make: spec.make, model: spec.model, rating: ratingFor(row.kind, spec), seeded: false });
  }
  await db.equipment.update({ where: { id: eid }, data });
  scheduleLibraryResync();
  return NextResponse.json({ ok: true });
}

/** Admin: delete a module / inverter / battery. Saved designs keep their own copy of its values. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ eid: string }> }) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const { eid } = await params;
  const r = await db.equipment.deleteMany({ where: { id: eid } });
  scheduleLibraryResync();
  return r.count ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}
