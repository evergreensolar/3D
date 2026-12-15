"use client";
// "Save draft" for the survey phone app. Every change is already kept on the phone (localStorage); a draft also
// goes to the portal (/api/survey-app/drafts) when the engineer presses Save draft, moves to another step, leaves
// the app, or every 30 seconds while typing — so a crash, a dead phone or a new phone loses nothing typed.
// Photos and videos stay on the phone until the survey is sent.
import { useCallback, useEffect, useRef, useState } from "react";
import type { StepKey, SurveyForm } from "@/lib/survey/form";

const FORMS_KEY = "evg.surveyForms.v1";
const OPEN_KEY = "evg.survey.open";
const sentKey = (id: string) => `evg.draftSent.${id}`;

/** Writes this one form into the phone's list now (not waiting for the next render). */
export function keepOnPhone(form: SurveyForm) {
  try {
    const all = JSON.parse(localStorage.getItem(FORMS_KEY) || "[]") as SurveyForm[];
    const i = all.findIndex((x) => x.id === form.id);
    if (i >= 0) all[i] = form; else all.unshift(form);
    localStorage.setItem(FORMS_KEY, JSON.stringify(all));
    return true;
  } catch { return false; }
}

/** The survey and step that were open, to come back to them after a crash or a restart. */
export function rememberOpen(id: string | null, step?: StepKey) {
  try { if (id) localStorage.setItem(OPEN_KEY, JSON.stringify({ id, step: step ?? "request" })); else localStorage.removeItem(OPEN_KEY); } catch { /* ignore */ }
}
export function lastOpen(): { id: string; step: StepKey } | null {
  try { const v = JSON.parse(localStorage.getItem(OPEN_KEY) || "null"); return v && typeof v.id === "string" ? v : null; } catch { return null; }
}

export type DraftState = { at: string | null; onPortal: boolean; busy: boolean; error: string | null };

export function useDraft(form: SurveyForm, step: StepKey) {
  const [state, setState] = useState<DraftState>(() => {
    let at: string | null = null;
    try { at = localStorage.getItem(sentKey(form.id)); } catch { /* ignore */ }
    return { at, onPortal: !!at && at >= form.updatedAt, busy: false, error: null };
  });
  const latest = useRef({ form, step });
  latest.current = { form, step };
  const sending = useRef(false);

  const save = useCallback(async (why: "button" | "auto"): Promise<boolean> => {
    const { form: f, step: s } = latest.current;
    const phoneOk = keepOnPhone(f);
    // a survey already confirmed by the customer is on the portal as a survey, not a draft
    if (f.send && f.send.status !== "DRAFT") { setState((x) => ({ ...x, at: f.updatedAt, onPortal: true, error: null })); return true; }
    let sent: string | null = null;
    try { sent = localStorage.getItem(sentKey(f.id)); } catch { /* ignore */ }
    if (why === "auto" && sent && sent >= f.updatedAt) return true; // nothing new
    if (sending.current) return false;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setState((x) => ({ ...x, at: f.updatedAt, onPortal: false, error: phoneOk ? "offline" : "phone-full" }));
      return false;
    }
    sending.current = true;
    if (why === "button") setState((x) => ({ ...x, busy: true }));
    try {
      const r = await fetch("/api/survey-app/drafts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: s, form: f }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setState((x) => ({ ...x, busy: false, onPortal: false, error: r.status === 401 ? "signin" : j.error ?? "error" })); return false; }
      try { localStorage.setItem(sentKey(f.id), f.updatedAt); } catch { /* ignore */ }
      setState({ at: new Date().toISOString(), onPortal: latest.current.form.updatedAt <= f.updatedAt, busy: false, error: null });
      return true;
    } catch {
      setState((x) => ({ ...x, busy: false, onPortal: false, error: "offline" }));
      return false;
    } finally { sending.current = false; }
  }, []);

  // a change means the portal copy is behind
  useEffect(() => { setState((x) => (x.onPortal && x.at && x.at < form.updatedAt ? { ...x, onPortal: false } : x)); }, [form.updatedAt]);
  // every 30 s while changing; when the app goes to the background; when the network comes back
  useEffect(() => { const t = setTimeout(() => void save("auto"), 30_000); return () => clearTimeout(t); }, [form.updatedAt, save]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") void save("auto"); };
    const online = () => void save("auto");
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("online", online);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("online", online); };
  }, [save]);
  // the step that is open, to come back to it after a crash
  useEffect(() => { rememberOpen(form.id, step); }, [form.id, step]);

  return { state, save };
}

/** Drafts on the portal that this phone does not have (another phone, or the app's data was cleared). */
export type PortalDraft = { formId: string; enquiryNo: string; customerName: string; step: string; photos: number; savedAt: string };
export async function portalDrafts(): Promise<PortalDraft[]> {
  try {
    const r = await fetch("/api/survey-app/drafts", { cache: "no-store" });
    if (!r.ok) return [];
    return ((await r.json()).drafts ?? []) as PortalDraft[];
  } catch { return []; }
}
export async function fetchDraft(formId: string): Promise<{ form: SurveyForm; step: StepKey } | null> {
  try {
    const r = await fetch(`/api/survey-app/drafts/${encodeURIComponent(formId)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    const f = j.form as SurveyForm;
    if (!f || f.v !== 1 || f.id !== formId || !f.sketch || !f.customer) return null;
    return { form: f, step: j.step as StepKey };
  } catch { return null; }
}
export async function dropDraft(formId: string) {
  try { localStorage.removeItem(sentKey(formId)); } catch { /* ignore */ }
  try { await fetch(`/api/survey-app/drafts/${encodeURIComponent(formId)}`, { method: "DELETE" }); } catch { /* offline: it ages out */ }
}
