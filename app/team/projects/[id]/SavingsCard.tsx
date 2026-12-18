"use client";
// Team: enter the customer's tariff and monthly units; the bill savings update live and are saved to the
// project (shown on the customer link and in the PDF). No system price — sales quotes that later.
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { computeFinance, DEFAULT_FINANCE, type FinanceInputs } from "@/lib/finance/model";
import { SavingsPanel } from "@/components/finance/SavingsPanel";
import { CardHead, Chip } from "@/components/ui/kit";

export function SavingsCard({ projectId, saved, kwp, monthlyKwh, canEdit }: { projectId: string; saved: FinanceInputs | null; kwp: number; monthlyKwh: number[]; canEdit: boolean }) {
  const router = useRouter();
  const [f, setF] = useState<FinanceInputs>(saved ?? DEFAULT_FINANCE);
  const [open, setOpen] = useState(!saved && canEdit);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const r = useMemo(() => computeFinance(f, kwp, monthlyKwh), [f, kwp, monthlyKwh]);
  const set = (k: keyof FinanceInputs, v: string) => setF((x) => ({ ...x, [k]: v === "" ? (k === "monthlyUnits" ? null : 0) : Number(v) }));

  async function save() {
    setBusy(true); setMsg(null);
    const res = await fetch(`/api/team/projects/${projectId}/finance`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(f) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg(j.error ?? "Could not save"); return; }
    setMsg(j.report ? "Saved — PDF updated." : "Saved.");
    setOpen(false);
    router.refresh();
  }

  const field = (k: keyof FinanceInputs, label: string, hint: string, step = "0.1") => (
    <label className="block text-xs">
      <span className="text-muted">{label}</span>
      <input type="number" inputMode="decimal" step={step} min={0} className="input mt-0.5 w-full" value={(f[k] as number | null) ?? ""} placeholder={hint}
        onChange={(e) => set(k, e.target.value)} disabled={!canEdit} />
    </label>
  );

  return (
    <section className="card p-5">
      <CardHead icon="sun" tone="money" title="Bill savings" subtitle="Tariff & monthly units → savings" chip={saved ? <Chip tone="money">Shown to customer</Chip> : <Chip>Not set</Chip>} />
      {open ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {field("monthlyUnits", "Units used a month", "from the bill", "1")}
          {field("tariff", "Tariff ₹/unit", "7.5")}
          {field("tariffEscalationPct", "Tariff rise %/year", "3")}
          {field("exportRate", "Export ₹/unit", "2.5")}
          {field("degradationPct", "Panel loss %/year", "0.5")}
          {field("years", "Years", "25", "1")}
        </div>
      ) : null}
      {r.offsetPct !== null && r.offsetPct > 120 && (
        <p className="mt-3 rounded-xl bg-sun-50 p-2.5 text-xs text-sun-600">
          The system makes {r.offsetPct}% of the units used. Extra units earn only ₹{f.exportRate}/unit — a system of about {Math.max(1, Math.round((kwp * 100) / r.offsetPct * 10) / 10)} kWp would cover the full bill.
        </p>
      )}
      {r.offsetPct !== null && r.offsetPct < 60 && (
        <p className="mt-3 rounded-xl bg-energy-50 p-2.5 text-xs text-energy-600">
          Solar covers {r.offsetPct}% of the use — about {Math.round((kwp * 100) / r.offsetPct * 10) / 10} kWp would cover the full bill, if the roof has space.
        </p>
      )}
      <div className="mt-3"><SavingsPanel r={r} tariff={f.tariff} compact /></div>
      {canEdit && (
        <div className="mt-3 flex gap-2">
          {open ? <button className="btn-primary flex-1" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save & show to customer"}</button>
            : <button className="btn-secondary flex-1" onClick={() => setOpen(true)}>Edit tariff & units</button>}
        </div>
      )}
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
      <p className="mt-2 text-[11px] text-muted">Leave &quot;Units used&quot; empty if the bill isn&apos;t known — then every solar unit counts as a saving.</p>
      <p className="mt-1 text-[11px] text-muted">Savings use the expected generation of {kwp.toFixed(2)} kWp in an average year (P50), the same units as the Generation tab and the PDF; a poor year (1 in 10) makes less.</p>
    </section>
  );
}
