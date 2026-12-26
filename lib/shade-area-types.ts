// The kind of roof of a design's surfaces (RCC roof / tin shed), for the shade-free area in the 3D viewer: what the team
// corrected and what the survey says. A correction is an entry in the project's event log with all corrections of that
// version, the newest counts. So the version itself, its PDF and its approval stay exactly as they are, also when it is
// approved and locked, and who changed what stays on record.
import { z } from "zod";
import { db } from "@/lib/db";
import { logEvent } from "@/lib/projects";
import { surveyKind, type RoofFix } from "@/lib/scene/shade-area-result";

const EVENT = "roof.types";
const coord = z.number().finite().min(-1e5).max(1e5);
export const roofFixes = z.array(z.object({ at: z.tuple([coord, coord, coord]), type: z.enum(["rcc", "tin"]) })).max(80);

export interface ShadeAreaView {
  fixes: RoofFix[];
  /** The survey's word for the roof (only that), used when the design does not tell; null without a survey. */
  survey: string | null;
}

async function savedFixes(projectId: string, versionId: string): Promise<RoofFix[]> {
  const rows = await db.projectEvent.findMany({ where: { projectId, type: EVENT }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 500, select: { data: true } });
  const mine = rows.map((r) => r.data as { versionId?: unknown; roofs?: unknown } | null).find((d) => d?.versionId === versionId);
  const ok = roofFixes.safeParse(mine?.roofs);
  return ok.success ? ok.data : [];
}

/** For the pages with the viewer (the page has checked who may see the design). The page opens without it if this fails. */
export async function shadeAreaView(projectId: string, versionId: string): Promise<ShadeAreaView> {
  try {
    const [fixes, survey] = await Promise.all([savedFixes(projectId, versionId), db.surveyRequest.findUnique({ where: { projectId }, select: { roofType: true } })]);
    return { fixes, survey: surveyKind(survey?.roofType) };
  } catch (e) {
    console.error("[shade area]", (e as Error).message);
    return { fixes: [], survey: null };
  }
}

/** Keeps the corrections of a version (all of them; an empty list: all automatic again). */
export async function saveRoofFixes(v: { id: string; projectId: string; number: number }, fixes: RoofFix[], userId: string) {
  if (JSON.stringify(await savedFixes(v.projectId, v.id)) === JSON.stringify(fixes)) return;
  await logEvent(v.projectId, EVENT, `user:${userId}`, { version: v.number, versionId: v.id, roofs: fixes });
}
