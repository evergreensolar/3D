// Admin: PVERP sign-in policy (password sign-in for admins only), the site's public address, and the switch
// "Send WhatsApp messages through PVERP" (WHATSAPP_PROVIDER=pverp in the runtime config).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getTeamUser } from "@/lib/auth/session";
import { setPasswordAdminsOnly } from "@/lib/erp/sso";
import { saveSiteUrl, siteUrlSchema } from "@/lib/site-url";
import { sameOrigin } from "@/modules/configurator-quote/server/http";
import { setWhatsAppViaPverp } from "@/lib/notify/whatsapp-switch";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const u = await getTeamUser();
  if (!u || u.role !== "ADMIN") return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const p = z.object({ passwordAdminsOnly: z.boolean().optional(), siteUrl: z.string().max(200).nullable().optional(), whatsappViaPverp: z.boolean().optional(), whatsappClientId: z.string().max(40).optional() }).strict().safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  if (p.data.passwordAdminsOnly !== undefined) await setPasswordAdminsOnly(p.data.passwordAdminsOnly);
  if (p.data.siteUrl !== undefined) {
    // The public address for every link and API URL (overrides APP_URL); null = back to APP_URL.
    const r = p.data.siteUrl === null || p.data.siteUrl.trim() === "" ? null : siteUrlSchema.safeParse(p.data.siteUrl);
    if (r && !r.success) return NextResponse.json({ error: r.error.issues[0]?.message ?? "Invalid address" }, { status: 400 });
    await saveSiteUrl(r ? r.data : null);
  }
  if (p.data.whatsappViaPverp !== undefined) {
    const r = await setWhatsAppViaPverp(p.data.whatsappViaPverp, p.data.whatsappClientId);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
    return NextResponse.json({ ok: true, whatsapp: r.state });
  }
  return NextResponse.json({ ok: true });
}
