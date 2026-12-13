import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireFieldUser } from "@/lib/auth/field";
import { Chip } from "@/components/ui/kit";
import type { SurveyPayload } from "@/lib/erp/schema";
import { SURVEY_STATUS_LABEL, SURVEY_STATUS_TONE } from "@/lib/erp/status";
import { slotViews } from "@/lib/erp/view";
import { SlotUploader } from "./SlotUploader";

export const metadata = { title: "Survey" };

export default async function FieldSurvey({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireFieldUser();
  const s = await db.surveyRequest.findFirst({ where: { id: (await params).id, engineerId: user.id }, include: { files: true } });
  if (!s?.payload) notFound(); // design requests have no engineer on the portal: their files are in the ERP
  const p = s.payload as unknown as SurveyPayload;
  const slots = await slotViews(p, s.files);
  const open = !["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status);
  return (
    <>
      <a href="/field" className="text-xs font-semibold text-brand-600">← My surveys</a>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold tracking-tight text-ink">{s.customerName}</h1>
        <Chip tone={SURVEY_STATUS_TONE[s.status]}>{SURVEY_STATUS_LABEL[s.status]}</Chip>
      </div>
      <p className="text-sm text-muted">{s.code} · {s.address}</p>
      <div className="card mt-3 grid grid-cols-2 gap-2 p-4 text-sm sm:grid-cols-4">
        <div><div className="text-[11px] text-muted">Roof</div><div className="font-semibold">{p.roof.type.replace(/_/g, " ")}</div></div>
        <div><div className="text-[11px] text-muted">Floors</div><div className="font-semibold">{p.roof.floors}</div></div>
        <div><div className="text-[11px] text-muted">System</div><div className="font-semibold">{p.system.capacityKw} kW</div></div>
        <div><div className="text-[11px] text-muted">Obstacles</div><div className="font-semibold">{p.obstacles.length}</div></div>
      </div>
      <h2 className="mt-6 text-base font-bold text-ink">Photos and files</h2>
      <p className="text-xs text-muted">Photos are made smaller on your phone before sending. If the signal drops, keep this page open — uploads are retried when the network is back.</p>
      <SlotUploader surveyId={s.id} slots={slots} open={open} obstacles={p.obstacles.map((o) => `${o.name} (${o.kind.toLowerCase()})`)} />
    </>
  );
}
