import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { batterySpecSchema, inverterSpecSchema, isEquipmentKind, moduleSpecSchema, ratingFor } from "@/lib/engineering/schema";
import { listEquipment } from "@/lib/engineering/store";

import { scheduleLibraryResync } from "@/modules/configurator-quote/server/library-sync";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getTeamUser())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const k = new URL(req.url).searchParams.get("kind");
  const kind = k === "inverter" || k === "battery" ? k : "module";
  return NextResponse.json({ items: await listEquipment(kind) });
}

const body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("module"), spec: moduleSpecSchema, overwrite: z.boolean().optional() }),
  z.object({ kind: z.literal("inverter"), spec: inverterSpecSchema, overwrite: z.boolean().optional() }),
  z.object({ kind: z.literal("battery"), spec: batterySpecSchema, overwrite: z.boolean().optional() }),
]);

/** Admin: add a module, inverter or battery with its datasheet values. */
export async function POST(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid data" }, { status: 400 });
  const { kind, spec } = p.data;
  const rating = ratingFor(kind, spec);
  // the same make and model already in the list: replace it only when the person said yes (overwrite)
  const same = (await db.equipment.findMany({ where: { kind }, select: { id: true, make: true, model: true } }))
    .find((e) => e.make.trim().toLowerCase() === spec.make.trim().toLowerCase() && e.model.trim().toLowerCase() === spec.model.trim().toLowerCase());
  if (same && !p.data.overwrite) return NextResponse.json({ error: `${spec.make} ${spec.model} is already in the list.`, exists: same.id }, { status: 409 });
  if (same) {
    await db.equipment.update({ where: { id: same.id }, data: { make: spec.make, model: spec.model, rating, spec, seeded: false, active: true } });
    scheduleLibraryResync();
    return NextResponse.json({ ok: true, id: same.id, updated: true });
  }
  const row = await db.equipment.create({ data: { kind, make: spec.make, model: spec.model, rating, spec } });
  scheduleLibraryResync();
  return NextResponse.json({ ok: true, id: row.id });
}

/** Admin: delete every module (?kind=module), inverter (?kind=inverter) or battery (?kind=battery) in the list. Saved designs keep their own copy. */
export async function DELETE(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const kind = new URL(req.url).searchParams.get("kind");
  if (!isEquipmentKind(kind)) return NextResponse.json({ error: "Say which list: kind=module, kind=inverter or kind=battery" }, { status: 400 });
  const r = await db.equipment.deleteMany({ where: { kind } });
  scheduleLibraryResync();
  return NextResponse.json({ ok: true, deleted: r.count });
}
