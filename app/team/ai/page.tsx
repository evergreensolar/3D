// AI drafting: provider settings (admin) and what the AI has cost — per design, per provider, per month.
import Link from "next/link";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { Chip, PageHeader, rv } from "@/components/ui/kit";
import { formatIST } from "@/lib/time";
import { PROVIDERS, PROVIDER_LABEL, getAiSettings, monthStartIst, publicSettings, readyProviders } from "@/lib/ai/settings";
import { AiSettingsForm } from "./AiSettingsForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "AI drafting" };

const inr = (v: number, d = 0) => `₹${v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const tok = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)} M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)} k` : String(v));

async function totals(since?: Date) {
  const where = since ? { createdAt: { gte: since } } : {};
  const [sum, drafted] = await Promise.all([
    db.aiRun.aggregate({ where, _sum: { costInr: true }, _count: true }),
    db.aiRun.findMany({ where: { ...where, status: "OK" }, distinct: ["surveyId"], select: { surveyId: true } }),
  ]);
  const cost = sum._sum.costInr ?? 0;
  return { cost, runs: sum._count, designs: drafted.length, perDesign: drafted.length ? cost / drafted.length : 0 };
}

export default async function AiPage() {
  const user = await requireTeamUser(["ADMIN", "DESIGN_HEAD"]);
  const settings = await getAiSettings();
  const month = monthStartIst();
  const [all, mon, byProv, recent] = await Promise.all([
    totals(),
    totals(month),
    db.aiRun.groupBy({ by: ["provider", "status", "mode"], _count: true, _sum: { costInr: true, inputTokens: true, outputTokens: true, durationMs: true } }),
    // The AI's full reply (output) is big and not shown here, so it is not read.
    db.aiRun.findMany({ orderBy: { createdAt: "desc" }, take: 200, omit: { output: true }, include: { survey: { select: { id: true, code: true, capacityKw: true, status: true } } } }),
  ]);

  const prov = PROVIDERS.map((id) => {
    const rows = byProv.filter((r) => r.provider === id);
    const n = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((s, r) => s + r._count, 0);
    const sum = (k: "costInr" | "inputTokens" | "outputTokens" | "durationMs", f: (r: (typeof rows)[number]) => boolean = () => true) => rows.filter(f).reduce((s, r) => s + (r._sum[k] ?? 0), 0);
    const ok = n((r) => r.status === "OK");
    const cost = sum("costInr");
    return {
      id, label: PROVIDER_LABEL[id], runs: n(() => true), ok, failed: n((r) => r.status === "FAILED"), fallbackOk: n((r) => r.status === "OK" && r.mode === "FALLBACK"),
      inTok: sum("inputTokens"), outTok: sum("outputTokens"), cost, perDesign: ok ? cost / ok : 0, avgSec: ok ? sum("durationMs", (r) => r.status === "OK") / ok / 1000 : 0,
    };
  });

  // one row per draft request (batch): which provider won, how many tries, what it cost
  const batches = new Map<string, { at: Date; survey: (typeof recent)[number]["survey"]; tries: { provider: string; ok: boolean; cost: number }[] }>();
  for (const r of recent) {
    const b = batches.get(r.batchId) ?? { at: r.createdAt, survey: r.survey, tries: [] };
    b.tries.unshift({ provider: r.provider, ok: r.status === "OK", cost: r.costInr });
    if (r.createdAt > b.at) b.at = r.createdAt;
    batches.set(r.batchId, b);
  }
  const rows = [...batches.values()].slice(0, 40);
  const ready = readyProviders(settings);

  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Design requests", "AI drafting"]} title="AI drafting"
        sentence={<>RCC roof surveys are drafted by AI first: roof outline, obstacles and questions for the engineer. Providers are tried in priority order — if the first fails, the next one runs. Customer name, mobile, address and the electricity bill are never sent to an AI.</>}
        right={<div className="flex flex-wrap gap-2">
          <Chip tone={settings.draftingEnabled && ready.length ? "money" : "neutral"} dot={settings.draftingEnabled && !!ready.length}>{settings.draftingEnabled ? (ready.length ? "AI drafting on" : "On, but no provider ready") : "AI drafting off"}</Chip>
          {ready.map((p, i) => <Chip key={p.id} tone="navy">{i + 1}. {PROVIDER_LABEL[p.id].split(" ")[0]}</Chip>)}
        </div>} />

      <section {...rv(4)} className="reveal mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Designs drafted", value: String(all.designs), sub: `${mon.designs} this month` },
          { label: "Total AI spend", value: inr(all.cost, all.cost < 1000 ? 2 : 0), sub: `${inr(mon.cost, mon.cost < 1000 ? 2 : 0)} this month${settings.monthlyCapInr != null ? ` of ${inr(settings.monthlyCapInr)} budget` : ""}` },
          { label: "Average cost per design", value: inr(all.perDesign, 2), sub: `This month ${inr(mon.perDesign, 2)}` },
          { label: "AI calls", value: String(all.runs), sub: `${prov.reduce((s, p) => s + p.failed, 0)} failed · ${prov.reduce((s, p) => s + p.fallbackOk, 0)} saved by a fallback` },
        ].map((c) => (
          <div key={c.label} className="card p-4">
            <div className="text-[11px] font-medium text-muted">{c.label}</div>
            <div className="num mt-1 text-2xl font-bold text-ink">{c.value}</div>
            <div className="text-[11px] text-muted">{c.sub}</div>
          </div>
        ))}
      </section>
      <p className="mt-2 text-[11px] text-muted">Cost per design includes failed attempts. Costs use each provider&apos;s price per million tokens set below and ₹{settings.usdToInr} per US$ at the time of the call.</p>

      <section {...rv(5)} className="reveal card mt-6 overflow-x-auto p-0">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-canvas text-left text-[11px] uppercase text-muted">
            <tr><th className="px-4 py-2">Provider</th><th className="px-3 py-2 text-right">Calls</th><th className="px-3 py-2 text-right">Drafts OK</th><th className="px-3 py-2 text-right">Failed</th><th className="px-3 py-2 text-right">As fallback</th><th className="px-3 py-2 text-right">Tokens in / out</th><th className="px-3 py-2 text-right">Spend</th><th className="px-3 py-2 text-right">Per design</th><th className="px-3 py-2 text-right">Avg time</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {prov.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-2 font-semibold text-ink">{p.label}</td>
                <td className="num px-3 py-2 text-right">{p.runs}</td>
                <td className="num px-3 py-2 text-right">{p.ok}</td>
                <td className={`num px-3 py-2 text-right ${p.failed ? "text-alert-600" : ""}`}>{p.failed}</td>
                <td className="num px-3 py-2 text-right">{p.fallbackOk}</td>
                <td className="num px-3 py-2 text-right text-muted">{tok(p.inTok)} / {tok(p.outTok)}</td>
                <td className="num px-3 py-2 text-right font-semibold">{inr(p.cost, 2)}</td>
                <td className="num px-3 py-2 text-right">{p.ok ? inr(p.perDesign, 2) : "—"}</td>
                <td className="num px-3 py-2 text-right text-muted">{p.ok ? `${p.avgSec.toFixed(0)} s` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {user.role === "ADMIN" ? (
        <section {...rv(6)} className="reveal mt-8">
          <h2 className="text-lg font-bold text-ink">Providers and priority</h2>
          <p className="text-sm text-muted">1st runs first. If it fails (error, timeout, bad reply), the 2nd runs, then the 3rd. Only switched-on providers with a key and model are used.</p>
          <div className="mt-3"><AiSettingsForm initial={publicSettings(settings)} labels={PROVIDER_LABEL} /></div>
        </section>
      ) : (
        <p className="mt-6 text-sm text-muted">Only admins can change providers, keys and prices.</p>
      )}

      <section {...rv(7)} className="reveal mt-8">
        <h2 className="text-lg font-bold text-ink">Recent drafts</h2>
        {rows.length ? (
          <div className="card mt-3 overflow-x-auto p-0">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-canvas text-left text-[11px] uppercase text-muted"><tr><th className="px-4 py-2">When</th><th className="px-3 py-2">Survey</th><th className="px-3 py-2">Tries</th><th className="px-3 py-2">Result</th><th className="px-3 py-2 text-right">Cost</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((b, i) => {
                  const win = b.tries.find((t) => t.ok);
                  return (
                    <tr key={i}>
                      <td className="px-4 py-2 text-muted">{formatIST(b.at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</td>
                      <td className="px-3 py-2"><Link className="font-semibold text-brand-600" href={`/team/surveys/${b.survey.id}`}>{b.survey.code}</Link> <span className="text-xs text-muted">{b.survey.capacityKw} kW</span></td>
                      <td className="px-3 py-2 text-xs">{b.tries.map((t, j) => <span key={j} className={t.ok ? "text-money-600" : "text-alert-600 line-through"}>{j ? " → " : ""}{t.provider}</span>)}</td>
                      <td className="px-3 py-2">{win ? <Chip tone="money">Draft by {win.provider}</Chip> : <Chip tone="alert">All failed → designer</Chip>}</td>
                      <td className="num px-3 py-2 text-right font-semibold">{inr(b.tries.reduce((s, t) => s + t.cost, 0), 2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="mt-2 text-sm text-muted">No AI drafts yet.</p>}
      </section>
    </main>
  );
}
