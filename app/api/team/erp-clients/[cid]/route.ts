// Admin: change an ERP connection (PATCH) or issue a new key / secret (POST { rotate: "key" | "secret" }).
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { hashKey, newApiKey, newSecret } from "@/lib/erp/sign";

const patch = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  webhookUrl: z.string().trim().url().max(1000).regex(/^https?:\/\//).or(z.literal("")).optional(),
  statusEvents: z.boolean().optional(),
  active: z.boolean().optional(),
});

async function admin() {
  const u = await getTeamUser();
  return u && u.role === "ADMIN" ? u : null;
}

export async function PATCH(req: Request, { params }: { params: Promise<{ cid: string }> }) {
  if (!(await admin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = patch.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Check the webhook URL" }, { status: 400 });
  const { webhookUrl, ...rest } = p.data;
  await db.erpClient.update({ where: { id: (await params).cid }, data: { ...rest, ...(webhookUrl !== undefined ? { webhookUrl: webhookUrl || null } : {}) } });
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request, { params }: { params: Promise<{ cid: string }> }) {
  if (!(await admin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const { rotate } = (await req.json().catch(() => ({}))) as { rotate?: string };
  const id = (await params).cid;
  if (rotate === "key") {
    const key = newApiKey();
    await db.erpClient.update({ where: { id }, data: { apiKeyHash: hashKey(key), apiKeyPrefix: key.slice(0, 13) } });
    return NextResponse.json({ apiKey: key });
  }
  if (rotate === "secret") {
    const secret = newSecret();
    await db.erpClient.update({ where: { id }, data: { signingSecret: secret } });
    return NextResponse.json({ signingSecret: secret });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
