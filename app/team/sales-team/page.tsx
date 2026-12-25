// Admin: every salesperson ID on the portal. IDs are made automatically the first time someone clicks "Connect"
// in PVERP (or arrive in PVERP's team list) — nobody creates them by hand here.
import Link from "next/link";
import { requireTeamUser } from "@/lib/auth/session";
import { salesTeamReport } from "@/lib/erp/sales-team";
import { formatIST } from "@/lib/time";
import { PageHeader, StatStrip, Chip } from "@/components/ui/kit";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales team" };

const when = (d: Date | null) => (d ? formatIST(d, { day: "numeric", month: "short", year: "2-digit", hour: "numeric", minute: "2-digit" }) : "—");

export default async function SalesTeamPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  await requireTeamUser(["ADMIN"]);
  const { show } = await searchParams;
  const { rows, summary: s } = await salesTeamReport();
  const list = show === "inactive" ? rows.filter((r) => !r.active) : show === "all" ? rows : rows.filter((r) => r.active);
  const tab = (k: string, label: string, n: number) => (
    <Link href={`/team/sales-team${k === "active" ? "" : `?show=${k}`}`} className={`rounded-full px-3 py-1.5 text-sm font-semibold ring-1 ${(show ?? "active") === k ? "bg-ink text-white ring-ink" : "bg-white text-ink ring-slate-200"}`}>{label} ({n})</Link>
  );
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={["Team", "Sales"]}
        title="Sales team"
        sentence={<>Every salesperson ID. An ID is made the first time someone clicks <b>Connect</b> in PVERP — nobody needs to create one here. PVERP&apos;s team list switches people on and off.</>}
        right={<StatStrip stats={[
          { label: "Sales IDs", value: s.ids, context: `${s.fromPverp} came from PVERP` },
          { label: "Active", value: s.active, context: `${s.inactive} inactive · ${s.inRotation} in round robin`, tone: "money" },
          { label: "Signed in", value: s.signedInLast7Days, context: "in the last 7 days", tone: "energy" },
        ]} />}
      />
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {tab("active", "Active", s.active)}{tab("inactive", "Inactive", s.inactive)}{tab("all", "All", s.ids)}
        <a href="/api/team/sales-team" className="btn ml-auto bg-white text-ink ring-1 ring-slate-200">Download CSV</a>
      </div>
      <div className="card evg-list-box mt-4 overflow-x-auto">
        <table className="evg-list w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
            <tr><th className="px-4 py-3">Salesperson</th><th>Status</th><th>Came in</th><th>Last sign-in</th><th className="text-right">Open leads</th><th className="text-right">This month</th><th className="text-right">From own link</th><th className="pr-4 text-right">Approved</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.map((r) => (
              <tr key={r.id} className={r.active ? "" : "opacity-60"}>
                <td data-head className="px-4 py-2.5"><div className="font-semibold text-ink">{r.name}</div><div className="text-[11px] text-muted">{r.email}{r.phone ? ` · ${r.phone}` : ""}{r.erpUserId ? ` · PVERP ${r.erpUserId}` : ""}</div></td>
                <td data-l="Status" data-wide className="space-x-1 whitespace-nowrap">
                  {r.active ? <Chip tone="money">Active</Chip> : <Chip tone="alert">Inactive</Chip>}
                  {r.kind === "CHANNEL_PARTNER" ? <Chip tone="sun">Channel partner</Chip> : r.active && (r.inRotation ? <Chip tone="energy">Round robin</Chip> : <Chip>Not in round robin</Chip>)}
                </td>
                <td data-l="Came in" className="text-xs">{r.fromPverp ? "PVERP" : "Added here"}<div className="text-muted">{when(r.firstSeenAt)}</div></td>
                <td data-l="Last sign-in" className="text-xs">{when(r.lastSignInAt)}{r.lastInPverpListAt && <div className="text-muted" title="Last time PVERP's team list had this person">in PVERP list {when(r.lastInPverpListAt)}</div>}</td>
                <td data-l="Open leads" className="num text-right">{r.openLeads}</td>
                <td data-l="This month" className="num text-right">{r.leadsThisMonth}</td>
                <td data-l="From own link" className="num text-right">{r.hasOwnLink ? r.fromOwnLinkThisMonth : <span className="text-xs text-muted" title="Their link is made the first time they open the portal">no link yet</span>}</td>
                <td data-l="Approved" className="num pr-4 text-right">{r.approvedThisMonth}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={8} className="px-4 py-10 text-center text-muted">Nobody here yet. Salespeople appear the first time they click Connect in PVERP.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted">
        To switch someone off or take them out of the round robin, change it in PVERP (its team list is the master); the change reaches the portal at once or overnight.
        PVERP can also read this list: <code>GET /api/erp/v1/users</code> (signed).
      </p>
    </main>
  );
}
