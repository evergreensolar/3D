"use client";
// Team: enter the customer's tariff and monthly units; the bill savings update live and are saved to the
// project (shown on the customer link and in the PDF). No system price — sales quotes that later.
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { computeFinance, DEFAULT_FINANCE, DEFAULT_BACKUP_VALUE_PER_KWH, inr, METERING_LABEL, storageFor, type FinanceInputs, type FinanceStorage, type MeteringMode } from "@/lib/finance/model";
import { SavingsPanel } from "@/components/finance/SavingsPanel";
import { CardHead, Chip } from "@/components/ui/kit";

export function SavingsCard({ projectId, saved, kwp, monthlyKwh, canEdit, profile = null, battery = null, asApproved = false, canEditPrice = false }: {
  projectId: string; saved: FinanceInputs | null; kwp: number; monthlyKwh: number[]; canEdit: boolean;
  /** The design's typical-day PV profile (per kWp), for the self-use split off net metering. */
  profile?: { perKwp: number[][]; hours: number[]; days?: number[] } | null;
  /** The design's battery simulation (hybrid / off-grid with a battery). */
  battery?: FinanceStorage | null;
  /** The version was approved with the earlier savings figures: keep them. */
  asApproved?: boolean;
  /** Price editors (admin) may enter the battery replacement cost. */
  canEditPrice?: boolean;
}) {
  const router = useRouter();
  const [f, setF] = useState<FinanceInputs>(saved ?? DEFAULT_FINANCE);
  const [open, setOpen] = useState(!saved && canEdit);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const storage = useMemo(() => storageFor(f, profile, kwp, battery, asApproved), [f, profile, kwp, battery, asApproved]);
  const r = useMemo(() => computeFinance(f, kwp, monthlyKwh, storage), [f, kwp, monthlyKwh, storage]);
  const mode: MeteringMode = f.meteringMode ?? "NET";
  const set = (k: keyof FinanceInputs, v: string) => setF((x) => ({ ...x, [k]: v === "" ? (k === "monthlyUnits" || k === "batteryReplaceCost" ? null : k === "backupValuePerKwh" ? undefined : 0) : Number(v) }));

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
          <label className="col-span-2 block text-xs">
            <span className="text-muted">Metering</span>
            <select className="input mt-0.5 w-full" value={mode} disabled={!canEdit}
              onChange={(e) => setF((x) => ({ ...x, meteringMode: e.target.value as MeteringMode }))}>
              {(Object.keys(METERING_LABEL) as MeteringMode[]).map((k) => <option key={k} value={k}>{METERING_LABEL[k]}</option>)}
            </select>
          </label>
          {battery?.battery ? field("backupValuePerKwh", "Backup value ₹/unit", String(DEFAULT_BACKUP_VALUE_PER_KWH)) : null}
          {battery?.battery && canEditPrice ? field("batteryReplaceCost", "Battery replacement ₹", "admin only", "1") : null}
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
      {r.settlement && (
        <p className="mt-3 rounded-xl bg-sun-50 p-2.5 text-xs text-sun-600">
          {r.settlement === "OFF_GRID"
            ? "Off-grid design: there is no grid, so nothing is bought or sent out and the metering choice does not apply. Each solar unit the site uses is valued at the tariff; \"bill with solar\" is the use solar cannot supply."
            : "This design cannot export (solar PCU or a 0 kW export limit): surplus PV is lost once the battery is full, so nothing is credited whatever the metering. Each month is settled on its own."}
        </p>
      )}
      {r.split && (
        <p className="mt-3 rounded-xl bg-slate-50 p-2.5 text-xs text-slate-600">
          First year: {r.split.selfUsedUnits.toLocaleString("en-IN")} solar units used at home, {r.split.exportedUnits.toLocaleString("en-IN")} sent to the grid{r.split.importedUnits !== null ? `, ${r.split.importedUnits.toLocaleString("en-IN")} bought from the grid` : ""}
          {" "}({r.split.from === "battery" ? "from the battery simulation" : r.split.from === "profile" ? "from the solar profile against a home's day, no battery" : "each month settled on its own"}).
        </p>
      )}
      {r.battery && (
        <div className="mt-3 rounded-xl bg-energy-50 p-2.5 text-xs text-energy-600">
          <p><b>Battery:</b> {r.battery.usableKwh} kWh usable, about {r.battery.backupHours} h of backup kept for power cuts.</p>
          {r.settlement === "OFF_GRID" ? <p className="mt-1">Off-grid: every unit the battery supplies is already in the saving; no separate backup value.</p> : <p className="mt-1">Backup value about {inr(r.battery.backupValueYear)} a year ({r.battery.backupUnits.toLocaleString("en-IN")} units carried in power cuts × ₹{f.backupValuePerKwh ?? DEFAULT_BACKUP_VALUE_PER_KWH}), shown apart from the bill saving.</p>}
          <p className="mt-1">Replace the battery around year {r.battery.replaceYear}{r.battery.replacementCost ? ` (${inr(r.battery.replacementCost)} each time, ${r.battery.replacementYears.length}× in ${r.years.length} years)` : canEditPrice ? " — enter its cost to count it" : " — cost set by an admin"}.
            {" "}Bill saving + backup value{r.battery.replacementTotal ? " − replacements" : ""} over {r.years.length} years: <b>{inr(r.battery.netBenefitTotal)}</b>.</p>
          {mode === "NET" && !r.settlement && !battery?.exportLimited && <p className="mt-1">On yearly net metering the battery adds almost no bill saving: exported units already count in full. Its value is backup in power cuts.</p>}
        </div>
      )}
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
