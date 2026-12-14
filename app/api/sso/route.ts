// The browser posts the one-time ticket from /sso/<ticket>: used once, then the team session starts.
import { NextResponse } from "next/server";
import { startTeamSession } from "@/lib/auth/session";
import { salesRefFor } from "@/lib/erp/sales";
import { consumeTicket } from "@/lib/erp/sso";
import { clientMeta } from "@/lib/request";
import { sameOrigin } from "@/modules/configurator-quote/server/http";
import { logLogin, maskMobile } from "@/lib/loginlog";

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
  if (!got) { await logLogin({ kind: "PVERP_SSO", ok: false, detail: "Link expired, already used or not valid", req }); return go("/sso/expired"); }
  await startTeamSession(got.user, "sso"); // from PVERP: no password, so the 7-day password rule does not apply
  // A salesperson's own customer link is made on their first Connect, so it is ready on their page.
  if (got.user.role === "SALES") await salesRefFor(got.user.id).catch(() => null);
  await logLogin({ kind: "PVERP_SSO", ok: true, userId: got.user.id, who: `${got.user.name} <${got.user.email}>`, detail: got.user.role, req });
  return go(got.next);
}
