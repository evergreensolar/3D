import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { failVersion } from "@/lib/processing/server";

const body = z.object({ error: z.string().max(2000).optional(), log: z.array(z.string().max(2000)).max(500).optional() });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  const { error, log } = p.success ? p.data : { error: undefined, log: undefined };
  await failVersion(id, error || "Processing failed in the browser", log?.join("\n"));
  return NextResponse.json({ ok: true });
}
