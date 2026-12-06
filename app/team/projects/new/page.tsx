import { PageHeader } from "@/components/ui/kit";
import { requireTeamUser } from "@/lib/auth/session";
import { assignableDesigners } from "@/lib/scope";
import { ProjectForm, type ProjectFormValues } from "@/components/ProjectForm";

export const metadata = { title: "New project" };

// Fields can be pre-filled from the URL, e.g. when opened from the ERP:
// /team/projects/new?customerName=Amit%20Roy&customerMobile=9830012345&address=...&latitude=22.57&longitude=88.36&panelWattage=550
const PREFILL: (keyof ProjectFormValues)[] = [
  "customerSalutation", "customerName", "customerMobile", "customerEmail", "address", "latitude", "longitude",
  "northOffsetDeg", "panelWattage", "panelMake", "panelModel",
];

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD", "DESIGNER"]);
  const q = await searchParams;
  const designers = await assignableDesigners(user);
  const initial: Partial<ProjectFormValues> = { designerId: user.role === "DESIGNER" ? user.id : "" };
  for (const k of PREFILL) if (typeof q[k] === "string") initial[k] = q[k]!.slice(0, 500);
  return (
    <main className="mx-auto max-w-3xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Projects", "New"]} title="Start a new rooftop" sentence="Enter the customer and the site. Then design it in the portal, or upload the SketchUp model." />
      <div className="mt-8" />
      <ProjectForm mode="create" designers={designers} initial={initial} />
    </main>
  );
}
