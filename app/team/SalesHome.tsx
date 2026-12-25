// The salesperson's home: their own customer link, the leads given to them and what needs them. Nothing else.
import Link from "next/link";
import QRCode from "qrcode";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { salesRefFor } from "@/lib/erp/sales";
import { formatIST, IST_OFFSET_MIN } from "@/lib/time";
import { greetingFor } from "@/lib/greeting";
import { PageHeader, StatStrip, CardHead, Chip, rv } from "@/components/ui/kit";
import { Icon } from "@/components/ui/Icon";
import { AutoRefresh } from "@/components/home/live";
import { AppHome } from "@/components/home/AppHome";
import { salesWaiting } from "@/lib/home-waiting";
import { MyLinkCard } from "@/components/sales/MyLinkCard";
import { QUOTE_STATUS_LABEL, QUOTE_STATUS_STYLE } from "@/modules/configurator-quote/ui/status";

const CLOSED = ["CONVERTED_TO_PROJECT", "EXPIRED", "CANCELLED"] as const;
export const SOURCE_LABEL: Record<string, { text: string; tone: "money" | "energy" | "sun" | "neutral" }> = {
  LINK: { text: "Your link", tone: "money" }, ROUND_ROBIN: { text: "Website · round robin", tone: "energy" },
  WEBSITE: { text: "Website", tone: "energy" }, ERP: { text: "PVERP", tone: "sun" }, STAFF: { text: "Made by you", tone: "neutral" },
};

function ago(d: Date, now: number) {
  const m = Math.round((now - d.getTime()) / 60000);
  if (m < 60) return m < 1 ? "just now" : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

// QR images by link. A link never changes its QR, so each one is drawn once per process, not on every page view.
const qrCache = new Map<string, Promise<string>>();

/** Link + QR for a salesperson (made the first time). */
export async function myLink(userId: string) {
  const ref = await salesRefFor(userId);
  if (!ref) return null;
  const link = `${env.appUrl}/quote/${ref}`;
  let qr = qrCache.get(link);
  if (!qr) {
    if (qrCache.size > 1000) qrCache.clear(); // a simple cap; there are far fewer salespeople than this
    qr = QRCode.toDataURL(link, { margin: 1, width: 320 });
    qrCache.set(link, qr);
    qr.catch(() => qrCache.delete(link)); // a failure is not kept: the next view tries again
  }
  return { link, qr: await qr };
}

export async function SalesHome({ user }: { user: User }) {
  const now = new Date(), nowMs = now.getTime();
  const ist = new Date(nowMs + IST_OFFSET_MIN * 60000);
  const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MIN * 60000);
  const mine = { createdById: user.id };
  const [mineLink, leads, open, fresh, needYou, approvedMonth, viaLinkMonth] = await Promise.all([
    myLink(user.id),
    db.quote3D.findMany({
      where: { ...mine, status: { notIn: [...CLOSED] } },
      orderBy: [{ assignedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], take: 60,
      select: { id: true, code: true, customerName: true, customerMobile: true, status: true, erpStatus: true, erpInquiryId: true, leadSource: true, assignedAt: true, createdAt: true, viewCount: true, lastViewedAt: true, currentVersion: { select: { kw: true, totalPrice: true } } },
    }),
    db.quote3D.count({ where: { ...mine, status: { notIn: [...CLOSED] } } }),
    db.quote3D.count({ where: { ...mine, status: { notIn: [...CLOSED] }, OR: [{ assignedAt: { gt: new Date(nowMs - 7 * 86400000) } }, { assignedAt: null, createdAt: { gt: new Date(nowMs - 7 * 86400000) } }] } }),
    salesWaiting(user.id),
    db.quote3D.count({ where: { ...mine, finalizedAt: { gte: monthStart } } }),
    db.quote3D.count({ where: { ...mine, leadSource: "LINK", createdAt: { gte: monthStart } } }),
  ]);
  const firstName = user.name.split(/\s+/)[0];
  const urgent = leads.filter((q) => q.status === "CUSTOMER_EDITED" || q.status === "SUBMITTED");

  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <AutoRefresh />
      <AppHome now={now} name={user.name} role="Sales"
        waiting={{
          count: needYou,
          items: urgent.map((q) => ({ id: q.id, href: `/team/quotes/${q.id}`, title: q.customerName, sub: `${QUOTE_STATUS_LABEL[q.status]} · ${q.code}${q.currentVersion ? ` · ${q.currentVersion.kw} kW` : ""}`, icon: "rupee", tone: "sun" })),
          more: needYou > urgent.length ? { href: "/team/quotes", label: "All my quotations" } : undefined,
        }}
        tiles={[
          { href: "#leads", label: "My leads", icon: "users", tone: "energy" },
          { href: "/team/quotes", label: "Quotes", icon: "rupee", tone: "money" },
          { href: "/team/quotes/new", label: "New 3D quote", icon: "plus", tone: "sun" },
          { href: "#my-link", label: "My customer link", icon: "link", tone: "meet" },
        ]}
        pills={[
          { href: "#leads", label: "Open leads", icon: "users", count: open },
          { href: "/team/quotes?status=CUSTOMER_EDITED", label: "Customer changed", icon: "chat" },
          { href: "/team/quotes?status=SUBMITTED", label: "Sent to you", icon: "arrow" },
          { href: "/team/quotes?status=FINALIZED", label: "Approved", icon: "check" },
          { href: "/team/quotes", label: "All quotations", icon: "file" },
        ]}
        reports={[
          { href: "#leads", label: "New leads", sub: `${fresh} new this week`, icon: "spark", tone: "sun" },
          { href: "#my-link", label: "Your link", sub: `${viaLinkMonth} leads from it this month`, icon: "link", tone: "money" },
        ]}
        month={[
          { label: "Approved", value: String(approvedMonth), sub: `${viaLinkMonth} from your link`, icon: "check", tone: "money", href: "/team/quotes?status=FINALIZED" },
          { label: "Open leads", value: String(open), sub: `${fresh} new this week`, icon: "users", tone: "energy", href: "#leads" },
        ]}
      />
      <div className="max-lg:hidden"><PageHeader
        eyebrow={["Sales", formatIST(now, { weekday: "long" })]}
        title={<>{greetingFor(now)}, {firstName}</>}
        sentence={fresh ? <>{fresh} new lead{fresh > 1 ? "s" : ""} this week{needYou ? <>, and <b className="font-semibold text-sun-600">{needYou} customer{needYou > 1 ? "s" : ""} waiting for you</b>.</> : "."}</> : needYou ? <><b className="font-semibold text-sun-600">{needYou} customer{needYou > 1 ? "s are" : " is"} waiting for you.</b></> : <>No new leads this week. Send your link to a few customers.</>}
        right={<StatStrip stats={[
          { label: "Open leads", value: open, context: `${fresh} new this week`, tone: "energy" },
          { label: "Waiting for you", value: needYou, context: "customer changed or sent", tone: "sun" },
          { label: "Approved", value: approvedMonth, context: `this month · ${viaLinkMonth} from your link`, tone: "money" },
        ]} />}
      /></div>

      <div className="mt-8 grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
        <section {...rv(3)} id="my-link" className="reveal card p-6 lg:col-span-12">
          <CardHead icon="arrow" tone="money" title="Your customer link" subtitle="Your own quotation link — customers who start from it are your leads" />
          <div className="mt-4">{mineLink ? <MyLinkCard link={mineLink.link} qr={mineLink.qr} name={user.name} /> : <p className="text-sm text-muted">Not available for this account.</p>}</div>
        </section>

        {urgent.length > 0 && (
          <section {...rv(4)} className="reveal card p-6 lg:col-span-12">
            <CardHead icon="bell" tone="sun" title="Waiting for you" subtitle="The customer changed the quotation or sent it to you — answer these first" chip={<Chip tone="sun" dot>{urgent.length}</Chip>} />
            <ul className="mt-4 grid gap-2 sm:grid-cols-2">
              {urgent.map((q) => (
                <li key={q.id}><Link href={`/team/quotes/${q.id}`} className="flex items-center gap-3 rounded-2xl px-3 py-2 ring-1 ring-sun-100 transition-colors hover:bg-sun-50">
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-ink">{q.customerName}</span>
                    <span className="block truncate text-xs text-muted">{QUOTE_STATUS_LABEL[q.status]} · {q.code}{q.currentVersion ? ` · ${q.currentVersion.kw} kW` : ""}</span></span>
                  <Icon name="arrow" className="h-4 w-4 text-slate-300" />
                </Link></li>
              ))}
            </ul>
          </section>
        )}

        <section {...rv(5)} id="leads" className="reveal card p-0 lg:col-span-12">
          <div className="flex flex-wrap items-center gap-3 p-6 pb-3">
            <div className="min-w-0 flex-1 max-lg:basis-full"><CardHead icon="users" tone="energy" title="My leads" subtitle="Every enquiry given to you: your link, the website round robin or PVERP" chip={<Chip tone="energy">{open} open</Chip>} /></div>
            <Link href="/team/quotes/new" className="btn btn-primary">+ New 3D quote</Link>
          </div>
          {leads.length === 0 ? <p className="px-6 pb-6 text-sm text-muted">No leads yet. New enquiries appear here as soon as they reach you.</p> : (
            <div className="evg-list-box overflow-x-auto max-md:px-3!">
              <table className="evg-list w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-muted"><tr><th className="px-6 py-2">Customer</th><th>Came from</th><th>Status</th><th>Size · price</th><th>Customer opened</th><th className="pr-6">Got it</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.map((q) => {
                    const at = q.assignedAt ?? q.createdAt;
                    const isNew = nowMs - at.getTime() < 86400000;
                    const src = SOURCE_LABEL[q.leadSource ?? ""] ?? (q.erpInquiryId ? SOURCE_LABEL.ERP : null);
                    return (
                      <tr key={q.id} className="hover:bg-slate-50">
                        <td data-head className="px-6 py-2.5"><Link href={`/team/quotes/${q.id}`} className="font-semibold text-brand-600 hover:underline">{q.customerName}</Link>{isNew && <Chip tone="sun" dot className="ml-2">New</Chip>}
                          <div className="text-[11px] text-muted">{q.code}{q.erpInquiryId ? ` · PVERP ${q.erpInquiryId}` : ""} · {q.customerMobile}</div></td>
                        <td data-l="Came from">{src ? <Chip tone={src.tone}>{src.text}</Chip> : <span className="text-xs text-muted">—</span>}</td>
                        <td data-l="Status" data-top><div><span className={`chip ${QUOTE_STATUS_STYLE[q.status]}`}>{QUOTE_STATUS_LABEL[q.status]}</span>{q.erpStatus && <div className="text-[11px] text-muted">CRM: {q.erpStatus.replace(/_/g, " ").toLowerCase()}</div>}</div></td>
                        <td data-l="Size · price" className="num text-xs">{q.currentVersion ? `${q.currentVersion.kw} kW · ₹${q.currentVersion.totalPrice.toLocaleString("en-IN")}` : "—"}</td>
                        <td data-l="Customer opened" className="text-xs">{q.viewCount ? <span>👁 {q.viewCount}× {q.lastViewedAt && <span className="text-muted">· {ago(q.lastViewedAt, nowMs)}</span>}</span> : <span className="text-muted">not yet</span>}</td>
                        <td data-l="Got it" className="pr-6 text-xs text-muted">{ago(at, nowMs)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-6 py-4 text-xs"><Link href="/team/quotes" className="font-semibold text-brand-600">All my quotations (closed ones too) →</Link></div>
        </section>
      </div>
    </main>
  );
}
