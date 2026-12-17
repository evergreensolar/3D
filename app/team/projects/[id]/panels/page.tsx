import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { storage } from "@/lib/storage";
import type { PanelTag } from "@/lib/scene/panels";
import { PanelEditor } from "@/components/PanelEditor";
import { listEquipment } from "@/lib/engineering/store";
import type { ModuleSpec } from "@/lib/engineering/types";

export const metadata = { title: "Tag panels" };

export default async function PanelsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string }> }) {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD", "DESIGNER"]);
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  const { v } = await searchParams;
  // The Design Studio's autosaved drawing (designDraft) is big and not used here.
  const project = await db.project.findUnique({ where: { id }, omit: { designDraft: true } });
  if (!project) notFound();
  const version = await db.designVersion.findFirst({
    where: { projectId: id, ...(v ? { number: Number(v) } : {}) },
    orderBy: { number: "desc" },
  });
  if (!version) notFound();
  const modules = (await listEquipment<ModuleSpec>("module")).map((m) => ({ id: m.id, make: m.make, model: m.model, wp: m.spec.wp, tech: m.spec.tech, dcr: m.spec.dcr }));
  const current = modules.find((m) => m.make === project.panelMake && m.model === project.panelModel) ?? null;
  const tags = (version.panelTags as { panels?: PanelTag[] } | null)?.panels ?? null;
  return (
    <PanelEditor
      projectId={project.id}
      projectCode={project.code}
      versionId={version.id}
      versionNumber={version.number}
      locked={!!version.lockedAt}
      modelUrl={await storage().getUrl(version.originalKey, { expiresInSec: 4 * 3600 })}
      format={version.originalFormat}
      defaultWp={project.panelWattage ?? 550}
      initialTags={tags}
      modules={modules}
      initialModuleId={current?.id ?? null}
    />
  );
}
