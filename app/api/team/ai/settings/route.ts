// Admin: AI provider settings (order, models, prices, keys). Keys go in, never come back out.
import { NextResponse } from "next/server";
import { getTeamUser } from "@/lib/auth/session";
import { applyInput, getAiSettings, publicSettings, saveAiSettings, settingsInput } from "@/lib/ai/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getTeamUser();
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json(publicSettings(await getAiSettings()));
}

export async function PUT(req: Request) {
  const user = await getTeamUser();
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = settingsInput.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Check the values" }, { status: 400 });
  const prios = p.data.providers.map((x) => x.priority);
  if (new Set(prios).size !== prios.length) return NextResponse.json({ error: "Each provider needs a different priority" }, { status: 400 });
  const next = applyInput(await getAiSettings(), p.data);
  const bad = next.providers.find((x) => x.enabled && (!x.keyEnc || !x.model));
  if (bad) return NextResponse.json({ error: `${bad.id}: add an API key and a model before switching it on` }, { status: 400 });
  if (next.draftingEnabled && !next.providers.some((x) => x.enabled)) return NextResponse.json({ error: "Switch on at least one provider before turning AI drafting on" }, { status: 400 });
  await saveAiSettings(next);
  return NextResponse.json(publicSettings(next));
}
