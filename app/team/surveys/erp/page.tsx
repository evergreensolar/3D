// Admin: ERP connections (API key, signing secret, webhook) and the webhook calls sent to the ERP.
import { lastAttempt } from "@/lib/erp/design-push";
import Link from "next/link";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { headers } from "next/headers";
import { env } from "@/lib/env";
import { requestOrigin, siteUrlOverride } from "@/lib/site-url";
import { PageHeader, rv } from "@/components/ui/kit";
import { formatIST } from "@/lib/time";
import { ErpAdmin } from "./ErpAdmin";
import { passwordAdminsOnly } from "@/lib/erp/sso";
import { nextInTurn, rotation } from "@/lib/erp/sales";
import { pverpAddresses } from "@/lib/erp/guard";
import { baseOf, DEFAULT_SURVEY_PATH, resolveUrl, testOpen } from "@/lib/erp/pverp";
import { whatsappSwitchState } from "@/lib/notify/whatsapp-switch";
import { PVERP_WHATSAPP_PATH } from "@/lib/notify/pverp-whatsapp";

export const dynamic = "force-dynamic";
export const metadata = { title: "ERP connection" };

export default async function ErpPage() {
  await requireTeamUser(["ADMIN"]);
  const [ssoOnly, sellers, rot] = await Promise.all([passwordAdminsOnly(), rotation(), db.appSetting.findUnique({ where: { key: "salesRotation" } })]);
  const nextId = nextInTurn(sellers, (rot?.value as { lastUserId?: string } | null)?.lastUserId)?.id;
  const openBy = await db.quote3D.groupBy({ by: ["createdById"], where: { createdById: { in: sellers.map((u) => u.id) }, status: { notIn: ["CONVERTED_TO_PROJECT", "EXPIRED", "CANCELLED"] } }, _count: { _all: true } });
  const [clients, deliveries] = await Promise.all([
    db.erpClient.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { surveys: true } } } }),
    db.erpDelivery.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { survey: { select: { id: true, code: true } } } }),
  ]);
  // Lock to PVERP: where calls came from in the last 30 days, and the addresses PVERP's host names point to.
  const seen = await db.apiLog.groupBy({ by: ["erpClientId", "ip"], where: { direction: "IN", erpClientId: { in: clients.map((c) => c.id) }, ip: { not: null }, at: { gt: new Date(Date.now() - 30 * 86_400_000) } }, _count: { _all: true }, _max: { at: true } });
  const resolved = Object.fromEntries(await Promise.all(clients.map(async (c) => [c.id, await pverpAddresses(c).catch(() => [])] as const)));
  const whatsapp = await whatsappSwitchState();
  const fmt = (d: Date | null) => (d ? formatIST(d, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <Link href="/team/surveys" className="text-xs font-semibold text-brand-600">← Design requests</Link>
      <PageHeader eyebrow={["Design requests", "Admin", "ERP link"]} title="ERP connection"
        sentence={<>The ERP pushes surveys to <code className="rounded bg-canvas px-1 break-all">{env.appUrl}/api/erp/v1/surveys</code>, asks for status, and gets the final files on its webhook when the customer approves. Give the vendor the API key, the signing secret and <b>docs/erp-api.md</b>.</>} />
      <div {...rv(4)} className="reveal mt-8">
        <ErpAdmin
          baseUrl={`${env.appUrl}/api/erp/v1`}
          ssoOnly={ssoOnly}
          whatsapp={{ ...whatsapp, path: PVERP_WHATSAPP_PATH }}
          site={{ current: env.appUrl, fromSetting: !!siteUrlOverride(), envUrl: (process.env.APP_URL || "").replace(/\/$/, ""), here: requestOrigin(await headers()) }}
          sellers={sellers.map((u) => ({ id: u.id, name: u.name, email: u.email, erpUserId: u.erpUserId, next: u.id === nextId, open: openBy.find((x) => x.createdById === u.id)?._count._all ?? 0 }))}
          clients={clients.map((c) => ({ id: c.id, name: c.name, prefix: c.apiKeyPrefix, webhookUrl: c.webhookUrl ?? "", statusEvents: c.statusEvents, active: c.active, lastUsed: fmt(c.lastUsedAt), surveys: c._count.surveys, usersUrl: c.usersUrl ?? "", surveyUrl: c.surveyUrl ?? "", usersSynced: fmt(c.usersSyncedAt), usersNote: c.usersSyncNote ?? "",
            baseUrl: c.baseUrl ?? "", baseInUse: baseOf(c), signToPverp: c.signToPverp, progressEvents: c.progressEvents, tokenLast4: c.erpTokenEnc ? c.erpTokenLast4 ?? "····" : null, testUntil: testOpen(c) ? fmt(c.testOpenUntil) : null,
            surveyAddr: resolveUrl(c, c.surveyUrl, DEFAULT_SURVEY_PATH),
            allowedDomain: c.allowedDomain ?? "", fileHosts: c.fileHosts ?? "", allowedIps: c.allowedIps ?? "", ipLock: c.ipLock, resolved: resolved[c.id] ?? [],
            seen: seen.filter((x) => x.erpClientId === c.id).sort((a, b) => b._count._all - a._count._all).slice(0, 10).map((x) => ({ ip: x.ip!, calls: x._count._all, last: fmt(x._max.at) })) }))}
          deliveries={deliveries.map((d) => {
            const a = lastAttempt(d.sentFiles);
            return { id: d.id, eventId: d.eventId, event: d.event, status: d.status, attempts: d.attempts, lastStatus: d.lastStatus, lastResponse: d.lastResponse?.slice(0, 2000) ?? null, next: d.status === "PENDING" ? fmt(d.nextRetryAt) : null, at: fmt(d.createdAt), surveyId: d.survey.id, surveyCode: d.survey.code,
              warning: d.warning, files: a?.files ?? null, left: a?.left ?? null };
          })}
        />
      </div>
    </main>
  );
}
