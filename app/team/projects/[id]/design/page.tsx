import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { listTemplates } from "@/lib/library";
import { DesignStudio } from "@/components/studio/DesignStudio";
import { listEquipment } from "@/lib/engineering/store";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";

export const metadata = { title: "Design Studio" };

// Satellite imagery: Esri World Imagery by default; set MAP_TILE_URL (with {z}/{x}/{y}) and
// MAP_ATTRIBUTION to use another provider (e.g. Mapbox or Google Map Tiles with your key).
const TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

export default async function DesignPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD", "DESIGNER"]);
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  const project = await db.project.findUnique({ where: { id } });
  if (!project) notFound();
  const last = await db.designVersion.findFirst({ where: { projectId: id, source: "studio" }, orderBy: { number: "desc" } });
  const [modules, inverters] = await Promise.all([listEquipment<ModuleSpec>("module"), listEquipment<InverterSpec>("inverter")]);
  return (
    <DesignStudio
      modules={modules.map((m) => ({ id: m.id, make: m.make, model: m.model, wp: m.spec.wp, tech: m.spec.tech, lengthMm: m.spec.lengthMm, widthMm: m.spec.widthMm, dcr: m.spec.dcr }))}
      inverters={inverters.map((m) => ({ id: m.id, make: m.make, model: m.model, acKw: m.spec.acKw, phase: m.spec.phase, mpptCount: m.spec.mpptCount }))}
      projectId={project.id}
      projectCode={project.code}
      customerName={project.customerName}
      lat={project.latitude}
      lng={project.longitude}
      defaultWp={project.panelWattage ?? 550}
      initial={last?.designJson ?? null}
      templates={(await listTemplates()).map(({ description: _d, active: _a, ...t }) => t)}
      isAdmin={user.role === "ADMIN" || user.role === "DESIGN_HEAD"}
      tileUrl={process.env.MAP_TILE_URL || TILE_URL}
      attribution={process.env.MAP_ATTRIBUTION || "Imagery © Esri, Maxar, Earthstar Geographics"}
    />
  );
}
