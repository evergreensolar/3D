"use client";
// Channel partner's selling price on this quotation, live as the configuration changes. Laid out the way the
// partner works it out: the package price (the company's price, the least the customer may be asked), what is
// theirs inside it (5% of the kit with installation and everything in it, 5% on panels, 15% on every other
// upgrade, per the admin's plan), then their own extra profit plus GST → the customer's price → the PDF for the
// customer. The customer pays the company the whole amount; the company pays the partner their share and their
// own profit (the customer's amount less the company's part and the GST). Staff only (the CP who owns the quote and admins); every figure is
// worked out again on the server when saved, and the customer never sees any of it.
import { useState } from "react";
import { cpEarning, cpGroupOf, ruleForPackage, topUpGross, type Catalog, type CpGst, type CpPlan, type PriceResult, type Selection } from "../engine";
import { inr } from "../engine/format";

export interface CpProps { plan: CpPlan; topUp: number; maxTopUp: number; canTopUp: boolean; topUpApi: string; gst: CpGst; pdfApi?: string }

const GROUPS = [
  { key: "kit", label: "Kit (installation and everything included)" },
  { key: "panels", label: "Panels (more or better panels, and the bigger inverter they need)" },
  { key: "upsell", label: "Other upgrades (floors, lightning arrester, structure, another inverter brand …)" },
] as const;

export function CpCard({ cp, cat, result, selection }: { cp: CpProps; cat: Pick<Catalog, "packages" | "options" | "slots">; result: PriceResult; selection: Selection }) {
  const e = cpEarning(cat, result, cp.plan, cp.topUp);
  const [val, setVal] = useState(String(e.topUpProfit || ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const own = Math.max(0, Math.round(Number(val.replace(/[,₹\s]/g, "")) || 0));
  const gross = topUpGross(cp.plan, cp.gst, own);
  const gstOnOwn = gross - own;
  const customer = e.companyPrice + gross;
  const built = e.profit + e.install - e.discount; // theirs inside the company's price
  const companyKeeps = e.companyPrice - built; // the company's part of the package price
  const tooMuch = own > cp.maxTopUp;
  const changed = gross !== cp.topUp;
  const sum = (g: string) => e.rows.filter((r) => cpGroupOf(r) === g).reduce((n, r) => n + r.profit + r.install, 0);
  const base = (g: string) => e.rows.filter((r) => cpGroupOf(r) === g).reduce((n, r) => n + r.base, 0);
  const pkgRule = ruleForPackage(cp.plan, result.packageKey);
  const pct = (n: number, b: number) => (b > 0 ? ` (${Math.round((n / b) * 1000) / 10}%)` : "");

  const save = async (pdf: boolean) => {
    setBusy(true); setErr(null);
    const w = pdf && cp.pdfApi ? window.open("", "_blank") : null; // opened on the tap, so it is not blocked
    try {
      const res = await fetch(cp.topUpApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: own, selection }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
      if (w && cp.pdfApi) w.location.href = cp.pdfApi;
      window.location.reload();
    } catch (x) { w?.close(); setErr((x as Error).message); setBusy(false); }
  };

  return (
    <section className="mt-4 rounded-2xl bg-white p-4 ring-1 ring-amber-300/60" aria-label="Your selling price" data-cp-card>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">Your selling price</h3>
        <span className="text-xs text-muted">Only you and the admin see this</span>
      </div>

      <dl className="mt-2 space-y-1 text-sm">
        <Row label="Package price (Evergreen's price for the customer)" value={inr(e.companyPrice)} strong />
      </dl>

      <div className="mt-2 rounded-xl bg-money-50 p-2.5 ring-1 ring-money-500/20">
        <div className="text-xs font-semibold text-ink">Yours inside it</div>
        <dl className="mt-1 space-y-0.5 text-xs">
          {GROUPS.map((g) => {
            const n = sum(g.key);
            if (!n && g.key !== "kit") return null;
            return <Row key={g.key} label={`${g.label}${pct(n, g.key === "kit" ? e.packagePrice : base(g.key))}`} value={inr(n)} />;
          })}
          {e.discount > 0 && <Row label="Discount given (from your share)" value={`−${inr(e.discount)}`} alert />}
          <Row label="Your earning in the package" value={inr(built)} strong />
        </dl>
        {pkgRule.install.value !== 0 && <p className="mt-1 text-[11px] text-muted">Includes installation {inr(e.install)}.</p>}
      </div>

      <dl className="mt-2 space-y-1 text-sm">
        <Row label="Least the customer must be asked" value={inr(e.companyPrice)} />
      </dl>

      {cp.canTopUp ? (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <label className="text-xs font-semibold text-ink" htmlFor="cp-topup">Your extra profit on top (₹)</label>
          <input id="cp-topup" inputMode="numeric" value={val} onChange={(x) => setVal(x.target.value)} placeholder="e.g. 20000" className="input mt-1 h-10 w-full" />
          <dl className="mt-2 space-y-1 text-sm">
            {gstOnOwn > 0 && <Row label={`GST on it (${cp.gst.pct}%)`} value={inr(gstOnOwn)} />}
            <Row label="Customer pays Evergreen directly (all included)" value={inr(customer)} strong big />
          </dl>
          <div className="mt-2 rounded-xl bg-canvas p-2.5 text-xs ring-1 ring-slate-200" data-cp-payout>
            <dl className="space-y-0.5">
              <Row label="Customer pays Evergreen" value={inr(customer)} />
              <Row label="− Evergreen's part" value={`−${inr(companyKeeps)}`} />
              {gstOnOwn > 0 && <Row label="− GST on your profit (paid to the government)" value={`−${inr(gstOnOwn)}`} />}
              <Row label="Evergreen pays you" value={inr(built + own)} money strong />
            </dl>
            <p className="mt-1 text-[11px] text-muted">You do not pay Evergreen anything: your share ({inr(built)}) and your extra profit ({inr(own)}) come to you from Evergreen.</p>
          </div>
          {tooMuch && <p className="mt-1 text-xs font-semibold text-alert-600" role="alert">Your extra profit can be at most {inr(cp.maxTopUp)} on this quotation.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {cp.pdfApi && <button type="button" onClick={() => save(true)} disabled={busy || tooMuch} className="btn btn-primary h-10 flex-1 px-4 disabled:opacity-50" data-cp-pdf>{busy ? "Saving…" : "Save and make the PDF"}</button>}
            <button type="button" onClick={() => save(false)} disabled={busy || tooMuch || !changed} className="btn h-10 bg-white px-4 ring-1 ring-slate-200 disabled:opacity-50">Save</button>
          </div>
          <p className="mt-1 text-xs text-muted">The customer sees one price in the PDF and on the link — your share and profit are never shown as lines.</p>
          {err && <p className="mt-1 text-xs font-semibold text-alert-600" role="alert">{err}</p>}
        </div>
      ) : e.topUpProfit > 0 ? (
        <dl className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-sm">
          <Row label="Your extra profit" value={inr(e.topUpProfit)} />
          <Row label="Customer pays Evergreen directly (all included)" value={inr(result.total)} strong />
          <Row label="Evergreen pays you" value={inr(e.total)} money />
        </dl>
      ) : null}

      <button type="button" className="mt-3 text-xs text-muted underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide" : "Show"} each part</button>
      {open && (
        <table className="mt-1 w-full text-xs">
          <thead><tr className="text-left text-muted"><th className="py-1 font-medium">Part</th><th className="py-1 text-right font-medium">Customer pays</th><th className="py-1 text-right font-medium">Yours</th></tr></thead>
          <tbody>
            {e.rows.map((r) => (
              <tr key={`${r.kind}:${r.key}`} className="border-t border-slate-100">
                <td className="py-1 pr-2">{r.label.en}</td>
                <td className="num py-1 text-right">{inr(r.base)}</td>
                <td className={`num py-1 text-right ${r.profit + r.install < 0 ? "text-alert-600" : ""}`}>{inr(r.profit + r.install)}{pct(r.profit + r.install, r.base)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Row({ label, value, strong, big, money, alert }: { label: string; value: string; strong?: boolean; big?: boolean; money?: boolean; alert?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? "font-semibold text-ink" : "text-muted"}>{label}</dt>
      <dd className={`num shrink-0 ${strong ? "font-bold text-ink" : ""} ${big ? "text-lg" : ""} ${money ? "font-bold text-money-600" : ""} ${alert ? "text-alert-600" : ""}`}>{value}</dd>
    </div>
  );
}
