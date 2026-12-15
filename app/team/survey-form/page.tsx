import { requireTeamUser } from "@/lib/auth/session";
import { getSurveyFormConfig } from "@/lib/survey/slot-config-server";
import { PageHeader, rv } from "@/components/ui/kit";
import { SurveyFormEditor } from "./SurveyFormEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Survey form" };

export default async function SurveyFormPage() {
  await requireTeamUser(["ADMIN", "DESIGN_HEAD"]);
  const c = await getSurveyFormConfig(true);
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Team", "Survey phone app"]} title="Survey form: photos, videos, documents"
        sentence="Choose what the site engineers are asked to take on the survey phone app: switch a slot on or off, make it required or optional, rename it, move it, or add a new one. The phone picks up the change the next time the survey app is opened; nothing needs to be built again." />
      <div {...rv(3)} className="reveal mt-8"><SurveyFormEditor initial={c} /></div>
    </main>
  );
}
