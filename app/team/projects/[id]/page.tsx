import { modelUrls } from "@/lib/processing/modelfiles";
import Link from "next/link";
import { siteGround } from "@/lib/site-photo";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { STATUS_LABEL, STATUS_STYLE, VERSION_STATUS_LABEL } from "@/lib/projects";
import { storage } from "@/lib/storage";
import { isStorageUnavailable } from "@/lib/storage/errors";
import { env } from "@/lib/env";
import { formatIST } from "@/lib/time";
import { projectDetails, kwLabel } from "@/lib/details";
import { addressCustomer } from "@/lib/notify/address";
import type { ShadingSummary } from "@/lib/scene/shading";
import type { Layout } from "@/lib/scene/layout";
import type { Measure } from "@/components/viewer/Scene3D";
import { DesignViewer } from "@/components/viewer/DesignViewer";
import { shadeAreaView } from "@/lib/shade-area-types";
import { summaryWithArea } from "@/lib/processing/shade-area-store";
import { CopyLink, SendToCustomer, Reprocess } from "./ProjectActions";
import { BrowserProcessor } from "./BrowserProcessor";
import { healShadeLoss, needsReprocessing } from "@/lib/processing/shade-heal";
import { lossSummary } from "@/lib/energy/loss-summary";
import { lightOnlyNote, ROUGH_NOTE, SHADE_LEVEL_LABEL, shadeHints, shadeView } from "@/lib/energy/shade-view";
import { enqueue } from "@/lib/jobs";
import { UploadVersion } from "./UploadVersion";
import { MeetingsCard } from "./MeetingsCard";
import { videoProvider } from "@/lib/video";
import { joinableNow } from "@/lib/meetings";
import { sha256, verifyRecord } from "@/lib/approval";
import { fixedOtpCode } from "@/lib/auth/otp";
import { channelsReady } from "@/lib/notify/otp";
import { PageHeader, StatStrip, CardHead, Chip, rv } from "@/components/ui/kit";
import { Icon } from "@/components/ui/Icon";
import { Liquid } from "@/components/ui/charts";
import { MONTHS } from "@/lib/time";
import { eventText } from "@/lib/projects";
import { electricalView, projectEngineering } from "@/lib/engineering/store";
import { finalEstimate, liveFactorOf } from "@/lib/engineering/yield";
import { stringsOnMppts } from "@/lib/engineering/ratings";
import { stringsNote, systemSize } from "@/lib/engineering/size";
import { financeInputs, monthlyKwh, profileOf, projectFinance } from "@/lib/finance/view";
import { batterySplit } from "@/lib/finance/model";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { SavingsCard } from "./SavingsCard";
import type { StorageProvider } from "@/lib/storage/types";
import { createHash } from "node:crypto";

export const dynamic = "force-dynamic";

// The approval video check, by approval id + expected hash. Reading and hashing the whole video on every view
// is slow, so the result is kept: a pass for 12 hours, a fail (changed or missing file) for 10 minutes.
const videoChecks = new Map<string, { ok: boolean; at: number }>();

/** SHA-256 of a stored file. Local storage is read as a stream (no whole video in memory); others give a Buffer. */
async function storedSha256(key: string) {
  const s = storage() as StorageProvider & { stream?: (key: string) => ReadableStream<Uint8Array> };
  if (!s.stream) return sha256(await s.get(key));
  const h = createHash("sha256");
  const reader = s.stream(key).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    h.update(value);
  }
  return h.digest("hex");
}

/** Null: the file storage does not answer right now, which says nothing about the video. */
async function videoMatches(approval: { id: string; videoKey: string; videoSha256: string }) {
  const k = `${approval.id}|${approval.videoSha256}`;
  const hit = videoChecks.get(k);
  if (hit && Date.now() - hit.at < (hit.ok ? 12 * 3600000 : 10 * 60000)) return hit.ok;
  const ok = await storedSha256(approval.videoKey).then((h) => h === approval.videoSha256, (e) => (isStorageUnavailable(e) ? null : false));
  if (ok === null) return null;
  if (videoChecks.size > 1000) videoChecks.clear(); // a simple cap
  videoChecks.set(k, { ok, at: Date.now() });
  return ok;
}

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireTeamUser();
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  await channelsReady(); // the shared-code note below depends on whether WhatsApp (through PVERP too) is connected
  const p = await db.project.findUnique({
    where: { id },
    // The Design Studio's autosaved drawing is big and not used here.
    omit: { designDraft: true },
    include: {
      designer: { select: { name: true } },
      // Only the small columns the version list needs. The big JSON of the one shown version is read below.
      versions: { orderBy: { number: "desc" }, select: {
        id: true, number: true, status: true, source: true, originalFilename: true, createdAt: true, lockedAt: true,
        pipelineVersion: true, processingError: true, uploadedBy: { select: { name: true } },
      } },
      events: { orderBy: { createdAt: "desc" }, take: 12 },
      notifications: { orderBy: { createdAt: "desc" }, take: 10 },
      surveys: { select: { id: true, code: true } },
    },
  });
  if (!p) notFound();
  const sharedCode = await fixedOtpCode({ mobile: p.customerMobile, email: p.customerEmail });
  const latest = p.versions[0];
  // The newest processed version, read in full (model, shading, estimate, engineering...).
  const readyId = p.versions.find((v) => v.status === "READY")?.id;
  let ready = readyId ? await db.designVersion.findUnique({ where: { id: readyId } }) : null;
  // figures from before shade counted for whole strings: corrected from the stored panels (an approved version is not touched)
  if (ready && await healShadeLoss(ready.id).catch((e) => { console.error("[shade]", e); return false; })) ready = await db.designVersion.findUnique({ where: { id: ready.id } });
  // Made by an older version of the processing code? Refresh it now (new pictures, PDF, figures).
  let refreshing = false;
  if (latest && ready && latest.id === ready.id && !ready.lockedAt && needsReprocessing(ready) && user.role !== "SALES") {
    const r = await db.designVersion.updateMany({ where: { id: ready.id, status: "READY" }, data: { status: "QUEUED" } });
    if (r.count) {
      await enqueue("process_version", { versionId: ready.id });
      latest.status = "QUEUED";
      refreshing = true;
    }
  }
  const busy = latest && (latest.status === "QUEUED" || latest.status === "PROCESSING");
  // one system size (lib/engineering/size.ts): with a saved electrical design, its module Wp × the panels. A stored
  // size from before (another Wp in the panel names, tags or details) is corrected here and the PDF rebuilt in the
  // background; an approved version keeps the size it was approved with
  const size = systemSize(p, ready);
  if (ready && size.source === "design" && !busy && (p.systemSizeKw !== size.kwp || p.panelWattage !== Math.round(size.wp ?? 0))) {
    const r = await import("@/lib/processing/server").then((m) => m.syncSystemSize(p.id, { rebuild: "background" })).catch((e) => { console.error("[size]", e); return null; });
    if (r) p.systemSizeKw = r.systemSizeKw;
  }
  const sizeNote = stringsNote(size);
  const video = videoProvider();
  const meetings = await db.meeting.findMany({ where: { projectId: p.id }, orderBy: { startsAt: "desc" }, take: 20, include: { designer: { select: { name: true } } } });
  const approval = await db.approval.findFirst({ where: { projectId: p.id }, orderBy: { approvedAt: "desc" } });
  let approvalCheck: { videoOk: boolean | null; recordOk: boolean; url: string } | null = null;
  if (approval) {
    approvalCheck = {
      videoOk: await videoMatches(approval),
      recordOk: verifyRecord(approval),
      url: await storage().getUrl(approval.videoKey, { expiresInSec: 3600 }),
    };
  }
  const { modelUrl, modelGzUrl } = ready?.modelKey ? await modelUrls(ready.modelKey, 6 * 3600) : { modelUrl: null, modelGzUrl: null };
  const panelsUrl = ready?.panelsKey ? await storage().getUrl(ready.panelsKey, { expiresInSec: 6 * 3600 }) : null;
  const ground = modelUrl && ready ? await siteGround(p, ready) : null;
  const shadeArea = modelUrl && ready ? await shadeAreaView(p.id, ready.id) : null;
  const shadingSummary = ready ? await summaryWithArea<ShadingSummary>(p, ready) : null;
  const link = `${env.appUrl}/p/${p.shareToken}`;
  const canEdit = user.role !== "SALES";
  const noPanels = ready?.detectedPanelCount === 0;
  // the customer gets the design only with its electrical design (string-wise shading, SLD)
  const readyEng = ready ? await projectEngineering(p, ready) : null;
  // one generation figure everywhere: the design-adjusted P50 for the kWp in the design's strings (else the estimate
  // for the project's size), the same as the customer link, the PDF and the savings
  const fin = ready ? finalEstimate(p, ready, { engineering: readyEng }) : null;
  const est = fin?.estimate ?? null;
  const kwp = fin?.kwp ?? p.systemSizeKw;
  const liveFactor = liveFactorOf(fin);
  const shading = ready?.shadingSummary as unknown as ShadingSummary | null;
  const unitsYear = fin?.annualKwh ?? 0;
  // power lost to shade (not the panel area in shade): the figure shown everywhere
  const shade = shadeView(est), hints = shadeHints(est, shade);
  const sentence = p.status === "APPROVED" ? "The customer has approved this design on video."
    : p.status === "COMMENTS_PENDING" && p.events.find((e) => e.type === "design.reopened" || e.type === "comment.customer")?.type === "design.reopened"
      ? "Reopened by the ERP for more design work: make a new version (an approved version stays locked)."
    : p.status === "COMMENTS_PENDING" ? "The customer left comments that need a reply."
    : p.status === "MEETING_BOOKED" ? "A video meeting with the customer is booked."
    : p.status === "SENT_TO_CUSTOMER" ? "The design is with the customer."
    : busy ? "The 3D view and report are being prepared." : ready ? (readyEng ? "The design is ready to send to the customer." : "Processed. Do the electrical design, then send it to the customer.") : "Start by designing the system or uploading a model.";
  const genMonths = monthlyKwh(est, kwp);
  const asApproved = ready ? await import("@/lib/processing/server").then((m) => m.savingsAsApproved(ready)) : false;
  const showPxx = ready ? await import("@/lib/processing/server").then((m) => m.showsPxx(ready)) : true;
  const savings = projectFinance(p, est, kwp, readyEng?.result.battery, asApproved);
  const monthNow = new Date(Date.now() + 330 * 60000).getUTCMonth();

  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={[p.code, STATUS_LABEL[p.status], p.designer?.name ?? "Unassigned"]}
        title={p.customerName}
        sentence={<>{p.address}. {sentence}</>}
        right={<StatStrip stats={[
          { label: "System", value: size.kwp ?? 0, decimals: size.kwp != null && Math.abs(size.kwp * 100 - Math.round(size.kwp * 100)) > 1e-6 ? 3 : 2, unit: "kWp", context: sizeNote ?? (size.panels ? `${size.panels} panels${size.source === "design" && size.wp ? ` × ${size.wp} Wp` : ""}` : "size pending") },
          { label: "Units a year (P50)", value: unitsYear, unit: "kWh", context: unitsYear ? `≈ ${Math.round(unitsYear / 12).toLocaleString("en-IN")} a month · poor year (P90) ${(fin?.p90Kwh ?? 0).toLocaleString("en-IN")}` : "after processing" },
          { label: "Lost to shade", value: shade?.yearPct ?? 0, decimals: 1, unit: "%", context: !shade ? "after processing" : shade.none ? "practically nothing in any month" : !shade.electrical ? (shade.stringsInUnits ? "light only; the string loss is in the units" : "light only, without the string effect") : `of the units a year · ${MONTHS[shade.worst.month - 1]} ${shade.worst.pct}%` },
        ]} />}
      />
      <div {...rv(4)} className="reveal mt-5 flex flex-wrap items-center gap-2">
        <span className={`chip ${STATUS_STYLE[p.status]}`}><i className="h-1.5 w-1.5 rounded-full bg-current" />{STATUS_LABEL[p.status]}</span>
        {p.surveys[0] && <Link href={`/team/surveys/${p.surveys[0].id}`} className="chip bg-white text-brand-600 ring-slate-200"><Icon name="clipboard" className="h-3.5 w-3.5" />Survey {p.surveys[0].code} — photos &amp; sketch</Link>}
        <span className="mx-1 hidden h-5 w-px bg-slate-200 sm:block" />
        {canEdit && <Link href={`/team/projects/${p.id}/design`} className="btn-secondary"><Icon name="ruler" className="h-4 w-4" />Design Studio</Link>}
        {canEdit && latest && <Link href={`/team/projects/${p.id}/panels`} className="btn-secondary"><Icon name="panel" className="h-4 w-4" />Tag panels</Link>}
        {ready && <Link href={`/team/projects/${p.id}/engineering`} className="btn-secondary"><Icon name="bolt" className="h-4 w-4" />Electrical design</Link>}
        {canEdit && <Link href={`/team/projects/${p.id}/edit`} className="btn-secondary"><Icon name="layers" className="h-4 w-4" />Edit details</Link>}
        <Link href="/team/projects" className="btn-ghost ml-auto"><Icon name="folder" className="h-4 w-4" />All projects</Link>
      </div>

      {refreshing && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">This design was made with an older version of the portal — updating the 3D view, shading, generation and PDF report now.</p>}
      {busy && <BrowserProcessor key={latest.id} versionId={latest.id} />}
      {latest?.status === "FAILED" && (
        <div className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-800">
          <b>Version {latest.number} could not be processed.</b> {latest.processingError}
          {canEdit && <div className="mt-2"><Reprocess projectId={p.id} versionId={latest.id} label="Try again" /></div>}
        </div>
      )}
      {noPanels && (
        <div className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          <b>No solar panels were recognised in this model</b>, so the system size, shading and generation can&apos;t be calculated.
          {canEdit && <> <Link href={`/team/projects/${p.id}/panels`} className="font-semibold underline">Tag the panels yourself</Link> — click them in the model and enter their Wp.</>}
        </div>
      )}
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div {...rv(5)} className="reveal card h-[78vh] min-h-[560px] overflow-hidden">
          {modelUrl && ready ? (
            <DesignViewer
              modelUrl={modelUrl}
              modelGzUrl={modelGzUrl}
              panelsUrl={panelsUrl}
              annotations={ready.annotations as unknown as Measure[] | null}
              annotateVersionId={canEdit ? ready.id : null}
              comments={{ endpoint: `/api/team/projects/${p.id}/comments`, versionId: ready.id, team: true, locked: !!ready.lockedAt }}
              lat={p.latitude} lng={p.longitude} northOffsetDeg={p.northOffsetDeg}
              summary={shadingSummary}
              energy={est}
              kwp={kwp}
              energySource={fin?.source}
              showPxx={showPxx}
              liveFactor={liveFactor}
              details={projectDetails({ ...p, designDraft: null }, ready)}
              electrical={electricalView(p, ready, addressCustomer(p), readyEng)}
              savings={savings}
              heightMarks={(ready.layout as unknown as Layout | null)?.heightMarks ?? null}
              ground={ground}
              shadeArea={shadeArea}
              boxed
              roofTypesUrl={canEdit ? `/api/team/versions/${ready.id}/roof-types` : null}
              reportUrl={`/api/team/versions/${ready.id}/report`}
              loadLogVersionId={ready.id}
            />
          ) : (
            p.versions.length === 0 && canEdit ? (
              <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
                <p className="text-base font-semibold">No design yet</p>
                <p className="max-w-sm text-sm text-slate-500">Design the system here on satellite imagery, or upload a model exported from SketchUp.</p>
                <Link href={`/team/projects/${p.id}/design`} className="btn-primary">Open Design Studio</Link>
                <div className="w-72"><UploadVersion projectId={p.id} label="Upload SketchUp model" /></div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">The 3D view appears here once processing finishes.</div>
            )
          )}
        </div>

        <aside {...rv(6)} className="reveal space-y-4">
          {shading && (
            <section className="card card-hover p-5">
              <CardHead icon="sun" tone="sun" title="Sun on the panels" subtitle={shade ? (shade.electrical ? "Units lost to shade" : "Light lost to shade") : "Shade on the panels"}
                chip={shade?.level ? <Chip tone={shade.level === "good" ? "money" : shade.level === "watch" ? "sun" : "alert"}>{SHADE_LEVEL_LABEL[shade.level]}</Chip> : undefined} />
              <div className="mt-4 flex items-center gap-4">
                {shade ? <Liquid value={100 - shade.yearPct} tone="sun" size={112} label="kept" /> : null}
                <div className="min-w-0 text-xs text-muted">
                  {shade?.none ? <p>Shade costs this design practically nothing in any month.</p> : shade ? (
                    <p><b className="text-ink">{shade.yearPct}%</b> of the {shade.electrical ? "units" : "light"} a year lost to shade{kwp && shade.electrical ? <> (about <b className="text-ink">{Math.round(shade.lostPerKwp * kwp).toLocaleString("en-IN")} kWh</b>)</> : null}; worst month <b className="text-ink">{MONTHS[shade.worst.month - 1]}</b> with <b className="text-ink">{shade.worst.pct}%</b>.</p>
                  ) : null}
                  {shade && !shade.none && !shade.electrical ? <p className="mt-2">{lightOnlyNote(shade)}</p> : null}
                  {shade?.rough ? <p className="mt-2">{ROUGH_NOTE} Processing the design again gives the exact ones.</p> : null}
                  {shade?.hours && shade.touched && shade.hours.shadeWorst > 0 ? <p className="mt-2">Shade on some panel <b className="text-ink">{shade.hours.shadeWorst} h a day</b> in {MONTHS[shade.hours.worstMonth - 1]}, {shade.hours.shadeYear} h over the year; {shade.touched.n} of {shade.touched.of} panels get it.</p> : null}
                  {est && kwp ? <p className="mt-2"><b className="text-ink">{Math.round(est.months[monthNow].clean * kwp).toLocaleString("en-IN")} kWh</b> expected in {MONTHS[monthNow]} (average year) with regular cleaning; <b className="text-ink">{Math.round(est.months[monthNow].dirty * kwp).toLocaleString("en-IN")}</b> if never cleaned.</p> : null}
                  {est?.migratedFrom ? <p className="mt-2 text-amber-700">Figures converted from the older model; re-process the design for final figures.</p> : null}
                </div>
              </div>
              {hints.length > 0 && (
                <div className={`mt-4 rounded-xl p-3 text-xs ${shade?.level === "high" ? "bg-alert-50 text-alert-600" : "bg-sun-50 text-sun-600"}`}>
                  <b>{shade?.level === "high" ? "High shade loss. Check the layout before sending this design." : "Shade costs this design some units."}</b>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-slate-700">{hints.map((h) => <li key={h}>{h}</li>)}</ul>
                  <p className="mt-1.5 text-[11px] text-slate-500">Only the team sees these hints. The inverter is taken to work at its best point; under partial shade a real one can stay at a lower one for a while.</p>
                </div>
              )}
              <p className="mt-3 text-[11px] text-slate-500">Panel area in shade, 9 AM–4 PM: {shading.annualPct}% on average. That is not the loss of units: panels in a string share one current.</p>
            </section>
          )}
          {genMonths && kwp ? <SavingsCard projectId={p.id} saved={financeInputs(p)} kwp={kwp} monthlyKwh={genMonths} canEdit
            profile={profileOf(est)} battery={batterySplit(readyEng?.result.battery)} asApproved={asApproved} canEditPrice={canEditPrices(await getSettings(), user.role)} /> : null}
          <section className="card p-5">
            <CardHead icon="arrow" tone="energy" title="Share with customer" subtitle="WhatsApp or email with an OTP link" chip={p.sentToCustomerAt ? <Chip tone="energy">Sent</Chip> : <Chip>Not sent</Chip>} />
            <p className="mt-3 text-xs text-slate-500">Messages address the customer as &quot;{addressCustomer(p)}&quot;. They verify with a code sent on WhatsApp to {p.customerMobile}.</p>
            {sharedCode && (
              <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                No WhatsApp or email service is connected yet, so the customer&apos;s code is always <b>{sharedCode}</b>. Tell the customer when you share the link. (Codes never go by SMS.)
              </p>
            )}
            {ready && !readyEng ? (
              <div className="mt-3 rounded-xl bg-sun-50 p-3 text-xs text-sun-600">
                <b>Electrical design first.</b> The design can&apos;t go to the customer until its electrical design is saved — the strings decide how much a shaded panel costs, so the generation shown to the customer depends on it.
                <Link href={`/team/projects/${p.id}/engineering`} className="btn-primary mt-2 w-full">{canEdit ? "Do the electrical design" : "Open electrical design"}</Link>
              </div>
            ) : (
              <>
                <div className="mt-3"><CopyLink url={link} /></div>
                <div className="mt-4"><SendToCustomer projectId={p.id} hasEmail={!!p.customerEmail} disabled={!ready} /></div>
              </>
            )}
            {p.sentToCustomerAt && <p className="mt-2 text-xs text-slate-500">Last sent {formatIST(p.sentToCustomerAt)}</p>}
          </section>

          {approval && approvalCheck && (
            <section className="card p-5 ring-2 ring-money-500/30">
              <CardHead icon="shield" tone="money" title="Approved by customer" subtitle="Video + OTP, tamper-evident" chip={<Chip tone="money" dot>Locked</Chip>} />
              <p className="mt-1 text-xs text-slate-600">Version {approval.versionNumber} · {formatIST(approval.approvedAt)} · video + OTP</p>
              <video src={approvalCheck.url} controls playsInline className="mt-2 aspect-[4/3] w-full rounded-lg bg-black" />
              <blockquote className="mt-2 rounded-lg bg-slate-50 p-2 text-xs">“{approval.consentText}”</blockquote>
              <dl className="mt-2 space-y-0.5 text-[11px] text-slate-600">
                <div><dt className="inline font-medium">Customer:</dt> <dd className="inline">{approval.customerName} · {approval.customerMobile}</dd></div>
                <div><dt className="inline font-medium">IP / device:</dt> <dd className="inline break-all">{approval.ip ?? "–"} · {approval.userAgent?.slice(0, 90) ?? "–"}</dd></div>
                <div><dt className="inline font-medium">Video SHA-256:</dt> <dd className="inline break-all font-mono">{approval.videoSha256}</dd></div>
              </dl>
              <p className={`mt-2 rounded-lg p-2 text-xs font-semibold ${approvalCheck.videoOk && approvalCheck.recordOk ? "bg-green-50 text-green-800" : approvalCheck.videoOk === null && approvalCheck.recordOk ? "bg-slate-50 text-muted" : "bg-red-50 text-red-700"}`}>
                {approvalCheck.videoOk === null && approvalCheck.recordOk ? "The video cannot be checked right now: the file storage is not answering. Open this page again in a minute." : approvalCheck.videoOk && approvalCheck.recordOk ? "Integrity check passed — the video and record are unchanged." : `Integrity check FAILED — ${approvalCheck.videoOk === false ? "video file changed or missing" : "record was edited"}.`}
              </p>
            </section>
          )}

          <MeetingsCard
            projectId={p.id} domain={video.domain} me={user.name} canBook={p.status !== "APPROVED"}
            meetings={meetings.map((m) => ({
              id: m.id, startsAt: m.startsAt.toISOString(), endsAt: m.endsAt.toISOString(), status: m.status, designer: m.designer.name, notes: m.notes,
              room: video.roomForApi(m.roomName), joinUrl: video.joinUrl(m.roomName), joinable: joinableNow(m), upcoming: m.endsAt.getTime() > Date.now(),
            }))}
          />

          {ready && (() => {
            const eng = readyEng;
            if (!eng) return (
              <section className="card p-5">
                <CardHead icon="bolt" tone="energy" title="Electrical design" subtitle="Inverter, strings, SLD, earthing, BOM" chip={<Chip tone="sun">Not done</Chip>} />
                <p className="mt-2 text-sm text-muted">Choose the module and inverter (single or dual MPPT), string the panels and get the single line diagram, earthing plan and BOM in the report.</p>
                <Link href={`/team/projects/${p.id}/engineering`} className="btn-primary mt-3 w-full">{canEdit ? "Start electrical design" : "Open"}</Link>
              </section>
            );
            const { design: d, result: r } = eng;
            return (
              <section className="card p-5">
                <CardHead icon="bolt" tone="energy" title="Electrical design" subtitle={`${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${d.inverter.make} ${d.inverter.model}`} chip={<Chip tone={r.score === "ok" ? "money" : r.score === "warn" ? "sun" : "alert"}>{r.score === "ok" ? "All pass" : r.score === "warn" ? "Notes" : "Fix needed"}</Chip>} />
                <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                  {[["DC", `${r.dcKwp.toFixed(2)} kWp`], ["AC", `${r.acKw} kW`], ["All losses", `${(lossSummary(est?.lossChain, est?.annual.clean)?.totalPct ?? r.mismatchPct + r.clippingPct + r.voltageLossPct).toFixed(1)} %`]].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-slate-50 py-2"><dt className="text-[11px] text-muted">{k}</dt><dd className="text-sm font-semibold tabular-nums text-ink">{v}</dd></div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-muted">{d.module.make} {d.module.wp} Wp · {stringsOnMppts(d, r.mppts.filter((m) => m.strings), "×", r.oldRatings)}</p>
                <Link href={`/team/projects/${p.id}/engineering`} className="btn-secondary mt-3 w-full">Open SLD, earthing & BOM</Link>
              </section>
            );
          })()}

          <section className="card p-5">
            <CardHead icon="layers" tone="navy" title="PDF report" subtitle="Summary, views, shading, generation" chip={ready?.reportKey ? <Chip tone="money">Ready</Chip> : busy ? <Chip tone="sun" dot>Creating</Chip> : undefined} />
            {busy ? (
              <p className="mt-2 text-sm text-blue-800">A new report is being created…</p>
            ) : ready?.reportKey ? (
              <div className="mt-3 flex gap-2">
                <a className="btn-primary flex-1" href={`/api/team/versions/${ready.id}/report`}>Download PDF</a>
                <a className="btn-secondary" href={`/api/team/versions/${ready.id}/report?view`} target="_blank" rel="noreferrer">Open</a>
              </div>
            ) : null}
            {!busy && (ready?.reportKey && ready.processedAt ? (
              <p className="mt-2 text-xs text-slate-500">Report created {formatIST(ready.processedAt)}</p>
            ) : <p className="mt-2 text-sm text-slate-500">Not generated yet.</p>)}
            {ready && (
              <p className="mt-2 text-xs text-slate-500">
                Version {ready.number} · {ready.detectedPanelCount} panels found in the model{size.kwp ? ` = ${size.kwp} kWp${size.source === "design" && size.wp ? ` (${size.wp} Wp modules of the electrical design)` : ""}` : ""} · panel area in shade {(ready.shadingSummary as unknown as ShadingSummary | null)?.annualPct ?? "–"}% (9 AM–4 PM)
              </p>
            )}
          </section>

          <section className="card p-5">
            <CardHead icon="upload" tone="navy" title="Versions" subtitle="Newest is shown to the customer" chip={<Chip tone="navy">v{latest?.number ?? 0}</Chip>} />
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {p.versions.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 py-2 max-sm:flex-wrap">
                  <div>
                    <div className="font-medium">Version {v.number}</div>
                    <div className="text-xs text-slate-500">{v.originalFilename} · {v.uploadedBy.name} · {formatIST(v.createdAt, { dateStyle: "medium" })}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-600">{VERSION_STATUS_LABEL[v.status]}</span>
                    {canEdit && v.source === "upload" && p.status !== "APPROVED" && (
                      <Link href={`/team/projects/${p.id}/design?from=${v.id}`} className="text-xs font-semibold text-brand-700 hover:underline" title="Open this uploaded model in the Design Studio to edit it">Open in Studio</Link>
                    )}
                    {canEdit && v.status === "READY" && !v.lockedAt && <Reprocess projectId={p.id} versionId={v.id} />}
                  </div>
                </li>
              ))}
            </ul>
            {canEdit && p.versions.length > 0 && p.status !== "APPROVED" && (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <UploadVersion projectId={p.id} />
                <p className="mt-1 text-[11px] text-slate-400">Or open the Design Studio to change the design there. The customer link always shows the newest version.</p>
              </div>
            )}
          </section>

          <section className="card p-5">
            <CardHead icon="bolt" tone="sun" title="Activity" subtitle="Everything that happened, newest first" />
            <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
              {[...p.events.map((e) => ({ at: e.createdAt, text: eventText(e.type).text, key: e.id })),
                ...p.notifications.map((n) => ({ at: n.createdAt, text: `${n.channel.toLowerCase()} ${n.template.replace("_", " ")} → ${n.status.toLowerCase()}${n.error ? ` (${n.error.slice(0, 60)})` : ""}`, key: n.id }))]
                .sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 14)
                .map((e) => (
                  <li key={e.key} className="flex justify-between gap-3">
                    <span>{e.text}</span>
                    <span className="shrink-0 text-slate-400">{formatIST(e.at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                  </li>
                ))}
            </ul>
            <p className="mt-3 text-xs text-slate-400">Designer: {p.designer?.name ?? "Unassigned"}</p>
          </section>
        </aside>
      </div>
    </main>
  );
}
