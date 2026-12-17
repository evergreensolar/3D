"use client";
// Admin: what a channel partner (CP) earns — profit and installation, each as a % or a flat ₹ (the other is shown
// next to it for the sample package): the main package, each floor above the included ones (G+2, G+3 …), every
// answer to the questions (panel brand, inverter, structure, walkway …), extra panels, and the top-up cap.
// Saved through the price-editor admin API; quotes are priced and the earnings computed on the server.
import { useEffect, useMemo, useState } from "react";
import { inr } from "../engine/format";
import { DEFAULT_CP_PLAN, FLAT_CP_PLAN, ZERO_RULE, cpAmount, type CpAmt, type CpPlan, type CpRule } from "../engine/cp";

type Msg = (m: { ok: boolean; text: string } | null) => void;
type T2 = { en: string; bn: string };
interface Preview {
  packages: { key: string; name: T2; type: string; kwTier: number; basePrice: number; includedFloors: number; extraPanelRate: number; floors: number[]; options: Record<string, number> }[];
  slots: { key: string; kind: string; name: T2; options: { key: string; name: T2 }[] }[];
}

const num = (v: string) => (v.trim() === "" || v.trim() === "-" ? 0 : Number(v.replace(/[,₹%\s]/g, "")));
const pctText = (n: number) => `${Math.round(n * 100) / 100}%`;
const isZero = (r: CpRule) => !r.profit.value && !r.install.value;

/** One amount: a number and a %/₹ switch; shows the same amount the other way for `base`. */
function AmtInput({ a, base, units = 1, unitNote, onChange, label }: { a: CpAmt; base: number; units?: number; unitNote?: string; onChange: (a: CpAmt) => void; label: string }) {
  const [text, setText] = useState(a.value ? String(a.value) : "");
  useEffect(() => { if (num(text) !== a.value) setText(a.value ? String(a.value) : ""); }, [a.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const rupees = cpAmount(a, base, units);
  const other = a.mode === "PCT" ? inr(Math.round(rupees)) : base ? pctText((rupees / base) * 100) : "—";
  return (
    <div className="min-w-[150px]">
      <div className="flex items-center gap-1">
        <input aria-label={label} inputMode="decimal" value={text} placeholder="0" onChange={(e) => { setText(e.target.value); const v = num(e.target.value); if (Number.isFinite(v)) onChange({ ...a, value: v }); }}
          className="input h-9 w-24 px-2 text-right text-sm" />
        <div className="flex overflow-hidden rounded-lg ring-1 ring-slate-200" role="group" aria-label={`${label}: % or ₹`}>
          {(["PCT", "INR"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={a.mode === m} onClick={() => onChange({ ...a, mode: m })}
              className={`h-9 w-8 text-xs font-semibold ${a.mode === m ? "bg-ink text-white" : "bg-white text-muted"}`}>{m === "PCT" ? "%" : "₹"}</button>
          ))}
        </div>
      </div>
      <div className="mt-0.5 text-[11px] text-muted">= {other}{a.mode === "INR" && unitNote ? ` · ${unitNote}` : ""}</div>
    </div>
  );
}

function RuleCells({ rule, base, units, unitNote, onChange, name }: { rule: CpRule; base: number; units?: number; unitNote?: string; onChange: (r: CpRule) => void; name: string }) {
  const total = Math.round(cpAmount(rule.profit, base, units) + cpAmount(rule.install, base, units));
  return (
    <>
      <td className="py-2 pr-3"><AmtInput label={`${name} profit`} a={rule.profit} base={base} units={units} unitNote={unitNote} onChange={(profit) => onChange({ ...rule, profit })} /></td>
      <td className="py-2 pr-3"><AmtInput label={`${name} installation`} a={rule.install} base={base} units={units} unitNote={unitNote} onChange={(install) => onChange({ ...rule, install })} /></td>
      <td className={`num py-2 text-right font-semibold ${total < 0 ? "text-alert-600" : "text-money-600"}`}>{inr(total)}</td>
    </>
  );
}

const Head = ({ first, base }: { first: string; base: string }) => (
  <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-3 font-medium">{first}</th><th className="py-1 pr-3 text-right font-medium">{base}</th><th className="py-1 pr-3 font-medium">CP profit</th><th className="py-1 pr-3 font-medium">CP installation</th><th className="py-1 text-right font-medium">CP gets</th></tr></thead>
);

export function CpAdmin({ onMsg }: { onMsg: Msg }) {
  const [plan, setPlan] = useState<CpPlan>(DEFAULT_CP_PLAN);
  const [pv, setPv] = useState<Preview | null>(null);
  const [sampleKey, setSampleKey] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/cq/admin/cp");
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { onMsg({ ok: false, text: j.error ?? "Could not load the CP plan" }); return; }
      setPlan(j.plan); setPv(j.preview);
      const pk = (j.preview as Preview).packages;
      setSampleKey((pk.find((p) => p.type === "CONFIGURABLE" && p.kwTier === 3) ?? pk[0])?.key ?? "");
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const sample = useMemo(() => pv?.packages.find((p) => p.key === sampleKey) ?? null, [pv, sampleKey]);
  const set = (patch: Partial<CpPlan>) => { setPlan((p) => ({ ...p, ...patch })); setDirty(true); };
  const setOpt = (k: string, r: CpRule) => set({ options: { ...plan.options, [k]: r } });
  const setPkg = (k: string, r: CpRule | null) => { const packages = { ...plan.packages }; if (r) packages[k] = r; else delete packages[k]; set({ packages }); };
  const setFloor = (i: number, r: CpRule) => set({ floors: plan.floors.map((f, j) => (j === i ? r : f)) });

  const save = async () => {
    setBusy(true);
    try {
      // answers with nothing set are not stored
      const options = Object.fromEntries(Object.entries(plan.options).filter(([, r]) => !isZero(r)));
      const res = await fetch("/api/cq/admin/cp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...plan, options }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
      setPlan(j.plan); setDirty(false);
      onMsg({ ok: true, text: "Channel partner plan saved. New prices and earnings use it from now on." });
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };

  if (!pv) return <div className="card p-5 text-sm text-muted">Loading…</div>;
  const pkgRule = sample ? plan.packages[sample.key] ?? plan.package : plan.package;
  const exProfit = sample ? Math.round(cpAmount(pkgRule.profit, sample.basePrice)) : 0;
  const exInstall = sample ? Math.round(cpAmount(pkgRule.install, sample.basePrice)) : 0;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <label className="flex items-center gap-2 text-sm font-semibold text-ink">
          <input type="checkbox" className="h-5 w-5" checked={plan.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Channel partner earnings on
        </label>
        <label className="flex items-center gap-2 text-sm text-ink">
          Show amounts for
          <select className="input h-9 py-0" value={sampleKey} onChange={(e) => setSampleKey(e.target.value)}>
            {pv.packages.map((p) => <option key={p.key} value={p.key}>{p.name.en} · {inr(p.basePrice)}</option>)}
          </select>
        </label>
        <button type="button" className="btn ml-auto bg-white px-4 ring-1 ring-slate-200" data-cp-flat
          title="5% of every kit (installation and everything included), 5% on panels, 15% on every other upgrade, own profit + GST on top"
          onClick={() => { setPlan(structuredClone(FLAT_CP_PLAN)); setDirty(true); }}>Use the flat plan (5% · 5% · 15%)</button>
        <button type="button" onClick={save} disabled={busy || !dirty} className="btn btn-primary px-5 disabled:opacity-50">{busy ? "Saving…" : dirty ? "Save CP plan" : "Saved"}</button>
        <p className="w-full text-sm text-muted">
          Type each amount as a <b>%</b> or a <b>₹</b> — the other is worked out next to it for the package above. A channel partner is a sales user marked
          &ldquo;Channel partner&rdquo; (Users, or from PVERP). They see their earnings live on their own quotations; customers never do.
          {sample && <> Example: <b>{sample.name.en}</b> at {inr(sample.basePrice)} → profit {inr(exProfit)} + installation {inr(exInstall)} = <b>{inr(exProfit + exInstall)}</b>.</>}
        </p>
      </div>

      <section className="card p-5">
        <h3 className="font-bold text-ink">1 · Main package</h3>
        <p className="text-sm text-muted">Profit and installation the CP gets on the package price (up to G+{sample?.includedFloors ?? 1}). A % is of the package price. One default for all; give a package its own if it differs.</p>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-sm">
            <Head first="Package" base="Price" />
            <tbody>
              <tr className="border-t border-slate-100 bg-canvas/50">
                <td className="py-2 pr-3 font-semibold">Default (all packages)</td><td className="num py-2 pr-3 text-right text-muted">{sample ? inr(sample.basePrice) : "—"}</td>
                <RuleCells name="Default package" rule={plan.package} base={sample?.basePrice ?? 0} onChange={(r) => set({ package: r })} />
              </tr>
              {pv.packages.map((p) => {
                const own = plan.packages[p.key];
                return (
                  <tr key={p.key} className="border-t border-slate-100">
                    <td className="py-2 pr-3">
                      <div>{p.name.en}</div>
                      <label className="text-xs text-muted"><input type="checkbox" className="mr-1" checked={!!own} onChange={(e) => setPkg(p.key, e.target.checked ? { ...plan.package } : null)} />own amounts</label>
                    </td>
                    <td className="num py-2 pr-3 text-right">{inr(p.basePrice)}</td>
                    {own ? <RuleCells name={p.name.en} rule={own} base={p.basePrice} onChange={(r) => setPkg(p.key, r)} /> : (
                      <><td className="py-2 pr-3 text-xs text-muted" colSpan={2}>default</td><td className="num py-2 text-right text-muted">{inr(Math.round(cpAmount(plan.package.profit, p.basePrice) + cpAmount(plan.package.install, p.basePrice)))}</td></>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card p-5">
        <h3 className="font-bold text-ink">2 · Building height (floors above G+{sample?.includedFloors ?? 1})</h3>
        <p className="text-sm text-muted">What the CP gets for each extra floor: a % of that floor&apos;s extra price (lifting, labour, floor items) or ₹ for that floor. The last row repeats for higher floors.</p>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-sm">
            <Head first="Floor" base="Floor adds" />
            <tbody>
              {plan.floors.map((f, i) => {
                const g = (sample?.includedFloors ?? 1) + 1 + i;
                const base = sample?.floors[Math.min(i, (sample?.floors.length ?? 1) - 1)] ?? 0;
                return (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-2 pr-3 font-semibold">G+{g}{i === plan.floors.length - 1 ? " and above" : ""}
                      <button type="button" className="ml-2 text-xs text-alert-600 underline" onClick={() => set({ floors: plan.floors.filter((_, j) => j !== i) })}>remove</button></td>
                    <td className="num py-2 pr-3 text-right">{inr(base)}</td>
                    <RuleCells name={`G+${g}`} rule={f} base={base} unitNote="this floor" onChange={(r) => setFloor(i, r)} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <button type="button" className="btn mt-2 bg-white px-3 py-1.5 text-sm ring-1 ring-slate-200" onClick={() => set({ floors: [...plan.floors, plan.floors.at(-1) ? { ...plan.floors.at(-1)! } : { profit: { mode: "PCT", value: 10 }, install: { mode: "PCT", value: 0 } }] })}>
          + Add G+{(sample?.includedFloors ?? 1) + 1 + plan.floors.length}
        </button>
      </section>

      <section className="card p-5">
        <h3 className="font-bold text-ink">3 · Answers to the questions</h3>
        <p className="text-sm text-muted">
          For each answer, what the CP gets on its extra over the package. A % follows the price (a cheaper panel or inverter gives a negative extra, so the CP earns less);
          a ₹ is a flat amount (type −2000 for less profit) and counts only when the answer is not the one the package includes. Leave empty for nothing.
        </p>
        {pv.slots.map((s) => (
          <div key={s.key} className="mt-4">
            <h4 className="text-sm font-semibold text-ink">{s.name.en}</h4>
            <div className="overflow-x-auto">
              <table className="mt-1 w-full text-sm">
                <Head first="Answer" base="Extra" />
                <tbody>
                  {s.options.map((o) => {
                    const k = `${s.key}:${o.key}`;
                    const extra = sample?.options[k];
                    return (
                      <tr key={k} className="border-t border-slate-100">
                        <td className="py-2 pr-3">{o.name.en}</td>
                        <td className={`num py-2 pr-3 text-right ${extra && extra < 0 ? "text-money-600" : ""}`}>{extra === undefined ? <span className="text-xs text-muted">n/a</span> : extra === 0 ? <span className="text-xs text-muted">included</span> : inr(extra)}</td>
                        <RuleCells name={o.name.en} rule={plan.options[k] ?? ZERO_RULE} base={extra ?? 0} onChange={(r) => setOpt(k, r)} />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </section>

      <section className="card p-5">
        <h3 className="font-bold text-ink">4 · Extra panels</h3>
        <p className="text-sm text-muted">Panels above the package&apos;s count (their installation / balance-of-system price). A % is of that price; a ₹ is per extra panel.</p>
        <table className="mt-2 w-full text-sm">
          <Head first="" base="Per extra panel" />
          <tbody><tr className="border-t border-slate-100"><td className="py-2 pr-3">One extra panel</td><td className="num py-2 pr-3 text-right">{inr(sample?.extraPanelRate ?? 0)}</td>
            <RuleCells name="Extra panel" rule={plan.extraPanels} base={sample?.extraPanelRate ?? 0} unitNote="per panel" onChange={(r) => set({ extraPanels: r })} /></tr></tbody>
        </table>
      </section>

      <section className="card p-5">
        <h3 className="font-bold text-ink">5 · Everything else (no amount of its own above)</h3>
        <p className="text-sm text-muted">An answer or a floor with nothing set above uses these. Panels: a better panel brand / wattage, lines that grow
          only with the panel count, and an inverter made bigger by itself for more panels (same brand). Other upgrades: G+2 and higher, lightning arrester, structure, inverter, walkway, earthing … A % is of what it adds to the price.</p>
        <table className="mt-2 w-full text-sm">
          <Head first="" base="Example extra" />
          <tbody>
            <tr className="border-t border-slate-100"><td className="py-2 pr-3">Panels</td><td className="num py-2 pr-3 text-right text-muted">{inr(10000)}</td>
              <RuleCells name="Panels" rule={plan.panelUpsell ?? ZERO_RULE} base={10000} onChange={(r) => set({ panelUpsell: r })} /></tr>
            <tr className="border-t border-slate-100"><td className="py-2 pr-3">Other upgrades</td><td className="num py-2 pr-3 text-right text-muted">{inr(10000)}</td>
              <RuleCells name="Other upgrades" rule={plan.upsell ?? ZERO_RULE} base={10000} onChange={(r) => set({ upsell: r })} /></tr>
          </tbody>
        </table>
      </section>

      <section className="card space-y-3 p-5">
        <h3 className="font-bold text-ink">6 · Own profit (top-up) and discounts</h3>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={plan.topUp.allowed} onChange={(e) => set({ topUp: { ...plan.topUp, allowed: e.target.checked } })} />
          The CP may add their own profit to the customer&apos;s price (all of it is theirs; the customer sees it inside the package price)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={!!plan.topUp.plusGst} onChange={(e) => set({ topUp: { ...plan.topUp, plusGst: e.target.checked } })} />
          The customer pays GST on the CP&apos;s own profit (the CP types ₹20,000 → the price grows by ₹20,000 + GST). The limits below are on the profit.</label>
        <div className="flex flex-wrap gap-4 text-sm">
          <label>At most <input inputMode="decimal" className="input mx-1 h-9 w-20 text-right" value={plan.topUp.maxPct || ""} placeholder="0" onChange={(e) => set({ topUp: { ...plan.topUp, maxPct: Math.max(0, Math.min(100, num(e.target.value) || 0)) } })} />% of the price</label>
          <label>and at most ₹<input inputMode="numeric" className="input mx-1 h-9 w-28 text-right" value={plan.topUp.maxInr || ""} placeholder="no limit" onChange={(e) => set({ topUp: { ...plan.topUp, maxInr: Math.max(0, Math.round(num(e.target.value) || 0)) } })} /></label>
          {sample && <span className="self-center text-muted">→ on {sample.name.en}: up to {inr(Math.floor(Math.min(plan.topUp.maxPct > 0 ? (sample.basePrice * plan.topUp.maxPct) / 100 : Infinity, plan.topUp.maxInr > 0 ? plan.topUp.maxInr : Infinity, sample.basePrice)))}</span>}
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={plan.discountFromProfit} onChange={(e) => set({ discountFromProfit: e.target.checked })} />
          A discount on a CP&apos;s quotation comes out of the CP&apos;s profit</label>
      </section>
    </div>
  );
}
