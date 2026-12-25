// Design requests from the ERP (and older full surveys): the designer queue, and where every request stands.
import Link from "next/link";
import { Prisma, type SurveyStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader, StatStrip, Chip, rv } from "@/components/ui/kit";
import { expectedSlots, type SurveyPayload } from "@/lib/erp/schema";
import { SURVEY_STATUS_LABEL, SURVEY_STATUS_TONE } from "@/lib/erp/status";
import { formatIST } from "@/lib/time";
import { DESIGN_ROLES, designRequestScopeFor, designWorkload } from "@/lib/erp/assign";
import { AssignSelect, AssignWaitingButton, RotationToggle } from "./AssignControls";
import { requesterFromNote, requesterLabel, usersByErpId } from "@/lib/erp/requester";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design requests" };

const GROUPS: { key: string; label: string; statuses: SurveyStatus[] }[] = [
  { key: "queue", label: "Waiting for a designer", statuses: ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFT_READY"] },
  { key: "design", label: "In design", statuses: ["AI_DRAFTING", "WAITING_ENGINEER", "DESIGN_IN_PROGRESS", "DESIGN_HEAD_REVIEW", "REVISION"] },
  { key: "customer", label: "With the customer", statuses: ["SENT_TO_CUSTOMER"] },
  { key: "done", label: "Approved", statuses: ["APPROVED", "FINAL_READY"] },
  { key: "cancelled", label: "Cancelled", statuses: ["CANCELLED"] },
];

/**
 * For each request id: how many roof edges and obstacles its stored survey has. That is all the list needs from the
 * payload (to work out the expected photos), so the database counts them and the big JSON never reaches the app.
 * Requests without a stored survey are left out (same as `s.payload ? ... : []`).
 */
async function payloadCounts(ids: string[]) {
  const out = new Map<string, Pick<SurveyPayload, "roof" | "obstacles">>();
  if (!ids.length) return out;
  const rows = await db.$queryRaw<{ id: string; edges: bigint | number | null; obstacles: bigint | number | null }[]>`
    SELECT id,
      CASE WHEN JSON_TYPE(JSON_EXTRACT(payload, '$.roof.edges')) = 'ARRAY' THEN JSON_LENGTH(payload, '$.roof.edges') ELSE 0 END AS edges,
      COALESCE(JSON_LENGTH(payload, '$.obstacles'), 0) AS obstacles
    FROM \`SurveyRequest\` WHERE id IN (${Prisma.join(ids)}) AND payload IS NOT NULL AND JSON_TYPE(payload) <> 'NULL'`;
  for (const r of rows) {
    // expectedSlots reads only roof.edges.length and walks obstacles; Array.from gives real entries (Array(n) has holes that forEach skips).
    out.set(r.id, { roof: { edges: Array.from({ length: Number(r.edges ?? 0) }) }, obstacles: Array.from({ length: Number(r.obstacles ?? 0) }) } as unknown as Pick<SurveyPayload, "roof" | "obstacles">);
  }
  return out;
}

export default async function SurveysPage({ searchParams }: { searchParams: Promise<{ g?: string; q?: string; who?: string }> }) {
  const user = await requireTeamUser();
  const { g = "queue", q, who } = await searchParams;
  const group = GROUPS.find((x) => x.key === g) ?? GROUPS[0];
  const head = user.role === "ADMIN" || user.role === "DESIGN_HEAD";
  // a designer sees only what is assigned to them; the design head and admins see everyone's, and can pick one person
  const scope = designRequestScopeFor(user);
  const whoFilter: Prisma.SurveyRequestWhereInput = head && who ? (who === "none" ? { assigneeId: null } : { assigneeId: who }) : {};
  const search: Prisma.SurveyRequestWhereInput = { AND: [scope, whoFilter, q ? { OR: [{ customerName: { contains: q } }, { code: { contains: q } }, { erpSurveyId: { contains: q } }, { address: { contains: q } }] } : {}] };
  const [rows, counts, load, designers] = await Promise.all([
    db.surveyRequest.findMany({
      where: { ...search, status: { in: group.statuses } }, orderBy: { createdAt: group.key === "queue" ? "asc" : "desc" }, take: 200,
      omit: { aiDraft: true, deliverables: true, payload: true }, // not shown in the list (large); payload counts come from payloadCounts
      include: { engineer: { select: { name: true } }, erpClient: { select: { name: true } }, project: { select: { code: true, designer: { select: { name: true } } } }, files: { select: { slot: true, status: true } }, assignee: { select: { id: true, name: true } }, workedBy: { select: { name: true } }, replaces: { select: { code: true } }, replacedBy: { select: { code: true } } },
    }),
    db.surveyRequest.groupBy({ by: ["status"], where: search, _count: { _all: true } }),
    head ? designWorkload() : Promise.resolve(null),
    head ? db.user.findMany({ where: { active: true, role: { in: [...DESIGN_ROLES] } }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);
  // Only requests with a full survey show the photo count (ERP live surveys open in the ERP).
  // Who asked for each design request: the PVERP user id in its note, named from the synced sales team in one query
  // (the API-log fallback the request page uses is one query per request, so the list does not read the log).
  const [shapes, sellers] = await Promise.all([
    payloadCounts(rows.filter((s) => !s.liveDetails).map((s) => s.id)),
    usersByErpId(rows.filter((s) => s.liveDetails).map((s) => requesterFromNote(s.requestNote)?.erpUserId)),
  ]);
  const whoName = who === "none" ? "Not assigned" : load?.people.find((x) => x.id === who)?.name;
  const qs = (o: { g?: string; who?: string | null }) => {
    const m = { g: o.g ?? group.key, q, who: o.who === null ? undefined : (o.who ?? who) };
    return "/team/surveys?" + Object.entries(m).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  };
  const n = (st: SurveyStatus[]) => counts.filter((c) => st.includes(c.status)).reduce((a, c) => a + c._count._all, 0);
  const clients = user.role === "ADMIN" ? await db.erpClient.count() : 1;
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Design requests", "From the ERP", head ? `${n(GROUPS.flatMap((x) => x.statuses))} received` : "Assigned to you"]} title={head ? "Design requests, ready to design" : "Your design requests"}
        sentence={head
          ? <>The ERP asks for a design against one of its site surveys. Each request goes to the next designer in turn and only they see it; you see everyone&apos;s, can move one to someone else, or start it yourself (it stays theirs, tagged with your name). The survey stays in the ERP and opens live from here. {user.role === "ADMIN" && <Link className="font-semibold text-brand-600" href="/team/surveys/erp">ERP connection →</Link>}</>
          : <>Requests assigned to you, oldest first. Open one and press <b>Start design</b> — the project is made with the customer&apos;s details. The survey, its photos and measurements stay in the ERP and open live from here.</>}
        right={<div className="flex flex-col items-stretch gap-3 sm:items-end">
          {user.role === "ADMIN" && <Link href="/team/surveys/erp" className="btn-secondary self-start sm:self-end">⚙ ERP connection · API key &amp; webhook</Link>}
          {head && <a href="/survey-app" className="btn-secondary self-start sm:self-end">📐 Survey phone app (prototype)</a>}
          <StatStrip stats={[
          { label: "In the queue", value: n(GROUPS[0].statuses), context: "waiting for a designer" },
          { label: "In design", value: n(GROUPS[1].statuses) },
          { label: "Approved", value: n(GROUPS[3].statuses) },
        ]} /></div>} />
      {load && (
        <section {...rv(3)} className="reveal mt-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-bold text-ink">Who has what <span className="text-xs font-normal text-muted">· new requests go round robin to designers in turn{load.nextId ? `; next: ${load.people.find((x) => x.id === load.nextId)?.name ?? "—"}` : ""}</span></h2>
            {who && <Link href={qs({ who: null })} className="btn-ghost px-3 py-1 text-xs">Show everyone ✕</Link>}
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {load.people.map((x) => (
              <div key={x.id} className={`card p-3 ${who === x.id ? "ring-2 ring-brand-600" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <Link href={qs({ who: x.id, g: "queue" })} className="font-semibold text-ink hover:text-brand-600">{x.name}</Link>
                  {x.role === "DESIGN_HEAD" ? <Chip tone="navy">Design head</Chip> : x.role === "ADMIN" ? <Chip tone="navy">Admin</Chip> : !x.active ? <Chip tone="alert">Left</Chip> : x.onLeave ? <Chip tone="sun">On leave</Chip> : x.inTurn ? (x.id === load.nextId ? <Chip tone="money">Next</Chip> : <Chip tone="energy">In turn</Chip>) : <Chip>Paused</Chip>}
                </div>
                <div className="mt-2 grid grid-cols-3 gap-1 text-center">
                  <Link href={qs({ who: x.id, g: "queue" })} className="rounded-lg bg-canvas py-1"><b className={`num block text-lg ${x.waiting ? "text-alert-600" : "text-ink"}`}>{x.waiting}</b><span className="text-[10px] text-muted">waiting</span></Link>
                  <Link href={qs({ who: x.id, g: "design" })} className="rounded-lg bg-canvas py-1"><b className="num block text-lg text-ink">{x.inDesign}</b><span className="text-[10px] text-muted">in design</span></Link>
                  <Link href={qs({ who: x.id, g: "customer" })} className="rounded-lg bg-canvas py-1"><b className="num block text-lg text-ink">{x.withCustomer}</b><span className="text-[10px] text-muted">with customer</span></Link>
                </div>
                {x.role === "DESIGNER" && x.active && <div className="mt-2 text-right"><RotationToggle userId={x.id} on={x.inRotation} name={x.name} /></div>}
              </div>
            ))}
            {(load.unassigned.waiting + load.unassigned.inDesign + load.unassigned.withCustomer > 0 || load.people.length === 0) && (
              <div className={`card p-3 ring-1 ring-alert-500/30 ${who === "none" ? "ring-2 ring-brand-600" : ""}`}>
                <Link href={qs({ who: "none", g: "queue" })} className="font-semibold text-alert-600">Not assigned</Link>
                <p className="mt-1 text-xs text-muted">{load.unassigned.waiting} waiting{load.people.some((x) => x.inTurn) ? "" : " — no designer is in turn: add designers on the Team page or put one back in turn"}</p>
                {load.unassigned.waiting > 0 && <div className="mt-2"><AssignWaitingButton n={load.unassigned.waiting} /></div>}
              </div>
            )}
          </div>
        </section>
      )}
      {clients === 0 && <p {...rv(4)} className="reveal mt-6 rounded-2xl bg-sun-50 p-4 text-sm text-sun-600">No ERP is connected yet. <Link className="font-semibold underline" href="/team/surveys/erp">Add the ERP connection</Link> and hand the API key, secret and docs/erp-api.md to the ERP vendor.</p>}
      <div {...rv(4)} className="reveal mt-8 flex flex-wrap items-center gap-2">
        {GROUPS.map((x) => (
          <Link key={x.key} href={qs({ g: x.key })} className={`chip ${x.key === group.key ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-600 ring-slate-200"}`}>
            {x.label} <b className="num ml-1">{n(x.statuses)}</b>
          </Link>
        ))}
        {whoName && <Chip tone="navy">{whoName}</Chip>}
        <form className="ml-auto max-sm:w-full"><input type="hidden" name="g" value={group.key} />{who && <input type="hidden" name="who" value={who} />}<input name="q" defaultValue={q} placeholder="Search name, design ID, address" className="input w-64 max-sm:w-full" /></form>
      </div>
      <div {...rv(5)} className="reveal card evg-list-box mt-3 overflow-x-auto">
        <table className="evg-list w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-[11px] text-muted uppercase">
            <th className="px-4 py-2.5 font-semibold">Design ID</th><th className="px-3 font-semibold">Customer</th><th className="px-3 font-semibold">Roof · route</th>
            <th className="px-3 font-semibold">Site survey</th><th className="px-3 font-semibold">Requested by</th><th className="px-3 font-semibold">Status</th><th className="px-3 font-semibold">Assigned to</th><th className="px-3 font-semibold">Received</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-muted">No design requests here.</td></tr>}
            {rows.map((s) => {
              const shape = shapes.get(s.id);
              const exp = shape ? expectedSlots(shape, s.files.map((f) => f.slot)).filter((e) => e.required) : [];
              const have = exp.filter((e) => s.files.some((f) => f.slot === e.slot && f.status === "STORED")).length;
              const failed = s.files.filter((f) => f.status === "FAILED").length;
              return (
                <tr key={s.id} className="hover:bg-canvas">
                  <td data-head className="px-4 py-2.5"><Link href={`/team/surveys/${s.id}`} className="font-semibold text-brand-600">{s.code}</Link><div className="text-[11px] text-muted">{s.liveDetails ? "ERP survey" : "Full survey · ERP"} {s.erpSurveyId}</div>{s.replacedBy ? <div className="text-[11px] text-alert-600">Replaced by {s.replacedBy.code}</div> : s.replaces ? <div className="text-[11px] text-muted">Replaces {s.replaces.code}</div> : null}</td>
                  <td data-l="Customer" className="px-3"><div className="min-w-0"><div className="font-medium text-ink">{s.customerName}</div><div className="max-w-[220px] truncate text-[11px] text-muted">{s.address}</div></div></td>
                  <td data-l="Roof" className="px-3"><div><div>{s.roofType.replace(/_/g, " ")} · {s.capacityKw} kW</div><div className="text-[11px] text-muted">{s.aiEligible ? "AI-eligible" : "Designer"}{s.mandatoryReview ? " · review needed" : ""}</div></div></td>
                  <td data-l="Site survey" className="px-3">{s.liveDetails ? <span className="text-xs text-muted">In {s.erpClient?.name ?? "the ERP"} · opens live</span> : <div><span className={have < exp.length ? "text-alert-600" : "text-money-600"}>{have}/{exp.length}</span>{failed > 0 && <div className="text-[11px] text-alert-600">{failed} failed</div>}</div>}</td>
                  <td data-l="Requested by" className="px-3 text-xs">{(s.liveDetails ? requesterLabel(s.requestNote, sellers) : s.engineer?.name) ?? "—"}</td>
                  <td data-l="Status" className="px-3"><div><Chip tone={SURVEY_STATUS_TONE[s.status]}>{SURVEY_STATUS_LABEL[s.status]}</Chip>{s.project && <div className="text-[11px] text-muted">{s.project.code}{s.project.designer ? ` · ${s.project.designer.name}` : ""}</div>}</div></td>
                  <td data-l="Assigned to" className="px-3 py-2"><div>
                    {head && !["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status)
                      ? <AssignSelect id={s.id} current={s.assignee?.id ?? null} designers={designers} compact />
                      : <span className="text-xs font-semibold text-ink">{s.assignee?.name ?? <span className="text-alert-600">Not assigned</span>}</span>}
                    {s.workedBy && <div className="mt-0.5"><Chip tone="meet">worked by {s.workedBy.name}</Chip></div>}
                  </div></td>
                  <td data-l="Received" className="px-3 text-xs text-muted">{formatIST(s.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
