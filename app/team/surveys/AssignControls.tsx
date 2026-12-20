"use client";
// Design head / admin: move a design request to another designer, pause someone's turn, assign the waiting ones.
import { useEffect, useState } from "react";
import { toast } from "@/components/ui/Toast";
import { useRouter } from "next/navigation";

function useCall() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const call = async (url: string, body: unknown) => {
    setBusy(true); setErr(null);
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.error ?? "Could not save"); return null; }
    router.refresh();
    return j;
  };
  return { busy, err, call };
}

export function AssignSelect({ id, current, designers, compact = false }: { id: string; current: string | null; designers: { id: string; name: string }[]; compact?: boolean }) {
  const { busy, err, call } = useCall();
  return (
    <span className="inline-flex flex-col">
      <select aria-label="Assigned to" disabled={busy} value={current ?? ""} className={`input ${compact ? "h-8 w-40 py-0 text-xs" : "w-full"}`}
        onChange={(e) => { const to = e.target.value; const name = designers.find((d) => d.id === to)?.name; if (to && confirm(`Move this design request to ${name}?`)) void call(`/api/team/surveys/${id}`, { action: "assign", designerId: to }).then((j) => { if (j) toast.success(`Moved to ${name}`); }); }}>
        {!current && <option value="">Not assigned</option>}
        {designers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      {err && <span className="text-[11px] text-alert-600">{err}</span>}
    </span>
  );
}

export function RotationToggle({ userId, on, name }: { userId: string; on: boolean; name: string }) {
  const { busy, err, call } = useCall();
  // the button has no room for a message: say what happened in a toast
  useEffect(() => { if (err) toast.error(`${name}: ${err}`); }, [err, name]);
  return (
    <button type="button" disabled={busy} className="text-[11px] font-semibold text-brand-600 hover:underline"
      onClick={() => { if (confirm(on ? `Stop giving new design requests to ${name}? (On leave or too busy — what they already have stays with them.)` : `Give new design requests to ${name} again?`)) void call("/api/team/design-rotation", { userId, inRotation: !on }).then((j) => { if (j) toast.success(on ? `${name}'s turn paused` : `${name} is back in turn`); }); }}>
      {busy ? "…" : on ? "Pause turn" : "Back in turn"}
    </button>
  );
}

export function AssignWaitingButton({ n }: { n: number }) {
  const { busy, err, call } = useCall();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" disabled={busy} className="btn-primary px-3 py-1.5 text-xs"
        onClick={async () => { const j = await call("/api/team/surveys/-", { action: "assign_waiting" }); if (j) setMsg(j.assigned ? `${j.assigned} assigned` : "Nobody is in the turn — put a designer back in turn first"); }}>
        {busy ? "Assigning…" : `Assign ${n} in turn now`}
      </button>
      {(msg || err) && <span className={`text-[11px] ${err ? "text-alert-600" : "text-muted"}`}>{err ?? msg}</span>}
    </span>
  );
}
