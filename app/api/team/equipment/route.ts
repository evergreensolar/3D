import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { inverterSpecSchema, moduleSpecSchema } from "@/lib/engineering/schema";
import { listEquipment } from "@/lib/engineering/store";

import { scheduleLibraryResync } from "@/modules/configurator-quote/server/library-sync";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getTeamUser())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const kind = new URL(req.url).searchParams.get("kind") === "inverter" ? "inverter" : "module";
  return NextResponse.json({ items: await listEquipment(kind) });
}

const body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("module"), spec: moduleSpecSchema }),
  z.object({ kind: z.literal("inverter"), spec: inverterSpecSchema }),
]);

/** Admin: add a module or inverter with its datasheet values. */
export async function POST(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid data" }, { status: 400 });
  const { kind, spec } = p.data;
  const row = await db.equipment.create({ data: { kind, make: spec.make, model: spec.model, rating: kind === "module" ? spec.wp : (spec as { acKw: number }).acKw * 1000, spec } });
  scheduleLibraryResync();
  return NextResponse.json({ ok: true, id: row.id });
}

/** Admin: delete every module (?kind=module) or inverter (?kind=inverter) in the list. Saved designs keep their own copy. */
export async function DELETE(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind !== "module" && kind !== "inverter") return NextResponse.json({ error: "Say which list: kind=module or kind=inverter" }, { status: 400 });
  const r = await db.equipment.deleteMany({ where: { kind } });
  scheduleLibraryResync();
  return NextResponse.json({ ok: true, deleted: r.count });
}
