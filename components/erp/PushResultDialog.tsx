"use client";
// What PVERP answered to "Send now" / "Send the final design again": the HTTP status, PVERP's whole answer and the
// files sent, in one dialog the admin can copy and give to PVERP.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface PushFileView { fileName: string; mimeType: string; sizeBytes: number }
export interface DeliveryResultView {
  eventId: string; event: string; status: string; attempts: number; lastStatus: number | null; lastResponse: string | null;
  warning: string | null; nextRetryAt: string | null; held?: boolean;
  filesSent: PushFileView[] | null; filesLeftOut: { fileName: string; reason: string }[] | null;
}

const pretty = (t: string | null) => {
  if (!t) return "(no answer)";
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; }
};

export function resultText(r: DeliveryResultView, note?: string | null) {
  return [
    note ?? null,
    `Event: ${r.event} · eventId ${r.eventId}`,
    `HTTP status: ${r.lastStatus ?? "no answer"} · delivery ${r.status.toLowerCase()} after ${r.attempts} ${r.attempts === 1 ? "try" : "tries"}${r.nextRetryAt ? ` · next try ${r.nextRetryAt}` : ""}`,
    r.warning ? `Warning: ${r.warning}` : null,
    r.filesSent ? `Files sent (${r.filesSent.length}):\n${r.filesSent.map((f) => `- ${f.fileName} (${f.mimeType}, ${f.sizeBytes} bytes)`).join("\n") || "- none"}` : null,
    r.filesLeftOut?.length ? `Left out:\n${r.filesLeftOut.map((f) => `- ${f.fileName}: ${f.reason}`).join("\n")}` : null,
    `Answer:\n${pretty(r.lastResponse)}`,
  ].filter((x) => x !== null).join("\n");
}

export function PushResultDialog({ r, note, onClose }: { r: DeliveryResultView; note?: string | null; onClose: () => void }) {
  const ok = r.status === "DELIVERED";
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // on the page's body: the buttons that open it sit inside animated (transformed) cards, which would otherwise
  // make "fixed" relative to the card (the dialog was cut off under the page and its Close could not be reached)
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label="Answer from the ERP">
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 text-sm shadow-2xl">
        <h2 className="text-lg font-bold text-ink">{r.held ? "Waiting: an earlier step of this request goes first" : r.lastStatus ? `HTTP ${r.lastStatus}` : "No answer"} · {r.status.toLowerCase()}</h2>
        {note && <p className="mt-1 text-xs text-muted">{note}</p>}
        <p className="mt-1 text-xs text-muted">{r.event} · eventId <code>{r.eventId}</code> · {r.attempts} {r.attempts === 1 ? "try" : "tries"}{r.nextRetryAt ? ` · next try ${r.nextRetryAt}` : ""}</p>
        {r.warning && <p className="mt-3 rounded-lg bg-alert-50 px-3 py-2 text-xs font-semibold text-alert-600 ring-1 ring-alert-500/30">{r.warning}</p>}
        {!r.warning && ok && <p className="mt-3 rounded-lg bg-money-50 px-3 py-2 text-xs font-semibold text-money-600">Accepted by the ERP.</p>}
        {r.filesSent && (
          <div className="mt-3">
            <h3 className="text-xs font-bold text-ink">Files sent ({r.filesSent.length})</h3>
            <ul className="mt-1 space-y-0.5 text-xs">{r.filesSent.map((f) => <li key={f.fileName}><code>{f.fileName}</code> <span className="text-muted">{f.mimeType} · {f.sizeBytes.toLocaleString("en-IN")} bytes</span></li>)}</ul>
          </div>
        )}
        {r.filesLeftOut && r.filesLeftOut.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-alert-600">{r.filesLeftOut.map((f) => <li key={f.fileName}>Left out: <code>{f.fileName}</code> ({f.reason})</li>)}</ul>
        )}
        <h3 className="mt-3 text-xs font-bold text-ink">The ERP&apos;s answer</h3>
        <pre className="mt-1 max-h-72 overflow-auto rounded-lg bg-canvas p-2 text-[11px] whitespace-pre-wrap break-all">{pretty(r.lastResponse)}</pre>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-ghost px-3 py-2 text-sm" onClick={() => navigator.clipboard?.writeText(resultText(r, note)).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy all"}</button>
          <button type="button" className="btn-primary ml-auto px-4 py-2 text-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.querySelector("[data-evg]") ?? document.body,
  );
}
