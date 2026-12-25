"use client";
// Provider order (move up / down), on-off, key, model and price for each AI provider, plus the global switch,
// dollar rate and monthly budget.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Chip } from "@/components/ui/kit";

type Id = "claude" | "gemini" | "openai";
interface Prov { id: Id; enabled: boolean; priority: number; model: string; priceInPerM: number; priceOutPerM: number; timeoutSec: number; keyLast4: string; hasKey: boolean }
interface Settings { draftingEnabled: boolean; usdToInr: number; monthlyCapInr: number | null; claudeEffort: "low" | "medium" | "high"; providers: Prov[] }
type Row = Prov & { apiKey?: string; models?: string[]; check?: { ok: boolean; text: string } };

const PRICE_LINK: Record<Id, string> = { claude: "https://www.anthropic.com/pricing", gemini: "https://ai.google.dev/gemini-api/docs/pricing", openai: "https://openai.com/api/pricing" };
const KEY_LINK: Record<Id, string> = { claude: "https://console.anthropic.com/settings/keys", gemini: "https://aistudio.google.com/apikey", openai: "https://platform.openai.com/api-keys" };
const ORD = ["1st", "2nd", "3rd"];

export function AiSettingsForm({ initial, labels }: { initial: Settings; labels: Record<Id, string> }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [rows, setRows] = useState<Row[]>([...initial.providers].sort((a, b) => a.priority - b.priority));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const upd = (id: Id, patch: Partial<Row>) => setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setRows((r) => { const n = [...r]; const j = i + d; if (j < 0 || j >= n.length) return r; [n[i], n[j]] = [n[j], n[i]]; return n; });

  async function loadModels(row: Row) {
    upd(row.id, { check: { ok: true, text: "Checking key…" } });
    const r = await fetch("/api/team/ai/models", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: row.id, apiKey: row.apiKey || undefined }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { upd(row.id, { check: { ok: false, text: j.error ?? "Key check failed" }, models: undefined }); return; }
    upd(row.id, { models: j.models, check: { ok: true, text: `Key works — ${j.models.length} models available` } });
  }

  async function save() {
    setBusy(true); setMsg(null);
    const body = {
      draftingEnabled: s.draftingEnabled, usdToInr: Number(s.usdToInr), monthlyCapInr: s.monthlyCapInr == null || (s.monthlyCapInr as unknown) === "" ? null : Number(s.monthlyCapInr), claudeEffort: s.claudeEffort,
      providers: rows.map((r, i) => ({ id: r.id, enabled: r.enabled, priority: i + 1, model: r.model.trim(), priceInPerM: Number(r.priceInPerM), priceOutPerM: Number(r.priceOutPerM), timeoutSec: Number(r.timeoutSec), apiKey: r.apiKey === undefined ? undefined : r.apiKey })),
    };
    const res = await fetch("/api/team/ai/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ ok: false, text: j.error ?? "Could not save" }); return; }
    setS(j);
    setRows((r) => r.map((x) => { const n = (j.providers as Prov[]).find((p) => p.id === x.id)!; return { ...x, ...n, apiKey: undefined }; }));
    setMsg({ ok: true, text: "Saved" });
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="card grid gap-4 p-4 sm:grid-cols-4">
        <label className="flex items-center gap-2 text-sm font-semibold text-ink sm:col-span-4 max-sm:block max-sm:[&>input]:mr-2 max-sm:[&>input]:align-middle">
          <input type="checkbox" checked={s.draftingEnabled} onChange={(e) => setS({ ...s, draftingEnabled: e.target.checked })} className="h-4 w-4" />
          Send new RCC surveys to AI drafting
          <span className="text-xs font-normal text-muted">(off = every survey goes to the designer queue)</span>
        </label>
        <label className="text-xs text-muted">₹ per US$
          <input className="input mt-1" type="number" step="0.01" value={s.usdToInr} onChange={(e) => setS({ ...s, usdToInr: e.target.value as unknown as number })} />
        </label>
        <label className="text-xs text-muted">Monthly AI budget (₹, blank = no limit)
          <input className="input mt-1" type="number" step="100" value={s.monthlyCapInr ?? ""} onChange={(e) => setS({ ...s, monthlyCapInr: e.target.value === "" ? null : (e.target.value as unknown as number) })} />
        </label>
        <label className="text-xs text-muted">Claude thinking effort
          <select className="input mt-1" value={s.claudeEffort} onChange={(e) => setS({ ...s, claudeEffort: e.target.value as Settings["claudeEffort"] })}>
            <option value="low">Low — cheapest</option><option value="medium">Medium (recommended)</option><option value="high">High — most careful, costs more</option>
          </select>
        </label>
        <p className="self-end text-[11px] text-muted">When the budget is used up, new surveys go to designers until next month.</p>
      </div>

      {rows.map((r, i) => (
        <div key={r.id} className={`card space-y-3 p-4 ${r.enabled ? "" : "opacity-80"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="grid h-8 w-11 place-items-center rounded-lg bg-brand-50 text-xs font-bold text-brand-600">{ORD[i]}</span>
            <div className="flex flex-col">
              <button type="button" className="text-[10px] leading-none text-muted disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">▲</button>
              <button type="button" className="text-[10px] leading-none text-muted disabled:opacity-30" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label="Move down">▼</button>
            </div>
            <span className="font-semibold text-ink">{labels[r.id]}</span>
            <label className="ml-auto flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={r.enabled} onChange={(e) => upd(r.id, { enabled: e.target.checked })} /> Use
            </label>
            {r.hasKey ? <Chip tone="money">Key …{r.keyLast4}</Chip> : <Chip tone="alert">No key</Chip>}
          </div>
          <div className="grid gap-3 sm:grid-cols-6">
            <label className="text-xs text-muted sm:col-span-2">API key {r.hasKey && "(blank = keep)"}
              <input className="input mt-1" type="password" autoComplete="off" placeholder={r.hasKey ? `…${r.keyLast4}` : "Paste key"} value={r.apiKey ?? ""} onChange={(e) => upd(r.id, { apiKey: e.target.value || undefined })} />
              <a className="text-[10px] text-brand-600" href={KEY_LINK[r.id]} target="_blank" rel="noreferrer">Get a key</a>
              {r.hasKey && <button type="button" className="ml-2 text-[10px] text-alert-600" onClick={() => upd(r.id, { apiKey: "", enabled: false, check: { ok: false, text: "Key will be removed when you save" } })}>Remove key</button>}
            </label>
            <label className="text-xs text-muted sm:col-span-2">Model
              <div className="mt-1 flex gap-1">
                <input className="input" list={`models-${r.id}`} value={r.model} placeholder="Load models →" onChange={(e) => upd(r.id, { model: e.target.value })} />
                <button type="button" className="btn-secondary shrink-0 px-2 text-xs" onClick={() => loadModels(r)} disabled={!r.hasKey && !r.apiKey}>Load models</button>
              </div>
              <datalist id={`models-${r.id}`}>{r.models?.map((m) => <option key={m} value={m} />)}</datalist>
            </label>
            <label className="text-xs text-muted">Input US$ / 1M tokens
              <input className="input mt-1" type="number" step="0.01" min="0" value={r.priceInPerM} onChange={(e) => upd(r.id, { priceInPerM: e.target.value as unknown as number })} />
            </label>
            <label className="text-xs text-muted">Output US$ / 1M tokens
              <input className="input mt-1" type="number" step="0.01" min="0" value={r.priceOutPerM} onChange={(e) => upd(r.id, { priceOutPerM: e.target.value as unknown as number })} />
              <a className="text-[10px] text-brand-600" href={PRICE_LINK[r.id]} target="_blank" rel="noreferrer">Price list</a>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
            <label className="flex items-center gap-1">Give up after
              <input className="input w-20 py-1" type="number" min="20" max="900" value={r.timeoutSec} onChange={(e) => upd(r.id, { timeoutSec: e.target.value as unknown as number })} /> s
            </label>
            {Number(r.priceInPerM) === 0 && Number(r.priceOutPerM) === 0 && r.enabled && <span className="text-alert-600">Enter the prices, or its cost will show as ₹0</span>}
            {r.check && <span className={r.check.ok ? "text-money-600" : "text-alert-600"}>{r.check.text}</span>}
          </div>
        </div>
      ))}

      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save AI settings"}</button>
        {msg && <span className={`text-sm font-semibold ${msg.ok ? "text-money-600" : "text-alert-600"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
