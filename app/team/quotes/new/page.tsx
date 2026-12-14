// New 3D quotation. Can be opened pre-filled from PVERP:
// /team/quotes/new?erpInquiryId=…&customerName=…&customerMobile=…&address=…&kw=3
import { redirect } from "next/navigation";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui/kit";
import { getSettings, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";
import { loadCatalog } from "@/modules/configurator-quote/server/catalog";
import { NewQuoteForm } from "@/modules/configurator-quote/ui/NewQuoteForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "New 3D quotation" };

export default async function NewQuotePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireTeamUser(undefined, { channelPartnerOk: true });
  if (!isModuleEnabledFor(await getSettings(), user.role)) redirect("/team?error=forbidden");
  const sp = await searchParams;
  const full = await loadCatalog();
  return (
    <main className="mx-auto max-w-3xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Quotations", "New"]} title="New 3D quotation" sentence="Mode B: fixed package + upgrades, shown in 3D. Classic BOM quotations stay in PVERP." />
      <NewQuoteForm
        prefill={{ erpInquiryId: sp.erpInquiryId ?? "", erpCustomerId: sp.erpCustomerId ?? "", customerName: sp.customerName ?? "", customerMobile: sp.customerMobile ?? "", address: sp.address ?? "", kw: sp.kw ?? "" }}
        kits={full.catalog.packages.filter((p) => p.type === "FIXED_KIT").map((p) => ({ key: p.key, name: p.name.en }))}
        questions={full.questions}
        limits={{ minKw: full.catalog.settings.minKw, maxKw: full.catalog.settings.maxKw }}
        defaultLanguage={full.settings.defaultLanguage}
        subsidy={full.catalog.settings.subsidy}
      />
    </main>
  );
}
