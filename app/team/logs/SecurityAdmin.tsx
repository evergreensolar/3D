"use client";
// Admin: the buttons and forms of the Security tab (block / unblock, never-block list).
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/Toast";

async function post(body: unknown): Promise<string | null> {
  const r = await fetch("/api/team/security", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (r.ok) return null;
  const j = await r.json().catch(() => ({}));
  return j.error ?? "Could not save";
}

function useAct() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (body: unknown, ask?: string) => {
    if (ask && !confirm(ask)) return false;
    setBusy(true); setErr(null);
    const e = await post(body);
    setBusy(false);
    if (e) { setErr(e); return false; }
    router.refresh();
    return true;
  };
  return { busy, err, act };
}

/**
 * Unblock / take off the never-block list: the row goes at once and a note offers Undo for a few seconds; the change
 * is only sent when that time runs out (or the page is left). If it fails, the row comes back with the reason.
 */
export function RowButton({ action, ip, label, done }: { action: "unblock" | "unallow"; ip: string; label: string; done: string }) {
  const router = useRouter();
  const ref = useRef<HTMLSpanElement>(null);
  const [gone, setGone] = useState(false);
  // the rows are drawn on the server: hide the one this button is in (a table row or a list item)
  useEffect(() => {
    const row = ref.current?.closest("tr, li") as HTMLElement | null;
    if (!row) return;
    row.hidden = gone;
    return () => { row.hidden = false; };
  }, [gone]);
  const start = () => {
    setGone(true);
    toast.undo(done, {
      onUndo: () => setGone(false),
      onCommit: async () => {
        const r = await fetch("/api/team/security", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ip }) }).catch(() => null);
        if (r?.ok) { router.refresh(); return; }
        const j = r ? await r.json().catch(() => ({})) : {};
        setGone(false);
        toast.error(`${ip}: ${(j as { error?: string }).error ?? "could not save — check the connection"}`);
      },
    });
  };
  return (
    <span ref={ref} className="inline-flex items-center gap-2">
      <button type="button" disabled={gone} className="btn-ghost px-3 py-1 text-xs" onClick={start}>{label}</button>
    </span>
  );
}

export function BlockForm({ presetIp }: { presetIp?: string }) {
  const { busy, err, act } = useAct();
  const [ip, setIp] = useState(presetIp ?? "");
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState("24");
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault();
      const h = hours === "forever" ? null : Number(hours);
      if (await act({ action: "block", ip, reason, hours: h }, `Block ${ip.trim()}${h ? ` for ${h < 24 ? `${h} hour` : `${h / 24} days`}` : " until you unblock it"}? Every page and API of the portal will refuse it (signed-in team members still get through).`)) { setIp(""); setReason(""); }
    }}>
      <label className="grid gap-1 text-xs text-muted">Address or range<input required value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.7 or 203.0.113.0/24" className="input w-56" /></label>
      <label className="grid gap-1 text-xs text-muted">Why<input required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Copying the quotation pages" className="input w-64" /></label>
      <label className="grid gap-1 text-xs text-muted">For<select value={hours} onChange={(e) => setHours(e.target.value)} className="input w-auto">
        <option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option><option value="720">30 days</option><option value="forever">Until I unblock it</option>
      </select></label>
      <button disabled={busy} className="btn-primary px-4">{busy ? "Blocking…" : "Block"}</button>
      {err && <p className="w-full text-xs text-alert-600">{err}</p>}
    </form>
  );
}

export function AllowForm() {
  const { busy, err, act } = useAct();
  const [ip, setIp] = useState("");
  const [note, setNote] = useState("");
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault();
      if (await act({ action: "allow", ip, note: note || null })) { setIp(""); setNote(""); }
    }}>
      <label className="grid gap-1 text-xs text-muted">Address or range<input required value={ip} onChange={(e) => setIp(e.target.value)} placeholder="Office or PVERP server" className="input w-56" /></label>
      <label className="grid gap-1 text-xs text-muted">Note<input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Head office broadband" className="input w-64" /></label>
      <button disabled={busy} className="btn-ghost px-4">{busy ? "Saving…" : "Never block"}</button>
      {err && <p className="w-full text-xs text-alert-600">{err}</p>}
    </form>
  );
}

/** An office the portal found by itself: onto the never-block list with one press. */
export function NeverBlockButton({ ip }: { ip: string }) {
  const { busy, err, act } = useAct();
  return (
    <span className="inline-flex items-center gap-2">
      {err && <span className="text-xs text-alert-600">{err}</span>}
      <button type="button" disabled={busy} className="btn-ghost px-3 py-1 text-xs" onClick={() => act({ action: "allow", ip, note: "Office" })}>{busy ? "Saving…" : "Never block"}</button>
    </span>
  );
}
