// Design requests from the ERP (and older full surveys): the designer queue, and where every request stands.
import Link from "next/link";
import type { Prisma, SurveyStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader, StatStrip, Chip, rv } from "@/components/ui/kit";
import { expectedSlots, type SurveyPayload } from "@/lib/erp/schema";
import { SURVEY_STATUS_LABEL, SURVEY_STATUS_TONE } from "@/lib/erp/status";
import { formatIST } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design requests" };

const GROUPS: { key: string; label: string; statuses: SurveyStatus[] }[] = [
  { key: "queue", label: "Waiting for a designer", statuses: ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFT_READY"] },
  { key: "design", label: "In design", statuses: ["AI_DRAFTING", "WAITING_ENGINEER", "DESIGN_IN_PROGRESS", "DESIGN_HEAD_REVIEW", "REVISION"] },
  { key: "customer", label: "With the customer", statuses: ["SENT_TO_CUSTOMER"] },
  { key: "done", label: "Approved", statuses: ["APPROVED", "FINAL_READY"] },
  { key: "cancelled", label: "Cancelled", statuses: ["CANCELLED"] },
];

export default async function SurveysPage({ searchParams }: { searchParams: Promise<{ g?: string; q?: string }> }) {
  const user = await requireTeamUser();
  const { g = "queue", q } = await searchParams;
  const group = GROUPS.find((x) => x.key === g) ?? GROUPS[0];
  const search: Prisma.SurveyRequestWhereInput = q ? { OR: [{ customerName: { contains: q } }, { code: { contains: q } }, { erpSurveyId: { contains: q } }, { address: { contains: q } }] } : {};
  const [rows, counts] = await Promise.all([
    db.surveyRequest.findMany({
      where: { ...search, status: { in: group.statuses } }, orderBy: { createdAt: group.key === "queue" ? "asc" : "desc" }, take: 200,
      include: { engineer: { select: { name: true } }, erpClient: { select: { name: true } }, project: { select: { code: true, designer: { select: { name: true } } } }, files: { select: { slot: true, status: true } } },
    }),
    db.surveyRequest.groupBy({ by: ["status"], where: search, _count: { _all: true } }),
  ]);
  const n = (st: SurveyStatus[]) => counts.filter((c) => st.includes(c.status)).reduce((a, c) => a + c._count._all, 0);
  const clients = user.role === "ADMIN" ? await db.erpClient.count() : 1;
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Design requests", "From the ERP", `${n(GROUPS.flatMap((x) => x.statuses))} received`]} title="Design requests, ready to design"
        sentence={<>The ERP asks for a design against one of its site surveys. The survey, its photos and measurements stay in the ERP and open live from here. Pick one from the queue and start the design — the project is created with the customer&apos;s details. {user.role === "ADMIN" && <Link className="font-semibold text-brand-600" href="/team/surveys/erp">ERP connection →</Link>}</>}
        right={<div className="flex flex-col items-stretch gap-3 sm:items-end">
          {user.role === "ADMIN" && <Link href="/team/surveys/erp" className="btn-secondary self-start sm:self-end">⚙ ERP connection · API key &amp; webhook</Link>}
          <StatStrip stats={[
          { label: "In the queue", value: n(GROUPS[0].statuses), context: "waiting for a designer" },
          { label: "In design", value: n(GROUPS[1].statuses) },
          { label: "Approved", value: n(GROUPS[3].statuses) },
        ]} /></div>} />
      {clients === 0 && <p {...rv(4)} className="reveal mt-6 rounded-2xl bg-sun-50 p-4 text-sm text-sun-600">No ERP is connected yet. <Link className="font-semibold underline" href="/team/surveys/erp">Add the ERP connection</Link> and hand the API key, secret and docs/erp-api.md to the ERP vendor.</p>}
      <div {...rv(4)} className="reveal mt-8 flex flex-wrap items-center gap-2">
        {GROUPS.map((x) => (
          <Link key={x.key} href={`/team/surveys?g=${x.key}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className={`chip ${x.key === group.key ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-600 ring-slate-200"}`}>
            {x.label} <b className="num ml-1">{n(x.statuses)}</b>
          </Link>
        ))}
        <form className="ml-auto"><input type="hidden" name="g" value={group.key} /><input name="q" defaultValue={q} placeholder="Search name, design ID, address" className="input w-64" /></form>
      </div>
      <div {...rv(5)} className="reveal card mt-3 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-[11px] text-muted uppercase">
            <th className="px-4 py-2.5 font-semibold">Design ID</th><th className="px-3 font-semibold">Customer</th><th className="px-3 font-semibold">Roof · route</th>
            <th className="px-3 font-semibold">Site survey</th><th className="px-3 font-semibold">Requested by</th><th className="px-3 font-semibold">Status</th><th className="px-3 font-semibold">Received</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted">No design requests here.</td></tr>}
            {rows.map((s) => {
              const exp = s.payload ? expectedSlots(s.payload as unknown as SurveyPayload, s.files.map((f) => f.slot)).filter((e) => e.required) : [];
              const have = exp.filter((e) => s.files.some((f) => f.slot === e.slot && f.status === "STORED")).length;
              const failed = s.files.filter((f) => f.status === "FAILED").length;
              return (
                <tr key={s.id} className="hover:bg-canvas">
                  <td className="px-4 py-2.5"><Link href={`/team/surveys/${s.id}`} className="font-semibold text-brand-600">{s.code}</Link><div className="text-[11px] text-muted">{s.liveDetails ? "ERP survey" : "Full survey · ERP"} {s.erpSurveyId}</div></td>
                  <td className="px-3"><div className="font-medium text-ink">{s.customerName}</div><div className="max-w-[220px] truncate text-[11px] text-muted">{s.address}</div></td>
                  <td className="px-3"><div>{s.roofType.replace(/_/g, " ")} · {s.capacityKw} kW</div><div className="text-[11px] text-muted">{s.aiEligible ? "AI-eligible" : "Designer"}{s.mandatoryReview ? " · review needed" : ""}</div></td>
                  <td className="px-3">{s.liveDetails ? <span className="text-xs text-muted">In {s.erpClient?.name ?? "the ERP"} · opens live</span> : <><span className={have < exp.length ? "text-alert-600" : "text-money-600"}>{have}/{exp.length}</span>{failed > 0 && <div className="text-[11px] text-alert-600">{failed} failed</div>}</>}</td>
                  <td className="px-3 text-xs">{(s.liveDetails ? s.requestNote?.match(/^Requested by (.+?)(?: \(|$)/m)?.[1] : s.engineer?.name) ?? "—"}</td>
                  <td className="px-3"><Chip tone={SURVEY_STATUS_TONE[s.status]}>{SURVEY_STATUS_LABEL[s.status]}</Chip>{s.project && <div className="text-[11px] text-muted">{s.project.code}{s.project.designer ? ` · ${s.project.designer.name}` : ""}</div>}</td>
                  <td className="px-3 text-xs text-muted">{formatIST(s.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
