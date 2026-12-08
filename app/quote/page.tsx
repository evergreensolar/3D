// Public start page: a customer makes their own 3D solar quotation (verified by OTP on the next page).
import type { Metadata } from "next";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { SelfStart } from "@/modules/configurator-quote/ui/SelfStart";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Make your solar quotation · Evergreen Solar", referrer: "no-referrer" };

export default async function SelfQuotePage() {
  const full = await loadCatalog();
  if (!full.settings.selfServeEnabled) {
    return <main className="mx-auto max-w-sm px-6 py-20 text-center text-muted">Please contact our sales team for a quotation.</main>;
  }
  return <SelfStart lang={full.settings.defaultLanguage} minKw={Math.max(1, full.catalog.settings.minKw)} maxKw={Math.min(100, full.catalog.settings.maxKw)} />;
}
