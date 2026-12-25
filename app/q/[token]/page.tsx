// Customer link for a 3D quotation: OTP gate → 3D configurator → review → finalize.
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { maskMobile } from "@/lib/validation";
import { forQuote, logQuoteEvent, quoteByToken } from "@/modules/configurator-quote/server/quotes";
import { channelsReady } from "@/lib/notify/otp";
import { customerLoginMode, hasQuoteSession } from "@/modules/configurator-quote/server/customer-auth";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { baselineResult, clientCatalog, initialPriced, quoteInfo } from "@/modules/configurator-quote/server/view";
import { Configurator } from "@/modules/configurator-quote/ui/Configurator";
import { QuoteGate } from "@/modules/configurator-quote/ui/QuoteGate";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your solar quotation · Evergreen Solar", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function QuotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const q = await quoteByToken(token);
  if (!q) {
    return (
      <main className="mx-auto max-w-sm px-6 py-20 text-center">
        <div className="text-5xl">🔗</div>
        <h1 className="mt-4 text-xl font-bold text-ink">এই লিঙ্কটি আর কাজ করছে না</h1>
        <p className="mt-1 text-sm text-muted">This link is no longer valid. Please ask our sales team for a new link.</p>
      </main>
    );
  }
  const full = forQuote(await loadCatalog(), q);
  if (!(await hasQuoteSession(q))) {
    await channelsReady();
    return <QuoteGate token={token} lang={q.language === "en" ? "en" : "bn"} maskedMobile={maskMobile(q.customerMobile)} accessCodeEnabled={full.settings.accessCodeEnabled && !!q.accessCodeHash} mobileOnly={customerLoginMode(full.settings) === "MOBILE"} />;
  }

  // View tracking for the sales dashboard (at most once per 30 minutes per browser).
  const jar = await cookies();
  const seenKey = `evg_qv_${q.id}`;
  if (!jar.get(seenKey)) {
    await db.quote3D.update({ where: { id: q.id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } });
    await logQuoteEvent(q.id, "OPENED", "customer");
  }

  const v = q.currentVersionId ? await db.quote3DVersion.findUnique({ where: { id: q.currentVersionId } }) : null;
  if (!v) return <main className="p-10 text-center text-muted">Quotation is being prepared.</main>;
  return (
    <>
      {/* sets the 30-minute view-tracking marker without a client round trip */}
      <ViewMarker name={seenKey} />
      <Configurator
        mode="customer"
        data={clientCatalog(full, "customer")}
        quote={quoteInfo(q, v)}
        initial={initialPriced(full, q, v)}
        baseline={await baselineResult(q.id)}
        startWithCapacity={v.versionNo === 1 && q.status !== "FINALIZED"}
        api={{ price: `/api/q/${token}/price`, preview: `/api/q/${token}/preview`, save: `/api/q/${token}/save`, finalize: `/api/q/${token}/finalize`, pdf: `/api/q/${token}/pdf` }}
      />
    </>
  );
}

function ViewMarker({ name }: { name: string }) {
  return <script dangerouslySetInnerHTML={{ __html: `document.cookie=${JSON.stringify(`${name}=1; Max-Age=1800; Path=/; SameSite=Lax`)};` }} />;
}
