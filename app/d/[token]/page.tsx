// The approved design, for PVERP's team: opens with the link alone (no sign-in, no OTP). Shows the 3D design, the
// customer's approval video and record, what was designed (panels, inverter, structure tiers, BOM) and the site
// survey's written details. The link is a long random token made at approval; it stops working if the request is
// cancelled. Not indexed.
import { modelUrls } from "@/lib/processing/modelfiles";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { Logo } from "@/components/Logo";
import { DesignViewer } from "@/components/viewer/DesignViewer";
import { projectDetails } from "@/lib/details";
import { electricalView, projectEngineering } from "@/lib/engineering/store";
import { finalEstimate, liveFactorOf } from "@/lib/engineering/yield";
import { customerEstimate } from "@/lib/energy/shade-view";
import { showsPxx } from "@/lib/processing/server";
import { systemSize } from "@/lib/engineering/size";
import { addressCustomer } from "@/lib/notify/address";
import { siteGround } from "@/lib/site-photo";
import { shadeAreaView } from "@/lib/shade-area-types";
import { summaryWithArea } from "@/lib/processing/shade-area-store";
import { formatIST } from "@/lib/time";
import type { ShadingSummary } from "@/lib/scene/shading";
import type { Layout } from "@/lib/scene/layout";
import type { Measure } from "@/components/viewer/Scene3D";
import type { Deliverables } from "@/lib/erp/service";
import type { Electrical } from "@/lib/erp/final-package";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Approved solar design", referrer: "no-referrer", robots: { index: false, follow: false } };

function Rows({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <dl className="divide-y divide-black/5">
      {rows.map((r, i) => (
        <div key={i} className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
          <dt className="shrink-0 text-muted">{r.label}</dt><dd className="text-right font-semibold text-ink">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ElectricalCard({ el, p50 }: { el: Electrical; p50: boolean }) {
  const g = el.generation;
  const groups: [string, { label: string; value: string }[]][] = [["Electrical parameters", el.params], ["Strings and MPPT", el.mppts], ["Cables", el.cables], ["Protection", el.protection], ["Earthing", el.earthing]];
  return (
    <section className="card p-5">
      <h2 className="font-bold text-ink">Electrical engineering</h2>
      <div className="mt-2 grid gap-x-8 gap-y-4 md:grid-cols-2">
        {groups.filter(([, r]) => r.length).map(([t, r]) => (
          <div key={t}><h3 className="text-xs font-bold uppercase tracking-wider text-muted">{t}</h3><Rows rows={r} /></div>
        ))}
      </div>
      {el.losses.length ? (
        <div className="mt-5 overflow-x-auto">
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted">Losses: from sunlight on the panels to units at the meter</h3>
          <table className="mt-1 w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-2">Loss</th><th className="pr-2 text-right">%</th><th>How it comes about</th></tr></thead>
            <tbody className="divide-y divide-black/5">
              {el.losses.map((l, i) => (
                <tr key={i}><td className="py-1.5 pr-2 font-semibold text-ink">{l.label}</td><td className="pr-2 text-right tabular-nums">{l.pct < 0 ? `+${Math.abs(l.pct)}` : l.pct}</td><td className="text-muted">{l.note}{l.inTotal ? "" : " (not added again in the total)"}</td></tr>
              ))}
              <tr><td className="py-1.5 pr-2 font-bold text-ink">All losses together</td><td className="pr-2 text-right font-bold tabular-nums">{el.totalLossPct}</td><td className="text-muted">Each loss applies to what is left after the ones before it</td></tr>
            </tbody>
          </table>
        </div>
      ) : null}
      {g && (
        <div className="mt-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted">{p50 ? "Generation estimate (P50, expected in an average year)" : "Generation estimate (conservative)"}</h3>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-emerald-50 p-3"><div className="text-xs text-emerald-800">Cleaned every 1–2 weeks</div><div className="text-lg font-bold text-emerald-900">≈ {g.cleaned.toLocaleString("en-IN")} kWh / year</div><div className="text-xs text-emerald-800">{g.perKwp.toLocaleString("en-IN")} kWh per kWp</div></div>
            <div className="rounded-xl bg-amber-50 p-3"><div className="text-xs text-amber-800">Never cleaned</div><div className="text-lg font-bold text-amber-900">≈ {g.notCleaned.toLocaleString("en-IN")} kWh / year</div><div className="text-xs text-amber-800">{Math.round((1 - g.notCleaned / Math.max(1, g.cleaned)) * 100)} % less: dust</div></div>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-2">Month</th><th className="pr-2 text-right">Cleaned (kWh)</th><th className="pr-2 text-right">Not cleaned (kWh)</th><th className="text-right">Dust loss if not cleaned</th></tr></thead>
              <tbody className="divide-y divide-black/5">{g.months.map((m) => <tr key={m.month}><td className="py-1 pr-2">{m.month}</td><td className="pr-2 text-right tabular-nums">{m.cleaned.toLocaleString("en-IN")}</td><td className="pr-2 text-right tabular-nums">{m.notCleaned.toLocaleString("en-IN")}</td><td className={`text-right tabular-nums ${m.dustPct >= 15 ? "font-semibold text-amber-700" : ""}`}>{m.dustPct} %</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
      <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <div className="font-bold">Please note: estimates, not final figures</div>
        <ul className="mt-1 list-disc space-y-1 pl-5">{el.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>
      </div>
    </section>
  );
}

export default async function ApprovedDesign({ params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) notFound();
  const s = await db.surveyRequest.findUnique({ where: { publicToken: token }, include: { project: true } });
  if (!s?.project || s.status === "CANCELLED") notFound();
  const p = s.project;
  const d = s.deliverables as unknown as Deliverables | null;
  const approval = await db.approval.findFirst({ where: { projectId: p.id }, orderBy: { approvedAt: "desc" } });
  const v = approval
    ? await db.designVersion.findUnique({ where: { id: approval.versionId } })
    : await db.designVersion.findFirst({ where: { projectId: p.id, status: "READY" }, orderBy: { number: "desc" } });
  if (!v) notFound();
  const st = storage();
  const hours = 6 * 3600;
  const [models, panelsUrl, videoUrl] = await Promise.all([
    v.modelKey ? modelUrls(v.modelKey, hours) : null,
    v.panelsKey ? st.getUrl(v.panelsKey, { expiresInSec: hours }) : null,
    approval ? st.getUrl(approval.videoKey, { expiresInSec: hours }) : null,
  ]);
  const modelUrl = models?.modelUrl ?? null, modelGzUrl = models?.modelGzUrl ?? null;
  const ground = modelUrl ? await siteGround(p, v) : null;
  const shadeArea = modelUrl ? await shadeAreaView(p.id, v.id) : null;
  const shadingSummary = await summaryWithArea<ShadingSummary>(p, v);
  const files = await Promise.all((d?.files ?? []).filter((f) => f.kind !== "ENGINEERING_JSON").map(async (f) => ({ ...f, url: await st.getUrl(f.key, { expiresInSec: hours, downloadName: f.fileName, viaPortal: true }) })));
  const facts = d?.pkg?.facts ?? null;
  // packages made with the P50/P90 model carry the poor-year figure; older ones stay as they were (conservative)
  const p90Kwh = (d?.summary as { annualGenerationP90Kwh?: number | null } | undefined)?.annualGenerationP90Kwh ?? null;
  const p50 = p90Kwh !== null || !!facts?.electrical?.caveats.some((c) => /\bP50\b/.test(c));
  // the 3D view's Generation tab: the same final estimate as the team page and the customer link
  const eng = await projectEngineering(p, v);
  const fin = finalEstimate(p, v, { engineering: eng });
  const liveFactor = liveFactorOf(fin);
  // a package approved before the P50/P90 model keeps its own (conservative) yearly figure in the header; the
  // Generation tab shows today's model, so say which one was approved
  const approvedKwh = d?.summary.annualGenerationKwh ?? null;
  const energyNotice = approvedKwh && p90Kwh === null && !p50
    ? `The approved yearly figure is the one above (about ${approvedKwh.toLocaleString("en-IN")} kWh, a conservative estimate made with the earlier model). The figures below are today's model (P50 / P90) for the same design.`
    : null;
  const survey = d?.pkg?.survey ?? null;
  const top = [
    ["Capacity", facts?.capacityKw != null ? `${facts.capacityKw} kWp${facts.stringsNote ? ` (${facts.stringsNote})` : ""}` : systemSize(p, v).kwp ? `${systemSize(p, v).kwp} kWp` : null],
    ["Panels", facts ? [facts.panelCount != null ? `${facts.panelCount} ×` : null, facts.module].filter(Boolean).join(" ") || null : null],
    ["Inverter", facts?.inverter ?? null],
    ["Structure", facts?.structure ?? null],
    ["Yearly generation", d?.summary.annualGenerationKwh
      ? p50
        ? `about ${d.summary.annualGenerationKwh.toLocaleString("en-IN")} kWh with regular cleaning (P50, expected in an average year)${p90Kwh ? ` · poor year, 1 in 10 (P90): ${p90Kwh.toLocaleString("en-IN")} kWh` : ""}`
        : `about ${d.summary.annualGenerationKwh.toLocaleString("en-IN")} kWh with regular cleaning (conservative estimate)`
      : null],
  ].filter((x): x is [string, string] => !!x[1]);

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="flex items-center justify-between gap-3 border-b border-black/5 bg-white/80 px-4 py-2.5 backdrop-blur-xl sm:px-6">
        <Logo subtitle="Approved solar design" />
        <div className="flex items-center gap-2 text-xs">
          <span className="chip bg-money-50 text-money-600 ring-money-500/20">Approved · version {v.number}</span>
          <span className="chip hidden bg-white text-slate-600 ring-black/5 sm:inline-flex">{s.code} · {p.code}</span>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">{addressCustomer(p)}</h1>
          <p className="mt-1 text-sm text-muted">{p.address}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <section className="card overflow-hidden p-0">
            <div className="h-[520px] sm:h-[620px]">
              {modelUrl ? (
                <DesignViewer
                  modelUrl={modelUrl} modelGzUrl={modelGzUrl} panelsUrl={panelsUrl}
                  lat={p.latitude} lng={p.longitude} northOffsetDeg={p.northOffsetDeg}
                  summary={shadingSummary}
                  energy={customerEstimate(fin.estimate)} kwp={fin.kwp} energySource={fin.source} liveFactor={liveFactor} energyNotice={energyNotice} showPxx={await showsPxx(v)}
                  details={projectDetails(p, v)}
                  electrical={electricalView(p, v, addressCustomer(p), eng)}
                  annotations={v.annotations as unknown as Measure[] | null}
                  heightMarks={(v.layout as unknown as Layout | null)?.heightMarks ?? null}
                  ground={ground}
                  shadeArea={shadeArea}
                  boxed
                  comments={null}
                />
              ) : <p className="grid h-full place-items-center text-sm text-muted">The 3D model is not available.</p>}
            </div>
          </section>

          <aside className="space-y-4">
            <section id="approval" className="card p-5">
              <h2 className="font-bold text-ink">Customer&apos;s approval</h2>
              {approval ? (
                <>
                  {videoUrl && <video src={videoUrl} controls playsInline preload="metadata" className="mt-3 w-full rounded-xl bg-black" />}
                  <div className="mt-3">
                    <Rows rows={[
                      { label: "Approved by", value: approval.customerName },
                      { label: "When", value: formatIST(approval.approvedAt, { dateStyle: "medium", timeStyle: "short" }) },
                      { label: "How", value: "On video, with an OTP to the customer's mobile" },
                      { label: "Design version", value: String(approval.versionNumber) },
                    ]} />
                  </div>
                  <p className="mt-2 break-all text-[11px] text-muted">Record sha256:{approval.recordHash}</p>
                  <blockquote className="mt-2 rounded-xl bg-canvas p-3 text-xs text-ink">{approval.consentText}</blockquote>
                </>
              ) : <p className="mt-2 text-sm text-muted">Approved in the portal.</p>}
            </section>
            {files.length > 0 && (
              <section className="card p-5">
                <h2 className="font-bold text-ink">Files</h2>
                <ul className="mt-2 space-y-1.5 text-sm">
                  {files.map((f) => (
                    <li key={f.key}><a href={f.url} className="font-semibold text-brand-600 hover:underline" target="_blank" rel="noopener noreferrer">{f.kind === "FINAL_PACKAGE_PDF" ? "Approved design package (PDF)" : f.kind === "CUSTOMER_REPORT_PDF" ? "Design report (PDF)" : f.kind === "SLD" ? "Single-line diagram" : f.kind === "BOM" ? "Bill of materials (CSV)" : f.fileName}</a> <span className="text-xs text-muted">{Math.max(1, Math.round(f.sizeBytes / 1024))} KB</span></li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <section className="card p-5">
            <h2 className="font-bold text-ink">System designed</h2>
            <div className="mt-2"><Rows rows={top.map(([label, value]) => ({ label, value }))} /></div>
            {facts?.structures.length ? (
              <>
                <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-muted">Structure tables</h3>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink">{facts.structures.map((x, i) => <li key={i}>{x}</li>)}</ul>
              </>
            ) : null}
            {facts && <div className="mt-3"><Rows rows={facts.system.filter((r) => !["System size", "Panels", "Inverter", "Structure"].includes(r.label))} /></div>}
          </section>
          {facts?.bom.length ? (
            <section className="card overflow-x-auto p-5">
              <h2 className="font-bold text-ink">Bill of materials</h2>
              <table className="mt-2 w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-2">Item</th><th className="pr-2">Specification</th><th className="pr-2 text-right">Qty</th><th>Unit</th></tr></thead>
                <tbody className="divide-y divide-black/5">{facts.bom.map((b, i) => <tr key={i}><td className="py-1.5 pr-2 font-semibold text-ink">{b.item}</td><td className="pr-2 text-muted">{b.spec}</td><td className="pr-2 text-right tabular-nums">{b.qty}</td><td>{b.unit}</td></tr>)}</tbody>
              </table>
            </section>
          ) : null}
        </div>

        {facts?.electrical && <ElectricalCard el={facts.electrical} p50={p50} />}

        {survey && (
          <section className="card p-5">
            <h2 className="font-bold text-ink">Site survey</h2>
            <p className="text-xs text-muted">As read from PVERP when the design was approved{survey.media ? ` · ${survey.media}` : ""}.</p>
            <div className="mt-3 grid gap-5 md:grid-cols-2">
              {survey.sections.map((x) => (
                <div key={x.title}><h3 className="text-xs font-bold uppercase tracking-wider text-muted">{x.title}</h3><div className="mt-1"><Rows rows={x.rows} /></div></div>
              ))}
            </div>
            {survey.notes.length > 0 && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {survey.notes.map((n) => <blockquote key={n.label} className="rounded-xl border-l-4 border-sun-400 bg-sun-50/60 px-4 py-2 text-sm whitespace-pre-line"><span className="block text-[11px] font-bold uppercase tracking-wider text-muted">{n.label}</span>{n.value}</blockquote>)}
              </div>
            )}
          </section>
        )}
        <p className="pb-6 text-center text-[11px] text-muted">Evergreen Solar · anyone with this link can see this page; please share it only within your team.</p>
      </main>
    </div>
  );
}
