// Salesperson view of a 3D quotation: the same configurator (with the Sales Coach and discount box) plus
// sharing, versions with "what changed", the customer's activity, site info, convert and cancel.
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { diffResults, type PriceResult } from "@/modules/configurator-quote/engine";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { canEditPrices, discountLimit, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";
import { baselineResult, canAccessQuote, clientCatalog, initialPriced, quoteInfo } from "@/modules/configurator-quote/server/view";
import { forQuote, refreshExpiry } from "@/modules/configurator-quote/server/quotes";
import { cpQuoteView } from "@/modules/configurator-quote/server/cp";
import { Configurator } from "@/modules/configurator-quote/ui/Configurator";
import { QuotePanel } from "@/modules/configurator-quote/ui/QuotePanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "3D quotation" };

export default async function QuoteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireTeamUser(undefined, { channelPartnerOk: true });
  const all = await loadCatalog();
  if (!isModuleEnabledFor(all.settings, user.role)) redirect("/team?error=forbidden");
  if (!(await canAccessQuote(user, id))) notFound();
  const raw = await db.quote3D.findUnique({ where: { id }, include: { currentVersion: true, createdBy: { select: { id: true, name: true, channelPartner: true } }, project: { select: { id: true, code: true } } } });
  if (!raw?.currentVersion) notFound();
  const q = await refreshExpiry(raw);
  const full = forQuote(all, q);
  const initial = initialPriced(full, q, q.currentVersion!);
  const cp = await cpQuoteView(user, q, initial.result, full);
  const [versions, events] = await Promise.all([
    // Only what the version list shows: no selection or catalogue snapshot (big JSON, not used here).
    db.quote3DVersion.findMany({ where: { quoteId: id }, orderBy: { versionNo: "desc" }, take: 50, select: {
      versionNo: true, createdAt: true, totalPrice: true, kw: true, createdByType: true, createdById: true,
      finalizedAt: true, note: true, discount: true, discountReason: true, result: true,
    } }),
    db.quote3DEvent.findMany({ where: { quoteId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const actorNames = new Map((await db.user.findMany({ where: { id: { in: versions.map((v) => v.createdById).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const slotName = (k: string) => full.catalog.slots.find((s) => s.key === k)?.name.en ?? k;
  const optName = (s: string, k: string | number | null) => (k === null ? "—" : full.catalog.options.find((o) => o.slotKey === s && o.key === String(k))?.name.en ?? String(k));

  return (
    <div>
      <Configurator
        mode="sales"
        data={clientCatalog(full, "sales")}
        quote={quoteInfo(q, q.currentVersion)}
        initial={initial}
        cp={cp ? { plan: cp.plan, topUp: cp.topUp, maxTopUp: cp.maxTopUp, canTopUp: cp.canTopUp, topUpApi: `/api/cq/quotes/${id}/topup`, gst: cp.gst, pdfApi: `/api/cq/quotes/${id}/pdf` } : null}
        baseline={await baselineResult(id)}
        discountMaxPct={discountLimit(full.settings, user.role)}
        discountNeedsApproval={!canEditPrices(full.settings, user.role)}
        discountPending={(q.discountRequest as { amount: number } | null)?.amount ?? null}
        api={{ price: `/api/cq/quotes/${id}/price`, save: `/api/cq/quotes/${id}/save`, finalize: `/api/cq/quotes/${id}/finalize`, share: `/api/cq/quotes/${id}/share`, pdf: `/api/cq/quotes/${id}/pdf` }}
      />
      <QuotePanel
        quote={{
          id: q.id, code: q.code, status: q.status, customerName: q.customerName, customerMobile: q.customerMobile, erpInquiryId: q.erpInquiryId,
          viewCount: q.viewCount, lastViewedAt: q.lastViewedAt?.toISOString() ?? null, sharedAt: q.sharedAt?.toISOString() ?? null,
          shareActive: !!q.shareTokenHash && !!q.shareExpiresAt && q.shareExpiresAt > new Date(), address: q.address ?? "", siteInfo: (q.siteInfo ?? {}) as Record<string, string | number | null>,
          project: q.project, owner: q.createdBy.name, accessCodeEnabled: full.settings.accessCodeEnabled,
          submittedAt: q.submittedAt?.toISOString() ?? null, canApproveDiscount: canEditPrices(full.settings, user.role),
          discountRequest: (q.discountRequest as { amount: number; reason: string; byName: string; at: string } | null) ?? null,
        }}
        versions={versions.map((v, i) => {
          const prev = versions[i + 1];
          const changes = prev ? diffResults(prev.result as unknown as PriceResult, v.result as unknown as PriceResult) : [];
          return {
            versionNo: v.versionNo, at: v.createdAt.toISOString(), total: v.totalPrice, kw: v.kw, by: v.createdByType === "CUSTOMER" ? "Customer" : v.createdById ? actorNames.get(v.createdById) ?? "Sales" : "System",
            finalized: !!v.finalizedAt, note: v.note, discount: v.discount, discountReason: v.discountReason,
            changes: changes.map((c) => ({ text: c.kind === "option" ? `${slotName(c.slotKey!)}: ${optName(c.slotKey!, c.from)} → ${optName(c.slotKey!, c.to)}` : `${c.kind}: ${c.from} → ${c.to}`, delta: c.delta })),
          };
        })}
        events={events.map((e) => ({ id: e.id, type: e.type, actor: e.actor, at: e.createdAt.toISOString(), meta: e.meta as Record<string, unknown> | null }))}
      />
    </div>
  );
}
