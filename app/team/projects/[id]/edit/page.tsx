import { PageHeader } from "@/components/ui/kit";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { assignableDesigners, canAccessProject } from "@/lib/scope";
import { ProjectForm } from "@/components/ProjectForm";

export const metadata = { title: "Edit project" };

export default async function EditProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD", "DESIGNER"]);
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  const p = await db.project.findUnique({ where: { id } });
  if (!p) notFound();
  const s = (x: unknown) => (x === null || x === undefined ? "" : String(x));
  return (
    <main className="mx-auto max-w-3xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={[p.code, "Edit details"]} title={p.customerName} sentence="Changing the location, north rotation or panel rating re-processes the latest version, with new shading and a new PDF." />
      <div className="mt-8" />
      <ProjectForm
        mode="edit" projectId={p.id} designers={await assignableDesigners(user)}
        initial={{
          customerSalutation: p.customerSalutation, customerName: p.customerName, customerMobile: p.customerMobile, customerEmail: s(p.customerEmail),
          address: p.address, latitude: s(p.latitude), longitude: s(p.longitude), northOffsetDeg: s(p.northOffsetDeg),
          panelMake: s(p.panelMake), panelModel: s(p.panelModel), panelWattage: s(p.panelWattage), designerId: s(p.designerId),
        }}
      />
    </main>
  );
}
