"use client";
// Site-survey phone app, prototype (docs/mobile-survey/PLAN.md). Everything stays on this phone (form in
// localStorage, photos / videos in IndexedDB); nothing is sent anywhere yet. বাংলা / English switch at the top.
import { isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as F from "@/lib/survey/form";
import * as R from "@/lib/survey/roof-sketch";
import { BrokenPhoto, fileKey, getFile, putFile, delFile, delForm, shrinkPhoto } from "@/lib/survey/filestore";
import { M_PER_FT, fmtLen, parseLen } from "@/lib/design/units";
import RoofSketch from "./RoofSketch";
import { LangProvider, LangSwitch, useLang, useT } from "./lang";
import { Segmented } from "@/components/ui/Segmented";
import { SenderProvider, useSender } from "./sender";
import { dropDraft, fetchDraft, lastOpen, portalDrafts, rememberOpen, useDraft, type PortalDraft } from "./drafts";

type U = "m" | "ft";
export interface Assigned { id: string; code: string; erpSurveyId: string; customerName: string; customerMobile: string; address: string; lat: number; lng: number; roofType: string; capacityKw: number }
export interface Engineer { id: string; name: string; mobile: string; email: string }

const KEY = "evg.surveyForms.v1";

/** The Android app's bridge (mobile/android MainActivity.Bridge), when the survey runs inside it. */
type AppBridge = { picking?: (key: string) => void; takePending?: () => string; setUploading?: (busy: boolean, text: string) => void };
const appBridge = (): AppBridge | undefined => (typeof window === "undefined" ? undefined : (window as Window & { EvergreenApp?: AppBridge }).EvergreenApp);
function loadForms(): F.SurveyForm[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => x && x.v === 1 && x.id && x.sketch && x.customer) : [];
  } catch { return []; }
}

export default function SurveyApp({ slots, obstaclePhoto, ...props }: { engineer: Engineer; assigned: Assigned[]; slots: F.SlotDef[]; obstaclePhoto: "required" | "optional" | "off" }) {
  // the admin's photo / video list from the portal (Survey form page): in force before anything renders
  F.setActiveSlots(slots, obstaclePhoto);
  return <LangProvider><App {...props} /></LangProvider>;
}

function App({ engineer, assigned }: { engineer: Engineer; assigned: Assigned[] }) {
  const t = useT();
  const [forms, setForms] = useState<F.SurveyForm[]>([]);
  const [ready, setReady] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [units, setUnits] = useState<U>("m");
  const [openStep, setOpenStep] = useState<F.StepKey>("request");
  const [onPortal, setOnPortal] = useState<PortalDraft[]>([]);
  const [restoring, setRestoring] = useState<string | null>(null);
  useEffect(() => {
    const local = loadForms();
    setForms(local);
    try { const u = localStorage.getItem("evg.roofSketch.v1.units"); if (u === "ft" || u === "m") setUnits(u); } catch { /* ignore */ }
    const h = new URLSearchParams(location.search).get("s");
    // after a crash or a restart, back to the survey and step that were open
    const last = lastOpen();
    if (h) setOpenId(h);
    else if (last && local.some((x) => x.id === last.id)) { setOpenId(last.id); setOpenStep(last.step); }
    setReady(true);
  }, []);
  // the Android app: a photo taken while the phone closed the app (the camera needed the memory) is handed over now
  const latestForms = useRef(forms);
  latestForms.current = forms;
  useEffect(() => {
    if (!ready) return;
    const take = async () => {
      const raw = appBridge()?.takePending?.();
      if (!raw) return;
      try {
        const p = JSON.parse(raw) as { key: string; name?: string; type?: string; data?: string; video?: boolean };
        const [formId, slot] = p.key.split(":");
        if (!formId || !slot || !latestForms.current.some((x) => x.id === formId)) return;
        if (p.video || !p.data) { alert(t("অ্যাপ বন্ধ হওয়ার আগে তোলা ভিডিওটা গ্যালারির \"Evergreen Survey\" অ্যালবামে আছে: সেখান থেকে আবার বেছে নিন।", "The video taken before the app closed is in the gallery's \"Evergreen Survey\" album: pick it from there again.")); return; }
        const bin = atob(p.data), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: p.type || "image/jpeg" });
        await putFile(fileKey(formId, slot), blob);
        update(formId, (x) => ({ ...x, files: { ...x.files, [slot]: { name: p.name || "photo.jpg", type: blob.type, size: blob.size, at: new Date().toISOString() } } }));
        setOpenId(formId); setOpenStep("files");
      } catch { /* nothing usable */ }
    };
    void take();
    const on = () => void take();
    window.addEventListener("evergreen-pending", on);
    return () => window.removeEventListener("evergreen-pending", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  // drafts saved on the portal that are not on this phone
  useEffect(() => { if (ready && !openId) void portalDrafts().then(setOnPortal); }, [ready, openId]);
  const restore = async (d: PortalDraft) => {
    setRestoring(d.formId);
    const r = await fetchDraft(d.formId);
    setRestoring(null);
    if (!r) { alert(t("ড্রাফট আনা গেল না। নেট আছে কি না দেখে আবার চেষ্টা করুন।", "Could not fetch the draft. Check the network and try again.")); return; }
    // photos and videos stay on the phone that took them: keep only those this phone has
    const files: F.SurveyForm["files"] = {};
    for (const [slot, m] of Object.entries(r.form.files ?? {})) { try { if (await getFile(fileKey(r.form.id, slot))) files[slot] = m; } catch { /* not here */ } }
    const form: F.SurveyForm = { ...r.form, files, send: undefined };
    setForms((all) => [form, ...all.filter((x) => x.id !== form.id)]);
    setOpenStep(F.STEPS.some(([k]) => k === r.step) ? r.step : "request");
    setOpenId(form.id);
    const lost = Object.keys(r.form.files ?? {}).length - Object.keys(files).length;
    if (lost > 0) alert(t(`ড্রাফট ফিরে এসেছে। ${lost}টা ছবি / ভিডিও অন্য ফোনে ছিল: সেগুলো আবার তুলুন (বা গ্যালারির "Evergreen Survey" অ্যালবাম থেকে বেছে নিন)।`, `Draft restored. ${lost} photo(s) / video(s) were on another phone: take them again (or pick them from the gallery's "Evergreen Survey" album).`));
  };
  useEffect(() => { if (ready) try { localStorage.setItem(KEY, JSON.stringify(forms)); } catch { /* storage full */ } }, [forms, ready]);
  useEffect(() => { if (ready) try { localStorage.setItem("evg.roofSketch.v1.units", units); } catch { /* ignore */ } }, [units, ready]);

  const update = useCallback((id: string, f: (x: F.SurveyForm) => F.SurveyForm) => {
    setForms((all) => all.map((x) => { if (x.id !== id) return x; const y = f(x); return y === x ? x : { ...y, updatedAt: new Date().toISOString() }; }));
  }, []);
  const start = (form: F.SurveyForm) => { setForms((all) => [form, ...all]); setOpenId(form.id); };
  const remove = async (id: string) => {
    const sent = forms.find((x) => x.id === id)?.send;
    if (sent && sent.status !== "COMPLETE" && !confirm(t("এই সার্ভের কিছু ছবি / ভিডিও এখনও পোর্টালে যায়নি। মুছে দিলে সেগুলো আর যাবে না। তবুও মুছবেন?", "Some photos / videos of this survey have not reached the portal yet. If you delete it they never will. Delete anyway?"))) return;
    if (!confirm(t("এই সার্ভে আর তার সব ছবি / ভিডিও এই ফোন থেকে মুছে যাবে। মুছবেন?", "This survey and all its photos / videos will be deleted from this phone. Delete?"))) return;
    setForms((all) => all.filter((x) => x.id !== id));
    try { await delForm(id); } catch { /* nothing stored */ }
    void dropDraft(id);
    rememberOpen(null);
    setOpenId(null);
  };

  if (!ready) return <div className="grid h-dvh place-items-center text-muted">{t("লোড হচ্ছে…", "Loading…")}</div>;
  const form = forms.find((x) => x.id === openId);
  // one sender for the whole app, so uploads go on while the engineer moves between screens
  const wrap = (n: React.ReactNode) => <SenderProvider forms={forms} update={update}>{n}</SenderProvider>;
  if (form) return wrap(<FormScreen key={form.id} form={form} initialStep={openStep} engineer={engineer} units={units} setUnits={setUnits} onBack={() => { rememberOpen(null); setOpenStep("request"); setOpenId(null); }} onRemove={() => remove(form.id)} set={(f) => update(form.id, f)} />);

  const me: F.Person = { name: engineer.name, email: engineer.email, mobile: engineer.mobile };
  const started = new Set(forms.map((x) => x.request.enquiryNo));
  return wrap(
    <div className="min-h-dvh bg-canvas pb-10">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-bold">{t("সাইট সার্ভে", "Site survey")} <span className="rounded bg-sun-100 px-1 text-[10px] font-semibold text-sun-600">{t("পরীক্ষা", "Prototype")}</span></div>
          <div className="truncate text-[11px] text-muted">{engineer.name}</div>
        </div>
        <LangSwitch />
        <a href="/" className="text-xs text-muted underline">{t("পোর্টাল", "Portal")}</a>
      </header>
      <main className="mx-auto max-w-lg space-y-5 px-4 pt-4">
        <section>
          <h2 className="text-sm font-bold text-muted">{t("চলছে / এই ফোনে রাখা", "In progress / on this phone")}</h2>
          {forms.length === 0 && <p className="mt-2 rounded-xl bg-white p-4 text-sm text-muted ring-1 ring-slate-200">{t("এখনও কোনো সার্ভে শুরু হয়নি। নিচ থেকে একটা বেছে নিন।", "No survey started yet. Pick one below.")}</p>}
          <ul className="mt-2 space-y-2">
            {forms.map((x) => {
              const c = F.check(x);
              return (
                <li key={x.id}>
                  <button onClick={() => setOpenId(x.id)} className="flex w-full items-center gap-3 rounded-xl bg-white p-3.5 text-left ring-1 ring-slate-200 active:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{x.customer.name || t("নাম নেই", "No name")}</div>
                      <div className="truncate text-xs text-muted">{x.request.enquiryNo} · {x.customer.address || t("ঠিকানা নেই", "No address")}</div>
                    </div>
                    {x.send ? <SentChip form={x} />
                      : c.red.length ? <span className="shrink-0 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">{c.red.length} {t("বাকি", "to do")}</span>
                      : <span className="shrink-0 rounded-full bg-money-50 px-2 py-0.5 text-xs font-semibold text-money-600">{t("তৈরি ✓", "Ready ✓")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {onPortal.filter((d) => !forms.some((x) => x.id === d.formId)).length > 0 && (
          <section>
            <h2 className="text-sm font-bold text-muted">{t("পোর্টালে রাখা ড্রাফট (এই ফোনে নেই)", "Drafts saved on the portal (not on this phone)")}</h2>
            <ul className="mt-2 space-y-2">
              {onPortal.filter((d) => !forms.some((x) => x.id === d.formId)).map((d) => (
                <li key={d.formId}>
                  <button disabled={!!restoring} onClick={() => restore(d)} className="flex w-full items-center gap-3 rounded-xl bg-white p-3.5 text-left ring-1 ring-brand-200 active:bg-slate-50 disabled:opacity-60">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{d.customerName || t("নাম নেই", "No name")}</div>
                      <div className="truncate text-xs text-muted">{d.enquiryNo} · {t("রাখা", "saved")} {new Date(d.savedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
                    </div>
                    <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700">{restoring === d.formId ? t("আনছি…", "Fetching…") : t("ফিরিয়ে আনুন", "Restore")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="text-sm font-bold text-muted">{t("নতুন সার্ভে শুরু করুন", "Start a new survey")}</h2>
          <ul className="mt-2 space-y-2">
            {assigned.filter((a) => !started.has(a.erpSurveyId)).map((a) => (
              <li key={a.id}>
                <button className="w-full rounded-xl bg-white p-3.5 text-left ring-1 ring-slate-200 active:bg-slate-50"
                  onClick={() => start(F.newForm(
                    { enquiryNo: a.erpSurveyId, surveyType: "FREE", status: "ASSIGNED", engineer: me, siteIncharge: me, source: "portal" },
                    { name: a.customerName, mobile: a.customerMobile, address: a.address, lat: a.lat || null, lng: a.lng || null, capacityKw: a.capacityKw, roofType: a.roofType },
                  ))}>
                  <div className="font-semibold">{a.customerName}</div>
                  <div className="text-xs text-muted">{a.code} · {a.address}</div>
                </button>
              </li>
            ))}
            <li>
              <button className="w-full rounded-xl bg-white p-3.5 text-left ring-1 ring-sun-300 active:bg-sun-50"
                onClick={() => { const d = F.demoRequest(me); start(F.newForm({ ...d.request, enquiryNo: `DEMO-${Math.floor(Date.now() / 1000) % 100000}` }, d.prefill)); }}>
                <div className="font-semibold">{t("নমুনা অনুরোধ (PVERP থেকে যেমন আসবে)", "Sample request (as PVERP will send it)")}</div>
                <div className="text-xs text-muted">{t("গ্রাহক, ফোন, ঠিকানা, kW, সেলস ও কোঅর্ডিনেটর আগে থেকে ভরা: চেষ্টা করে দেখার জন্য", "Customer, phone, address, kW, sales and coordinator filled in: to try it out")}</div>
              </button>
            </li>
            <li>
              <button className="w-full rounded-xl bg-white p-3.5 text-left ring-1 ring-slate-200 active:bg-slate-50"
                onClick={() => start(F.newForm({ enquiryNo: `NEW-${Math.floor(Date.now() / 1000) % 100000}`, surveyType: "FREE", status: "WALK_IN", engineer: me, siteIncharge: me, source: "blank" }))}>
                <div className="font-semibold">{t("খালি ফর্ম", "Blank form")}</div>
                <div className="text-xs text-muted">{t("অনুরোধ ছাড়া, সব নিজে লিখবেন", "No request: you fill in everything")}</div>
              </button>
            </li>
          </ul>
        </section>
        <p className="text-[11px] leading-relaxed text-muted">{t(
          "সব তথ্য, ছবি আর ভিডিও প্রথমে এই ফোনেই থাকে (নেট না থাকলেও কাজ চলে)। শেষে দুই ধাপে পাঠানো হয়: ধাপ ১-এ গ্রাহকের বাড়িতে ফর্ম, ছবি আর গ্রাহকের কোড; ধাপ ২-এ ভিডিও, রাস্তায় যেতে যেতে।",
          "Everything stays on this phone first (it works without network). It is sent in two levels: level 1 at the customer's house (form, photos and the customer's code), level 2 the videos, on the way.")}</p>
      </main>
    </div>
  );
}

// ================================================================== one survey

function FormScreen({ form, initialStep, engineer, units, setUnits, set, onBack, onRemove }: {
  form: F.SurveyForm; initialStep: F.StepKey; engineer: Engineer; units: U; setUnits: (u: U) => void; set: (f: (x: F.SurveyForm) => F.SurveyForm) => void; onBack: () => void; onRemove: () => void;
}) {
  const t = useT(), lang = useLang();
  const [step, setStep] = useState<F.StepKey>(initialStep);
  const [sketching, setSketching] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const issues = useMemo(() => F.check(form), [form]);
  const idx = F.STEPS.findIndex(([k]) => k === step);
  const draft = useDraft(form, step);
  // moving to another step saves a draft (on the phone at once, on the portal when there is network)
  const go = (k: F.StepKey) => { if (k !== step) void draft.save("auto"); setStep(k); top.current?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); };
  const redIn = (k: F.StepKey) => issues.red.filter((i) => i.step === k).length;
  const stepLabel = (i: number) => (lang === "en" ? F.STEPS[i][2] : F.STEPS[i][1]);

  // once the customer has confirmed, the survey no longer changes; before that, a change is sent again by itself
  const locked = !!form.send && form.send.status !== "DRAFT";
  const sender = useSender();
  const resend = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(form);
  latest.current = form;
  const edit = useCallback((fn: (x: F.SurveyForm) => F.SurveyForm) => {
    if (locked) return;
    set(fn);
    if (latest.current.send?.status === "DRAFT") {
      if (resend.current) clearTimeout(resend.current);
      resend.current = setTimeout(() => { const x = latest.current; void sender.submit(x, F.toPayload(x, { id: engineer.id, name: engineer.name, mobile: engineer.mobile })); }, 1500);
    }
  }, [locked, set, sender, engineer]);
  const patch = <K extends keyof F.SurveyForm>(k: K, v: Partial<F.SurveyForm[K]>) => edit((x) => ({ ...x, [k]: { ...(x[k] as object), ...v } }));

  if (sketching) {
    return <RoofSketch who={`${form.customer.name || t("সার্ভে", "Survey")} · ${form.request.enquiryNo}`} initial={form.sketch} onBack={() => setSketching(false)}
      guideKey={form.id} saveTapePhoto={async (k, blob) => {
        const slot = F.tapeSlot(k);
        if (!blob) {
          await delFile(fileKey(form.id, slot)).catch(() => {});
          edit((x) => { const files = { ...x.files }; delete files[slot]; return { ...x, files }; });
          return null;
        }
        await putFile(fileKey(form.id, slot), blob);
        edit((x) => ({ ...x, files: { ...x.files, [slot]: { name: `tape-${k + 1}.jpg`, type: blob.type || "image/jpeg", size: blob.size, at: new Date().toISOString() } } }));
        return slot;
      }}
      onChange={(s) => edit((x) => (x.sketch === s ? x : { ...x, sketch: s }))} />;
  }

  return (
    <div ref={top} className="min-h-dvh bg-canvas pb-24">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-2 px-3 py-2">
          <button onClick={onBack} aria-label={t("তালিকায় ফিরে যান", "Back to the list")} className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold">‹</button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold">{form.customer.name || t("নতুন সার্ভে", "New survey")}</div>
            <div className="truncate text-[11px] text-muted">{form.request.enquiryNo} · {issues.red.length ? t(`${issues.red.length}টা বাকি`, `${issues.red.length} to do`) : t("সব ভরা ✓", "All filled ✓")} · <DraftLine s={draft.state} /></div>
          </div>
          <Segmented ariaLabel={t("মাপের একক", "Units")} tone="brand" size="custom" value={units} onChange={setUnits} className="shrink-0"
            trackClassName="overflow-hidden rounded-lg border border-slate-300 bg-white text-xs" itemClassName="px-2 py-1.5"
            options={(["m", "ft"] as const).map((u) => ({ value: u, label: u, ariaLabel: u === "m" ? t("মিটার", "Metres") : t("ফুট", "Feet") }))} />
          <LangSwitch />
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 [scrollbar-width:none]">
          {F.STEPS.map(([k], i) => {
            const red = redIn(k);
            return (
              <button key={k} onClick={() => go(k)} ref={k === step ? (el) => el?.scrollIntoView({ block: "nearest", inline: "center" }) : undefined} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${k === step ? "bg-brand-600 text-white" : "bg-slate-100 text-ink"}`}>
                {i + 1}. {stepLabel(i)}{k !== "request" && k !== "check" && (red ? <span className={`ml-1 rounded-full px-1.5 ${k === step ? "bg-white/25" : "bg-red-100 text-red-700"}`}>{red}</span> : <span className="ml-1">✓</span>)}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-lg space-y-3 px-3 pt-3">
        {locked && step !== "check" && (
          <button onClick={() => go("check")} className="w-full rounded-xl bg-money-50 px-3 py-2 text-left text-[13px] text-money-600 ring-1 ring-money-500/30">
            ✓ {t("গ্রাহক নিশ্চিত করেছেন, সার্ভে পাঠানো হয়েছে: আর বদলানো যাবে না।", "The customer has confirmed and the survey was sent: it can no longer be changed.")} <b>{t("পাঠানোর অবস্থা ›", "Sending status ›")}</b>
          </button>
        )}
        <fieldset disabled={locked && step !== "check" && step !== "request"} className="contents">
        {step === "request" && <RequestStep f={form} />}
        {step === "customer" && <CustomerStep f={form} patch={patch} />}
        {step === "building" && <BuildingStep f={form} patch={patch} units={units} />}
        {step === "sketch" && <SketchStep f={form} units={units} open={() => setSketching(true)} />}
        {step === "site" && <SiteStep f={form} patch={patch} units={units} />}
        {step === "electrical" && <ElectricalStep f={form} patch={patch} units={units} />}
        {step === "wants" && <WantsStep f={form} patch={patch} units={units} />}
        {step === "files" && <FilesStep f={form} set={edit} locked={locked} />}
        </fieldset>
        {step === "check" && <CheckStep f={form} issues={issues} engineer={engineer} go={go} onRemove={onRemove} />}
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-10 flex gap-2 border-t border-slate-200 bg-white px-3 py-2.5" style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}>
        <button disabled={idx === 0} onClick={() => go(F.STEPS[idx - 1][0])} className="rounded-xl bg-slate-100 px-3 py-3 text-sm font-semibold disabled:opacity-40">‹ {t("আগের", "Back")}</button>
        {!locked && (
          <button onClick={() => void draft.save("button")} disabled={draft.state.busy} data-save-draft
            className={`shrink-0 rounded-xl px-3 py-3 text-sm font-semibold ring-1 ${draft.state.onPortal ? "bg-money-50 text-money-600 ring-money-500/30" : "bg-white text-ink ring-slate-300"}`}>
            {draft.state.busy ? t("রাখছি…", "Saving…") : draft.state.onPortal ? t("ড্রাফট ✓", "Draft ✓") : t("ড্রাফট সেভ", "Save draft")}
          </button>
        )}
        {idx < F.STEPS.length - 1
          ? <button onClick={() => go(F.STEPS[idx + 1][0])} className="flex-1 truncate rounded-xl bg-brand-600 px-2 py-3 text-sm font-bold text-white">{t("পরের", "Next")}: {stepLabel(idx + 1)} ›</button>
          : <button onClick={onBack} className="flex-1 rounded-xl bg-slate-100 py-3 text-sm font-semibold">{t("তালিকায় ফিরে যান", "Back to the list")}</button>}
      </footer>
    </div>
  );
}

/** Where the draft is: "saved 10:42 ✓" (phone and portal), or kept on the phone only and why. */
function DraftLine({ s }: { s: { at: string | null; onPortal: boolean; error: string | null } }) {
  const t = useT();
  const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  if (s.onPortal && s.at) return <span className="text-money-600">{t(`ড্রাফট রাখা ${hm(s.at)} ✓`, `draft saved ${hm(s.at)} ✓`)}</span>;
  if (s.error === "offline") return <span className="text-sun-600">{t("ফোনে রাখা; নেট এলে পোর্টালে যাবে", "kept on the phone; goes to the portal when online")}</span>;
  if (s.error === "signin") return <span className="text-red-700">{t("আবার সাইন ইন করুন", "sign in again")}</span>;
  if (s.error === "phone-full") return <span className="text-red-700">{t("ফোনে জায়গা নেই", "phone storage full")}</span>;
  if (s.error) return <span className="text-red-700">{t("ড্রাফট পোর্টালে যায়নি", "draft not on the portal")}</span>;
  return <span>{t("ফোনে রাখা", "kept on the phone")}</span>;
}

type Patch = <K extends keyof F.SurveyForm>(k: K, v: Partial<F.SurveyForm[K]>) => void;

// ------------------------------------------------------------------ small inputs

function Card({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
      <h2 className="text-[15px] font-bold">{title}</h2>
      {note && <p className="mt-0.5 text-[11px] text-muted">{note}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}
/** A question. Text boxes sit inside a <label>; a row of choice buttons is a named group instead (a button inside a
 *  label would take the label's text as its own name). */
function Field({ label, children, hint, need, group }: { label: string; children: React.ReactNode; hint?: string; need?: boolean; group?: boolean }) {
  const isGroup = group || (isValidElement(children) && (children.type === Choice || children.type === YesNo));
  const body = (
    <>
      <span className="text-[13px] font-semibold">{label}{need && <span className="text-red-600"> *</span>}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-0.5 block text-[11px] text-muted">{hint}</span>}
    </>
  );
  return isGroup ? <div role="group" aria-label={label} className="block">{body}</div> : <label className="block">{body}</label>;
}
const inputCls = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-[15px] outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100";

function Text({ value, onChange, type = "text", placeholder, mode }: { value: string; onChange: (v: string) => void; type?: string; placeholder?: string; mode?: "tel" | "email" | "numeric" }) {
  return <input className={inputCls} type={type} inputMode={mode} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />;
}
function Area({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <textarea className={`${inputCls} min-h-20`} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />;
}
function Num({ value, onChange, suffix, step, name }: { value: number | null; onChange: (v: number | null) => void; suffix?: string; step?: number; name?: string }) {
  const t = useT();
  const [txt, setTxt] = useState(value == null ? "" : String(value));
  useEffect(() => { setTxt((cur) => (parseFloat(cur) === value ? cur : value == null ? "" : String(value))); }, [value]);
  return (
    <div className="flex items-center gap-2">
      {step && <button type="button" aria-label={t("কমান", "Less")} onClick={() => onChange(Math.max(0, (value ?? 0) - step))} className="h-11 w-11 shrink-0 rounded-xl bg-slate-100 text-lg font-bold">−</button>}
      <input className={`${inputCls} ${step ? "text-center" : ""}`} inputMode="decimal" value={txt} aria-label={name}
        onChange={(e) => { setTxt(e.target.value); const n = parseFloat(e.target.value.replace(",", ".")); onChange(Number.isFinite(n) ? n : null); }} />
      {step && <button type="button" aria-label={t("বাড়ান", "More")} onClick={() => onChange((value ?? 0) + step)} className="h-11 w-11 shrink-0 rounded-xl bg-slate-100 text-lg font-bold">+</button>}
      {suffix && <span className="shrink-0 text-sm text-muted">{suffix}</span>}
    </div>
  );
}
const ftText = (m: number) => { const totalIn = Math.round((m / M_PER_FT) * 12 * 10) / 10; const ft = Math.floor(totalIn / 12); const inch = Math.round((totalIn - ft * 12) * 10) / 10; return inch ? `${ft}'${inch}` : `${ft}'`; };
/** A length: typed in the chosen units (m, or ft'in), or with its own unit ("800mm", "6in"); stored in metres. */
function Len({ value, onChange, units }: { value: number | null; onChange: (v: number | null) => void; units: U }) {
  const t = useT();
  const show = (v: number | null) => (v == null ? "" : units === "m" ? String(Math.round(v * 1000) / 1000) : ftText(v));
  const [txt, setTxt] = useState(show(value));
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (!focus) setTxt(show(value)); }, [value, units, focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = txt.trim() ? parseLen(txt, units) : null;
  return (
    <div>
      <div className="flex items-center gap-2">
        <input className={inputCls} inputMode="decimal" value={txt} placeholder={units === "m" ? t("যেমন 2.5", "e.g. 2.5") : t("যেমন 8'6", "e.g. 8'6")}
          onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          onChange={(e) => { setTxt(e.target.value); const v = e.target.value.trim() ? parseLen(e.target.value, units) : null; onChange(v != null && v >= 0 ? Math.round(v * 1000) / 1000 : null); }} />
        <span className="w-8 shrink-0 text-sm text-muted">{units === "m" ? "m" : "ft"}</span>
      </div>
      {focus && txt.trim() && <span className="mt-0.5 block text-[11px] text-muted">{parsed != null ? `= ${fmtLen(parsed, "m")} · ${fmtLen(parsed, "ft")}` : t("বোঝা গেল না: যেমন 2.5, 8'6, 800mm", "Not understood: e.g. 2.5, 8'6, 800mm")}</span>}
    </div>
  );
}
function Choice<T extends string>({ value, options, onChange, cols = 2 }: { value: T | null; options: readonly (readonly [T, string, string])[]; onChange: (v: T) => void; cols?: number }) {
  const lang = useLang();
  return (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {options.map(([k, bn, en]) => (
        <button key={k} type="button" onClick={() => onChange(k)} aria-pressed={value === k}
          className={`rounded-xl px-2 py-2.5 text-[13px] font-semibold leading-tight ${value === k ? "bg-brand-600 text-white" : "bg-slate-100 text-ink active:bg-slate-200"}`}>{lang === "en" ? en : bn}</button>
      ))}
    </div>
  );
}
const YESNO = [["y", "হ্যাঁ", "Yes"], ["n", "না", "No"]] as const;
const YesNo = ({ value, onChange }: { value: boolean | null; onChange: (v: boolean) => void }) => (
  <Choice value={value == null ? null : value ? "y" : "n"} options={YESNO} onChange={(v) => onChange(v === "y")} />
);
const Row = ({ k, v }: { k: string; v?: React.ReactNode }) => (
  <div><div className="text-[11px] text-muted">{k}</div><div className="text-[14px] font-semibold">{v || "—"}</div></div>
);

// ------------------------------------------------------------------ steps

function RequestStep({ f }: { f: F.SurveyForm }) {
  const t = useT(), lang = useLang();
  const r = f.request, c = f.customer;
  const person = (p?: F.Person) => (p ? <>{p.name}{p.email && <div className="text-[11px] font-normal text-muted">{p.email}</div>}{p.mobile && <div className="text-[11px] font-normal text-muted">{p.mobile}</div>}</> : null);
  return (
    <>
      {r.source === "demo" && <p className="rounded-xl bg-sun-50 p-3 text-[12px] text-sun-600 ring-1 ring-sun-300">{t(
        "নমুনা: আসল অ্যাপে সেলস পারসন PVERP-তে সার্ভের অনুরোধ করবেন, প্রজেক্ট কোঅর্ডিনেটর আপনাকে দেবেন, আর এই তথ্যগুলো নিজে থেকেই আসবে।",
        "Sample: in the real app the sales person requests the survey in PVERP, the project coordinator assigns it to you, and these details arrive by themselves.")}</p>}
      <Card title={t("সার্ভের অনুরোধ", "Survey request")}>
        <div className="grid grid-cols-2 gap-3">
          <Row k={t("এনকোয়ারি", "Enquiry")} v={r.enquiryNo} />
          <Row k={t("ধরন", "Type")} v={r.surveyType === "FREE" ? t("FREE (বিনা খরচে)", "FREE") : "PAID"} />
          <Row k={t("পছন্দের তারিখ", "Preferred date")} v={r.preferredDate} />
          <Row k={t("ঠিক হওয়া তারিখ", "Scheduled date")} v={r.scheduledDate} />
          <Row k={t("অনুরোধের দিন", "Requested on")} v={r.requestedOn} />
          <Row k={t("সার্ভে ফি", "Survey fee")} v={r.feeText} />
        </div>
      </Card>
      <Card title={t("কারা যুক্ত", "People involved")}>
        <Row k={t("অনুরোধ করেছেন (সেলস)", "Requested by (sales)")} v={person(r.requestedBy)} />
        <Row k={t("প্রজেক্ট কোঅর্ডিনেটর", "Project coordinator")} v={person(r.coordinator)} />
        <Row k={t("সাইট ইঞ্জিনিয়ার (PC দিয়েছেন)", "Assigned site engineer (by PC)")} v={person(r.engineer)} />
        <Row k={t("সাইট ইনচার্জ", "Site incharge")} v={person(r.siteIncharge)} />
      </Card>
      <Card title={t("গ্রাহক", "Customer")}>
        <div className="grid grid-cols-2 gap-3">
          <Row k={t("নাম", "Name")} v={c.name} />
          <Row k={t("মোবাইল", "Mobile")} v={c.mobile} />
          <Row k={t("সিস্টেম", "System")} v={F.optLabel(F.SYSTEM_TYPES, f.building.systemType, lang) ?? undefined} />
          <Row k={t("চাই", "Capacity")} v={f.building.capacityKw ? `${f.building.capacityKw} kW` : undefined} />
        </div>
        <Row k={t("ঠিকানা", "Address")} v={c.address} />
        <div className="flex gap-2">
          {c.mobile && <a href={`tel:${c.mobile}`} className="flex-1 rounded-xl bg-money-50 py-2.5 text-center text-sm font-semibold text-money-600 ring-1 ring-money-500/30">📞 {t("ফোন করুন", "Call")}</a>}
          {c.lat != null && c.lng != null && <a href={`https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`} target="_blank" rel="noreferrer" className="flex-1 rounded-xl bg-energy-50 py-2.5 text-center text-sm font-semibold text-brand-600 ring-1 ring-brand-200">🧭 {t("রাস্তা দেখুন", "Directions")}</a>}
        </div>
      </Card>
    </>
  );
}

const DISCOMS = [["WBSEDCL", "WBSEDCL", "WBSEDCL"], ["CESC", "CESC", "CESC"], ["OTHER", "অন্য", "Other"]] as const;

function CustomerStep({ f, patch }: { f: F.SurveyForm; patch: Patch }) {
  const t = useT();
  const c = f.customer, k = f.connection;
  const [gps, setGps] = useState<string | null>(null);
  const locate = () => {
    if (!navigator.geolocation) return setGps(t("এই ফোনে GPS পাওয়া যাচ্ছে না", "GPS is not available on this phone"));
    setGps(t("GPS খোঁজা হচ্ছে… (ছাদে বা খোলা জায়গায় দাঁড়ান)", "Finding GPS… (stand on the roof or in the open)"));
    navigator.geolocation.getCurrentPosition(
      (p) => { patch("customer", { lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6, gpsAccuracyM: Math.round(p.coords.accuracy) }); setGps(null); },
      (e) => setGps(e.code === 1 ? t("GPS-এর অনুমতি দেওয়া হয়নি: ব্রাউজারের সেটিংসে লোকেশন চালু করুন", "Location permission refused: turn on location for this site in the browser settings") : t("GPS পাওয়া গেল না, আবার চেষ্টা করুন", "Could not get GPS, try again")),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  };
  return (
    <>
      <Card title={t("গ্রাহক", "Customer")} note={t("PVERP থেকে যা এসেছে তা মিলিয়ে নিন, ভুল থাকলে ঠিক করুন।", "Check what came from PVERP and correct anything wrong.")}>
        <Field label={t("নাম", "Name")} need><Text value={c.name} onChange={(v) => patch("customer", { name: v })} /></Field>
        <Field label={t("মোবাইল", "Mobile")} need><Text value={c.mobile} mode="tel" onChange={(v) => patch("customer", { mobile: v })} /></Field>
        <Field label={t("ইমেল", "Email")}><Text value={c.email} mode="email" type="email" onChange={(v) => patch("customer", { email: v })} /></Field>
        <Field label={t("সাইটের ঠিকানা", "Site address")} need><Area value={c.address} onChange={(v) => patch("customer", { address: v })} /></Field>
        <Field label={t("GPS লোকেশন", "GPS location")} need group hint={t("ছাদের উপরে দাঁড়িয়ে নিন: তাহলে সবচেয়ে ঠিক হয়।", "Take it standing on the roof: that is the most accurate.")}>
          <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="text-sm">{c.lat != null && c.lng != null ? <>{c.lat}, {c.lng}{c.gpsAccuracyM != null && <span className={c.gpsAccuracyM > 30 ? " text-sun-600" : " text-money-600"}> · ±{c.gpsAccuracyM} m</span>}</> : <span className="text-muted">{t("নেওয়া হয়নি", "Not taken")}</span>}</div>
            <button type="button" onClick={locate} className="mt-2 w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">📍 {t("এখানকার GPS নিন", "Take GPS here")}</button>
            {gps && <p className="mt-1 text-[12px] text-muted">{gps}</p>}
          </div>
        </Field>
      </Card>
      <Card title={t("বিদ্যুৎ সংযোগ", "Electricity connection")} note={t("বিল দেখে ভরুন। বিলের ছবি ‘ছবি ও ভিডিও’ ধাপে।", "Fill in from the bill. The bill's photo goes in ‘Photos & videos’.")}>
        <Field label={t("সংযোগ", "Connection")}><Choice value={k.phase} options={F.PHASE_OPTS} onChange={(v) => patch("connection", { phase: v })} /></Field>
        <Field label={t("বিদ্যুৎ সংস্থা (DISCOM)", "DISCOM")} group>
          <Choice value={["WBSEDCL", "CESC"].includes(k.discom) ? k.discom : k.discom ? "OTHER" : null} cols={3}
            options={DISCOMS} onChange={(v) => patch("connection", { discom: v === "OTHER" ? " " : v })} />
          {k.discom && !["WBSEDCL", "CESC"].includes(k.discom) && <div className="mt-1.5"><Text value={k.discom.trim()} placeholder={t("সংস্থার নাম", "Company name")} onChange={(v) => patch("connection", { discom: v || " " })} /></div>}
        </Field>
        <Field label={t("কনজিউমার নম্বর", "Consumer number")}><Text value={k.consumerNumber} mode="numeric" onChange={(v) => patch("connection", { consumerNumber: v })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("অনুমোদিত লোড", "Sanctioned load")}><Num value={k.sanctionedLoadKw} suffix="kW" onChange={(v) => patch("connection", { sanctionedLoadKw: v })} /></Field>
          <Field label={t("মাসে গড় ইউনিট", "Avg. monthly units")}><Num value={k.avgMonthlyUnits} suffix="kWh" onChange={(v) => patch("connection", { avgMonthlyUnits: v })} /></Field>
        </div>
        <Field label={t("মিটারের ধরন", "Meter type")}><Text value={k.meterType} placeholder={t("যেমন ডিজিটাল, স্মার্ট", "e.g. digital, smart")} onChange={(v) => patch("connection", { meterType: v })} /></Field>
      </Card>
    </>
  );
}

function BuildingStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const t = useT();
  const b = f.building, p = f.parapet;
  const h = F.buildingHeightM(f);
  return (
    <>
      <Card title={t("সিস্টেম", "System")}>
        <Field label={t("সিস্টেমের ধরন", "System type")} need><Choice value={b.systemType} options={F.SYSTEM_TYPES} cols={3} onChange={(v) => patch("building", { systemType: v })} /></Field>
        <Field label={t("কত kW চাই", "Required capacity")} need><Num value={b.capacityKw} suffix="kW" onChange={(v) => patch("building", { capacityKw: v })} /></Field>
      </Card>
      <Card title={t("বাড়ি ও ছাদ", "Building & roof")}>
        <Field label={t("ছাদের ধরন", "Roof type")} need><Choice value={b.roofType} options={F.ROOF_TYPES} onChange={(v) => patch("building", { roofType: v })} /></Field>
        {b.roofType === "RCC" && <Field label={t("ঢালাইয়ের পুরুত্ব (Roof thickness)", "Roof thickness")} hint={t("মিমি-তে লিখতে পারেন: যেমন 150mm", "You can type mm: e.g. 150mm")}><Len value={b.rccThicknessM} units={units} onChange={(v) => patch("building", { rccThicknessM: v })} /></Field>}
        {b.roofType && b.roofType !== "RCC" && <Field label={t("ছাদের ঢাল (Roof degree)", "Roof degree (slope)")} need><Num value={b.roofDegree} suffix="°" onChange={(v) => patch("building", { roofDegree: v })} /></Field>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("কত তলা", "Number of floors")} need group><Num name={t("কত তলা", "Number of floors")} value={b.floors} step={1} onChange={(v) => patch("building", { floors: v == null ? null : Math.round(v) })} /></Field>
          <Field label={t("এক তলার উচ্চতা", "Floor height")} need><Len value={b.floorHeightM} units={units} onChange={(v) => patch("building", { floorHeightM: v })} /></Field>
        </div>
        {h != null && <p className="rounded-lg bg-slate-50 px-3 py-2 text-[13px]">{t("বাড়ির মোট উচ্চতা", "Building height")} ≈ <b>{fmtLen(h, units)}</b></p>}
        <Field label={t("ছাদে ওঠার পথ", "Roof access")}><Choice value={b.roofAccess} options={F.ACCESS} cols={3} onChange={(v) => patch("building", { roofAccess: v })} /></Field>
        <Field label={t("ছাদের অবস্থা", "Roof condition")}><Choice value={b.roofCondition} options={F.CONDITION} cols={3} onChange={(v) => patch("building", { roofCondition: v })} /></Field>
        <Field label={t("ছাদ কি একাধিক উচ্চতায়?", "More than one roof level?")} hint={t("যেমন সিঁড়িঘরের উপর আলাদা ছাদ, বা একটা অংশ উঁচু", "e.g. a roof on the stair room, or a raised part")}><YesNo value={b.multiLevel} onChange={(v) => patch("building", { multiLevel: v })} /></Field>
      </Card>
      <Card title={t("প্যারাপেট (ছাদের চারপাশের দেওয়াল)", "Parapet (wall around the roof)")}>
        <Field label={t("প্যারাপেট আছে?", "Is there a parapet?")} need><YesNo value={p.has} onChange={(v) => patch("parapet", { has: v })} /></Field>
        {p.has && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("উচ্চতা", "Height")} need hint={t("যেমন 800mm", "e.g. 800mm")}><Len value={p.heightM} units={units} onChange={(v) => patch("parapet", { heightM: v })} /></Field>
            <Field label={t("চওড়া (Width)", "Width")} hint={t("যেমন 150mm", "e.g. 150mm")}><Len value={p.widthM} units={units} onChange={(v) => patch("parapet", { widthM: v })} /></Field>
          </div>
        )}
      </Card>
    </>
  );
}

function MiniSketch({ s }: { s: R.RoofSketch }) {
  const t = useT();
  const pts = R.points(s);
  if (pts.length < 2) return <div className="grid h-40 place-items-center rounded-xl bg-slate-50 text-sm text-muted">{t("এখনও আঁকা হয়নি", "Not drawn yet")}</div>;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => -p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = Math.max(x1 - x0, y1 - y0) * 0.15 + 0.5;
  const vb = `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`;
  return (
    <svg viewBox={vb} className="h-44 w-full rounded-xl bg-slate-50" role="img" aria-label={t("ছাদের নকশা", "Roof sketch")}>
      <polygon points={pts.map((p) => `${p[0]},${-p[1]}`).join(" ")} fill={s.closed ? "#dbeafe" : "none"} stroke="#0f1e45" strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      {s.obstacles.map((o) => <rect key={o.id} x={o.x - o.w / 2} y={-o.y - o.l / 2} width={o.w} height={o.l} fill="#e2e8f0" stroke="#475569" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

function SketchStep({ f, units, open }: { f: F.SurveyForm; units: U; open: () => void }) {
  const t = useT();
  const s = f.sketch, cl = R.closure(s), est = s.closed ? R.estimatePanels(s) : null;
  const out = R.toSurvey(s);
  return (
    <Card title={t("ছাদের নকশা", "Roof sketch")} note={t("জয়স্টিকে দিক, কিপ্যাডে মাপ: কোণাগুলো নিজে থেকেই A, B, C… হবে। চাইলে আঙুলে এঁকে সোজা করে নিতে পারেন।", "Direction with the joystick, length on the keypad: corners become A, B, C… by themselves. Or draw with a finger and let it straighten.")}>
      <MiniSketch s={s} />
      {cl && (
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <Row k={t("ক্ষেত্রফল", "Area")} v={units === "m" ? `${cl.area.toFixed(1)} m²` : `${Math.round(cl.area / 0.092903)} ft²`} />
          <Row k={t("দেওয়াল", "Walls")} v={`${out.edges.length}`} />
          <Row k={t("≈ প্যানেল", "≈ Panels")} v={est ? `${est.panels} (${est.kw} kW)` : "—"} />
        </div>
      )}
      {out.edges.length > 0 && <p className="text-[12px] text-muted">{out.edges.map((e) => `${e.label} ${fmtLen(e.lengthM, units)}`).join(" · ")}{out.diagonals.length ? ` · ${t("কর্ণ", "diagonal")} ${out.diagonals.map((d) => `${d.from}${d.to} ${fmtLen(d.lengthM, units)}`).join(", ")}` : ""}</p>}
      {cl && <p className={`rounded-lg px-3 py-2 text-[12px] ${cl.ok === true ? "bg-money-50 text-money-600" : cl.ok === false ? "bg-sun-50 text-sun-600" : "bg-slate-50 text-muted"}`}>{cl.ok === true ? t("মাপ মিলে গেছে ✓", "Measurements agree ✓") : cl.ok === false ? t("মাপ মিলছে না: নকশা খুলে একটা কর্ণ মাপুন", "Does not close: open the sketch and measure a diagonal") : t("শেষ দেওয়ালটা মাপলে মিলিয়ে দেখা যাবে", "Measure the last wall to check the shape")}</p>}
      <button onClick={open} className="w-full rounded-xl bg-sun-400 py-3.5 text-base font-bold text-ink active:bg-sun-500">✎ {s.legs.length ? t("নকশা খুলুন", "Open the sketch") : t("নকশা আঁকুন", "Draw the roof")}</button>
      <p className="text-[11px] text-muted">{t("জলের ট্যাঙ্ক, সিঁড়িঘর, পিলার ইত্যাদি নকশার মধ্যে ‘বাধা’ দিয়ে বসান: প্রতিটার ছবি ‘ছবি ও ভিডিও’ ধাপে চাওয়া হবে।", "Place water tanks, stair rooms, pillars etc. with ‘Obstacle’ in the sketch: each one's photo is asked for in ‘Photos & videos’.")}</p>
    </Card>
  );
}

const SHADE_QUICK = [["ছায়া নেই", "No shadow"], ["সকালে একটু ছায়া", "Some shade in the morning"], ["বিকেলে ছায়া", "Shade in the afternoon"], ["সারা দিন আংশিক ছায়া", "Partial shade all day"]] as const;

function SiteStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const t = useT(), lang = useLang();
  const s = f.site;
  const tank = f.sketch.obstacles.find((o) => o.kind === "TANK"), stair = f.sketch.obstacles.find((o) => o.kind === "STAIR");
  const addShade = () => patch("site", { shade: [...s.shade, { what: "", dir: "S", distanceM: null, heightM: null }] });
  const setShade = (i: number, v: Partial<F.ShadeItem>) => patch("site", { shade: s.shade.map((x, k) => (k === i ? { ...x, ...v } : x)) });
  return (
    <>
      <Card title={t("জলের ট্যাঙ্ক ও সিঁড়িঘর", "Water tank & staircase")} note={tank || stair ? t("নকশায় বসানো মাপ থেকে নেওয়া যায়।", "Can be taken from the obstacles on the sketch.") : t("নকশায় ‘বাধা’ হিসেবে বসালে মাপ নিজে থেকেই আসবে।", "Place them as ‘Obstacle’ on the sketch and the sizes come by themselves.")}>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("ট্যাঙ্কের উচ্চতা", "Water tank height")}><Len value={s.waterTankHeightM} units={units} onChange={(v) => patch("site", { waterTankHeightM: v })} /></Field>
          <Field label={t("ট্যাঙ্কের চওড়া", "Water tank width")}><Len value={s.waterTankWidthM} units={units} onChange={(v) => patch("site", { waterTankWidthM: v })} /></Field>
          <Field label={t("সিঁড়িঘরের উচ্চতা", "Staircase height")}><Len value={s.staircaseHeightM} units={units} onChange={(v) => patch("site", { staircaseHeightM: v })} /></Field>
          <Field label={t("সিঁড়িঘরের চওড়া", "Staircase width")}><Len value={s.staircaseWidthM} units={units} onChange={(v) => patch("site", { staircaseWidthM: v })} /></Field>
        </div>
        {(tank || stair) && (
          <button className="w-full rounded-xl bg-slate-100 py-2.5 text-sm font-semibold" onClick={() => patch("site", {
            ...(tank ? { waterTankHeightM: tank.h, waterTankWidthM: Math.max(tank.w, tank.l) } : {}),
            ...(stair ? { staircaseHeightM: stair.h, staircaseWidthM: Math.min(stair.w, stair.l) } : {}),
          })}>{t("নকশা থেকে মাপ নিন", "Take sizes from the sketch")}</button>
        )}
      </Card>
      <Card title={t("ছায়া", "Shade")} note={t("চারপাশে উঁচু বাড়ি, গাছ, জলের ট্যাঙ্ক: কোন দিকে, কত দূরে, কত উঁচু।", "Tall buildings, trees, tanks around: which side, how far, how high.")}>
        <Field label={t("ছায়ার বিবরণ (Shadow details)", "Shadow details")} group>
          <Area value={s.shadowDetails} placeholder={t("যেমন: দক্ষিণে ৫ মিটার দূরে নারকেল গাছ, বিকেলে ছায়া", "e.g. coconut tree 5 m to the south, shade in the afternoon")} onChange={(v) => patch("site", { shadowDetails: v })} />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {SHADE_QUICK.map(([bn, en]) => (
              <button key={en} type="button" onClick={() => patch("site", { shadowDetails: lang === "en" ? en : bn })} className="rounded-full bg-slate-100 px-3 py-1 text-xs">{lang === "en" ? en : bn}</button>
            ))}
          </div>
        </Field>
        {s.shade.map((x, i) => (
          <div key={i} className="space-y-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <Text value={x.what} placeholder={t("কী (গাছ / বাড়ি / টাওয়ার)", "What (tree / building / tower)")} onChange={(v) => setShade(i, { what: v })} />
              <button type="button" aria-label={t("মুছুন", "Remove")} onClick={() => patch("site", { shade: s.shade.filter((_, k) => k !== i) })} className="shrink-0 rounded-lg px-2 text-red-600">✕</button>
            </div>
            <div className="flex flex-wrap gap-1">
              {F.SHADE_DIRS.map(([k, bn, en]) => <button key={k} type="button" aria-pressed={x.dir === k || x.dir === bn} onClick={() => setShade(i, { dir: k })} className={`rounded-full px-2.5 py-1 text-[11px] ${x.dir === k || x.dir === bn ? "bg-brand-600 text-white" : "bg-white ring-1 ring-slate-200"}`}>{lang === "en" ? en : bn}</button>)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("কত দূরে", "How far")}><Len value={x.distanceM} units={units} onChange={(v) => setShade(i, { distanceM: v })} /></Field>
              <Field label={t("কত উঁচু", "How high")}><Len value={x.heightM} units={units} onChange={(v) => setShade(i, { heightM: v })} /></Field>
            </div>
          </div>
        ))}
        <button type="button" onClick={addShade} className="w-full rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">+ {t("ছায়ার কারণ যোগ করুন", "Add a shade source")}</button>
      </Card>
    </>
  );
}

function ElectricalStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const t = useT();
  const e = f.electrical;
  const h = F.buildingHeightM(f);
  return (
    <>
      <Card title={t("আর্থিং ও লাইটনিং অ্যারেস্টার", "Earthing & lightning arrester")}>
        <Field label={t("আর্থিং-এর জায়গার মাটি (Earthing surface)", "Earthing surface")} need><Choice value={e.earthingSurface} options={F.EARTHING} cols={4} onChange={(v) => patch("electrical", { earthingSurface: v })} /></Field>
        <Field label={t("আর্থিং পিট থেকে ইনভার্টারের দূরত্ব", "Earthing pit to inverter distance")}><Len value={e.earthingPitDistanceM} units={units} onChange={(v) => patch("electrical", { earthingPitDistanceM: v })} /></Field>
        <Field label={t("লাইটনিং অ্যারেস্টার", "Lightning arrester")} need><Choice value={e.lightningArrester} options={F.LA} cols={3} onChange={(v) => patch("electrical", { lightningArrester: v })} /></Field>
      </Card>
      <Card title={t("ডিবি, ইনভার্টার ও কেবল", "DB, inverter & cables")}>
        <Field label={t("ডিবি / মিটার কোথায়", "Where is the DB / meter")}><Text value={e.dbLocation} placeholder={t("যেমন একতলার সিঁড়ির নিচে", "e.g. under the ground-floor stairs")} onChange={(v) => patch("electrical", { dbLocation: v })} /></Field>
        <Field label={t("ডিবি থেকে ছাদের দূরত্ব", "DB to roof distance")} need><Len value={e.dbToRoofDistanceM} units={units} onChange={(v) => patch("electrical", { dbToRoofDistanceM: v })} /></Field>
        <Field label={t("ইনভার্টার কোথায় বসবে", "Where will the inverter go")}><Text value={e.inverterLocation} placeholder={t("যেমন সিঁড়িঘরের দেওয়ালে", "e.g. on the stair room wall")} onChange={(v) => patch("electrical", { inverterLocation: v })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("AC কেবল (ডিবি → ইনভার্টার)", "AC cable (DB → inverter)")} hint={h ? t(`বাড়ি ≈ ${fmtLen(h, units)} উঁচু`, `building ≈ ${fmtLen(h, units)} high`) : undefined}><Len value={e.acCableM} units={units} onChange={(v) => patch("electrical", { acCableM: v })} /></Field>
          <Field label={t("DC কেবল (প্যানেল → ইনভার্টার)", "DC cable (panels → inverter)")}><Len value={e.dcCableM} units={units} onChange={(v) => patch("electrical", { dcCableM: v })} /></Field>
        </div>
      </Card>
      <BackupCard f={f} patch={patch} units={units} />
    </>
  );
}

/**
 * Power cuts and backup (optional). The two power-cut questions are always there; the rest opens for a hybrid /
 * off-grid system or when the site has power cuts. Older drafts have no backup block: F.backupOf reads them as empty.
 */
function BackupCard({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const t = useT(), lang = useLang();
  const b = F.backupOf(f);
  const set = (v: Partial<F.SurveyBackup>) => patch("backup", { ...b, ...v });
  const open = F.backupShown(f);
  const battery = F.batteryAsked(f);
  const listW = F.criticalListW(b);
  const setLoad = (i: number, v: Partial<F.CriticalLoadItem>) => set({ criticalLoads: b.criticalLoads.map((x, k) => (k === i ? { ...x, ...v } : x)) });
  const addPreset = (bn: string, en: string, watts: number) => {
    const name = lang === "en" ? en : bn;
    const i = b.criticalLoads.findIndex((x) => x.what === name && x.watts === watts);
    if (i >= 0) setLoad(i, { qty: Math.min(100, b.criticalLoads[i].qty + 1) });
    else set({ criticalLoads: [...b.criticalLoads, { what: name, watts, qty: 1, hours: b.backupHoursWanted }].slice(0, 40) });
  };
  const hybrid = f.building.systemType === "HYBRID" || f.building.systemType === "OFF_GRID";
  return (
    <Card title={t("লোডশেডিং ও ব্যাকআপ", "Power cuts & backup")}
      note={hybrid ? t("হাইব্রিড / অফ-গ্রিড: ব্যাটারির মাপ এই উত্তর থেকে হবে। না জানলে ফাঁকা রাখুন।", "Hybrid / off-grid: the battery is sized from these answers. Leave blank if not known.")
        : t("ঐচ্ছিক। কারেন্ট গেলে কী চালাতে হবে জানলে ডিজাইনার ব্যাটারির কথা বলতে পারবেন।", "Optional. If the power goes off here, the designer can offer a battery.")}>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("দিনে কতবার কারেন্ট যায়", "Power cuts a day")} group><Num name={t("দিনে কতবার কারেন্ট যায়", "Power cuts a day")} value={b.cutsPerDay} step={1} onChange={(v) => set({ cutsPerDay: v == null ? null : Math.min(24, Math.max(0, Math.round(v))) })} /></Field>
        <Field label={t("দিনে মোট কত ঘণ্টা থাকে না", "Hours without power a day")}><Num value={b.cutHoursPerDay} suffix={t("ঘণ্টা", "h")} onChange={(v) => set({ cutHoursPerDay: v == null ? null : Math.min(24, Math.max(0, v)) })} /></Field>
      </div>
      {open && (<>
        <Field label={t("সাধারণত কখন যায়", "Usually when")} group>
          <div className="grid grid-cols-2 gap-1.5">
            {F.CUT_TIMES.map(([k, bn, en]) => {
              const on = b.cutTimes.includes(k);
              return <button key={k} type="button" aria-pressed={on} onClick={() => set({ cutTimes: on ? b.cutTimes.filter((x) => x !== k) : [...b.cutTimes, k] })}
                className={`rounded-xl px-2 py-2.5 text-[13px] font-semibold leading-tight ${on ? "bg-brand-600 text-white" : "bg-slate-100 text-ink active:bg-slate-200"}`}>{lang === "en" ? en : bn}</button>;
            })}
          </div>
        </Field>
        <Field label={t("কারেন্ট গেলে কত ঘণ্টা চালাতে চান", "Backup wanted (hours)")}><Num value={b.backupHoursWanted} suffix={t("ঘণ্টা", "h")} onChange={(v) => set({ backupHoursWanted: v == null ? null : Math.min(72, Math.max(0, v)) })} /></Field>
        <Field label={t("কারেন্ট গেলে কী কী চালাতে হবে", "What must run in a power cut")} group
          hint={listW ? t(`মোট ≈ ${listW} W`, `Total ≈ ${listW} W`) : t("নিচের বোতাম টিপে যোগ করুন, বা মোট ওয়াট লিখুন", "Tap below to add, or type the total watts")}>
          <div className="flex flex-wrap gap-1.5">
            {F.CRITICAL_PRESETS.map(([k, bn, en, w]) => (
              <button key={k} type="button" onClick={() => addPreset(bn, en, w)} className="rounded-full bg-slate-100 px-3 py-1 text-xs">+ {lang === "en" ? en : bn} <span className="text-muted">{w} W</span></button>
            ))}
          </div>
        </Field>
        {b.criticalLoads.map((x, i) => (
          <div key={i} className="space-y-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <Text value={x.what} placeholder={t("কী (পাখা / আলো / ফ্রিজ)", "What (fan / light / fridge)")} onChange={(v) => setLoad(i, { what: v.slice(0, 60) })} />
              <button type="button" aria-label={t("মুছুন", "Remove")} onClick={() => set({ criticalLoads: b.criticalLoads.filter((_, k) => k !== i) })} className="shrink-0 rounded-lg px-2 text-red-600">✕</button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Field label={t("ওয়াট", "Watts")}><Num value={x.watts} onChange={(v) => setLoad(i, { watts: v == null ? null : Math.min(50000, Math.max(0, v)) })} /></Field>
              <Field label={t("কয়টা", "How many")}><Num value={x.qty} onChange={(v) => setLoad(i, { qty: v == null ? 1 : Math.min(100, Math.max(1, Math.round(v))) })} /></Field>
              <Field label={t("ঘণ্টা", "Hours")}><Num value={x.hours} onChange={(v) => setLoad(i, { hours: v == null ? null : Math.min(24, Math.max(0, v)) })} /></Field>
            </div>
          </div>
        ))}
        {!b.criticalLoads.length && (
          <Field label={t("অথবা মোট ব্যাকআপ লোড", "Or the total backup load")}><Num value={b.criticalLoadW} suffix="W" onChange={(v) => set({ criticalLoadW: v == null || v <= 0 ? null : Math.min(500000, v) })} /></Field>
        )}
        <Field label={t("এখন ইনভার্টার-ব্যাটারি আছে?", "Is there an inverter & battery now?")}><YesNo value={b.existingInverterBattery} onChange={(v) => set({ existingInverterBattery: v })} /></Field>
        <Field label={t("জেনারেটর (DG) আছে?", "Is there a generator (DG)?")}><YesNo value={b.existingDg} onChange={(v) => set({ existingDg: v })} /></Field>
        {battery && (<>
          <Field label={t("ব্যাটারি কোথায় রাখা যাবে", "Where can the battery go")} hint={t("ঘরের ভেতরে, ঠান্ডা ও শুকনো জায়গা; সীসা-অ্যাসিড ব্যাটারির জন্য হাওয়া চলাচল লাগে", "Indoors, cool and dry; lead-acid needs a ventilated place")}>
            <Text value={b.batteryLocation} placeholder={t("যেমন একতলার সিঁড়ির নিচে", "e.g. under the ground-floor stairs")} onChange={(v) => set({ batteryLocation: v.slice(0, 300) })} />
          </Field>
          <Field label={t("ব্যাটারি থেকে ইনভার্টারের দূরত্ব", "Battery to inverter distance")}><Len value={b.batteryToInverterM} units={units} onChange={(v) => set({ batteryToInverterM: v != null && v > 0 ? Math.min(500, v) : null })} /></Field>
          <p className="text-[11px] text-muted">{t("এখনকার ইনভার্টার / ব্যাটারির ছবি ‘ছবি ও ভিডিও’ ধাপে তুলুন।", "Take a photo of the existing inverter / battery in the ‘Photos & videos’ step.")}</p>
        </>)}
      </>)}
    </Card>
  );
}

function WantsStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const t = useT();
  const w = f.wants;
  return (
    <Card title={t("গ্রাহক কী চান", "What the customer wants")}>
      <Field label={t("কী স্ট্রাকচার লাগবে (Structure required)", "Structure required")} need><Choice value={w.structure} options={F.STRUCTURES} onChange={(v) => patch("wants", { structure: v })} /></Field>
      {(w.structure === "MAN_HEIGHT" || w.structure === "ELEVATED" || w.structure === "CUSTOM") && (
        <Field label={t("স্ট্রাকচার কত উঁচু চান", "Structure height wanted")}><Len value={w.structureHeightM} units={units} onChange={(v) => patch("wants", { structureHeightM: v })} /></Field>
      )}
      <Field label={t("পিএম সূর্য ঘর ভর্তুকি নেবেন?", "PM Surya Ghar subsidy?")}><YesNo value={w.pmSuryaGhar} onChange={(v) => patch("wants", { pmSuryaGhar: v })} /></Field>
      <Field label={t("অন্য কথা (নোট)", "Notes")}><Area value={w.notes} placeholder={t("গ্রাহক যা বললেন, বা ডিজাইনারের জানা দরকার", "What the customer said, or what the designer should know")} onChange={(v) => patch("wants", { notes: v })} /></Field>
    </Card>
  );
}

// ------------------------------------------------------------------ photos, documents, videos

const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

function FilesStep({ f, set, locked }: { f: F.SurveyForm; set: (fn: (x: F.SurveyForm) => F.SurveyForm) => void; locked: boolean }) {
  const t = useT();
  const defs = F.slotsFor(f);
  const groups: [F.SlotDef["group"], string, string?][] = [
    ["pverp", t("সাইটের ছবি", "Site photos")],
    ["roof", t("ছাদ, আকাশ ও কম্পাস", "Roof, sky & compass"), t("ছায়া আর দিক বোঝার জন্য", "For shade and direction")],
    ["obstacle", t("বাধার ছবি", "Obstacle photos"), t("নকশায় বসানো প্রতিটা বাধার একটা করে", "One for each obstacle on the sketch")],
    ["doc", t("কাগজপত্র", "Documents")],
    ["video", t("ভিডিও", "Videos")],
  ];
  const missing = defs.filter((d) => d.required && !f.files[d.slot]).length;
  return (
    <>
      <p className={`rounded-xl px-3 py-2 text-[13px] ${missing ? "bg-red-50 text-red-700" : "bg-money-50 text-money-600"}`}>{missing ? t(`${missing}টা দরকারি ছবি / ফাইল বাকি (লাল তারা)`, `${missing} required photos / files still missing (red star)`) : t("সব দরকারি ছবি নেওয়া হয়েছে ✓", "All required photos taken ✓")}</p>
      {groups.map(([g, title, note]) => {
        const list = defs.filter((d) => d.group === g);
        if (!list.length) return null;
        return (
          <Card key={g} title={title} note={note}>
            <div className={`grid gap-2 ${g === "doc" || g === "video" ? "grid-cols-1" : "grid-cols-2"}`}>
              {list.map((d) => <SlotTile key={d.slot} f={f} d={d} set={set} wide={g === "doc" || g === "video"} locked={locked} />)}
            </div>
          </Card>
        );
      })}
      <p className="text-[11px] text-muted">{t("ছবি ফোনেই ছোটো করে রাখা হয় (লম্বা দিক 2560 px)। ভিডিও যেমন তোলা তেমনই থাকে।", "Photos are made smaller on the phone (longest side 2560 px). Videos are kept as recorded.")}</p>
    </>
  );
}

function SlotTile({ f, d, set, wide, locked }: { f: F.SurveyForm; d: F.SlotDef; set: (fn: (x: F.SurveyForm) => F.SurveyForm) => void; wide: boolean; locked: boolean }) {
  const t = useT(), lang = useLang();
  const meta = f.files[d.slot];
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const key = fileKey(f.id, d.slot);
  const label = lang === "en" ? d.en : d.label;
  const tip = lang === "en" ? d.tipEn : d.tip;
  useEffect(() => {
    let u: string | null = null, live = true;
    if (meta && d.accept !== "video") getFile(key).then((b) => { if (b && live && b.type.startsWith("image/")) { u = URL.createObjectURL(b); setUrl(u); } }).catch(() => {});
    else setUrl(null);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [key, meta, d.accept]);
  const take = async (file: File | undefined) => {
    if (!file || locked) return;
    setBusy(true);
    try {
      const blob = d.accept === "photo" || (d.accept === "document" && file.type.startsWith("image/")) ? await shrinkPhoto(file) : file;
      await putFile(key, blob);
      set((x) => ({ ...x, files: { ...x.files, [d.slot]: { name: file.name, type: blob.type || file.type, size: blob.size, at: new Date().toISOString() } } }));
    } catch (e) {
      if (e instanceof BrokenPhoto) alert(t("ছবিটা ঠিকমতো আসেনি (ফাইলটা ভাঙা বা খালি)। আবার তুলুন।", "The photo did not come through (the file is broken or empty). Take it again."));
      else alert(t("ফোনে জায়গা নেই বা রাখা গেল না। পুরনো সার্ভে মুছে আবার চেষ্টা করুন।", "No space on the phone, or it could not be saved. Delete an old survey and try again."));
    } finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  const drop = async () => {
    if (locked) return;
    if (!confirm(`${label}: ${t("মুছবেন?", "delete?")}`)) return;
    try { await delFile(key); } catch { /* gone */ }
    set((x) => { const files = { ...x.files }; delete files[d.slot]; return { ...x, files }; });
  };
  const accept = d.accept === "photo" ? "image/*" : d.accept === "video" ? "video/*" : "image/*,application/pdf";
  const icon = d.accept === "video" ? "🎬" : d.accept === "document" ? "📄" : "📷";
  return (
    <div className={`overflow-hidden rounded-xl ring-1 ${meta ? "ring-money-500/40" : d.required ? "ring-red-300" : "ring-slate-200"} bg-white`}>
      <input ref={input} type="file" accept={accept} capture={d.accept === "document" ? undefined : "environment"} className="hidden" onChange={(e) => take(e.target.files?.[0])} />
      <button type="button" aria-label={label} onClick={() => { appBridge()?.picking?.(key); input.current?.click(); }} className={`relative flex w-full items-center justify-center bg-slate-50 ${wide ? "h-16 gap-3 px-3 justify-start" : "aspect-[4/3] flex-col"}`}>
        {url ? <img src={url} alt="" className={wide ? "h-12 w-16 rounded object-cover" : "absolute inset-0 h-full w-full object-cover"} />
          : <span className="text-2xl opacity-70">{meta ? (d.accept === "video" ? "🎬✓" : "📄✓") : icon}</span>}
        {wide && <span className="text-left text-[13px] font-semibold">{label}{d.required && !meta && <span className="text-red-600"> *</span>}<span className="block text-[11px] font-normal text-muted">{meta ? `${meta.name} · ${kb(meta.size)}` : tip ?? (lang === "en" ? "" : d.en)}</span></span>}
        {busy && <span className="absolute inset-0 grid place-items-center bg-white/70 text-xs">{t("রাখা হচ্ছে…", "Saving…")}</span>}
      </button>
      {!wide && (
        <div className="flex items-center gap-1 px-2 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-semibold">{label}{d.required && !meta && <span className="text-red-600"> *</span>}</div>
            <div className="truncate text-[10px] text-muted">{meta ? kb(meta.size) : tip ?? (lang === "en" ? t("ছুঁয়ে ছবি তুলুন", "Tap to take a photo") : d.en)}</div>
          </div>
          {meta && <button type="button" onClick={drop} className="rounded px-1 text-xs text-red-600" aria-label={t("মুছুন", "Delete")}>✕</button>}
        </div>
      )}
      {wide && meta && <div className="flex justify-end border-t border-slate-100 px-2 py-1"><button type="button" onClick={drop} className="text-xs text-red-600">{t("মুছুন", "Delete")}</button></div>}
    </div>
  );
}

// ------------------------------------------------------------------ check and send

function CheckStep({ f, issues, engineer, go, onRemove }: { f: F.SurveyForm; issues: { red: F.Issue[]; orange: F.Issue[] }; engineer: Engineer; go: (k: F.StepKey) => void; onRemove: () => void }) {
  const t = useT(), lang = useLang();
  const body = useMemo(() => F.toPayload(f, { id: engineer.id, name: engineer.name, mobile: engineer.mobile }), [f, engineer]);
  const json = JSON.stringify(body, null, 2);
  const stepName = (k: F.StepKey) => { const s = F.STEPS.find(([x]) => x === k); return s ? (lang === "en" ? s[2] : s[1]) : ""; };
  const text = (i: F.Issue) => (lang === "en" ? i.en : i.text);
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    a.download = `survey-${f.request.enquiryNo}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  return (
    <>
      <Card title={t("যাচাই", "Check")}>
        {issues.red.length === 0 && issues.orange.length === 0 && <p className="rounded-lg bg-money-50 px-3 py-2 text-sm text-money-600">{t("সব ঠিক আছে ✓", "Everything is in order ✓")}</p>}
        {issues.red.length > 0 && (
          <div>
            <div className="text-[13px] font-bold text-red-700">{t(`বাকি আছে (${issues.red.length}): এগুলো না হলে পাঠানো যাবে না`, `Missing (${issues.red.length}): needed before sending`)}</div>
            <ul className="mt-1 space-y-1">{issues.red.map((i, k) => <li key={k}><button onClick={() => go(i.step)} className="w-full rounded-lg bg-red-50 px-3 py-2 text-left text-[13px] text-red-800">● {text(i)} <span className="text-[11px] text-red-500">· {stepName(i.step)} ›</span></button></li>)}</ul>
          </div>
        )}
        {issues.orange.length > 0 && (
          <div>
            <div className="text-[13px] font-bold text-sun-600">{t(`একবার দেখে নিন (${issues.orange.length})`, `Worth a second look (${issues.orange.length})`)}</div>
            <ul className="mt-1 space-y-1">{issues.orange.map((i, k) => <li key={k}><button onClick={() => go(i.step)} className="w-full rounded-lg bg-sun-50 px-3 py-2 text-left text-[13px] text-sun-600">▲ {text(i)} <span className="text-[11px]">· {stepName(i.step)} ›</span></button></li>)}</ul>
          </div>
        )}
      </Card>
      <SendLevels f={f} body={body} red={issues.red.length} />
      <Card title={t("আরও", "More")}>
        <details><summary className="text-[13px] font-semibold">{t("যা পাঠানো হবে (JSON)", "What will be sent (JSON)")}</summary><pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-slate-900 p-2 text-[10px] text-slate-100">{json}</pre></details>
        <div className="flex gap-2">
          <button onClick={download} className="flex-1 rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">{t("JSON ডাউনলোড", "Download JSON")}</button>
          <button onClick={onRemove} className="rounded-xl bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-700">{t("সার্ভে মুছুন", "Delete survey")}</button>
        </div>
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ two-level sending (lib/survey/send.ts)

const mb = (b: number) => (!b ? "0 MB" : b >= 1048576 ? `${(b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function Bar({ sent, total, tone = "brand" }: { sent: number; total: number; tone?: "brand" | "money" }) {
  const pct = total ? Math.min(100, Math.round((sent / total) * 100)) : 100;
  return <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full transition-[width] duration-300 ${tone === "money" ? "bg-money-500" : "bg-brand-600"}`} style={{ width: `${pct}%` }} /></div>;
}

/** The survey list: how far a sent survey has got. */
function SentChip({ form }: { form: F.SurveyForm }) {
  const t = useT();
  const p = useSender().progress[form.id];
  const s = form.send!;
  const vids = p?.files.filter((f) => f.type === "VIDEO") ?? [];
  const vLeft = vids.filter((f) => !f.done).length;
  const cls = "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold";
  if (s.status === "COMPLETE") return <span className={`${cls} bg-money-50 text-money-600`}>{t("সব পাঠানো ✓", "All sent ✓")}</span>;
  if (s.status === "DRAFT") return <span className={`${cls} bg-sun-50 text-sun-600`}>{t("গ্রাহকের কোড বাকি", "Customer code due")}</span>;
  return <span className={`${cls} bg-brand-50 text-brand-700`}>{vLeft ? t(`ভিডিও যাচ্ছে (${vLeft})`, `Videos going (${vLeft})`) : t("ছবি যাচ্ছে", "Photos going")}</span>;
}

function SendLevels({ f, body, red }: { f: F.SurveyForm; body: ReturnType<typeof F.toPayload>; red: number }) {
  const t = useT();
  const sender = useSender();
  const p = sender.progress[f.id];
  const s = f.send;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string; list?: string[] } | null>(null);
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  useEffect(() => { if (wait <= 0) return; const x = setTimeout(() => setWait((w) => w - 1), 1000); return () => clearTimeout(x); }, [wait]);
  const offline = (e: string) => (e === "offline" ? t("নেট নেই। নেট এলে আবার চাপুন।", "No network. Press again when the network is back.") : e);

  const sendCode = async () => {
    const r = await sender.sendCode(f);
    if (r.ok) { setSentTo(r.sentTo); setWait(45); setMsg(r.devCode ? { tone: "ok", text: t(`পরীক্ষা: কোড ${r.devCode}`, `Test: code ${r.devCode}`) } : null); }
    else setMsg({ tone: "bad", text: offline(r.error) });
  };
  const level1 = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await sender.submit(f, body);
      if (!r.ok) { setMsg({ tone: "bad", text: offline(r.error), list: r.errors?.slice(0, 8).map((e) => `${e.field}: ${e.message}`) }); return; }
      await sendCode();
    } finally { setBusy(false); }
  };
  const confirmCode = async () => {
    if (!/^\d{6}$/.test(code.trim())) { setMsg({ tone: "bad", text: t("৬ অঙ্কের কোড লিখুন", "Type the 6-digit code") }); return; }
    setBusy(true); setMsg(null);
    try {
      // the latest answers first (they may have been changed after sending)
      const up = await sender.submit(f, body);
      if (!up.ok) { setMsg({ tone: "bad", text: offline(up.error), list: up.errors?.slice(0, 8).map((e) => `${e.field}: ${e.message}`) }); return; }
      const r = await sender.verify(f, code.trim());
      if (!r.ok) setMsg({ tone: "bad", text: offline(r.error) }); else setCode("");
    } finally { setBusy(false); }
  };

  const files = p?.files ?? [];
  const now = files.filter((x) => x.type !== "VIDEO"), later = files.filter((x) => x.type === "VIDEO");
  const sum = (l: typeof files) => [l.reduce((a, x) => a + x.sent, 0), l.reduce((a, x) => a + x.bytes, 0)] as const;
  const [nowSent, nowTotal] = sum(now), [vSent, vTotal] = sum(later);
  const nowDone = now.filter((x) => x.done).length;
  const confirmed = !!s && s.status !== "DRAFT";
  const videosTaken = F.slotsFor(f).filter((d) => d.accept === "video" && f.files[d.slot]);
  const netLine = p?.error ? (p.error === "offline" || !sender.online ? t("নেট নেই: নেট ফিরলে যেখানে থেমেছিল সেখান থেকে নিজে থেকে আবার যাবে।", "No network: it carries on by itself from where it stopped when the network is back.") : p.error) : null;

  return (
    <>
      <Card title={t("ধাপ ১ · গ্রাহকের বাড়িতে", "Level 1 · at the customer's house")}
        note={t("ফর্ম, ছাদের নকশা, ছবি আর বিল যায়, আর গ্রাহক তাঁর মোবাইলে আসা কোড দিয়ে নিশ্চিত করেন। ভিডিও এখন যায় না: তার জন্য গ্রাহকের বাড়িতে অপেক্ষা করতে হবে না।", "The form, the roof sketch, photos and the bill go, and the customer confirms with the code sent to their mobile. Videos don't go now: no waiting at the customer's house for them.")}>
        {!s && (
          <>
            <button disabled={busy || red > 0} onClick={level1} className="w-full rounded-xl bg-brand-600 py-3 text-sm font-bold text-white disabled:opacity-40">
              {busy ? t("পাঠানো হচ্ছে…", "Sending…") : t("সার্ভে জমা দিন ও গ্রাহককে কোড পাঠান", "Submit the survey and send the customer a code")}
            </button>
            {red > 0 && <p className="text-[12px] text-red-700">{t("উপরের লাল জিনিসগুলো আগে ভরুন।", "Fill in the red items above first.")}</p>}
          </>
        )}
        {s && !confirmed && (
          <div className="space-y-2">
            <p className="text-[13px]">{sentTo
              ? t(`গ্রাহকের ${sentTo.replace(" and ", " আর ")}-এ (${f.customer.mobile}) ৬ অঙ্কের কোড গেছে। গ্রাহকের কাছ থেকে কোডটা নিয়ে এখানে লিখুন।`, `A 6-digit code went to the customer's ${sentTo} (${f.customer.mobile}). Ask the customer for it and type it here.`)
              : t(`গ্রাহকের মোবাইলে (${f.customer.mobile}) কোড পাঠান, তারপর গ্রাহকের কাছ থেকে কোডটা নিয়ে এখানে লিখুন।`, `Send a code to the customer's mobile (${f.customer.mobile}), then type the code the customer reads out.`)}</p>
            <div className="flex gap-2">
              <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" aria-label={t("গ্রাহকের কোড", "Customer's code")}
                className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-center text-lg font-bold tracking-[0.4em]" />
              <button disabled={busy || code.length !== 6} onClick={confirmCode} className="rounded-xl bg-brand-600 px-4 text-sm font-bold text-white disabled:opacity-40">{t("নিশ্চিত", "Confirm")}</button>
            </div>
            <button disabled={busy || wait > 0} onClick={() => { setBusy(true); void sendCode().finally(() => setBusy(false)); }} className="text-[13px] font-semibold text-brand-700 disabled:text-muted">
              {wait > 0 ? t(`আবার পাঠানো যাবে ${wait} সেকেন্ড পরে`, `Send again in ${wait} s`) : sentTo ? t("কোড আবার পাঠান", "Send the code again") : t("গ্রাহককে কোড পাঠান", "Send the customer a code")}
            </button>
          </div>
        )}
        {confirmed && (
          <p className="rounded-lg bg-money-50 px-3 py-2 text-[13px] font-semibold text-money-600">
            ✓ {t("গ্রাহক কোড দিয়ে নিশ্চিত করেছেন। আপনি এখন গ্রাহকের বাড়ি থেকে বেরিয়ে যেতে পারেন।", "The customer confirmed with the code. You can leave the customer's house now.")}
            {s!.surveyCode && <span className="block text-[12px] font-normal">{t(`সার্ভে ডিজাইনারের কাছে পৌঁছেছে (${s!.surveyCode})।`, `The survey has reached the designers (${s!.surveyCode}).`)}</span>}
          </p>
        )}
        {s && now.length > 0 && (
          <div className="space-y-1">
            <div className="flex justify-between text-[12px]"><span>{t("ছবি ও কাগজ", "Photos & documents")}: {nowDone}/{now.length}</span><span className="text-muted">{mb(nowSent)} / {mb(nowTotal)}</span></div>
            <Bar sent={nowSent} total={nowTotal} tone={nowDone === now.length ? "money" : "brand"} />
            {confirmed && nowDone < now.length && <p className="text-[11px] text-muted">{t("বাকি ছবি যাচ্ছে। অ্যাপটা খোলা রাখুন; সব ছবি পৌঁছলে সার্ভে ডিজাইনারের কাছে যাবে।", "The remaining photos are going. Keep the app open; the survey goes to the designers once they are all in.")}</p>}
          </div>
        )}
        {msg && (
          <div className={`rounded-lg px-3 py-2 text-[13px] ${msg.tone === "bad" ? "bg-red-50 text-red-800" : "bg-sun-50 text-sun-600"}`}>
            {msg.text}
            {msg.list && <ul className="mt-1 list-disc pl-4 text-[11px]">{msg.list.map((x) => <li key={x}>{x}</li>)}</ul>}
          </div>
        )}
        {netLine && s && <p className="text-[12px] text-sun-600">⚠ {netLine}</p>}
      </Card>

      {(videosTaken.length > 0 || later.length > 0) && (
        <Card title={t("ধাপ ২ · রাস্তায় যেতে যেতে: ভিডিও", "Level 2 · on the way: videos")}
          note={t("ছবির পরে ভিডিও ছোট ছোট টুকরোয় যায়, গ্রাহক নিশ্চিত করার আগে বা পরে। নেট চলে গেলে থেমে থাকে, নেট ফিরলে যেখানে থেমেছিল সেখান থেকে নিজে থেকে আবার শুরু হয়। অ্যাপটা খোলা রাখুন।", "After the photos, the videos go in small pieces, before or after the customer confirms. If the network drops they wait, and carry on by themselves from where they stopped when it is back. Keep the app open.")}>
          {!s && <p className="text-[13px] text-muted">{t(`${videosTaken.length}টা ভিডিও ধাপ ১-এর পরে যাবে।`, `${videosTaken.length} video${videosTaken.length === 1 ? "" : "s"} will go after level 1.`)}</p>}
          {s && later.map((v) => {
            const d = F.slotsFor(f).find((x) => x.slot === v.slot);
            return (
              <div key={v.slot} className="space-y-1">
                <div className="flex justify-between text-[12px]"><span>🎬 {d ? t(d.label, d.en) : v.slot}</span><span className="text-muted">{v.done ? t("পৌঁছেছে ✓", "Arrived ✓") : `${mb(v.sent)} / ${mb(v.bytes)}`}</span></div>
                <Bar sent={v.sent} total={v.bytes} tone={v.done ? "money" : "brand"} />
              </div>
            );
          })}
          {s && later.length > 0 && (
            s.status === "COMPLETE"
              ? <p className="rounded-lg bg-money-50 px-3 py-2 text-[13px] font-semibold text-money-600">✓ {t("সব ভিডিও পৌঁছে গেছে। এই সার্ভের কাজ শেষ।", "All videos have arrived. This survey is done.")}</p>
              : <p className="text-[12px] text-muted">{t(`মোট ${mb(vSent)} / ${mb(vTotal)}`, `In all ${mb(vSent)} / ${mb(vTotal)}`)}{!confirmed && t(" · ছবি আগে যায়, তারপর ভিডিও", " · photos go first, then the videos")}</p>
          )}
        </Card>
      )}
    </>
  );
}
