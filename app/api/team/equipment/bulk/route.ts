import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { equipmentKey } from "@/lib/engineering/equipment-key";
import { EQUIPMENT_KINDS, ratingFor, specSchemaFor } from "@/lib/engineering/schema";

import { scheduleLibraryResync } from "@/modules/configurator-quote/server/library-sync";

export const runtime = "nodejs";

// overwrite: replace entries that are already in the list. Without it they are left as they are ("exists"),
// so a re-upload never changes saved data unless the person said yes to it.
const body = z.object({ items: z.array(z.object({ kind: z.enum(EQUIPMENT_KINDS), spec: z.unknown() })).min(1).max(500), overwrite: z.boolean().optional() });

/**
 * Admin: add or update many modules / inverters / batteries at once (bulk .PAN / .OND / battery .json import). An entry with the same
 * kind, make and model is updated (shown again if it was hidden) only with overwrite: true; others are added.
 */
export async function POST(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only an admin or the design head can edit the equipment list" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid data" }, { status: 400 });

  const existing = await db.equipment.findMany({ select: { id: true, kind: true, make: true, model: true } });
  const key = (k: string, make: string, model: string) => `${k}|${equipmentKey({ make, model })}`;
  const byKey = new Map(existing.map((e) => [key(e.kind, e.make, e.model), e.id]));
  const results: { make: string; model: string; status: "added" | "updated" | "exists" | "error"; error?: string }[] = [];
  for (const it of p.data.items) {
    const s = specSchemaFor(it.kind).safeParse(it.spec);
    const raw = it.spec as { make?: string; model?: string };
    if (!s.success) { results.push({ make: String(raw?.make ?? ""), model: String(raw?.model ?? ""), status: "error", error: s.error.issues[0]?.message ?? "Invalid values" }); continue; }
    const spec = s.data as { make: string; model: string; wp?: number; acKw?: number; kwh?: number };
    const data = { spec: s.data as object, make: spec.make, model: spec.model, rating: ratingFor(it.kind, spec), seeded: false, active: true };
    const k = key(it.kind, spec.make, spec.model);
    const id = byKey.get(k);
    if (id && !p.data.overwrite) { results.push({ make: spec.make, model: spec.model, status: "exists" }); continue; }
    if (id) { await db.equipment.update({ where: { id }, data }); results.push({ make: spec.make, model: spec.model, status: "updated" }); }
    else { const row = await db.equipment.create({ data: { kind: it.kind, ...data } }); byKey.set(k, row.id); results.push({ make: spec.make, model: spec.model, status: "added" }); }
  }
  scheduleLibraryResync();
  return NextResponse.json({
    ok: true, results,
    added: results.filter((r) => r.status === "added").length,
    updated: results.filter((r) => r.status === "updated").length,
    exists: results.filter((r) => r.status === "exists").length,
    failed: results.filter((r) => r.status === "error").length,
  });
}
