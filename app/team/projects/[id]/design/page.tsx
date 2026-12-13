import { notFound } from "next/navigation";
import { mapTiles } from "@/lib/map";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { listTemplates } from "@/lib/library";
import { DesignStudio } from "@/components/studio/DesignStudio";
import { listEquipment } from "@/lib/engineering/store";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";
import { storage } from "@/lib/storage";
import type { BaseSource } from "@/lib/design/base";
import type { PanelTag } from "@/lib/scene/panels";

export const metadata = { title: "Design Studio" };


export default async function DesignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string }> }) {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD", "DESIGNER"]);
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  const project = await db.project.findUnique({ where: { id } });
  if (!project) notFound();
  const last = await db.designVersion.findFirst({ where: { projectId: id, source: "studio" }, orderBy: { number: "desc" } });
  // The uploaded model to draw on: the one asked for (?from=<version>), the one the last Studio design was
  // drawn on, or the newest version when it is an upload (a SketchUp export opens straight in the Studio).
  const from = (await searchParams).from;
  const newest = await db.designVersion.findFirst({ where: { projectId: id }, orderBy: { number: "desc" }, select: { id: true, source: true } });
  const lastBase = (last?.designJson as { base?: { versionId?: string } } | null)?.base?.versionId;
  const baseId = (typeof from === "string" && /^[a-z0-9]{10,40}$/.test(from) ? from : null) ?? (newest?.source === "upload" ? newest.id : lastBase ?? null);
  const bv = baseId ? await db.designVersion.findFirst({ where: { id: baseId, projectId: id, source: "upload" } }) : null;
  const base: BaseSource | null = bv ? {
    versionId: bv.id, number: bv.number, format: bv.originalFormat, filename: bv.originalFilename,
    url: await storage().getUrl(bv.originalKey, { expiresInSec: 6 * 3600 }),
    northOffsetDeg: project.northOffsetDeg,
    tags: ((bv.panelTags as { panels?: PanelTag[] } | null)?.panels ?? null),
  } : null;
  // a design drawn on another model is not the starting point for this one
  const saved = base && lastBase !== base.versionId ? null : last?.designJson ?? null;
  // the autosaved design being drawn wins when it is newer than the last saved version and drawn on the same model
  const draft = project.designDraft as { version?: number; base?: { versionId?: string } } | null;
  const draftOk = !!draft && draft.version === 2 && !!project.designDraftAt && (!last || project.designDraftAt > last.createdAt)
    && (draft.base?.versionId ?? null) === (base?.versionId ?? null);
  const initial = draftOk ? draft : saved;
  const [modules, inverters, survey] = await Promise.all([
    listEquipment<ModuleSpec>("module"), listEquipment<InverterSpec>("inverter"),
    db.surveyRequest.findFirst({ where: { projectId: id }, orderBy: { createdAt: "desc" }, select: { id: true, code: true } }),
  ]);
  return (
    <DesignStudio
      modules={modules.map((m) => ({ id: m.id, make: m.make, model: m.model, wp: m.spec.wp, tech: m.spec.tech, lengthMm: m.spec.lengthMm, widthMm: m.spec.widthMm, dcr: m.spec.dcr }))}
      inverters={inverters.map((m) => ({ id: m.id, make: m.make, model: m.model, acKw: m.spec.acKw, phase: m.spec.phase, mpptCount: m.spec.mpptCount }))}
      projectId={project.id}
      projectCode={project.code}
      survey={survey}
      customerName={project.customerName}
      lat={project.latitude}
      lng={project.longitude}
      defaultWp={project.panelWattage ?? 550}
      initial={initial}
      draftAt={draftOk ? project.designDraftAt!.toISOString() : null}
      base={base}
      templates={(await listTemplates()).map(({ description: _d, active: _a, ...t }) => t)}
      isAdmin={user.role === "ADMIN" || user.role === "DESIGN_HEAD"}
      tileUrl={mapTiles().tileUrl}
      attribution={mapTiles().attribution}
    />
  );
}
