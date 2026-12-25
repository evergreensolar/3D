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
import { AppHome } from "@/components/home/AppHome";
import { getCpPlan } from "@/modules/configurator-quote/server/cp";
import type { CpAmt } from "@/modules/configurator-quote/engine";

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
  const plan = user.channelPartner ? await getCpPlan() : null;
  // this list is a channel partner's home: on phones it starts with the same greeting and tiles as everyone's home
  const cpHome = user.channelPartner && !q && !status;
  const urgent = quotes.filter((x) => x.status === "CUSTOMER_EDITED" || x.status === "SUBMITTED");
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      {cpHome && (
        <AppHome now={new Date()} name={user.name} role="Channel partner"
          waiting={{
            count: count("CUSTOMER_EDITED") + count("SUBMITTED"),
            items: urgent.slice(0, 8).map((x) => ({ id: x.id, href: `/team/quotes/${x.id}`, title: x.customerName, sub: `${QUOTE_STATUS_LABEL[x.status]} · ${x.code}${x.currentVersion ? ` · ${x.currentVersion.kw} kW` : ""}`, icon: "rupee", tone: "sun" })),
            more: count("CUSTOMER_EDITED") + count("SUBMITTED") > 8 ? { href: "/team/quotes?status=CUSTOMER_EDITED", label: "All changed by the customer" } : undefined,
          }}
          tiles={[
            { href: "#quotes", label: "My quotes", icon: "rupee", tone: "money" },
            { href: "/team/quotes/new", label: "New 3D quote", icon: "plus", tone: "sun" },
            ...(link ? [{ href: "#my-link", label: "My customer link", icon: "link", tone: "meet" }] : []),
            ...(plan?.enabled ? [{ href: "#earning", label: "My earning", icon: "chart", tone: "energy" }] : []),
          ]}
          pills={Object.entries(QUOTE_STATUS_LABEL).filter(([k]) => count(k) > 0).map(([k, label]) => ({ href: `/team/quotes?status=${k}`, label, icon: "file", count: count(k) }))}
        />
      )}
      <div className={cpHome ? "max-lg:hidden" : undefined}><PageHeader
        eyebrow={["Quotations", "3D configurator"]}
        title="3D quotations"
        sentence={<>Fixed package + upgrades, shown in 3D. {count("CUSTOMER_EDITED") ? <b className="font-semibold text-sun-600">{count("CUSTOMER_EDITED")} changed by the customer.</b> : null} {count("FINALIZED") ? <b className="font-semibold text-money-600">{count("FINALIZED")} accepted.</b> : null}</>}
        right={<div className="flex flex-wrap gap-2">
          {canEditPrices(settings, user.role) && <Link href="/team/quotes/admin" className="btn bg-white text-ink ring-1 ring-slate-200">Prices &amp; rules</Link>}
          {!link && <Link href="/quote" target="_blank" title="Customers can start their own quotation here (OTP-verified); it appears in this list (round robin)" className="btn bg-white text-ink ring-1 ring-slate-200">Customer self-quote page ↗</Link>}
          <Link href="/team/quotes/new" className="btn btn-primary">+ New 3D quote</Link>
        </div>}
      /></div>
      {plan?.enabled && <div id="earning"><CpPlanCard plan={plan} /></div>}
      {link && (
        <div id="my-link" className="card mt-6 p-4">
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
      <div id="quotes" className="card evg-list-box mt-4 overflow-x-auto">
        <table className="evg-list w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
            <tr><th className="px-4 py-3">Quote</th><th>Customer</th><th>Size</th><th className="pr-5 text-right">Total</th><th>Status</th><th>Opened</th><th>Last change</th><th>Owner</th><th className="pr-4">Came from</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {quotes.map((x) => (
              <tr key={x.id} className="hover:bg-slate-50">
                <td data-head className="px-4 py-2.5"><Link href={`/team/quotes/${x.id}`} className="font-semibold text-brand-600 hover:underline">{x.code}</Link>{x.erpInquiryId && <div className="text-[11px] text-muted">Inquiry {x.erpInquiryId}</div>}</td>
                <td data-l="Customer"><div>{x.customerName}<div className="text-[11px] text-muted">{x.customerMobile}</div></div></td>
                <td data-l="Size" className="num">{x.currentVersion ? `${x.currentVersion.kw} kWp` : "—"}</td>
                <td data-l="Total" className="num pr-5 text-right font-semibold">{x.currentVersion ? inr(x.currentVersion.totalPrice) : "—"}</td>
                <td data-l="Status" data-top><span className={`chip ${QUOTE_STATUS_STYLE[x.status]}`}>{QUOTE_STATUS_LABEL[x.status]}</span></td>
                <td data-l="Opened" className="text-xs">{x.viewCount ? <span>👁 {x.viewCount}× <span className="text-muted">· {x.lastViewedAt ? formatIST(x.lastViewedAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""}</span></span> : <span className="text-muted">not yet</span>}</td>
                <td data-l="Last change" className="text-xs text-muted"><span>v{x.currentVersion?.versionNo} by {x.currentVersion?.createdByType === "CUSTOMER" ? "customer" : "sales"} · {formatIST(x.updatedAt, { day: "numeric", month: "short" })}</span></td>
                <td data-l="Owner" className="text-xs">{x.createdBy.name}</td>
                <td data-l="Came from" className="pr-4">{SOURCE_LABEL[x.leadSource ?? ""] ? <Chip tone={SOURCE_LABEL[x.leadSource!].tone}>{x.leadSource === "LINK" ? (x.createdById === user.id ? "Your link" : "Salesperson's link") : x.leadSource === "STAFF" ? "Made by staff" : SOURCE_LABEL[x.leadSource!].text}</Chip> : <span className="text-xs text-muted">—</span>}</td>
              </tr>
            ))}
            {!quotes.length && <tr><td colSpan={9} className="px-4 py-10 text-center text-muted">No quotations yet. Create one from an inquiry with “New 3D quote”.</td></tr>}
          </tbody>
        </table>
      </div>
    </main>
  );
}

/** A channel partner's plan in plain words (the admin's CP plan): what they earn on every quotation. */
function CpPlanCard({ plan }: { plan: Awaited<ReturnType<typeof getCpPlan>> }) {
  const amt = (a: CpAmt | undefined, of: string) => (!a || !a.value ? null : a.mode === "PCT" ? <><b className="text-money-600">{a.value}%</b> {of}</> : <><b className="text-money-600">{inr(a.value)}</b> {of}</>);
  const kit = plan.package;
  const items = [
    { t: "Every kit / package", v: amt(kit.profit, "of the package price"), note: kit.install.value ? <> + installation {amt(kit.install, "")}</> : <> — installation and everything else included</> },
    { t: "Panels (more panels, a better panel, and the bigger inverter they need)", v: amt(plan.panelUpsell?.profit ?? plan.extraPanels.profit, "of what they add") },
    { t: "Every other upgrade", v: amt(plan.upsell?.profit, "of what it adds"), note: <> — G+1 → G+2, lightning arrester, structure, another inverter brand, walkway …</> },
  ].filter((x) => x.v);
  return (
    <section className="card mt-6 p-4 ring-1 ring-amber-300/60" data-cp-plan>
      <div className="text-sm font-semibold text-ink">Your earning on every quotation</div>
      <ul className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
        {items.map((x) => <li key={x.t} className="rounded-xl bg-money-50 p-3"><div className="text-xs text-muted">{x.t}</div><div className="mt-0.5">{x.v}{x.note}</div></li>)}
      </ul>
      {plan.topUp.allowed && <p className="mt-2 text-sm text-muted">On top of that you can add <b className="text-ink">your own profit</b>{plan.topUp.plusGst ? " (the customer pays it plus GST)" : ""} at the end of each quotation — it shows what the customer pays and makes the PDF for your customer.</p>}
      <p className="mt-1 text-sm text-muted">The customer pays Evergreen directly. Evergreen pays you your share and your extra profit (the customer&apos;s amount less Evergreen&apos;s part and the GST) — you never pay Evergreen.</p>
    </section>
  );
}
