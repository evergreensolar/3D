// The AI's draft of a survey: roof outline drawn to scale with the obstacles, the code checks, the
// questions for the engineer, and what the AI calls for this survey cost.
import type { AiDraft } from "@/lib/ai/run";
import { Chip } from "@/components/ui/kit";

export interface RunRow { provider: string; model: string; status: string; error: string | null; costInr: number; durationMs: number; at: string }

function Outline({ d }: { d: AiDraft["json"] }) {
  const pts = d.roofOutline;
  const obs = d.obstacles;
  const xs = [...pts.map((p) => p.x), ...obs.flatMap((o) => [o.x - o.widthM / 2, o.x + o.widthM / 2])];
  const zs = [...pts.map((p) => p.z), ...obs.flatMap((o) => [o.z - o.depthM / 2, o.z + o.depthM / 2])];
  if (!xs.length) return null;
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const pad = Math.max(x1 - x0, z1 - z0) * 0.08 + 0.5;
  const vb = `${x0 - pad} ${z0 - pad} ${x1 - x0 + 2 * pad} ${z1 - z0 + 2 * pad}`;
  const sw = Math.max(x1 - x0, z1 - z0) / 160;
  return (
    <svg viewBox={vb} className="drawing-paper h-64 w-full rounded-xl bg-canvas" role="img" aria-label="AI roof outline">
      {pts.length >= 3 && <polygon points={pts.map((p) => `${p.x},${p.z}`).join(" ")} fill="rgba(37,99,235,0.08)" stroke="#2563eb" strokeWidth={sw * 2} />}
      {pts.map((p, i) => <text key={i} x={p.x} y={p.z} fontSize={sw * 9} fill="#1e3a8a" dx={sw * 3} dy={-sw * 3}>{p.label}</text>)}
      {obs.map((o, i) => (
        <g key={i}>
          <rect x={o.x - o.widthM / 2} y={o.z - o.depthM / 2} width={o.widthM} height={o.depthM} fill={o.onRoof ? "rgba(234,88,12,0.25)" : "rgba(22,163,74,0.2)"} stroke={o.confidence === "LOW" ? "#dc2626" : "#9a3412"} strokeDasharray={o.confidence === "LOW" ? `${sw * 4} ${sw * 3}` : undefined} strokeWidth={sw * 1.5} />
          <text x={o.x} y={o.z} fontSize={sw * 7} textAnchor="middle" fill="#7c2d12">{o.name} · {o.heightM} m</text>
        </g>
      ))}
      <g transform={`translate(${x1 + pad * 0.5} ${z0 - pad * 0.4}) rotate(${d.northBearingDeg})`}>
        <path d={`M0 ${-sw * 10} L${sw * 4} ${sw * 6} L0 ${sw * 3} L${-sw * 4} ${sw * 6}Z`} fill="#0f172a" />
      </g>
    </svg>
  );
}

export function AiDraftPanel({ draft, runs, totalInr }: { draft: AiDraft | null; runs: RunRow[]; totalInr: number }) {
  if (!draft && !runs.length) return null;
  const j = draft?.json;
  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-ink">AI draft</h2>
        <div className="flex flex-wrap gap-1.5">
          {draft && <Chip tone="navy">{draft.provider} · {draft.model}</Chip>}
          <Chip tone="sun">AI cost ₹{totalInr.toFixed(2)}</Chip>
        </div>
      </div>
      {j ? (
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div>
            <Outline d={j} />
            <p className="mt-1 text-[11px] text-muted">Drawn to scale in the sketch&apos;s frame. Orange = on the roof, green = around it, dashed red = low confidence. Arrow = north.</p>
          </div>
          <div className="space-y-3 text-sm">
            <ul className="space-y-1">
              {draft!.checks.map((c, i) => <li key={i} className={c.ok ? "text-money-600" : "text-alert-600"}>{c.ok ? "✓" : "!"} {c.text}</li>)}
            </ul>
            {j.edges.length > 0 && <p className="text-xs text-muted">Edges: {j.edges.map((e) => `${e.from}${e.to} ${e.lengthM} m${e.source !== "FORM" ? ` (${e.source.toLowerCase().replace("_", " ")})` : ""}`).join(" · ")}</p>}
            {j.usableAreaM2 != null && <p className="text-xs text-muted">Usable area ≈ {j.usableAreaM2} m²{j.parapetHeightM != null ? ` · parapet ${j.parapetHeightM} m` : ""}</p>}
            {j.questions.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-muted uppercase">Questions for the engineer ({j.questions.length})</h3>
                <ol className="mt-1 list-decimal space-y-0.5 pl-4">{j.questions.map((q, i) => <li key={i}>{q.text} <span className="text-[11px] text-muted">· {q.about}</span></li>)}</ol>
              </div>
            )}
            {j.notes.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-muted uppercase">Notes</h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">{j.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </div>
            )}
          </div>
        </div>
      ) : <p className="mt-2 text-sm text-muted">No successful draft yet.</p>}
      {runs.length > 0 && (
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer text-muted">{runs.length} AI call{runs.length === 1 ? "" : "s"} for this survey</summary>
          <ul className="mt-1 space-y-1">
            {runs.map((r, i) => (
              <li key={i}><span className="text-muted">{r.at}</span> · <b>{r.provider}</b> {r.model} · <span className={r.status === "OK" ? "text-money-600" : "text-alert-600"}>{r.status}</span> · ₹{r.costInr.toFixed(2)} · {(r.durationMs / 1000).toFixed(0)} s{r.error ? ` — ${r.error}` : ""}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
