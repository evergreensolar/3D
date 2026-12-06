// Admin: list the models a provider key can use — doubles as the "test key" button.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { PROVIDERS, decryptKey, getAiSettings } from "@/lib/ai/settings";
import { errText, listModels } from "@/lib/ai/providers";

const body = z.object({ provider: z.enum(PROVIDERS), apiKey: z.string().trim().max(500).optional() });

export async function POST(req: Request) {
  const user = await getTeamUser();
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const key = p.data.apiKey || decryptKey((await getAiSettings()).providers.find((x) => x.id === p.data.provider)?.keyEnc ?? "");
  if (!key) return NextResponse.json({ error: "Enter the API key first" }, { status: 400 });
  try {
    return NextResponse.json({ models: await listModels(p.data.provider, key) });
  } catch (e) {
    return NextResponse.json({ error: `Key check failed — ${errText(e)}` }, { status: 502 });
  }
}
