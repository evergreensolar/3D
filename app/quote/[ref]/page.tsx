// A salesperson's own customer link (/quote/<code>): the same start page, and the enquiry goes straight to that
// salesperson instead of the round robin. An unknown or switched-off code still works (round robin then).
import type { Metadata } from "next";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { SelfStart } from "@/modules/configurator-quote/ui/SelfStart";
import { SALES_REF_RE, salesUserByRef } from "@/lib/erp/sales";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Make your solar quotation · Evergreen Solar", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function SalespersonQuotePage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const full = await loadCatalog();
  if (!full.settings.selfServeEnabled) {
    return <main className="mx-auto max-w-sm px-6 py-20 text-center text-muted">Please contact our sales team for a quotation.</main>;
  }
  const code = SALES_REF_RE.test(ref) ? ref : undefined;
  const who = await salesUserByRef(code);
  return <SelfStart lang={full.settings.defaultLanguage} salesRef={code} salesName={who ? who.name.split(/\s+/)[0] : undefined} />;
}
