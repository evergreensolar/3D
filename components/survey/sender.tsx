"use client";
// The phone side of two-level sending (lib/survey/send.ts). One loop for every sent survey on this phone: photos and
// documents first (level 1), videos after (level 2), each file in 2 MB parts. A dropped network stops the loop; it
// starts again by itself when the network is back (or every 15 s), from the first part the portal does not have.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { SurveyForm } from "@/lib/survey/form";
import { fileKey, getFile } from "@/lib/survey/filestore";
import { laterLevel, PART_BYTES, type SubmissionView } from "@/lib/survey/send";

export interface FileProgress { slot: string; type: string; bytes: number; sent: number; done: boolean }
export interface FormProgress { files: FileProgress[]; error: string | null; busy: boolean }
interface Sender {
  progress: Record<string, FormProgress>;
  online: boolean;
  /** Level 1: sends the form (again, while the customer has not confirmed). */
  submit: (form: SurveyForm, payload: unknown) => Promise<{ ok: true } | { ok: false; error: string; errors?: { field: string; message: string }[] }>;
  sendCode: (form: SurveyForm) => Promise<{ ok: true; sentTo: string; devCode?: string } | { ok: false; error: string }>;
  verify: (form: SurveyForm, code: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  kick: () => void;
}
const Ctx = createContext<Sender | null>(null);
export const useSender = () => useContext(Ctx)!;

type Update = (id: string, f: (x: SurveyForm) => SurveyForm) => void;

async function json<T>(r: Response): Promise<T & { error?: string }> {
  return r.json().catch(() => ({ error: `The portal answered ${r.status}` })) as Promise<T & { error?: string }>;
}

export function SenderProvider({ forms, update, children }: { forms: SurveyForm[]; update: Update; children: React.ReactNode }) {
  const [progress, setProgress] = useState<Record<string, FormProgress>>({});
  const [online, setOnline] = useState(true);
  const formsRef = useRef(forms);
  formsRef.current = forms;
  const running = useRef(false);
  // the portal's id for each form, known as soon as it answers (before the form itself is saved again)
  const sids = useRef<Record<string, string>>({});
  const again = useRef(false);

  const apply = useCallback((formId: string, v: SubmissionView) => {
    sids.current[formId] = v.id;
    update(formId, (x) => (x.send && x.send.id === v.id && x.send.status === v.status && x.send.surveyCode === v.surveyCode ? x
      : { ...x, send: { id: v.id, status: v.status, surveyCode: v.surveyCode, at: x.send?.at ?? new Date().toISOString() } }));
    setProgress((p) => {
      const old = p[formId];
      const files = v.files.map((f) => ({
        slot: f.slot, type: f.type, bytes: f.bytes, done: f.status === "STORED",
        sent: f.status === "STORED" ? f.bytes : Math.min(f.bytes, f.received.length * PART_BYTES),
      }));
      return { ...p, [formId]: { files, error: old?.error ?? null, busy: old?.busy ?? false } };
    });
  }, [update]);
  const note = (formId: string, o: Partial<FormProgress>) => setProgress((p) => ({ ...p, [formId]: { ...(p[formId] ?? { files: [], error: null, busy: false }), ...o } }));

  /** One pass over every survey with something left to send. */
  const run = useCallback(async () => {
    if (running.current) { again.current = true; return; }
    running.current = true;
    try {
      do {
        again.current = false;
        const todo = formsRef.current.filter((f) => f.send && f.send.status !== "COMPLETE");
        const views: { form: SurveyForm; v: SubmissionView }[] = [];
        for (const form of todo) {
          const r = await fetch(`/api/survey-app/submissions/${form.send!.id}`, { cache: "no-store" });
          const b = await json<{ submission: SubmissionView }>(r);
          if (!r.ok) { note(form.id, { error: b.error ?? "Could not reach the portal" }); continue; }
          apply(form.id, b.submission);
          views.push({ form, v: b.submission });
        }
        // photos and documents of every survey first, then the videos
        const jobs = views.flatMap(({ form, v }) => v.files.filter((f) => f.status === "AWAITING").map((f) => ({ form, v, f })))
          .sort((a, b) => Number(laterLevel(a.f.type)) - Number(laterLevel(b.f.type)));
        for (const { form, v, f } of jobs) {
          note(form.id, { busy: true, error: null });
          const blob = await getFile(fileKey(form.id, f.slot)).catch(() => undefined);
          if (!blob || blob.size !== f.bytes) { note(form.id, { busy: false, error: `${f.slot}: the file is no longer on this phone` }); continue; }
          const have = new Set(f.received);
          for (let part = 0; part < f.parts; part++) {
            if (have.has(part)) continue;
            const r = await fetch(`/api/survey-app/submissions/${v.id}/files/${f.slot}?part=${part}`, {
              method: "PUT", headers: { "content-type": "application/octet-stream" }, body: blob.slice(part * PART_BYTES, Math.min(f.bytes, (part + 1) * PART_BYTES)),
            });
            if (!r.ok) {
              const b = await json<object>(r);
              // the portal turned the whole file down (wrong kind / joined wrong): it starts again on the next pass
              throw new Error(b.error ?? `The portal answered ${r.status}`);
            }
            setProgress((p) => {
              const fp = p[form.id];
              if (!fp) return p;
              return { ...p, [form.id]: { ...fp, files: fp.files.map((x) => (x.slot === f.slot ? { ...x, sent: Math.min(x.bytes, (part + 1) * PART_BYTES), done: part === f.parts - 1 } : x)) } };
            });
          }
        }
        // where everything stands now (the survey may have gone to the designers, or be complete)
        for (const { form, v } of views) {
          const r = await fetch(`/api/survey-app/submissions/${v.id}`, { cache: "no-store" });
          if (r.ok) apply(form.id, (await json<{ submission: SubmissionView }>(r)).submission);
          note(form.id, { busy: false });
        }
      } while (again.current);
    } catch (e) {
      const msg = !navigator.onLine ? "offline" : e instanceof Error ? e.message : String(e);
      for (const f of formsRef.current) if (f.send && f.send.status !== "COMPLETE") note(f.id, { busy: false, error: msg === "Failed to fetch" || msg === "Load failed" ? "offline" : msg });
    } finally {
      running.current = false;
    }
  }, [apply]);

  const pending = forms.some((f) => f.send && f.send.status !== "COMPLETE");
  useEffect(() => {
    if (!pending) return;
    void run();
    const on = () => { setOnline(true); void run(); };
    const off = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const t = setInterval(() => { if (navigator.onLine) void run(); }, 15_000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(t); };
  }, [pending, run]);

  // inside the Android app (mobile/android): while anything is still to go, the app shows a notification and keeps
  // running in the background, so videos go on the way even with the screen off
  useEffect(() => {
    const app = (window as Window & { EvergreenApp?: { setUploading: (busy: boolean, text: string) => void } }).EvergreenApp;
    if (!app) return;
    const all = Object.values(progress).flatMap((p) => p.files);
    const left = all.filter((f) => !f.done);
    const sent = left.reduce((a, f) => a + f.sent, 0), total = left.reduce((a, f) => a + f.bytes, 0);
    const mbs = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
    const vids = left.filter((f) => f.type === "VIDEO").length;
    const text = !online ? "নেট নেই: নেট ফিরলে নিজে থেকে আবার যাবে · No network: carries on when it is back"
      : left.length ? `${vids ? `ভিডিও ${vids}টা` : "ছবি"} যাচ্ছে · ${mbs(sent)} / ${mbs(total)}` : "সার্ভে পাঠানো হচ্ছে… · Sending the survey…";
    try { app.setUploading(pending, text); } catch { /* older app */ }
  }, [pending, progress, online]);

  // keep the screen (and so the upload) awake while something is still going out
  useEffect(() => {
    const busy = Object.values(progress).some((p) => p.busy);
    if (!busy || !("wakeLock" in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    (navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock.request("screen").then((l) => { lock = l; }, () => {});
    return () => { void lock?.release().catch(() => {}); };
  }, [progress]);

  const submit: Sender["submit"] = async (form, payload) => {
    const pl = payload as { roofSketch?: unknown };
    const r = await fetch("/api/survey-app/submissions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ formId: form.id, payload, roofSketch: pl.roofSketch }) }).catch(() => null);
    if (!r) return { ok: false, error: "offline" };
    const b = await json<{ submission: SubmissionView; errors?: { field: string; message: string }[] }>(r);
    if (!r.ok) return { ok: false, error: b.error ?? "Not sent", errors: b.errors };
    apply(form.id, b.submission);
    setTimeout(() => void run(), 0);
    return { ok: true };
  };
  const sidOf = (form: SurveyForm) => sids.current[form.id] ?? form.send?.id;
  const sendCode: Sender["sendCode"] = async (form) => {
    const sid = sidOf(form);
    if (!sid) return { ok: false, error: "Send the survey first" };
    const r = await fetch(`/api/survey-app/submissions/${sid}/otp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "send" }) }).catch(() => null);
    if (!r) return { ok: false, error: "offline" };
    const b = await json<{ sentTo: string; devCode?: string }>(r);
    return r.ok ? { ok: true, sentTo: b.sentTo, devCode: b.devCode } : { ok: false, error: b.error ?? "Not sent" };
  };
  const verify: Sender["verify"] = async (form, code) => {
    const sid = sidOf(form);
    if (!sid) return { ok: false, error: "Send the survey first" };
    const r = await fetch(`/api/survey-app/submissions/${sid}/otp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "verify", code }) }).catch(() => null);
    if (!r) return { ok: false, error: "offline" };
    const b = await json<{ submission: SubmissionView }>(r);
    if (!r.ok) return { ok: false, error: b.error ?? "Not accepted" };
    apply(form.id, b.submission);
    setTimeout(() => void run(), 0);
    return { ok: true };
  };

  return <Ctx.Provider value={{ progress, online, submit, sendCode, verify, kick: () => void run() }}>{children}</Ctx.Provider>;
}
