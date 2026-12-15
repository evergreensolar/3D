// Admin / CTO: the photo, video and document slots of the survey phone app (which, required, names, order, extras).
import { NextResponse } from "next/server";
import { getTeamUser } from "@/lib/auth/session";
import { configSchema } from "@/lib/survey/slot-config";
import { getSurveyFormConfig, saveSurveyFormConfig } from "@/lib/survey/slot-config-server";
import { sameOrigin } from "@/modules/configurator-quote/server/http";
import { overLimit } from "@/lib/ratelimit";

const allowed = (role?: string) => role === "ADMIN" || role === "DESIGN_HEAD";

export async function GET() {
  const u = await getTeamUser();
  if (!u || !allowed(u.role)) return NextResponse.json({ error: "Admin or CTO only" }, { status: 403 });
  return NextResponse.json(await getSurveyFormConfig(true));
}

export async function PUT(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || !allowed(u.role)) return NextResponse.json({ error: "Admin or CTO only" }, { status: 403 });
  if (overLimit(`survey-form:${u.id}`, 30, 600_000)) return NextResponse.json({ error: "Too many saves. Wait a few minutes." }, { status: 429 });
  const p = configSchema.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const slots = p.data.slots.map((s) => s.slot);
  if (new Set(slots).size !== slots.length) return NextResponse.json({ error: "Two slots have the same code" }, { status: 400 });
  if (!p.data.slots.some((s) => s.enabled)) return NextResponse.json({ error: "Leave at least one slot switched on" }, { status: 400 });
  const c = await saveSurveyFormConfig(p.data, u.name || u.email);
  return NextResponse.json(c);
}
