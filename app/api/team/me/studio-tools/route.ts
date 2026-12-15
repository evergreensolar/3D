import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";

// The Design Studio toolbar each designer chose to see (saved to their account, so it follows them to any computer).
const TOOLS = ["select", "line", "rect", "rrect", "circle", "polygon", "arc", "move", "rotate", "scale", "offset", "pushpull", "followme", "paint", "erase", "measure", "dim", "protractor", "text"] as const;
const body = z.object({ tools: z.array(z.enum(TOOLS)).max(TOOLS.length) }).strict();
const keyOf = (id: string) => `studio-tools:${id}`;

export async function GET() {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const row = await db.appSetting.findUnique({ where: { key: keyOf(user.id) } });
  const v = row?.value as { tools?: unknown } | undefined;
  const parsed = body.safeParse({ tools: v?.tools });
  return NextResponse.json({ tools: parsed.success ? parsed.data.tools : null });
}

export async function PUT(req: Request) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Unknown tool in the list" }, { status: 400 });
  const tools = [...new Set(["select", ...parsed.data.tools])]; // the pointer is always there
  await db.appSetting.upsert({ where: { key: keyOf(user.id) }, create: { key: keyOf(user.id), value: { tools } }, update: { value: { tools } } });
  return NextResponse.json({ ok: true, tools });
}
