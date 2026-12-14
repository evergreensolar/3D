// 3D quotations — sales dashboard: every quote with status, opened?, views, last viewed, total.
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Prisma, Quote3DStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui/kit";
import { formatIST } from "@/lib/time";
import { inr } from "@/modules/configurator-quote/engine/format";
import { quoteScope } from "@/modules/configurator-quote/server/view";
import { canEditPrices, getSettings, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";
import { QUOTE_STATUS_LABEL, QUOTE_STATUS_STYLE } from "@/modules/configurator-quote/ui/status";
import { MyLinkCard } from "@/components/sales/MyLinkCard";
import { Chip } from "@/components/ui/kit";
import { SOURCE_LABEL, myLink } from "../SalesHome";

export const dynamic = "force-dynamic";
export const metadata = { title: "3D quotations" };

export default async function QuotesPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const user = await requireTeamUser(undefined, { channelPartnerOk: true });
  const settings = await getSettings();
  if (!isModuleEnabledFor(settings, user.role)) redirect("/team?error=forbidden");
  const { q, status } = await searchParams;
  const where: Prisma.Quote3DWhereInput = { ...quoteScope(user) };
  if (status && status in QUOTE_STATUS_LABEL) where.status = status as Quote3DStatus;
  if (q) where.OR = [{ customerName: { contains: q } }, { code: { contains: q } }, { customerMobile: { contains: q.replace(/\D/g, "") || q } }, { erpInquiryId: { contains: q } }];
  const [quotes, counts] = await Promise.all([
    db.quote3D.findMany({ where, orderBy: { updatedAt: "desc" }, take: 300, include: { currentVersion: { select: { versionNo: true, kw: true, totalPrice: true, createdByType: true } }, createdBy: { select: { name: true } } } }),
    db.quote3D.groupBy({ by: ["status"], where: quoteScope(user), _count: { _all: true } }),
  ]);
  const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  // salespeople and channel partners: their own customer link (enquiries from it are theirs)
  const link = user.role === "SALES" ? await myLink(user.id) : null;
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={["Quotations", "3D configurator"]}
        title="3D quotations"
        sentence={<>Fixed package + upgrades, shown in 3D. {count("CUSTOMER_EDITED") ? <b className="font-semibold text-sun-600">{count("CUSTOMER_EDITED")} changed by the customer.</b> : null} {count("FINALIZED") ? <b className="font-semibold text-money-600">{count("FINALIZED")} accepted.</b> : null}</>}
        right={<div className="flex flex-wrap gap-2">
          {canEditPrices(settings, user.role) && <Link href="/team/quotes/admin" className="btn bg-white text-ink ring-1 ring-slate-200">Prices &amp; rules</Link>}
          {!link && <Link href="/quote" target="_blank" title="Customers can start their own quotation here (OTP-verified); it appears in this list (round robin)" className="btn bg-white text-ink ring-1 ring-slate-200">Customer self-quote page ↗</Link>}
          <Link href="/team/quotes/new" className="btn btn-primary">+ New 3D quote</Link>
        </div>}
      />
      {link && (
        <div className="card mt-6 p-4">
          <div className="mb-2 text-sm font-semibold text-ink">Your customer link <span className="font-normal text-muted">— enquiries made from it come straight to you</span></div>
          <MyLinkCard link={link.link} qr={link.qr} name={user.name} compact />
        </div>
      )}
      <form className="mt-6 flex flex-wrap gap-2">
        <input name="q" defaultValue={q} placeholder="Customer, mobile, code or inquiry id" className="h-10 w-full rounded-full bg-white px-4 text-sm ring-1 ring-slate-200 sm:w-72" />
        <select name="status" defaultValue={status ?? ""} className="h-10 rounded-full bg-white px-3 text-sm ring-1 ring-slate-200">
          <option value="">All statuses</option>
          {Object.entries(QUOTE_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v} ({count(k)})</option>)}
        </select>
        <button className="btn bg-slate-100 text-ink">Filter</button>
      </form>
      <div className="card mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
            <tr><th className="px-4 py-3">Quote</th><th>Customer</th><th>Size</th><th className="pr-5 text-right">Total</th><th>Status</th><th>Opened</th><th>Last change</th><th>Owner</th><th className="pr-4">Came from</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {quotes.map((x) => (
              <tr key={x.id} className="hover:bg-slate-50">
                <td className="px-4 py-2.5"><Link href={`/team/quotes/${x.id}`} className="font-semibold text-brand-600 hover:underline">{x.code}</Link>{x.erpInquiryId && <div className="text-[11px] text-muted">Inquiry {x.erpInquiryId}</div>}</td>
                <td>{x.customerName}<div className="text-[11px] text-muted">{x.customerMobile}</div></td>
                <td className="num">{x.currentVersion ? `${x.currentVersion.kw} kWp` : "—"}</td>
                <td className="num pr-5 text-right font-semibold">{x.currentVersion ? inr(x.currentVersion.totalPrice) : "—"}</td>
                <td><span className={`chip ${QUOTE_STATUS_STYLE[x.status]}`}>{QUOTE_STATUS_LABEL[x.status]}</span></td>
                <td className="text-xs">{x.viewCount ? <>👁 {x.viewCount}× <span className="text-muted">· {x.lastViewedAt ? formatIST(x.lastViewedAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""}</span></> : <span className="text-muted">not yet</span>}</td>
                <td className="text-xs text-muted">v{x.currentVersion?.versionNo} by {x.currentVersion?.createdByType === "CUSTOMER" ? "customer" : "sales"} · {formatIST(x.updatedAt, { day: "numeric", month: "short" })}</td>
                <td className="text-xs">{x.createdBy.name}</td>
                <td className="pr-4">{SOURCE_LABEL[x.leadSource ?? ""] ? <Chip tone={SOURCE_LABEL[x.leadSource!].tone}>{x.leadSource === "LINK" ? (x.createdById === user.id ? "Your link" : "Salesperson's link") : x.leadSource === "STAFF" ? "Made by staff" : SOURCE_LABEL[x.leadSource!].text}</Chip> : <span className="text-xs text-muted">—</span>}</td>
              </tr>
            ))}
            {!quotes.length && <tr><td colSpan={9} className="px-4 py-10 text-center text-muted">No quotations yet. Create one from an inquiry with “New 3D quote”.</td></tr>}
          </tbody>
        </table>
      </div>
    </main>
  );
}
