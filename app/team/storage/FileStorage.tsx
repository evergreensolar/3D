"use client";
import { useCallback, useEffect, useState } from "react";
import { Chip, Progress } from "@/components/ui/kit";
import type { FilesView } from "@/lib/storage/connect";

interface Step { id: string; label: string; ok: boolean | null; detail?: string; tell?: string }

const FREE = 10 * 1024 ** 3;
const size = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`);
const files = (n: number) => `${n.toLocaleString("en-IN")} file${n === 1 ? "" : "s"}`;
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "");

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => { navigator.clipboard?.writeText(text).then(() => setDone(true), () => {}); }}>{done ? "Copied" : "Copy"}</button>;
}

function Steps({ steps }: { steps: Step[] }) {
  return (
    <ul className="space-y-2 text-sm" aria-label="Test result">
      {steps.map((s) => (
        <li key={s.id} className="rounded-2xl bg-slate-50 px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink">{s.label}</span>
            <Chip tone={s.ok ? "money" : s.ok === false ? "alert" : "neutral"}>{s.ok ? "Works" : s.ok === false ? "Failed" : "Not tried"}</Chip>
          </div>
          {s.ok === false && s.detail && <p className="mt-1 text-alert-600">{s.detail}</p>}
          {s.ok === false && s.tell && (
            <div className="mt-2 space-y-2">
              <pre className="overflow-x-auto rounded-xl bg-white p-3 text-xs whitespace-pre-wrap text-ink ring-1 ring-black/10">{s.tell}</pre>
              <Copy text={s.tell} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Opens the signed link as the 3D viewer does: the browser only allows it when the bucket's CORS setting fits. */
async function browserRead(link: string, text: string): Promise<{ read: boolean; error?: string }> {
  try {
    const r = await fetch(link, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return { read: false, error: `HTTP ${r.status}` };
    return (await r.text()) === text ? { read: true } : { read: false, error: "something else came back" };
  } catch (e) {
    return { read: false, error: (e as Error).message };
  }
}

export function FileStorage({ initial }: { initial: FilesView }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [edit, setEdit] = useState(!initial.conn);
  const [f, setF] = useState({ account: initial.conn?.endpoint.replace(/^https:\/\//, "") ?? "", bucket: initial.conn?.bucket ?? "", accessKeyId: "", secretAccessKey: "" });

  const refresh = useCallback(async () => {
    const r = await fetch("/api/team/file-storage", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setV(await r.json());
  }, []);
  const active = v.stage !== "LOCAL";
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, active ? 4_000 : 15_000);
    return () => clearInterval(t);
  }, [active, refresh]);

  async function send(body: Record<string, unknown>) {
    const r = await fetch("/api/team/file-storage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (!r?.ok) { setNote({ ok: false, text: j?.error ?? "No answer from the portal. Please try again." }); return null; }
    return j;
  }

  async function connect() {
    setBusy("Testing the connection…"); setNote(null); setSteps(null);
    try {
      const j = await send({ action: "connect", ...(v.fromHost ? {} : f) });
      if (!j) return;
      setSteps(j.steps);
      setF((x) => ({ ...x, accessKeyId: "", secretAccessKey: "" }));
      if (!j.passed) { setNote({ ok: false, text: "The test failed, so nothing was started. Files stay where they are." }); return; }
      setBusy("Testing from this browser…");
      const done = await send({ action: "browser", id: j.test.id, ...(await browserRead(j.test.link, j.test.text)) });
      if (!done) return;
      setSteps(done.steps);
      setNote(done.passed ? { ok: true, text: "Everything works. The rest now happens by itself; you can close this page." } : { ok: false, text: "The test failed, so nothing was started. Files stay where they are." });
      if (done.passed) setEdit(false);
    } finally {
      setBusy(null);
      void refresh();
    }
  }
  async function act(action: string, said: string, ask?: string) {
    if (ask && !confirm(ask)) return;
    setBusy("…"); setNote(null);
    const j = await send({ action });
    if (j) setNote({ ok: true, text: said });
    await refresh();
    setBusy(null);
  }

  if (v.otherDriver) return <section className="card p-5 text-sm">The server itself is set to another storage (STORAGE_DRIVER={v.otherDriver}). It wins over this page; remove it from the host&apos;s environment to use this page.</section>;

  const pct = v.total.files ? (v.total.bytes ? (v.copied.bytes / v.total.bytes) * 100 : (v.copied.files / v.total.files) * 100) : 0;
  const used = v.stage === "LOCAL" ? v.use : v.stage === "R2" ? { files: v.total.files, bytes: v.total.bytes } : v.use;
  const now = v.stage === "R2" ? "Cloudflare R2" : v.stage === "RETURNING" ? "Cloudflare R2 (going back to this server)" : "This server's disk";
  const shownSteps = steps ?? (v.test && v.test.ok === false ? v.test.steps : null);
  return (
    <div className="space-y-6">
      {note && <p role="status" className={`rounded-2xl px-4 py-3 text-sm ${note.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{note.text}</p>}

      <section className="card space-y-3 p-5" aria-label="In use now" data-stage={v.stage}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-ink">In use now: {now}</h2>
          <Chip tone={v.stage === "R2" ? "money" : v.stage === "LOCAL" ? "neutral" : "sun"} dot={v.stage !== "LOCAL"}>{v.paused ? "Paused" : v.stage === "R2" ? "On Cloudflare" : v.stage === "COPYING" ? "Copying" : v.stage === "RETURNING" ? "Copying back" : "On the server"}</Chip>
        </div>
        {v.since && <p className="text-sm text-muted">Since {when(v.since)}</p>}
        {used && (used.files || v.stage === "LOCAL" || v.scanned) ? <p className="text-sm">Storage used: <b>{size(used.bytes)}</b> in {files(used.files)}</p> : <p className="text-sm text-muted">Counting the files…</p>}
        {used && used.bytes > FREE && <p className="rounded-2xl bg-sun-50 px-3 py-2 text-sm text-sun-600">This is more than 10 GB. Cloudflare R2 is free up to 10 GB a month; above that Cloudflare charges the bucket&apos;s owner a small amount.</p>}
        {v.wrongBucket && <p className="rounded-2xl bg-alert-50 px-3 py-2 text-sm text-alert-600">The files are in the bucket “{v.wrongBucket}”, but the settings are missing or belong to another one. Enter the values of that bucket again below.</p>}
        {v.problem && <p className="rounded-2xl bg-alert-50 px-3 py-2 text-sm text-alert-600">{v.problem.text} (since {when(v.problem.since)}). {v.stage !== "LOCAL" && <>The portal goes on and tries again by itself{v.nextTry ? ` at ${when(v.nextTry)}` : ""}.</>}</p>}
        {v.detours > 0 && <p className="text-sm text-sun-600">{v.detours} download{v.detours === 1 ? "" : "s"} today came through the portal because a browser could not read straight from Cloudflare. If this number keeps growing, press Connect again: the test shows whether the bucket&apos;s CORS setting is missing.</p>}
      </section>

      {(v.stage === "COPYING" || v.stage === "RETURNING") && (
        <section className="card space-y-3 p-5" aria-label="Progress">
          {v.stage === "COPYING" ? (
            <>
              <h2 className="font-bold text-ink">Copying to Cloudflare R2</h2>
              <Progress value={pct} tone="money" />
              <p className="text-sm">{v.total.files ? <>{v.copied.files.toLocaleString("en-IN")} of {files(v.total.files)} · {size(v.copied.bytes)} of {size(v.total.bytes)}{v.scanned ? "" : " (still counting)"}</> : "Counting the files…"}</p>
              <p className="text-sm text-muted">It runs slowly on purpose, so nobody notices it, and goes on by itself after a restart. When every file is copied and checked, the portal starts using R2 by itself.</p>
            </>
          ) : (
            <>
              <h2 className="font-bold text-ink">Copying back to this server&apos;s disk</h2>
              <p className="text-sm">{v.back && v.back.files > 0 ? `${files(v.back.files)} (${size(v.back.need)}) still have to come back and be checked.` : "Checking that every file is here."} The portal keeps reading from R2 until then.</p>
            </>
          )}
        </section>
      )}

      {v.stage === "R2" && (
        <section className="card space-y-3 p-5" aria-label="Copies on the server">
          <h2 className="font-bold text-ink">The server&apos;s own copies</h2>
          {v.waiting.files > 0 && <p className="text-sm">{files(v.waiting.files)} ({size(v.waiting.bytes)}) new or changed, on the way to R2.</p>}
          {v.cleanup.files > 0 && <p className="text-sm">{files(v.cleanup.files)} ({size(v.cleanup.bytes)}) are only on R2 now. Each was compared with R2 once more before it was removed here.</p>}
          {v.cleanup.mode === "KEEP" ? <p className="text-sm text-muted">You chose to keep the server&apos;s copies. Nothing is removed.</p>
            : v.cleanup.files > 0 && v.cleanup.files >= v.onR2.files ? <p className="text-sm text-muted">Nothing is left here twice. A new file is saved here first and goes the same way.</p>
            : v.cleanup.due && new Date(v.cleanup.due).getTime() > Date.now() ? <p className="text-sm text-muted">From {when(v.cleanup.due)} on they are compared with R2 once more and removed from this server, if R2 works without an error until then.{v.cleanup.lastErrorAt ? ` Last error: ${when(v.cleanup.lastErrorAt)}, ${v.cleanup.lastError}` : ""}</p>
            : <p className="text-sm text-muted">The copies are compared with R2 one by one and removed, slowly. New files follow after a few minutes.</p>}
          <div className="flex flex-wrap gap-2">
            {v.cleanup.mode !== "NOW" && <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => act("cleanNow", "The clean-up has started. Every file is compared with R2 before it is removed.", "Remove the server's copies now instead of waiting a day? Every file is compared with R2 first.")}>Delete now</button>}
            <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => act("keepCopies", v.cleanup.mode === "KEEP" ? "The copies will be removed after the check again." : "The server's copies are kept.")}>{v.cleanup.mode === "KEEP" ? "Remove them after the check" : "Keep the server's copies"}</button>
          </div>
        </section>
      )}

      {v.failed.length > 0 && (
        <section className="card space-y-3 p-5" aria-label="Files with a problem">
          <h2 className="font-bold text-ink">Files with a problem</h2>
          {v.failing > 0 && <p className="text-sm text-muted">{files(v.failing)} will be tried again by itself. They stay on this server and open as usual.</p>}
          <ul className="space-y-2 text-sm">
            {v.failed.map((x) => (
              <li key={x.key} className="rounded-2xl bg-slate-50 px-3 py-2">
                <div className="break-all text-ink">{x.key}</div>
                <div className="text-muted">{x.why}{x.next ? ` Next try: ${when(x.next)}.` : ""}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {v.log.length > 0 && (
        <details className="card p-5 text-sm">
          <summary className="font-bold text-ink">Differences found ({v.log.length})</summary>
          <ul className="mt-3 space-y-2">{v.log.map((l) => <li key={l.at + l.key}><span className="break-all">{l.key || "Storage"}</span><div className="text-muted">{when(l.at)}: {l.note}</div></li>)}</ul>
        </details>
      )}
      {v.unknown && v.unknown.n > 0 && (
        <details className="card p-5 text-sm">
          <summary className="font-bold text-ink">{files(v.unknown.n)} the portal does not know</summary>
          <p className="mt-2 text-muted">They are in the storage folder but the portal did not put them there (or an older version came back from a backup). They are left alone: not copied, not removed.</p>
          <ul className="mt-2 space-y-1">{v.unknown.sample.map((k) => <li key={k} className="break-all">{k}</li>)}</ul>
        </details>
      )}

      <section className="card space-y-4 p-5" aria-label="Connection">
        <h2 className="font-bold text-ink">Connection to Cloudflare R2</h2>
        {v.hostProblem && <p className="rounded-2xl bg-alert-50 px-3 py-2 text-sm text-alert-600">{v.hostProblem}</p>}
        {v.hold && v.stage === "LOCAL" && <p className="text-sm text-muted">R2 was switched off here. It stays off until you press Connect.</p>}
        {v.conn && !edit && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[160px_1fr]">
            <dt className="text-muted">Account</dt><dd className="break-all">{v.conn.endpoint.replace(/^https:\/\//, "")}</dd>
            <dt className="text-muted">Bucket</dt><dd className="break-all">{v.conn.bucket}</dd>
            <dt className="text-muted">Access Key ID</dt><dd>ends in {v.conn.keyLast4}</dd>
            <dt className="text-muted">Secret Access Key</dt><dd>ends in {v.conn.secretLast4}</dd>
          </dl>
        )}
        {v.fromHost ? <p className="text-sm text-muted">These values are set on the host and win over this page. The copy starts by itself; Connect tests them from this browser too.</p>
          : edit ? (
            <form className="space-y-3" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
              <label className="block"><span className="label">Account ID or account address</span>
                <input className="input" value={f.account} required autoCapitalize="none" spellCheck={false} placeholder="32 letters and digits, or ….r2.cloudflarestorage.com" onChange={(e) => setF({ ...f, account: e.target.value })} /></label>
              <label className="block"><span className="label">Bucket name</span>
                <input className="input" value={f.bucket} required autoCapitalize="none" spellCheck={false} onChange={(e) => setF({ ...f, bucket: e.target.value })} /></label>
              <label className="block"><span className="label">Access Key ID</span>
                <input className="input" value={f.accessKeyId} required={!v.conn} autoCapitalize="none" spellCheck={false} autoComplete="off" placeholder={v.conn ? `Saved (ends in ${v.conn.keyLast4}). Leave empty to keep it` : ""} onChange={(e) => setF({ ...f, accessKeyId: e.target.value })} /></label>
              <label className="block"><span className="label">Secret Access Key</span>
                <input className="input" type="password" value={f.secretAccessKey} required={!v.conn} autoComplete="new-password" placeholder={v.conn ? `Saved (ends in ${v.conn.secretLast4}). Leave empty to keep it` : ""} onChange={(e) => setF({ ...f, secretAccessKey: e.target.value })} /></label>
              <button className="btn-primary w-full sm:w-auto" disabled={!!busy}>{busy ?? "Connect"}</button>
            </form>
          ) : null}
        {(v.fromHost || !edit) && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={!!busy} onClick={() => void connect()}>{busy ?? "Connect"}</button>
            {!v.fromHost && <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => setEdit(true)}>Change the values</button>}
          </div>
        )}
        {shownSteps && <Steps steps={shownSteps} />}
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-brand-600">What the bucket&apos;s owner has to set</summary>
          <div className="mt-2 space-y-2 text-muted">
            <p>A private bucket, an R2 API token with “Object Read &amp; Write” for this bucket only, and this CORS policy (R2 → the bucket → Settings → CORS policy):</p>
            <pre className="overflow-x-auto rounded-xl bg-slate-50 p-3 text-xs text-ink">{v.cors}</pre>
            <Copy text={v.cors} />
          </div>
        </details>
      </section>

      {v.stage !== "LOCAL" && (
        <section className="card space-y-3 p-5" aria-label="Emergency controls">
          <h2 className="font-bold text-ink">For emergencies</h2>
          <div className="flex flex-wrap gap-2">
            {!v.paused && <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => act("pause", "Paused. Files are safe; new ones wait on this server.")}>Pause</button>}
            <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => act("retry", "Trying again now.")}>Try again now</button>
            {v.stage !== "RETURNING" && (
              <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => act("back", v.stage === "COPYING" ? "The copy has stopped. Files stay on this server." : "Files are being copied back. The portal changes over when all of them are here.",
                v.stage === "COPYING" ? "Stop using R2? All files are still on this server." : `Go back to this server's disk?${v.back?.files ? ` ${files(v.back.files)} (${size(v.back.need)}) are copied back and checked first; until then the portal keeps reading from R2.` : ""}`)}>Back to this server&apos;s disk</button>
            )}
          </div>
          <p className="text-sm text-muted">
            {v.stage === "COPYING" ? "Going back is possible at any moment: every file is still on this server."
              : v.back?.files ? `Before going back, ${files(v.back.files)} (${size(v.back.need)}) have to be copied back and checked${v.back.free !== null ? `; ${size(v.back.free)} are free on this server` : ""}. The portal only changes over when all of them are here.`
              : "All files are still on this server too, so going back takes a moment."}
            {" "}After going back, R2 stays off until you press Connect.
          </p>
        </section>
      )}
    </div>
  );
}
