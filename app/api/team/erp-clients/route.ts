// Admin: add an ERP connection. The API key and signing secret are shown once, in this response.
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { hashKey, newApiKey, newSecret } from "@/lib/erp/sign";

const schema = z.object({ name: z.string().trim().min(2).max(80), webhookUrl: z.string().trim().url().max(1000).regex(/^https?:\/\//).or(z.literal("")).optional(), statusEvents: z.boolean().optional(), test: z.boolean().optional() });

export async function POST(req: Request) {
  const user = await getTeamUser();
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = schema.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Enter a name (and a valid webhook URL, if any)" }, { status: 400 });
  const key = newApiKey(!!p.data.test), secret = newSecret();
  const c = await db.erpClient.create({
    data: { name: p.data.name, apiKeyHash: hashKey(key), apiKeyPrefix: key.slice(0, 13), signingSecret: secret, webhookUrl: p.data.webhookUrl || null, statusEvents: !!p.data.statusEvents },
  });
  return NextResponse.json({ id: c.id, apiKey: key, signingSecret: secret });
}
