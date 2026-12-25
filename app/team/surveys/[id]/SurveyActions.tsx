"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { PushResultDialog, type DeliveryResultView } from "@/components/erp/PushResultDialog";

export function SurveyActions(p: {
  id: string; role: string; closed: boolean; projectId: string | null; projectCode: string | null; designers: { id: string; name: string }[]; meId: string; assigneeId?: string | null;
  missing: number; hasFailed: boolean; hasEngineer: boolean; aiEligible: boolean; hasDraft: boolean; canPushDesign?: boolean;
  /** From an ERP: an admin may send the current request's status to the ERP again (current: that request's design id). */
  erpResend?: { current: string; self: boolean } | null;
  /** Admins, FINAL_READY with PVERP's token: what "Send the final design again" would do (same eventId, or a correction). */
  resendDesign?: { mode: "same" | "correction" | "first"; eventId: string | null } | null;
}) {
  const router = useRouter();
  const [designer, setDesigner] = useState(p.assigneeId && p.designers.some((d) => d.id === p.assigneeId) ? p.assigneeId : p.designers.some((d) => d.id === p.meId) ? p.meId : (p.designers[0]?.id ?? ""));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [answer, setAnswer] = useState<{ r: DeliveryResultView; note: string } | null>(null);
  const RESEND_NOTE = {
    same: "Sent again with the same eventId: the earlier delivery was never completed.",
    correction: "Sent as a correction: a new eventId with all the files, replacing the delivery PVERP already has.",
    first: "Sent for the first time.",
  };
  const confirmResend = (r: NonNullable<typeof p.resendDesign>) => confirm(r.mode === "same"
    ? `Send the final design to PVERP again now?\n\nPVERP never completed the last delivery, so it is sent again with the SAME event id (${r.eventId}) and all its files. PVERP treats it as that same delivery, not a new one.`
    : r.mode === "correction"
      ? `PVERP already has this final design (event ${r.eventId} was delivered).\n\nSending it again makes a CORRECTION: a NEW event id with ALL the final files. It REPLACES what PVERP has now. Send the correction?`
      : "Send the final design and its files to PVERP now?");

  async function act(body: Record<string, unknown>, done?: (j: Record<string, unknown>) => void) {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/team/surveys/${p.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: j.error ?? "Could not do that" }); return; }
    if (done) done(j); else router.refresh();
  }

  const canDesign = p.role !== "SALES" && !p.closed && !p.projectId;
  return (
    <div className="card w-full max-w-sm space-y-3 p-4 text-sm">
      {p.projectId ? (
        <a className="btn-primary w-full" href={`/team/projects/${p.projectId}`}>Open project {p.projectCode}</a>
      ) : canDesign ? (
        <>
          <div className="flex gap-2">
            {p.designers.length > 1 && p.role !== "DESIGNER" && (
              <select className="input" value={designer} onChange={(e) => setDesigner(e.target.value)} aria-label="Designer">
                {p.designers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}
            <button className="btn-primary shrink-0" disabled={busy} onClick={() => act({ action: "start", designerId: designer || undefined }, (j) => router.push(`/team/projects/${j.projectId}`))}>Start design</button>
          </div>
          <p className="text-[11px] text-muted">Creates the project with the customer&apos;s name, mobile, address and location. Then upload the model or design it in the Studio.{p.role !== "DESIGNER" && p.assigneeId && designer === p.assigneeId && p.assigneeId !== p.meId ? " The project stays with the assigned designer; the request is tagged with your name." : ""}</p>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act({ action: "link", projectCode: code }); }}>
            <input className="input" placeholder="or link project EGS-2026-…" value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn-secondary shrink-0" disabled={busy || code.length < 3}>Link</button>
          </form>
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {p.hasFailed && !p.closed && <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => act({ action: "retry" })}>Retry failed downloads</button>}
        {p.missing > 0 && p.hasEngineer && !p.closed && <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => act({ action: "notify" }, () => { setMsg({ ok: true, text: "WhatsApp sent to the engineer" }); router.refresh(); })}>Ask engineer for {p.missing} missing</button>}
        {(p.role === "ADMIN" || p.role === "DESIGN_HEAD") && !p.closed && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} title={p.aiEligible ? undefined : "Not an RCC roof — the AI is not tested on these"}
            onClick={() => act({ action: "ai_draft" }, () => { setMsg({ ok: true, text: "AI draft started — refresh in a minute or two" }); router.refresh(); })}>
            {p.hasDraft ? "Run AI draft again" : "Run AI draft"}
          </button>
        )}
        {(p.role === "ADMIN" || p.role === "DESIGN_HEAD") && p.canPushDesign && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => act({ action: "push_design" }, () => { setMsg({ ok: true, text: "Making the final package and sending it to PVERP — see “Sent to the ERP” in a minute or two" }); router.refresh(); })}>Make final package and send to PVERP</button>
        )}
        {p.role === "ADMIN" && p.resendDesign && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy}
            title={p.resendDesign.mode === "same" ? `Same event ${p.resendDesign.eventId} (never delivered)` : p.resendDesign.mode === "correction" ? "A correction: new event id, all files, replaces what PVERP has" : undefined}
            onClick={() => { const r = p.resendDesign!; if (confirmResend(r)) act({ action: "resend_design" }, (j) => { setAnswer({ r: j.result as DeliveryResultView, note: RESEND_NOTE[j.mode as "same" | "correction" | "first"] }); router.refresh(); }); }}>
            {p.resendDesign.mode === "correction" ? "Send the final design again (correction)" : "Send the final design again"}
          </button>
        )}
        {p.role === "ADMIN" && p.erpResend && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy}
            title={p.erpResend.self ? "Sends this request's status to the ERP again, as a new event" : `This request was replaced: sends the status of the current request ${p.erpResend.current} again`}
            onClick={() => act({ action: "resend_status" }, (j) => { setMsg({ ok: true, text: `Sent again: ${String(j.designId)} ${String(j.status)} (${(j.events as string[]).join(", ")}). See “Sent to the ERP” in a minute.` }); router.refresh(); })}>
            Send the current status to the ERP again{p.erpResend.self ? "" : ` (${p.erpResend.current})`}
          </button>
        )}
        {(p.role === "ADMIN" || p.role === "DESIGN_HEAD") && !p.closed && (
          <button className="btn-ghost px-2 py-1 text-xs text-alert-600" disabled={busy} onClick={() => { const reason = prompt("Why is this design request being cancelled?"); if (reason !== null) act({ action: "cancel", reason }); }}>Cancel request</button>
        )}
      </div>
      {answer && <PushResultDialog r={answer.r} note={answer.note} onClose={() => setAnswer(null)} />}
      {msg && <p className={`text-xs font-semibold ${msg.ok ? "text-money-600" : "text-alert-600"}`}>{msg.text}</p>}
    </div>
  );
}
