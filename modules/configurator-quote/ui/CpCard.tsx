"use client";
// Channel partner's earnings on this quotation, live as the configuration changes: profit and installation from
// the package, each extra floor and each answer, plus the top-up. Staff only (the CP who owns the quote and
// admins); the figures are recomputed on the server when saved.
import { useState } from "react";
import { cpEarning, type Catalog, type CpPlan, type PriceResult, type Selection } from "../engine";
import { inr } from "../engine/format";

export interface CpProps { plan: CpPlan; topUp: number; maxTopUp: number; canTopUp: boolean; topUpApi: string }

export function CpCard({ cp, cat, result, selection }: { cp: CpProps; cat: Pick<Catalog, "packages" | "options">; result: PriceResult; selection: Selection }) {
  const e = cpEarning(cat, result, cp.plan, cp.topUp);
  const [val, setVal] = useState(String(cp.topUp || ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const asked = Math.max(0, Math.round(Number(val.replace(/[,₹\s]/g, "")) || 0));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(cp.topUpApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: asked, selection }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
      window.location.reload();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <section className="mt-4 rounded-2xl bg-white p-4 ring-1 ring-amber-300/60" aria-label="Channel partner earnings">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">Channel partner earnings</h3>
        <span className="num text-lg font-bold text-money-600">{inr(e.total)}</span>
      </div>
      <p className="text-xs text-muted">Staff only — the customer never sees this.</p>
      <table className="mt-2 w-full text-xs">
        <thead><tr className="text-left text-muted"><th className="py-1 font-medium">Part</th><th className="py-1 text-right font-medium">Customer pays</th><th className="py-1 text-right font-medium">Profit</th><th className="py-1 text-right font-medium">Install</th></tr></thead>
        <tbody>
          {e.rows.map((r) => (
            <tr key={`${r.kind}:${r.key}`} className="border-t border-slate-100">
              <td className="py-1 pr-2">{r.label.en}</td>
              <td className="num py-1 text-right">{inr(r.base)}</td>
              <td className={`num py-1 text-right ${r.profit < 0 ? "text-alert-600" : ""}`}>{inr(r.profit)}{r.base > 0 ? <span className="text-muted"> ({pct(r.profit, r.base)})</span> : null}</td>
              <td className="num py-1 text-right">{inr(r.install)}</td>
            </tr>
          ))}
          {e.topUp > 0 && <tr className="border-t border-slate-100"><td className="py-1">Top-up</td><td className="num py-1 text-right">{inr(e.topUp)}</td><td className="num py-1 text-right">{inr(e.topUp)}</td><td /></tr>}
          {e.discount > 0 && <tr className="border-t border-slate-100"><td className="py-1">Discount (from profit)</td><td /><td className="num py-1 text-right text-alert-600">−{inr(e.discount)}</td><td /></tr>}
          <tr className="border-t border-slate-200 font-semibold"><td className="py-1">Total</td><td /><td className="num py-1 text-right">{inr(e.profit + e.topUp - e.discount)}</td><td className="num py-1 text-right">{inr(e.install)}</td></tr>
        </tbody>
      </table>
      {cp.canTopUp && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <label className="text-xs font-semibold text-ink" htmlFor="cp-topup">Top-up on the customer price (₹)</label>
          <div className="mt-1 flex gap-2">
            <input id="cp-topup" inputMode="numeric" value={val} onChange={(x) => setVal(x.target.value)} placeholder="0" className="input h-10 flex-1" />
            <button type="button" onClick={save} disabled={busy || asked > cp.maxTopUp} className="btn btn-primary h-10 px-4 disabled:opacity-50">{busy ? "Saving…" : "Save"}</button>
          </div>
          <p className={`mt-1 text-xs ${asked > cp.maxTopUp ? "text-alert-600" : "text-muted"}`}>At most {inr(cp.maxTopUp)}. Shown to the customer inside the package price, not as a separate line. Saving keeps the configuration on screen.</p>
          {err && <p className="mt-1 text-xs font-semibold text-alert-600" role="alert">{err}</p>}
        </div>
      )}
    </section>
  );
}

const pct = (a: number, b: number) => `${Math.round((a / b) * 1000) / 10}%`;
