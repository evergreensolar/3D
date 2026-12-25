import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { finalizeVersion, failVersion } from "@/lib/processing/server";
import { prepareSitePhoto } from "@/lib/site-photo";
import type { SnapshotMeta } from "@/lib/processing/types";

export const runtime = "nodejs";
export const maxDuration = 120;

/** Browser processing, step 2: receive snapshots / summary / converted model, store them and build the PDF. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const v = await db.designVersion.findUnique({ where: { id }, select: { status: true } });
  if (v?.status !== "PROCESSING") return NextResponse.json({ error: "This version is not being processed" }, { status: 409 });
  try {
    const form = await req.formData();
    const meta = JSON.parse(String(form.get("meta"))) as {
      snapshots: SnapshotMeta[]; summary: never; energy: never; layout: never; totalWp: number | null; panelCount: number; bbox: { min: number[]; max: number[] }; log: string[];
    };
    const snapshots = [];
    for (const s of meta.snapshots) {
      const f = form.get(`snap:${s.name}`);
      if (!(f instanceof File)) throw new Error(`Missing snapshot ${s.name}`);
      snapshots.push({ ...s, jpeg: Buffer.from(await f.arrayBuffer()) });
    }
    const glbFile = form.get("glb");
    const panelsBlob = form.get("panels");
    if (!(panelsBlob instanceof File)) throw new Error("Missing panels data");
    const panelsFile = JSON.parse(Buffer.from(await panelsBlob.arrayBuffer()).toString("utf8"));
    await finalizeVersion(id, {
      glb: glbFile instanceof File ? Buffer.from(await glbFile.arrayBuffer()) : undefined,
      snapshots, summary: meta.summary, energy: meta.energy, layout: meta.layout, totalWp: meta.totalWp, panelsFile, panelCount: meta.panelCount, bbox: meta.bbox,
      log: [...meta.log, `processed in browser: ${req.headers.get("user-agent")?.slice(0, 120)}`],
    });
    void prepareSitePhoto(id); // the satellite photo under the model, in the background
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await failVersion(id, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
