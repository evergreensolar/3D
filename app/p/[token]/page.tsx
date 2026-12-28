import { modelUrls } from "@/lib/processing/modelfiles";
import { notFound } from "next/navigation";
import { siteGround } from "@/lib/site-photo";
import { shadeAreaView } from "@/lib/shade-area-types";
import { summaryWithArea } from "@/lib/processing/shade-area-store";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { isConfigured } from "@/lib/config";
import { hasCustomerSession } from "@/lib/auth/session";
import { customerVersion } from "@/lib/projects";
import { healShadeLoss } from "@/lib/processing/shade-heal";
import { storage } from "@/lib/storage";
import { maskMobile } from "@/lib/validation";
import { addressCustomer } from "@/lib/notify/address";
import { Logo } from "@/components/Logo";
import { CustomerDesign } from "@/components/customer/CustomerDesign";
import { consentText } from "@/lib/approval";
import { videoProvider } from "@/lib/video";
import { joinableNow } from "@/lib/meetings";
import type { ShadingSummary } from "@/lib/scene/shading";
import type { Layout } from "@/lib/scene/layout";
import type { Measure } from "@/components/viewer/Scene3D";
import { OtpGate } from "./OtpGate";
import { projectDetails } from "@/lib/details";
import { electricalView, projectEngineering } from "@/lib/engineering/store";
import { finalEstimate, liveFactorOf } from "@/lib/engineering/yield";
import { customerEstimate } from "@/lib/energy/shade-view";
import { showsPxx } from "@/lib/processing/server";
import { systemSize } from "@/lib/engineering/size";
import { projectFinance } from "@/lib/finance/view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your solar design", referrer: "no-referrer" };

export default async function CustomerPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isConfigured()) notFound();
  // The Design Studio draft (it can be MBs) is not shown here, so it is not loaded.
  const row = await db.project.findUnique({ where: { shareToken: token }, omit: { designDraft: true } });
  if (!row) notFound();
  const project = { ...row, designDraft: null }; // whole-Project type for projectDetails()

  if (!(await hasCustomerSession(project))) {
    return <OtpGate token={token} maskedMobile={maskMobile(project.customerMobile)} />;
  }

  let version = await customerVersion(project.id);
  // figures from before shade counted for whole strings: corrected first (an approved version is not touched)
  if (version && await healShadeLoss(version.id).catch((e) => { console.error("[shade]", e); return false; })) version = await customerVersion(project.id);
  if (!version?.modelKey) {
    return (
      <main className="flex min-h-full items-center justify-center p-6 text-center">
        <div className="card max-w-sm p-6">
          <Logo />
          <p className="mt-4 font-semibold">Dear {addressCustomer(project)},</p>
          <p className="mt-2 text-sm text-slate-600">Your 3D design is being prepared. Please check again in a few minutes.</p>
        </div>
      </main>
    );
  }
  const { modelUrl, modelGzUrl } = await modelUrls(version.modelKey, 6 * 3600);
  const meeting = await db.meeting.findFirst({
    where: { projectId: project.id, status: "BOOKED", endsAt: { gt: new Date(Date.now() - 30 * 60_000) } },
    orderBy: { startsAt: "asc" }, include: { designer: { select: { name: true } } },
  });
  const approval = await db.approval.findFirst({ where: { versionId: version.id }, orderBy: { approvedAt: "desc" } });
  const video = videoProvider();
  const panelsUrl = version.panelsKey ? await storage().getUrl(version.panelsKey, { expiresInSec: 6 * 3600 }) : null;
  const ground = await siteGround(project, version);
  const shadeArea = await shadeAreaView(project.id, version.id);
  // the same generation figure as the team page and the PDF: design-adjusted P50 for the kWp in the design's strings
  const eng = await projectEngineering(project, version);
  const fin = finalEstimate(project, version, { engineering: eng });
  // the same system size as the team page and the PDF: the electrical design's module Wp × the panels
  const size = systemSize(project, version);
  const liveFactor = liveFactorOf(fin);

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-white/60 bg-canvas/80 px-4 py-2.5 backdrop-blur-xl">
        <Logo subtitle="Your solar design" />
        <div className="flex min-w-0 items-center gap-2">
          {size.kwp ? <span className="chip hidden bg-sun-50 text-sun-600 ring-sun-100 sm:inline-flex"><span className="num">{size.kwp}</span> kWp</span> : null}
          <span className={`chip ${version.lockedAt ? "bg-money-50 text-money-600 ring-money-500/20" : "bg-white text-slate-600 ring-black/5"}`}>{version.lockedAt ? "Approved · " : ""}Version {version.number}</span>
        </div>
      </header>
      <div className="flex items-center gap-2 bg-gradient-to-r from-sun-50 via-white to-energy-50 px-4 py-2 text-xs text-slate-700">
        <i className="h-1.5 w-1.5 shrink-0 rounded-full bg-sun-500 breathe" />
        <span className="min-w-0 leading-snug"><b className="font-semibold text-ink">Namaskar {addressCustomer(project)}</b> — pick any month and time to see the sun and shadows on your roof.</span>
      </div>
      <div className="min-h-0 flex-1">
        <CustomerDesign
          token={token}
          versionId={version.id}
          versionNumber={version.number}
          consent={consentText(project, version.number)}
          approvedAt={approval?.approvedAt.toISOString() ?? null}
          customerName={project.customerName}
          video={{ domain: video.domain }}
          meeting={meeting ? {
            id: meeting.id, startsAt: meeting.startsAt.toISOString(), endsAt: meeting.endsAt.toISOString(), designer: meeting.designer.name,
            room: video.roomForApi(meeting.roomName), joinUrl: video.joinUrl(meeting.roomName), joinable: joinableNow(meeting),
          } : null}
          viewer={{
            modelUrl, modelGzUrl, panelsUrl,
            annotations: version.annotations as unknown as Measure[] | null,
            lat: project.latitude, lng: project.longitude, northOffsetDeg: project.northOffsetDeg,
            ground, shadeArea,
            summary: await summaryWithArea<ShadingSummary>(project, version),
            energy: customerEstimate(fin.estimate),
            kwp: fin.kwp,
            energySource: fin.source,
            showPxx: await showsPxx(version),
            liveFactor,
            details: projectDetails(project, version),
            electrical: electricalView(project, version, addressCustomer(project), eng),
            heightMarks: (version.layout as unknown as Layout | null)?.heightMarks ?? null,
            savings: projectFinance(project, fin.estimate, fin.kwp, eng?.result.battery, await import("@/lib/processing/server").then((m) => m.savingsAsApproved(version))),
            reportUrl: version.reportKey ? `/api/p/${token}/report` : undefined,
            comments: { endpoint: `/api/p/${token}/comments`, team: false, locked: !!version.lockedAt },
          }}
        />
      </div>
    </div>
  );
}
