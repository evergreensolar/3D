// Prices & rules for the 3D quotation (price editors only: ADMIN by default, see settings.priceEditorRoles).
import { redirect } from "next/navigation";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui/kit";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { ensureSeeded } from "@/modules/configurator-quote/server/catalog";
import { AdminConsole } from "@/modules/configurator-quote/ui/AdminConsole";

export const dynamic = "force-dynamic";
export const metadata = { title: "3D quotation — prices & rules" };

export default async function QuoteAdminPage() {
  const user = await requireTeamUser();
  if (!canEditPrices(await getSettings(), user.role)) redirect("/team/quotes?error=forbidden");
  await ensureSeeded();
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Quotations", "Prices & rules"]} title="3D quotation catalogue" sentence="Packages, upgrade prices, Bengali/English texts, assistant rules and settings. Finalized quotes keep their own snapshot." />
      <AdminConsole />
    </main>
  );
}
