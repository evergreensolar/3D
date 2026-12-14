// A salesperson's own customer link: read it (made the first time) or make a new one (the old link stops working).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { salesRefFor } from "@/lib/erp/sales";
import { env } from "@/lib/env";
import { sameOrigin } from "@/modules/configurator-quote/server/http";
import { overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (user.role !== "SALES") return NextResponse.json({ error: "Only salespeople have a customer link" }, { status: 403 });
  const p = z.object({ renew: z.boolean().default(false) }).safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (p.data.renew && overLimit(`salesref:${user.id}`, 5, 3600_000)) return NextResponse.json({ error: "Too many new links. Try again in an hour." }, { status: 429 });
  const ref = await salesRefFor(user.id, p.data.renew);
  if (!ref) return NextResponse.json({ error: "Not available" }, { status: 403 });
  return NextResponse.json({ ok: true, link: `${env.appUrl}/quote/${ref}` }, { headers: { "cache-control": "no-store" } });
}
