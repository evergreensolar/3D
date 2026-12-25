import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { assignableDesigners } from "@/lib/scope";
import { Chip, rv } from "@/components/ui/kit";
import { backupRows, type SurveyPayload } from "@/lib/erp/schema";
import { SURVEY_STATUS_LABEL, SURVEY_STATUS_TONE } from "@/lib/erp/status";
import { slotViews } from "@/lib/erp/view";
import { liveSlotViews, liveSurvey } from "@/lib/erp/live";
import { blockedFileHosts, urlBlocked } from "@/lib/erp/guard";
import { SurveyJson } from "./SurveyJson";
import { PverpSurvey } from "./PverpSurvey";
import { pverpView } from "@/lib/erp/pverp-view";
import { chainFields } from "@/lib/erp/lookup";
import { parapetMm, parapetText, surveyReport, teamLookupIds } from "@/lib/erp/survey-report";
import { SurveyReport } from "./SurveyReport";
import { requesterOf, salesPersonOf, usersByErpId, withSurveyRequester } from "@/lib/erp/requester";
import { formatIST } from "@/lib/time";
import { SurveyActions } from "./SurveyActions";
import { AssignSelect } from "../AssignControls";
import { DESIGN_ROLES } from "@/lib/erp/assign";
import { AiDraftPanel } from "./AiDraftPanel";
import { MediaViewerHost } from "@/components/MediaViewerHost";
import type { AiDraft } from "@/lib/ai/run";
import { fileLine, lastAttempt } from "@/lib/erp/design-push";
import { designResendPlan } from "@/lib/erp/service";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design request" };

const fmt = (d: Date) => formatIST(d, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const m = (v: number | null | undefined) => (v == null ? "—" : `${v} m`);
/** A value from the ERP's `additional` block, as text. */
const show = (v: unknown): string => (v == null ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : Array.isArray(v) ? v.map(show).join(", ") : String(v));

export default async function SurveyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fresh?: string }> }) {
  const user = await requireTeamUser();
  const s = await db.surveyRequest.findUnique({
    where: { id: (await params).id },
    include: { files: true, events: { orderBy: { createdAt: "asc" } }, engineer: { select: { name: true, phone: true } }, project: { select: { id: true, code: true, status: true, designerId: true, designer: { select: { name: true } } } }, assignee: { select: { id: true, name: true } }, workedBy: { select: { name: true } }, replaces: { select: { id: true, code: true } }, replacedBy: { select: { id: true, code: true } }, deliveries: { orderBy: { createdAt: "desc" }, take: 20 }, aiRuns: { orderBy: { createdAt: "desc" }, take: 30 }, erpClient: { select: { id: true, name: true, surveyUrl: true, baseUrl: true, erpTokenEnc: true, signToPverp: true, testOpenUntil: true, signingSecret: true, allowedDomain: true, fileHosts: true } } },
  });
  if (!s) notFound();
  // a designer sees only the requests assigned to them
  if (user.role === "DESIGNER" && s.assigneeId !== user.id && s.project?.designerId !== user.id) notFound();
  const head = user.role === "ADMIN" || user.role === "DESIGN_HEAD";
  const team = head ? await db.user.findMany({ where: { active: true, role: { in: [...DESIGN_ROLES] } }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [];
  // who asked for it in PVERP (requestNote, else the API log); started now, read with the survey
  const requester = requesterOf(s).catch(() => null);
  // A design request: the survey is read from the ERP now (never stored). An older full survey: stored here.
  const live = s.liveDetails ? await liveSurvey(s, (await searchParams).fresh === "1") : null;
  const p = live ? (live.ok ? live.parsed : null) : (s.payload as unknown as SurveyPayload | null);
  const [slots, designers] = await Promise.all([
    live ? (live.ok ? liveSlotViews(live) : []) : p ? slotViews(p, s.files) : Promise.resolve([]),
    // the design head / an admin can start it for anyone in the design team (default: the assigned designer)
    user.role === "SALES" ? Promise.resolve([]) : user.role === "DESIGNER" ? assignableDesigners(user) : db.user.findMany({ where: { active: true, role: { in: [...DESIGN_ROLES, "ADMIN"] } }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const pv = live?.ok && !live.parsed ? pverpView(live.raw) : null;
  // neither the agreed format nor PVERP's own report layout: read leniently, laid out like PVERP's PDF report
  const report = live?.ok && !live.parsed && !pv ? surveyReport(live.raw) : null;
  // one lookup of the portal's users by PVERP user id: the sales person (requestNote / API log, else the live survey's
  // request.requestedBy), and report people PVERP sent without a name or mobile
  const ref = withSurveyRequester(await requester, s.liveDetails && s.erpClient && live?.ok ? live.raw : null);
  const known = await usersByErpId([ref?.erpUserId, ...teamLookupIds(report?.people ?? [])]);
  const seller = salesPersonOf(ref, known);
  // the final package (made by job erp_final once the customer approves): its page link, gaps and errors
  const finalJob = ["APPROVED", "FINAL_READY"].includes(s.status)
    ? await db.job.findFirst({ where: { type: "erp_final", payload: { path: "$.surveyId", equals: s.id } }, orderBy: { createdAt: "desc" }, select: { status: true, attempts: true, lastError: true, runAfter: true } })
    : null;
  const fin = s.deliverables as { pkg?: { link: string }; problems?: string[]; files?: unknown[] } | null;
  const linkOk = (u: string) => !!s.erpClient && !urlBlocked(s.erpClient, u, true);
  const missing = slots.filter((x) => x.required && x.state !== "stored" && x.state !== "downloading").length;
  const closed = ["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status);
  const deliverables = s.deliverables as { files?: { kind: string; fileName: string }[] } | null;
  // the ERP asked for more work on it (POST /design-requests/{designId}/reopen): the latest such step
  const reopened = [...s.events].reverse().find((e) => e.by === "erp" && e.note?.startsWith("Reopened by "));
  // the request that counts for this survey (the newest in its "replaces" chain), as the ERP is told it
  const chain = s.erpClient ? await chainFields(s) : null;
  // the approved design sent to PVERP: the newest attempt, and what "Send the final design again" would do
  const lastPush = s.deliveries.find((d) => d.event === "design.push") ?? null;
  const resendPlan = user.role === "ADMIN" && s.status === "FINAL_READY" && s.deliverables && s.erpClient?.erpTokenEnc ? await designResendPlan(s.id) : null;
  const currentId = chain?.superseded ? (await db.surveyRequest.findFirst({ where: { code: chain.current.designId }, select: { id: true } }))?.id ?? null : null;
  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <MediaViewerHost />
      <Link href="/team/surveys" className="text-xs font-semibold text-brand-600">← Design requests</Link>
      <div {...rv(0)} className="reveal mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">{s.liveDetails ? "Design request" : "Full survey"} {s.code} · {s.erpClient ? "ERP survey" : "Enquiry"} {s.erpSurveyId}{s.erpProjectId ? ` · ${s.erpProjectId}` : ""}{s.erpClient ? ` · ${s.erpClient.name}` : " · from the survey phone app"}</p>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-3xl font-bold tracking-tight text-ink">{s.customerName} <Chip tone={SURVEY_STATUS_TONE[s.status]}>{SURVEY_STATUS_LABEL[s.status]}</Chip></h1>
          <p className="mt-1 text-sm text-muted">{s.address} · <a className="text-brand-600" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${s.latitude},${s.longitude}`}>{s.latitude.toFixed(5)}, {s.longitude.toFixed(5)}</a> · {s.customerMobile}</p>
          <p className="mt-1 text-sm"><b>Route:</b> {s.routeNote}</p>
          {(s.replaces || s.replacedBy) && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              {s.replacedBy && <><Chip tone="alert">Replaced</Chip> by the newer request <Link href={`/team/surveys/${s.replacedBy.id}`} className="font-semibold text-brand-600">{s.replacedBy.code}</Link> for the same survey</>}
              {s.replaces && <><Chip tone="navy">New request</Chip> replaces <Link href={`/team/surveys/${s.replaces.id}`} className="font-semibold text-brand-600">{s.replaces.code}</Link> (same survey)</>}
            </p>
          )}
          {chain?.superseded && (
            <p className="mt-1 text-sm">
              <b>The request that counts for this survey:</b>{" "}
              {currentId ? <Link href={`/team/surveys/${currentId}`} className="font-semibold text-brand-600">{chain.current.designId}</Link> : chain.current.designId}{" "}
              <Chip tone={SURVEY_STATUS_TONE[chain.current.status]}>{SURVEY_STATUS_LABEL[chain.current.status]}</Chip>
              <span className="text-xs text-muted"> · the ERP is told this one is superseded</span>
            </p>
          )}
          {reopened && !closed && <p className="mt-1 flex flex-wrap items-center gap-2 text-sm"><Chip tone="alert">Reopened</Chip> {fmt(reopened.createdAt)} · {reopened.note!.replace(/^Reopened by /, "by ")}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <b>Assigned to:</b>
            {head && !closed
              ? <AssignSelect id={s.id} current={s.assignee?.id ?? null} designers={team} compact />
              : <span className="font-semibold text-ink">{s.assignee?.name ?? "Not assigned yet"}</span>}
            {s.assignedAt && <span className="text-xs text-muted">{s.assignedHow === "ROUND_ROBIN" ? "in turn (round robin)" : "by hand"} · {fmt(s.assignedAt)}</span>}
            {s.workedBy && <Chip tone="meet">worked by {s.workedBy.name}</Chip>}
          </div>
          {s.liveDetails && s.erpClient && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <b>Sales person:</b>
              {!seller ? <span className="text-xs text-muted">{s.erpClient.name} did not say who asked for this design</span>
                : !seller.unresolved ? (<>
                  <span className="font-semibold text-ink">{seller.name}</span>
                  {seller.phone && <a href={`tel:${seller.phone.replace(/[^\d+]/g, "")}`} className="font-semibold text-brand-600">{seller.phone}</a>}
                  <Chip tone={seller.kind === "CHANNEL_PARTNER" ? "meet" : seller.kind === "SALES" ? "energy" : "navy"}>{seller.kind === "CHANNEL_PARTNER" ? "Channel partner" : seller.kind === "SALES" ? "Sales" : seller.role.replace(/_/g, " ").toLowerCase()}</Chip>
                  {!seller.active && <Chip tone="alert">Inactive</Chip>}
                </>) : (<>
                  {seller.name && <span className="font-semibold text-ink">{seller.name}</span>}
                  {seller.erpUserId
                    ? <span className="text-xs text-muted">PVERP user {seller.erpUserId} — not in the synced sales team yet ({user.role === "ADMIN" ? <Link href="/team/sales-team" className="font-semibold text-brand-600">Admin → Sales team</Link> : "Admin → Sales team"}; syncs nightly)</span>
                    : <span className="text-xs text-muted">(name only: {s.erpClient.name} sent no PVERP user id)</span>}
                </>)}
            </div>
          )}
        </div>
        <SurveyActions id={s.id} role={user.role} closed={closed} projectId={s.project?.id ?? null} projectCode={s.project?.code ?? null} designers={designers} meId={user.id} assigneeId={s.assigneeId} missing={missing} hasFailed={!s.liveDetails && s.files.some((f) => f.status === "FAILED" && f.sourceUrl)} hasEngineer={!s.liveDetails && !!s.engineer?.phone} aiEligible={s.aiEligible} hasDraft={!!s.aiDraft} canPushDesign={(s.status === "FINAL_READY" || s.status === "APPROVED") && !!s.erpClient?.erpTokenEnc} erpResend={chain ? { current: chain.current.designId, self: !chain.superseded } : null} resendDesign={resendPlan} />
      </div>
      {lastPush?.warning && (
        <div {...rv(1)} role="alert" className="reveal mt-4 rounded-xl bg-alert-50 p-3 text-sm text-alert-600 ring-1 ring-alert-500/30">
          <b>Approved design → PVERP ({lastPush.status === "DELIVERED" ? "delivered, but not all of it" : lastPush.status.toLowerCase()}):</b> {lastPush.warning}
          <span className="block text-xs">Event {lastPush.eventId}{lastPush.lastStatus ? ` · HTTP ${lastPush.lastStatus}` : ""} · {fmt(lastPush.updatedAt)}. See “Sent to the ERP” below for the files sent and PVERP&apos;s answer.</span>
        </div>
      )}

      {pv && <div {...rv(1)} className="reveal mt-6"><PverpSurvey v={pv} linkOk={linkOk} /></div>}

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          {s.liveDetails && (
            <section {...rv(1)} className={`reveal card p-5 ${live && !live.ok ? "ring-2 ring-alert-500/40" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-ink">Site survey from {s.erpClient?.name ?? "the ERP"}</h2>
                <Link href={`/team/surveys/${s.id}?fresh=1`} className="btn-ghost text-xs">Read again</Link>
              </div>
              {live?.ok
                ? <p className="mt-1 text-xs text-muted">Read live from the ERP at {fmt(live.fetchedAt)}. Not stored on the portal: photos and videos open from the ERP&apos;s links.</p>
                : <p className="mt-1 text-sm text-alert-600">Could not read the survey: {live?.error}. The request itself is safe; try again in a moment.</p>}
              {s.requestNote && <p className="mt-3 text-sm whitespace-pre-line"><span className="text-xs font-semibold text-muted uppercase">With the request</span><br />{s.requestNote}</p>}
              {live?.ok && live.issues.length > 0 && live.parsed && (
                <div className="mt-3 rounded-xl bg-energy-50 p-3 text-xs">
                  <b>Still to come from the ERP:</b>
                  <ul className="mt-1 list-disc pl-4">{live.issues.slice(0, 12).map((i, k) => <li key={k}><code>{i.field}</code> {i.message}</li>)}</ul>
                </div>
              )}
              {live?.ok && !live.parsed && (
                <>
                  {pv
                    ? <details className="mt-3 rounded-xl bg-canvas p-3"><summary className="cursor-pointer text-xs font-semibold text-brand-600">All fields from PVERP, as sent</summary><SurveyJson raw={live.raw} linkOk={linkOk} /></details>
                    : report ? <SurveyReport rep={report} linkOk={linkOk} team={known} admin={user.role === "ADMIN"} erpName={s.erpClient?.name ?? "PVERP"} blocked={s.erpClient ? blockedFileHosts(s.erpClient, report.media.flatMap((g) => g.items.map((i) => i.url))) : []} /> : null}
                  {!pv && live.issues.length > 0 && (
                    <details className="mt-3 rounded-xl bg-energy-50 p-3 text-xs">
                      <summary className="cursor-pointer font-semibold">Not in the portal&apos;s survey format yet, so checks and AI drafting are off ({live.issues.length} notes for PVERP&apos;s developer; see docs/pverp/SURVEY-GAPS.md)</summary>
                      <ul className="mt-1 list-disc pl-4">{live.issues.slice(0, 30).map((i, k) => <li key={k}><code>{i.field}</code> {i.message}</li>)}</ul>
                    </details>
                  )}
                </>
              )}
              {live?.ok && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs font-semibold text-brand-600">Everything the ERP sent (JSON)</summary>
                  <pre className="mt-2 max-h-[480px] overflow-auto rounded-xl bg-canvas p-3 text-[11px] leading-relaxed">{JSON.stringify(live.raw, null, 2)}</pre>
                </details>
              )}
            </section>
          )}

          {p && (
          <section {...rv(1)} className="reveal card p-5">
            <h2 className="font-bold text-ink">Roof and system</h2>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              {[
                ["Roof", p.roof.type.replace(/_/g, " ")], ["Floors", `${p.roof.floors} × ${m(p.roof.floorHeightM)}`], ["Parapet", p.roof.parapetHeightM == null ? "None" : s.erpClient && parapetMm(p.roof.parapetHeightM) ? parapetText(p.roof.parapetHeightM) : m(p.roof.parapetHeightM)],
                ["Slope", `${p.roof.slopeDeg}°`], ["North bearing", `${p.roof.northBearingDeg}°`], ["System", `${p.system.capacityKw} kW ${p.system.type.replace(/_/g, "-").toLowerCase()}`],
                ["Structure", p.system.structureRequired.toLowerCase()], ["Levels", p.roof.multiLevel ? "More than one" : "One"],
                ["Earthing", p.electrical.earthingSurface.toLowerCase()], ["Lightning arrester", p.electrical.lightningArrester.toLowerCase()], ["DB to roof", m(p.electrical.dbToRoofDistanceM)],
                ["Surveyed", s.completedAt ? fmt(s.completedAt) : "—"],
              ].map(([k, v]) => <div key={k}><dt className="text-[11px] text-muted">{k}</dt><dd className="font-semibold text-ink">{v}</dd></div>)}
            </dl>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold text-muted uppercase">Edges</h3>
                {p.roof.edges.length ? <p className="mt-1 text-sm">{p.roof.edges.map((e) => `${e.label} ${e.lengthM} m`).join(" · ")}</p> : <p className="mt-1 text-sm text-muted">Not in the form — see the sketch.</p>}
                {p.roof.diagonals.length > 0 && <p className="text-xs text-muted">Diagonals: {p.roof.diagonals.map((d) => `${d.from}→${d.to} ${d.lengthM} m`).join(" · ")}</p>}
              </div>
              <div>
                <h3 className="text-xs font-semibold text-muted uppercase">Obstacles ({p.obstacles.length})</h3>
                <ul className="mt-1 space-y-0.5 text-sm">
                  {p.obstacles.map((o, i) => (
                    <li key={i}>{i + 1}. {o.name} <span className="text-muted">({o.kind.toLowerCase()})</span> {o.widthM}×{o.depthM} m, h {o.heightM} m{" "}
                      <span className={o.heightSource === "MEASURED" || o.heightSource === "MARKER_PHOTO" ? "text-money-600" : "text-alert-600"}>· {o.heightSource.replace(/_/g, " ").toLowerCase()}</span>
                      {o.distanceFromCornerM && <span className="text-xs text-muted"> · from {o.distanceFromCornerM.corner}: {o.distanceFromCornerM.alongEdgeM} m along, {o.distanceFromCornerM.inwardM} m in</span>}
                    </li>
                  ))}
                  {!p.obstacles.length && <li className="text-muted">None</li>}
                </ul>
              </div>
            </div>
          </section>
          )}

          {p && (() => {
            const e = p.electrical;
            const conn = ([
              ["DISCOM", e.discom], ["Consumer no.", e.consumerNumber], ["Sanctioned load", e.sanctionedLoadKw != null ? `${e.sanctionedLoadKw} kW` : null],
              ["Phase", e.connectionPhase ? `${e.connectionPhase.toLowerCase()} phase` : null], ["Meter", e.meterType], ["Monthly units", e.averageMonthlyUnitsKwh != null ? `${e.averageMonthlyUnitsKwh} kWh` : null],
              ["Inverter place", e.inverterLocation], ["AC cable run", e.acCableRunM != null ? `${e.acCableRunM} m` : null],
            ] as [string, string | null | undefined][]).filter(([, v]) => v != null && v !== "");
            const more = Object.entries(p.additional ?? {});
            const backup = backupRows(p.backup);
            if (!conn.length && !more.length && !p.notes && !backup.length) return null;
            return (
              <section {...rv(1)} className="reveal card p-5">
                <h2 className="font-bold text-ink">More from the survey</h2>
                {conn.length > 0 && (
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                    {conn.map(([k, v]) => <div key={k}><dt className="text-[11px] text-muted">{k}</dt><dd className="font-semibold break-words text-ink">{v}</dd></div>)}
                  </dl>
                )}
                {backup.length > 0 && (<>
                  <h3 className="mt-4 text-xs font-semibold text-muted uppercase">Power cuts &amp; backup</h3>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                    {backup.map(([k, v]) => <div key={k}><dt className="text-[11px] text-muted">{k}</dt><dd className="font-semibold break-words text-ink">{v}</dd></div>)}
                  </dl>
                </>)}
                {p.notes && <p className="mt-3 text-sm whitespace-pre-line"><span className="text-xs font-semibold text-muted uppercase">Engineer&apos;s notes</span><br />{p.notes}</p>}
                {more.length > 0 && (
                  <table className="mt-3 w-full text-sm">
                    <tbody>
                      {more.flatMap(([k, v]) => v && typeof v === "object" && !Array.isArray(v)
                        ? [<tr key={k}><th colSpan={2} className="pt-2 text-left text-xs font-semibold text-muted uppercase">{k}</th></tr>,
                          ...Object.entries(v).map(([k2, v2]) => <tr key={`${k}.${k2}`} className="border-t border-black/5"><td className="py-1 pr-3 text-muted">{k2}</td><td className="py-1 font-medium break-words text-ink">{show(v2)}</td></tr>)]
                        : [<tr key={k} className="border-t border-black/5"><td className="py-1 pr-3 text-muted">{k}</td><td className="py-1 font-medium break-words text-ink">{show(v)}</td></tr>])}
                    </tbody>
                  </table>
                )}
              </section>
            );
          })()}

          <div {...rv(2)} className="reveal">
            <AiDraftPanel draft={s.aiDraft as unknown as AiDraft | null} totalInr={s.aiRuns.reduce((t, r) => t + r.costInr, 0)}
              runs={s.aiRuns.map((r) => ({ provider: r.provider, model: r.model, status: r.status, error: r.error, costInr: r.costInr, durationMs: r.durationMs, at: fmt(r.createdAt) }))} />
          </div>

          {(!live || (live.ok && live.parsed && slots.length > 0)) && (
          <section {...rv(2)} className="reveal card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-ink">Photos and files</h2>
              <Chip tone={missing ? "alert" : "money"}>{missing ? `${missing} required missing` : "All required files in"}</Chip>
            </div>
            <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {slots.map((f) => (
                <li key={f.slot} className="overflow-hidden rounded-xl ring-1 ring-black/5">
                  {f.url && f.mimeType?.startsWith("image/") ? <a href={f.url} data-media-view="image" data-label={f.label} target="_blank" rel="noreferrer"><img src={f.url} alt={f.label} className="aspect-[4/3] w-full bg-canvas object-cover" /></a>
                    : f.url && f.mimeType?.startsWith("video/") ? <a href={f.url} data-media-view="video" data-label={f.label} target="_blank" rel="noreferrer" className="relative block"><video src={`${f.url}#t=0.5`} muted preload="metadata" className="aspect-[4/3] w-full bg-black object-cover" /><span className="absolute inset-0 grid place-items-center text-3xl text-white drop-shadow">▶</span></a>
                    : f.url ? <a href={f.url} target="_blank" rel="noreferrer" className="grid aspect-[4/3] place-items-center bg-canvas text-xs font-semibold text-brand-600">Open file</a>
                    : <div className="grid aspect-[4/3] place-items-center bg-canvas text-[11px] text-muted">{f.state === "downloading" ? "Downloading…" : f.state === "awaiting" ? (f.type === "VIDEO" && !s.erpClient ? "Video on its way from the engineer's phone" : "Waiting for upload") : f.state === "failed" ? "Download failed" : "Not sent"}</div>}
                  <div className="p-2">
                    <div className="text-xs font-semibold text-ink">{f.label}{!f.required && <span className="font-normal text-muted"> · optional</span>}</div>
                    {f.error && <div className="text-[11px] text-alert-600">{f.error}</div>}
                    {f.by?.startsWith("engineer") && <div className="text-[11px] text-muted">From the engineer&apos;s phone</div>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          )}
        </div>

        <aside className="space-y-4">
          <section {...rv(3)} className="reveal card p-5 text-sm">
            <h2 className="font-bold text-ink">People</h2>
            <p className="mt-2"><span className="text-muted">Site engineer:</span> {s.engineer ? `${s.engineer.name} (${s.engineer.phone ?? "no mobile"})` : "—"}</p>
            <p><span className="text-muted">Project:</span> {s.project ? <Link className="font-semibold text-brand-600" href={`/team/projects/${s.project.id}`}>{s.project.code}</Link> : "Not started"}{s.project?.designer ? ` · ${s.project.designer.name}` : ""}</p>
            {s.cancelledReason && <p className="mt-1 text-alert-600">Cancelled: {s.cancelledReason}</p>}
            {deliverables?.files && <p className="mt-2"><span className="text-muted">Final files:</span> {deliverables.files.map((f) => f.kind).join(", ")}</p>}
          </section>
          <section {...rv(4)} className="reveal card p-5">
            <h2 className="font-bold text-ink">History</h2>
            <ol className="mt-2 space-y-1.5 text-xs">
              {s.events.map((e) => (
                <li key={e.id}><span className="text-muted">{fmt(e.createdAt)}</span> · {e.by === "erp" && e.note?.startsWith("Reopened by ") && <><Chip tone="alert">Reopened</Chip>{" "}</>}<b>{SURVEY_STATUS_LABEL[e.status]}</b>{e.note ? ` — ${e.note}` : ""} <span className="text-muted">({e.by.startsWith("user:") ? "team" : e.by})</span></li>
              ))}
            </ol>
          </section>
          {["APPROVED", "FINAL_READY"].includes(s.status) && (
            <section {...rv(5)} className="reveal card p-5">
              <h2 className="font-bold text-ink">Final package</h2>
              {fin?.pkg?.link ? (
                <p className="mt-1 text-xs">Approved-design page (opens without sign-in or OTP; sent to PVERP):<br /><a className="break-all font-semibold text-brand-600" href={fin.pkg.link} target="_blank" rel="noopener noreferrer">{fin.pkg.link}</a></p>
              ) : <p className="mt-1 text-xs text-muted">{s.status === "APPROVED" ? "Being made after the customer's approval." : "Made before the approved-design page existed: press “Make final package and send to PVERP”."}</p>}
              {fin?.problems?.length ? <ul className="mt-2 list-disc pl-4 text-xs text-alert-600">{fin.problems.map((x, i) => <li key={i}>Left out: {x}</li>)}</ul> : null}
              {finalJob && finalJob.status !== "DONE" && (
                <p className={`mt-2 text-xs ${finalJob.status === "FAILED" ? "text-alert-600" : "text-muted"}`}>
                  {finalJob.status === "FAILED" ? "Could not make the final files" : `Making the final files (try ${finalJob.attempts + 1})`}{finalJob.lastError ? `: ${finalJob.lastError.slice(0, 300)}` : ""}
                </p>
              )}
            </section>
          )}
          {s.deliveries.length > 0 && (
            <section {...rv(5)} className="reveal card p-5">
              <h2 className="font-bold text-ink">Sent to the ERP</h2>
              <ul className="mt-2 space-y-1.5 text-xs">
                {s.deliveries.map((d) => {
                  const a = d.event === "design.push" ? lastAttempt(d.sentFiles) : null;
                  return (
                    <li key={d.id}><b>{d.event === "design.push" ? "Approved design → PVERP" : d.event}</b> · <Chip tone={d.status === "DELIVERED" && !d.warning ? "money" : d.status === "FAILED" || d.warning ? "alert" : "energy"}>{d.status.toLowerCase()}</Chip> · {d.attempts} tries{d.lastStatus ? ` · HTTP ${d.lastStatus}` : ""}
                      {d.warning && <span className="mt-0.5 block font-semibold text-alert-600">{d.warning}</span>}
                      {d.status !== "DELIVERED" && d.lastResponse && !a ? <span className="block text-muted">{d.lastResponse.slice(0, 160)}</span> : null}
                      {a && (
                        <details className="mt-0.5">
                          <summary className="cursor-pointer text-muted">{a.files.length} file{a.files.length === 1 ? "" : "s"} sent{a.left.length ? `, ${a.left.length} left out` : ""} · try {a.attempt} · event {d.eventId}</summary>
                          <ul className="mt-0.5 space-y-0.5 break-all">
                            {a.files.map((f) => <li key={f.fileName}>{fileLine(f)}</li>)}
                            {a.left.map((f) => <li key={f.fileName} className="text-alert-600">Left out: {f.fileName} ({f.reason})</li>)}
                          </ul>
                          {d.event === "design.push" && d.lastResponse && <pre className="mt-1 max-h-48 overflow-auto rounded bg-canvas p-1.5 text-[10px] whitespace-pre-wrap break-all">{d.lastResponse}</pre>}
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </main>
  );
}
