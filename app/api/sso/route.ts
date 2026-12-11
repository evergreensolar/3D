// The browser posts the one-time ticket from /sso/<ticket>: used once, then the team session starts.
import { NextResponse } from "next/server";
import { startTeamSession } from "@/lib/auth/session";
import { consumeTicket } from "@/lib/erp/sso";
import { clientMeta } from "@/lib/request";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  // Same-origin form post only (no other site can make a browser use a ticket).
  // The landing page sends no referrer, so browsers post with "Origin: null"; then the browser's own
  // Sec-Fetch-Site (which pages cannot set) must say same-origin.
  const nullOrigin = req.headers.get("origin") === "null" && req.headers.get("sec-fetch-site") === "same-origin";
  if (!nullOrigin && !sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  const ticket = String(form?.get("ticket") ?? "");
  const got = await consumeTicket(ticket, clientMeta(req).ip);
  // Relative redirects: always back to this same site, whatever host name it is reached by.
  const go = (path: string) => new NextResponse(null, { status: 303, headers: { location: path, "cache-control": "no-store" } });
  if (!got) return go("/sso/expired");
  await startTeamSession(got.user);
  return go(got.next);
}
