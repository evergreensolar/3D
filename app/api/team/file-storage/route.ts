// Admin: files on Cloudflare R2 (Admin → File storage). GET: how it stands. POST: connect (save and test), the
// browser's part of that test, and the small controls. Keys are never sent back, only their last 4 characters.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { overLimit } from "@/lib/ratelimit";
import { requestOrigin } from "@/lib/site-url";
import { ACTIONS, connect, fileAction, filesView, finishConnect } from "@/lib/storage/connect";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request) {
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return json({ error: "Admins only" }, 403);
  if (overLimit(`files-view:${u.id}`, 60, 60_000)) return json({ error: "Too many requests" }, 429);
  return json(await filesView(requestOrigin(req.headers)));
}

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), account: z.string().max(300).default(""), bucket: z.string().max(100).default(""), accessKeyId: z.string().max(200).default(""), secretAccessKey: z.string().max(400).default("") }).strict(),
  z.object({ action: z.literal("browser"), id: z.string().regex(/^[0-9a-f]{24}$/), read: z.boolean(), error: z.string().max(300).optional() }).strict(),
  z.object({ action: z.enum(ACTIONS) }).strict(),
]);

export async function POST(req: Request) {
  if (!sameOrigin(req)) return json({ error: "Cross-site request blocked" }, 403);
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return json({ error: "Admins only" }, 403);
  if (overLimit(`files:${u.id}`, 20, 60_000)) return json({ error: "Too many tries. Please wait a minute." }, 429);
  const p = body.safeParse(await req.json().catch(() => null));
  // never the input itself in an answer or a log: it may hold the secret
  if (!p.success) return json({ error: "Please check the fields" }, 400);
  const d = p.data;
  try {
    if (d.action === "connect") {
      const { action: _a, ...values } = d;
      const r = await connect(values, u.name);
      return json(r, r.ok ? 200 : 400);
    }
    if (d.action === "browser") {
      const r = await finishConnect(d.id, { read: d.read, error: d.error }, u.name, requestOrigin(req.headers));
      return json(r, r.ok ? 200 : 409);
    }
    const r = await fileAction(d.action, u.name);
    return json(r, r.ok ? 200 : 409);
  } catch (e) {
    console.error("[files] settings", (e as Error).message);
    return json({ error: "Something went wrong. Nothing was changed; please try again." }, 500);
  }
}
