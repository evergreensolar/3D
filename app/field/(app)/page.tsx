// "My surveys": the surveys assigned to this engineer, with what is still missing.
import { db } from "@/lib/db";
import { requireFieldUser } from "@/lib/auth/field";
import { Chip } from "@/components/ui/kit";
import { expectedSlots, type SurveyPayload } from "@/lib/erp/schema";
import { SURVEY_STATUS_LABEL, SURVEY_STATUS_TONE } from "@/lib/erp/status";
import { formatIST } from "@/lib/time";

export const metadata = { title: "My surveys" };

export default async function MySurveys() {
  const user = await requireFieldUser();
  const surveys = await db.surveyRequest.findMany({
    where: { engineerId: user.id }, orderBy: { updatedAt: "desc" }, take: 100,
    include: { files: { select: { slot: true, status: true } } },
  });
  const rows = surveys.map((s) => {
    const need = !s.payload ? 0 : expectedSlots(s.payload as unknown as SurveyPayload, s.files.map((f) => f.slot))
      .filter((e) => e.required && !s.files.some((f) => f.slot === e.slot && (f.status === "STORED" || f.status === "PENDING"))).length;
    return { s, need, open: !["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status) };
  });
  const todo = rows.filter((r) => r.open && r.need > 0);
  return (
    <>
      <h1 className="text-xl font-bold tracking-tight text-ink">My surveys</h1>
      <p className="mt-0.5 text-sm text-muted">{todo.length ? `${todo.length} survey${todo.length === 1 ? "" : "s"} need${todo.length === 1 ? "s" : ""} photos or files from you.` : "Nothing is waiting for you."}</p>
      <a href="/survey-app" className="card card-hover mt-4 flex items-center gap-3 border-sun-300 bg-sun-50 p-4">
        <span className="text-2xl">📐</span>
        <span className="min-w-0 flex-1"><span className="block font-semibold text-ink">সার্ভে অ্যাপ (পরীক্ষা)</span><span className="block text-xs text-muted">পুরো সার্ভে ফর্ম, ছাদের নকশা জয়স্টিকে, ছবি ও ভিডিও: ফোনে চেষ্টা করে দেখুন</span></span>
        <span className="text-muted">›</span>
      </a>
      <ul className="mt-4 space-y-2">
        {rows.length === 0 && <li className="card p-5 text-sm text-muted">No surveys are assigned to you yet. They appear here when the ERP sends them.</li>}
        {[...todo, ...rows.filter((r) => !todo.includes(r))].map(({ s, need, open }) => (
          <li key={s.id}>
            <a href={`/field/surveys/${s.id}`} className="card card-hover flex items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-ink">{s.customerName}</span>
                  <Chip tone={SURVEY_STATUS_TONE[s.status]}>{SURVEY_STATUS_LABEL[s.status]}</Chip>
                </div>
                <div className="mt-0.5 truncate text-xs text-muted">{s.code} · {s.address}</div>
                <div className="text-[11px] text-muted">Surveyed {s.completedAt ? formatIST(s.completedAt, { day: "numeric", month: "short" }) : "—"} · {s.roofType.replace(/_/g, " ")} roof</div>
              </div>
              {open && need > 0 ? <Chip tone="alert">{need} needed</Chip> : <Chip tone="money">Complete</Chip>}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
