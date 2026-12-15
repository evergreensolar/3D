"use client";
// Site-survey phone app, prototype (docs/mobile-survey/PLAN.md). Everything stays on this phone (form in
// localStorage, photos / videos in IndexedDB); nothing is sent anywhere yet.
import { isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as F from "@/lib/survey/form";
import * as R from "@/lib/survey/roof-sketch";
import { fileKey, getFile, putFile, delFile, delForm, shrinkPhoto } from "@/lib/survey/filestore";
import { M_PER_FT, fmtLen, parseLen } from "@/lib/design/units";
import RoofSketch from "./RoofSketch";

type U = "m" | "ft";
export interface Assigned { id: string; code: string; erpSurveyId: string; customerName: string; customerMobile: string; address: string; lat: number; lng: number; roofType: string; capacityKw: number }
export interface Engineer { id: string; name: string; mobile: string; email: string }

const KEY = "evg.surveyForms.v1";
function loadForms(): F.SurveyForm[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => x && x.v === 1 && x.id && x.sketch && x.customer) : [];
  } catch { return []; }
}

export default function SurveyApp({ engineer, assigned }: { engineer: Engineer; assigned: Assigned[] }) {
  const [forms, setForms] = useState<F.SurveyForm[]>([]);
  const [ready, setReady] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [units, setUnits] = useState<U>("m");
  useEffect(() => {
    setForms(loadForms());
    try { const u = localStorage.getItem("evg.roofSketch.v1.units"); if (u === "ft" || u === "m") setUnits(u); } catch { /* ignore */ }
    const h = new URLSearchParams(location.search).get("s"); if (h) setOpenId(h);
    setReady(true);
  }, []);
  useEffect(() => { if (ready) try { localStorage.setItem(KEY, JSON.stringify(forms)); } catch { /* storage full */ } }, [forms, ready]);
  useEffect(() => { if (ready) try { localStorage.setItem("evg.roofSketch.v1.units", units); } catch { /* ignore */ } }, [units, ready]);

  const update = useCallback((id: string, f: (x: F.SurveyForm) => F.SurveyForm) => {
    setForms((all) => all.map((x) => (x.id === id ? { ...f(x), updatedAt: new Date().toISOString() } : x)));
  }, []);
  const start = (form: F.SurveyForm) => { setForms((all) => [form, ...all]); setOpenId(form.id); };
  const remove = async (id: string) => {
    if (!confirm("এই সার্ভে আর তার সব ছবি / ভিডিও এই ফোন থেকে মুছে যাবে। মুছবেন?")) return;
    setForms((all) => all.filter((x) => x.id !== id));
    try { await delForm(id); } catch { /* nothing stored */ }
    setOpenId(null);
  };

  if (!ready) return <div className="grid h-dvh place-items-center text-muted">লোড হচ্ছে…</div>;
  const form = forms.find((x) => x.id === openId);
  if (form) return <FormScreen form={form} engineer={engineer} units={units} setUnits={setUnits} onBack={() => setOpenId(null)} onRemove={() => remove(form.id)} set={(f) => update(form.id, f)} />;

  const me: F.Person = { name: engineer.name, email: engineer.email, mobile: engineer.mobile };
  const started = new Set(forms.map((x) => x.request.enquiryNo));
  return (
    <div className="min-h-dvh bg-canvas pb-10">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex-1">
          <div className="font-bold">সাইট সার্ভে <span className="rounded bg-sun-100 px-1 text-[10px] font-semibold text-sun-600">পরীক্ষা</span></div>
          <div className="text-[11px] text-muted">{engineer.name}</div>
        </div>
        <a href="/" className="text-xs text-muted underline">পোর্টাল</a>
      </header>
      <main className="mx-auto max-w-lg space-y-5 px-4 pt-4">
        <section>
          <h2 className="text-sm font-bold text-muted">চলছে / এই ফোনে রাখা</h2>
          {forms.length === 0 && <p className="mt-2 rounded-xl bg-white p-4 text-sm text-muted ring-1 ring-slate-200">এখনও কোনো সার্ভে শুরু হয়নি। নিচ থেকে একটা বেছে নিন।</p>}
          <ul className="mt-2 space-y-2">
            {forms.map((x) => {
              const c = F.check(x);
              return (
                <li key={x.id}>
                  <button onClick={() => setOpenId(x.id)} className="flex w-full items-center gap-3 rounded-xl bg-white p-3.5 text-left ring-1 ring-slate-200 active:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{x.customer.name || "নাম নেই"}</div>
                      <div className="truncate text-xs text-muted">{x.request.enquiryNo} · {x.customer.address || "ঠিকানা নেই"}</div>
                    </div>
                    {c.red.length ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">{c.red.length} বাকি</span>
                      : <span className="rounded-full bg-money-50 px-2 py-0.5 text-xs font-semibold text-money-600">তৈরি ✓</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section>
          <h2 className="text-sm font-bold text-muted">নতুন সার্ভে শুরু করুন</h2>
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
                <div className="font-semibold">নমুনা অনুরোধ (PVERP থেকে যেমন আসবে)</div>
                <div className="text-xs text-muted">গ্রাহক, ফোন, ঠিকানা, kW, সেলস ও কোঅর্ডিনেটর আগে থেকে ভরা: চেষ্টা করে দেখার জন্য</div>
              </button>
            </li>
            <li>
              <button className="w-full rounded-xl bg-white p-3.5 text-left ring-1 ring-slate-200 active:bg-slate-50"
                onClick={() => start(F.newForm({ enquiryNo: `NEW-${Math.floor(Date.now() / 1000) % 100000}`, surveyType: "FREE", status: "WALK_IN", engineer: me, siteIncharge: me, source: "blank" }))}>
                <div className="font-semibold">খালি ফর্ম</div>
                <div className="text-xs text-muted">অনুরোধ ছাড়া, সব নিজে লিখবেন</div>
              </button>
            </li>
          </ul>
        </section>
        <p className="text-[11px] leading-relaxed text-muted">এটা পরীক্ষার সংস্করণ। সব তথ্য, ছবি আর ভিডিও শুধু এই ফোনের ব্রাউজারে থাকে, কোথাও পাঠানো হয় না। আসল অ্যাপে PVERP থেকে অনুরোধ আসবে আর শেষে পাঠানো যাবে।</p>
      </main>
    </div>
  );
}

// ================================================================== one survey

function FormScreen({ form, engineer, units, setUnits, set, onBack, onRemove }: {
  form: F.SurveyForm; engineer: Engineer; units: U; setUnits: (u: U) => void; set: (f: (x: F.SurveyForm) => F.SurveyForm) => void; onBack: () => void; onRemove: () => void;
}) {
  const [step, setStep] = useState<F.StepKey>("request");
  const [sketching, setSketching] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const issues = useMemo(() => F.check(form), [form]);
  const idx = F.STEPS.findIndex(([k]) => k === step);
  const go = (k: F.StepKey) => { setStep(k); top.current?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); };
  const redIn = (k: F.StepKey) => issues.red.filter((i) => i.step === k).length;

  const patch = <K extends keyof F.SurveyForm>(k: K, v: Partial<F.SurveyForm[K]>) => set((x) => ({ ...x, [k]: { ...(x[k] as object), ...v } }));

  if (sketching) {
    return <RoofSketch who={`${form.customer.name || "সার্ভে"} · ${form.request.enquiryNo}`} initial={form.sketch} onBack={() => setSketching(false)}
      onChange={(s) => set((x) => (x.sketch === s ? x : { ...x, sketch: s }))} />;
  }

  return (
    <div ref={top} className="min-h-dvh bg-canvas pb-24">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-2 px-3 py-2">
          <button onClick={onBack} className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold">‹</button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold">{form.customer.name || "নতুন সার্ভে"}</div>
            <div className="truncate text-[11px] text-muted">{form.request.enquiryNo} · {issues.red.length ? `${issues.red.length}টা বাকি` : "সব ভরা ✓"}</div>
          </div>
          <div className="flex overflow-hidden rounded-lg border border-slate-300 text-xs font-semibold">
            {(["m", "ft"] as const).map((u) => <button key={u} onClick={() => setUnits(u)} className={`px-2.5 py-1.5 ${units === u ? "bg-brand-600 text-white" : "bg-white"}`}>{u === "m" ? "মিটার" : "ফুট"}</button>)}
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 [scrollbar-width:none]">
          {F.STEPS.map(([k, label], i) => {
            const red = redIn(k);
            return (
              <button key={k} onClick={() => go(k)} ref={k === step ? (el) => el?.scrollIntoView({ block: "nearest", inline: "center" }) : undefined} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${k === step ? "bg-brand-600 text-white" : "bg-slate-100 text-ink"}`}>
                {i + 1}. {label}{k !== "request" && k !== "check" && (red ? <span className={`ml-1 rounded-full px-1.5 ${k === step ? "bg-white/25" : "bg-red-100 text-red-700"}`}>{red}</span> : <span className="ml-1">✓</span>)}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-lg space-y-3 px-3 pt-3">
        {step === "request" && <RequestStep f={form} />}
        {step === "customer" && <CustomerStep f={form} patch={patch} />}
        {step === "building" && <BuildingStep f={form} patch={patch} units={units} />}
        {step === "sketch" && <SketchStep f={form} units={units} open={() => setSketching(true)} />}
        {step === "site" && <SiteStep f={form} patch={patch} units={units} />}
        {step === "electrical" && <ElectricalStep f={form} patch={patch} units={units} />}
        {step === "wants" && <WantsStep f={form} patch={patch} units={units} />}
        {step === "files" && <FilesStep f={form} set={set} />}
        {step === "check" && <CheckStep f={form} issues={issues} engineer={engineer} go={go} onRemove={onRemove} />}
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-10 flex gap-2 border-t border-slate-200 bg-white px-3 py-2.5" style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}>
        <button disabled={idx === 0} onClick={() => go(F.STEPS[idx - 1][0])} className="rounded-xl bg-slate-100 px-4 py-3 text-sm font-semibold disabled:opacity-40">‹ আগের</button>
        {idx < F.STEPS.length - 1
          ? <button onClick={() => go(F.STEPS[idx + 1][0])} className="flex-1 rounded-xl bg-brand-600 py-3 text-sm font-bold text-white">পরের: {F.STEPS[idx + 1][1]} ›</button>
          : <button onClick={onBack} className="flex-1 rounded-xl bg-slate-100 py-3 text-sm font-semibold">তালিকায় ফিরে যান</button>}
      </footer>
    </div>
  );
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
  const [t, setT] = useState(value == null ? "" : String(value));
  useEffect(() => { setT((cur) => (parseFloat(cur) === value ? cur : value == null ? "" : String(value))); }, [value]);
  return (
    <div className="flex items-center gap-2">
      {step && <button type="button" aria-label="কমান" onClick={() => onChange(Math.max(0, (value ?? 0) - step))} className="h-11 w-11 rounded-xl bg-slate-100 text-lg font-bold">−</button>}
      <input className={`${inputCls} ${step ? "text-center" : ""}`} inputMode="decimal" value={t} aria-label={name}
        onChange={(e) => { setT(e.target.value); const n = parseFloat(e.target.value.replace(",", ".")); onChange(Number.isFinite(n) ? n : null); }} />
      {step && <button type="button" aria-label="বাড়ান" onClick={() => onChange((value ?? 0) + step)} className="h-11 w-11 rounded-xl bg-slate-100 text-lg font-bold">+</button>}
      {suffix && <span className="shrink-0 text-sm text-muted">{suffix}</span>}
    </div>
  );
}
const ftText = (m: number) => { const totalIn = Math.round((m / M_PER_FT) * 12 * 10) / 10; const ft = Math.floor(totalIn / 12); const inch = Math.round((totalIn - ft * 12) * 10) / 10; return inch ? `${ft}'${inch}` : `${ft}'`; };
/** A length: typed in the chosen units (m, or ft'in), or with its own unit ("800mm", "6in"); stored in metres. */
function Len({ value, onChange, units }: { value: number | null; onChange: (v: number | null) => void; units: U }) {
  const show = (v: number | null) => (v == null ? "" : units === "m" ? String(Math.round(v * 1000) / 1000) : ftText(v));
  const [t, setT] = useState(show(value));
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (!focus) setT(show(value)); }, [value, units, focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = t.trim() ? parseLen(t, units) : null;
  return (
    <div>
      <div className="flex items-center gap-2">
        <input className={inputCls} inputMode="decimal" value={t} placeholder={units === "m" ? "যেমন 2.5" : "যেমন 8'6"}
          onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          onChange={(e) => { setT(e.target.value); const v = e.target.value.trim() ? parseLen(e.target.value, units) : null; onChange(v != null && v >= 0 ? Math.round(v * 1000) / 1000 : null); }} />
        <span className="w-8 shrink-0 text-sm text-muted">{units === "m" ? "m" : "ft"}</span>
      </div>
      {focus && t.trim() && <span className="mt-0.5 block text-[11px] text-muted">{parsed != null ? `= ${fmtLen(parsed, "m")} · ${fmtLen(parsed, "ft")}` : "বোঝা গেল না: যেমন 2.5, 8'6, 800mm"}</span>}
    </div>
  );
}
function Choice<T extends string>({ value, options, onChange, cols = 2 }: { value: T | null; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; cols?: number }) {
  return (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {options.map(([k, label]) => (
        <button key={k} type="button" onClick={() => onChange(k)}
          className={`rounded-xl px-2 py-2.5 text-[13px] font-semibold leading-tight ${value === k ? "bg-brand-600 text-white" : "bg-slate-100 text-ink active:bg-slate-200"}`}>{label}</button>
      ))}
    </div>
  );
}
const YesNo = ({ value, onChange }: { value: boolean | null; onChange: (v: boolean) => void }) => (
  <Choice value={value == null ? null : value ? "y" : "n"} options={[["y", "হ্যাঁ"], ["n", "না"]] as const} onChange={(v) => onChange(v === "y")} />
);
const Row = ({ k, v }: { k: string; v?: React.ReactNode }) => (
  <div><div className="text-[11px] text-muted">{k}</div><div className="text-[14px] font-semibold">{v || "—"}</div></div>
);

// ------------------------------------------------------------------ steps

function RequestStep({ f }: { f: F.SurveyForm }) {
  const r = f.request, c = f.customer;
  const person = (p?: F.Person) => (p ? <>{p.name}{p.email && <div className="text-[11px] font-normal text-muted">{p.email}</div>}{p.mobile && <div className="text-[11px] font-normal text-muted">{p.mobile}</div>}</> : null);
  return (
    <>
      {r.source === "demo" && <p className="rounded-xl bg-sun-50 p-3 text-[12px] text-sun-600 ring-1 ring-sun-300">নমুনা: আসল অ্যাপে সেলস পারসন PVERP-তে সার্ভের অনুরোধ করবেন, প্রজেক্ট কোঅর্ডিনেটর আপনাকে দেবেন, আর এই তথ্যগুলো নিজে থেকেই আসবে।</p>}
      <Card title="সার্ভের অনুরোধ">
        <div className="grid grid-cols-2 gap-3">
          <Row k="এনকোয়ারি" v={r.enquiryNo} />
          <Row k="ধরন" v={r.surveyType === "FREE" ? "FREE (বিনা খরচে)" : "PAID"} />
          <Row k="পছন্দের তারিখ" v={r.preferredDate} />
          <Row k="ঠিক হওয়া তারিখ" v={r.scheduledDate} />
          <Row k="অনুরোধের দিন" v={r.requestedOn} />
          <Row k="সার্ভে ফি" v={r.feeText} />
        </div>
      </Card>
      <Card title="কারা যুক্ত">
        <Row k="অনুরোধ করেছেন (সেলস)" v={person(r.requestedBy)} />
        <Row k="প্রজেক্ট কোঅর্ডিনেটর" v={person(r.coordinator)} />
        <Row k="সাইট ইঞ্জিনিয়ার (PC দিয়েছেন)" v={person(r.engineer)} />
        <Row k="সাইট ইনচার্জ" v={person(r.siteIncharge)} />
      </Card>
      <Card title="গ্রাহক">
        <div className="grid grid-cols-2 gap-3">
          <Row k="নাম" v={c.name} />
          <Row k="মোবাইল" v={c.mobile} />
          <Row k="সিস্টেম" v={F.SYSTEM_TYPES.find(([k]) => k === f.building.systemType)?.[1]} />
          <Row k="চাই" v={f.building.capacityKw ? `${f.building.capacityKw} kW` : undefined} />
        </div>
        <Row k="ঠিকানা" v={c.address} />
        <div className="flex gap-2">
          {c.mobile && <a href={`tel:${c.mobile}`} className="flex-1 rounded-xl bg-money-50 py-2.5 text-center text-sm font-semibold text-money-600 ring-1 ring-money-500/30">📞 ফোন করুন</a>}
          {c.lat != null && c.lng != null && <a href={`https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`} target="_blank" rel="noreferrer" className="flex-1 rounded-xl bg-energy-50 py-2.5 text-center text-sm font-semibold text-brand-600 ring-1 ring-brand-200">🧭 রাস্তা দেখুন</a>}
        </div>
      </Card>
    </>
  );
}

function CustomerStep({ f, patch }: { f: F.SurveyForm; patch: Patch }) {
  const c = f.customer, k = f.connection;
  const [gps, setGps] = useState<string | null>(null);
  const locate = () => {
    if (!navigator.geolocation) return setGps("এই ফোনে GPS পাওয়া যাচ্ছে না");
    setGps("GPS খোঁজা হচ্ছে… (ছাদে বা খোলা জায়গায় দাঁড়ান)");
    navigator.geolocation.getCurrentPosition(
      (p) => { patch("customer", { lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6, gpsAccuracyM: Math.round(p.coords.accuracy) }); setGps(null); },
      (e) => setGps(e.code === 1 ? "GPS-এর অনুমতি দেওয়া হয়নি: ব্রাউজারের সেটিংসে লোকেশন চালু করুন" : "GPS পাওয়া গেল না, আবার চেষ্টা করুন"),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  };
  return (
    <>
      <Card title="গ্রাহক" note="PVERP থেকে যা এসেছে তা মিলিয়ে নিন, ভুল থাকলে ঠিক করুন।">
        <Field label="নাম" need><Text value={c.name} onChange={(v) => patch("customer", { name: v })} /></Field>
        <Field label="মোবাইল" need><Text value={c.mobile} mode="tel" onChange={(v) => patch("customer", { mobile: v })} /></Field>
        <Field label="ইমেল"><Text value={c.email} mode="email" type="email" onChange={(v) => patch("customer", { email: v })} /></Field>
        <Field label="সাইটের ঠিকানা" need><Area value={c.address} onChange={(v) => patch("customer", { address: v })} /></Field>
        <Field label="GPS লোকেশন" need group hint="ছাদের উপরে দাঁড়িয়ে নিন: তাহলে সবচেয়ে ঠিক হয়।">
          <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="text-sm">{c.lat != null && c.lng != null ? <>{c.lat}, {c.lng}{c.gpsAccuracyM != null && <span className={c.gpsAccuracyM > 30 ? " text-sun-600" : " text-money-600"}> · ±{c.gpsAccuracyM} m</span>}</> : <span className="text-muted">নেওয়া হয়নি</span>}</div>
            <button type="button" onClick={locate} className="mt-2 w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">📍 এখানকার GPS নিন</button>
            {gps && <p className="mt-1 text-[12px] text-muted">{gps}</p>}
          </div>
        </Field>
      </Card>
      <Card title="বিদ্যুৎ সংযোগ" note="বিল দেখে ভরুন। বিলের ছবি ‘ছবি ও ভিডিও’ ধাপে।">
        <Field label="সংযোগ"><Choice value={k.phase} options={[["SINGLE", "সিঙ্গেল ফেজ"], ["THREE", "থ্রি ফেজ"]] as const} onChange={(v) => patch("connection", { phase: v })} /></Field>
        <Field label="বিদ্যুৎ সংস্থা (DISCOM)" group>
          <Choice value={["WBSEDCL", "CESC"].includes(k.discom) ? k.discom : k.discom ? "OTHER" : null} cols={3}
            options={[["WBSEDCL", "WBSEDCL"], ["CESC", "CESC"], ["OTHER", "অন্য"]] as const} onChange={(v) => patch("connection", { discom: v === "OTHER" ? " " : v })} />
          {k.discom && !["WBSEDCL", "CESC"].includes(k.discom) && <div className="mt-1.5"><Text value={k.discom.trim()} placeholder="সংস্থার নাম" onChange={(v) => patch("connection", { discom: v || " " })} /></div>}
        </Field>
        <Field label="কনজিউমার নম্বর"><Text value={k.consumerNumber} mode="numeric" onChange={(v) => patch("connection", { consumerNumber: v })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="অনুমোদিত লোড"><Num value={k.sanctionedLoadKw} suffix="kW" onChange={(v) => patch("connection", { sanctionedLoadKw: v })} /></Field>
          <Field label="মাসে গড় ইউনিট"><Num value={k.avgMonthlyUnits} suffix="kWh" onChange={(v) => patch("connection", { avgMonthlyUnits: v })} /></Field>
        </div>
        <Field label="মিটারের ধরন"><Text value={k.meterType} placeholder="যেমন ডিজিটাল, স্মার্ট" onChange={(v) => patch("connection", { meterType: v })} /></Field>
      </Card>
    </>
  );
}

function BuildingStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const b = f.building, p = f.parapet;
  const h = F.buildingHeightM(f);
  return (
    <>
      <Card title="সিস্টেম">
        <Field label="সিস্টেমের ধরন" need><Choice value={b.systemType} options={F.SYSTEM_TYPES} cols={3} onChange={(v) => patch("building", { systemType: v })} /></Field>
        <Field label="কত kW চাই" need><Num value={b.capacityKw} suffix="kW" onChange={(v) => patch("building", { capacityKw: v })} /></Field>
      </Card>
      <Card title="বাড়ি ও ছাদ">
        <Field label="ছাদের ধরন" need><Choice value={b.roofType} options={F.ROOF_TYPES} onChange={(v) => patch("building", { roofType: v })} /></Field>
        {b.roofType === "RCC" && <Field label="ঢালাইয়ের পুরুত্ব (Roof thickness)" hint="মিমি-তে লিখতে পারেন: যেমন 150mm"><Len value={b.rccThicknessM} units={units} onChange={(v) => patch("building", { rccThicknessM: v })} /></Field>}
        {b.roofType && b.roofType !== "RCC" && <Field label="ছাদের ঢাল (Roof degree)" need><Num value={b.roofDegree} suffix="°" onChange={(v) => patch("building", { roofDegree: v })} /></Field>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="কত তলা" need group><Num name="কত তলা" value={b.floors} step={1} onChange={(v) => patch("building", { floors: v == null ? null : Math.round(v) })} /></Field>
          <Field label="এক তলার উচ্চতা" need><Len value={b.floorHeightM} units={units} onChange={(v) => patch("building", { floorHeightM: v })} /></Field>
        </div>
        {h != null && <p className="rounded-lg bg-slate-50 px-3 py-2 text-[13px]">বাড়ির মোট উচ্চতা ≈ <b>{fmtLen(h, units)}</b></p>}
        <Field label="ছাদে ওঠার পথ"><Choice value={b.roofAccess} options={F.ACCESS} cols={3} onChange={(v) => patch("building", { roofAccess: v })} /></Field>
        <Field label="ছাদের অবস্থা"><Choice value={b.roofCondition} options={F.CONDITION} cols={3} onChange={(v) => patch("building", { roofCondition: v })} /></Field>
        <Field label="ছাদ কি একাধিক উচ্চতায়?" hint="যেমন সিঁড়িঘরের উপর আলাদা ছাদ, বা একটা অংশ উঁচু"><YesNo value={b.multiLevel} onChange={(v) => patch("building", { multiLevel: v })} /></Field>
      </Card>
      <Card title="প্যারাপেট (ছাদের চারপাশের দেওয়াল)">
        <Field label="প্যারাপেট আছে?" need><YesNo value={p.has} onChange={(v) => patch("parapet", { has: v })} /></Field>
        {p.has && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="উচ্চতা" need hint="যেমন 800mm"><Len value={p.heightM} units={units} onChange={(v) => patch("parapet", { heightM: v })} /></Field>
            <Field label="চওড়া (Width)" hint="যেমন 150mm"><Len value={p.widthM} units={units} onChange={(v) => patch("parapet", { widthM: v })} /></Field>
          </div>
        )}
      </Card>
    </>
  );
}

function MiniSketch({ s }: { s: R.RoofSketch }) {
  const pts = R.points(s);
  if (pts.length < 2) return <div className="grid h-40 place-items-center rounded-xl bg-slate-50 text-sm text-muted">এখনও আঁকা হয়নি</div>;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => -p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = Math.max(x1 - x0, y1 - y0) * 0.15 + 0.5;
  const vb = `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`;
  return (
    <svg viewBox={vb} className="h-44 w-full rounded-xl bg-slate-50">
      <polygon points={pts.map((p) => `${p[0]},${-p[1]}`).join(" ")} fill={s.closed ? "#dbeafe" : "none"} stroke="#0f1e45" strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      {s.obstacles.map((o) => <rect key={o.id} x={o.x - o.w / 2} y={-o.y - o.l / 2} width={o.w} height={o.l} fill="#e2e8f0" stroke="#475569" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

function SketchStep({ f, units, open }: { f: F.SurveyForm; units: U; open: () => void }) {
  const s = f.sketch, cl = R.closure(s), est = s.closed ? R.estimatePanels(s) : null;
  const out = R.toSurvey(s);
  return (
    <Card title="ছাদের নকশা" note="জয়স্টিকে দিক, কিপ্যাডে মাপ: কোণাগুলো নিজে থেকেই A, B, C… হবে। চাইলে আঙুলে এঁকে সোজা করে নিতে পারেন।">
      <MiniSketch s={s} />
      {cl && (
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <Row k="ক্ষেত্রফল" v={units === "m" ? `${cl.area.toFixed(1)} m²` : `${Math.round(cl.area / 0.092903)} ft²`} />
          <Row k="দেওয়াল" v={`${out.edges.length}টা`} />
          <Row k="≈ প্যানেল" v={est ? `${est.panels} (${est.kw} kW)` : "—"} />
        </div>
      )}
      {out.edges.length > 0 && <p className="text-[12px] text-muted">{out.edges.map((e) => `${e.label} ${fmtLen(e.lengthM, units)}`).join(" · ")}{out.diagonals.length ? ` · কর্ণ ${out.diagonals.map((d) => `${d.from}${d.to} ${fmtLen(d.lengthM, units)}`).join(", ")}` : ""}</p>}
      {cl && <p className={`rounded-lg px-3 py-2 text-[12px] ${cl.ok === true ? "bg-money-50 text-money-600" : cl.ok === false ? "bg-sun-50 text-sun-600" : "bg-slate-50 text-muted"}`}>{cl.ok === true ? "মাপ মিলে গেছে ✓" : cl.ok === false ? "মাপ মিলছে না: নকশা খুলে একটা কর্ণ মাপুন" : "শেষ দেওয়ালটা মাপলে মিলিয়ে দেখা যাবে"}</p>}
      <button onClick={open} className="w-full rounded-xl bg-sun-400 py-3.5 text-base font-bold text-ink active:bg-sun-500">✎ {s.legs.length ? "নকশা খুলুন" : "নকশা আঁকুন"}</button>
      <p className="text-[11px] text-muted">জলের ট্যাঙ্ক, সিঁড়িঘর, পিলার ইত্যাদি নকশার মধ্যে ‘বাধা’ দিয়ে বসান: প্রতিটার ছবি ‘ছবি ও ভিডিও’ ধাপে চাওয়া হবে।</p>
    </Card>
  );
}

function SiteStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const s = f.site;
  const tank = f.sketch.obstacles.find((o) => o.kind === "TANK"), stair = f.sketch.obstacles.find((o) => o.kind === "STAIR");
  const addShade = () => patch("site", { shade: [...s.shade, { what: "", dir: "দক্ষিণ", distanceM: null, heightM: null }] });
  const setShade = (i: number, v: Partial<F.ShadeItem>) => patch("site", { shade: s.shade.map((x, k) => (k === i ? { ...x, ...v } : x)) });
  return (
    <>
      <Card title="জলের ট্যাঙ্ক ও সিঁড়িঘর" note={tank || stair ? "নকশায় বসানো মাপ থেকে নেওয়া যায়।" : "নকশায় ‘বাধা’ হিসেবে বসালে মাপ নিজে থেকেই আসবে।"}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="ট্যাঙ্কের উচ্চতা"><Len value={s.waterTankHeightM} units={units} onChange={(v) => patch("site", { waterTankHeightM: v })} /></Field>
          <Field label="ট্যাঙ্কের চওড়া"><Len value={s.waterTankWidthM} units={units} onChange={(v) => patch("site", { waterTankWidthM: v })} /></Field>
          <Field label="সিঁড়িঘরের উচ্চতা"><Len value={s.staircaseHeightM} units={units} onChange={(v) => patch("site", { staircaseHeightM: v })} /></Field>
          <Field label="সিঁড়িঘরের চওড়া"><Len value={s.staircaseWidthM} units={units} onChange={(v) => patch("site", { staircaseWidthM: v })} /></Field>
        </div>
        {(tank || stair) && (
          <button className="w-full rounded-xl bg-slate-100 py-2.5 text-sm font-semibold" onClick={() => patch("site", {
            ...(tank ? { waterTankHeightM: tank.h, waterTankWidthM: Math.max(tank.w, tank.l) } : {}),
            ...(stair ? { staircaseHeightM: stair.h, staircaseWidthM: Math.min(stair.w, stair.l) } : {}),
          })}>নকশা থেকে মাপ নিন</button>
        )}
      </Card>
      <Card title="ছায়া" note="চারপাশে উঁচু বাড়ি, গাছ, জলের ট্যাঙ্ক: কোন দিকে, কত দূরে, কত উঁচু।">
        <Field label="ছায়ার বিবরণ (Shadow details)" group>
          <Area value={s.shadowDetails} placeholder="যেমন: দক্ষিণে ৫ মিটার দূরে নারকেল গাছ, বিকেলে ছায়া" onChange={(v) => patch("site", { shadowDetails: v })} />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {["ছায়া নেই", "সকালে একটু ছায়া", "বিকেলে ছায়া", "সারা দিন আংশিক ছায়া"].map((t) => (
              <button key={t} type="button" onClick={() => patch("site", { shadowDetails: t })} className="rounded-full bg-slate-100 px-3 py-1 text-xs">{t}</button>
            ))}
          </div>
        </Field>
        {s.shade.map((x, i) => (
          <div key={i} className="space-y-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <Text value={x.what} placeholder="কী (গাছ / বাড়ি / টাওয়ার)" onChange={(v) => setShade(i, { what: v })} />
              <button type="button" onClick={() => patch("site", { shade: s.shade.filter((_, k) => k !== i) })} className="shrink-0 rounded-lg px-2 text-red-600">✕</button>
            </div>
            <div className="flex flex-wrap gap-1">
              {F.SHADE_DIRS.map((d) => <button key={d} type="button" onClick={() => setShade(i, { dir: d })} className={`rounded-full px-2.5 py-1 text-[11px] ${x.dir === d ? "bg-brand-600 text-white" : "bg-white ring-1 ring-slate-200"}`}>{d}</button>)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="কত দূরে"><Len value={x.distanceM} units={units} onChange={(v) => setShade(i, { distanceM: v })} /></Field>
              <Field label="কত উঁচু"><Len value={x.heightM} units={units} onChange={(v) => setShade(i, { heightM: v })} /></Field>
            </div>
          </div>
        ))}
        <button type="button" onClick={addShade} className="w-full rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">+ ছায়ার কারণ যোগ করুন</button>
      </Card>
    </>
  );
}

function ElectricalStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const e = f.electrical;
  const h = F.buildingHeightM(f);
  return (
    <>
      <Card title="আর্থিং ও লাইটনিং অ্যারেস্টার">
        <Field label="আর্থিং-এর জায়গার মাটি (Earthing surface)" need><Choice value={e.earthingSurface} options={F.EARTHING} cols={4} onChange={(v) => patch("electrical", { earthingSurface: v })} /></Field>
        <Field label="আর্থিং পিট থেকে ইনভার্টারের দূরত্ব"><Len value={e.earthingPitDistanceM} units={units} onChange={(v) => patch("electrical", { earthingPitDistanceM: v })} /></Field>
        <Field label="লাইটনিং অ্যারেস্টার" need><Choice value={e.lightningArrester} options={F.LA} cols={3} onChange={(v) => patch("electrical", { lightningArrester: v })} /></Field>
      </Card>
      <Card title="ডিবি, ইনভার্টার ও কেবল">
        <Field label="ডিবি / মিটার কোথায়"><Text value={e.dbLocation} placeholder="যেমন একতলার সিঁড়ির নিচে" onChange={(v) => patch("electrical", { dbLocation: v })} /></Field>
        <Field label="ডিবি থেকে ছাদের দূরত্ব" need><Len value={e.dbToRoofDistanceM} units={units} onChange={(v) => patch("electrical", { dbToRoofDistanceM: v })} /></Field>
        <Field label="ইনভার্টার কোথায় বসবে"><Text value={e.inverterLocation} placeholder="যেমন সিঁড়িঘরের দেওয়ালে" onChange={(v) => patch("electrical", { inverterLocation: v })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="AC কেবল (ডিবি → ইনভার্টার)" hint={h ? `বাড়ি ≈ ${fmtLen(h, units)} উঁচু` : undefined}><Len value={e.acCableM} units={units} onChange={(v) => patch("electrical", { acCableM: v })} /></Field>
          <Field label="DC কেবল (প্যানেল → ইনভার্টার)"><Len value={e.dcCableM} units={units} onChange={(v) => patch("electrical", { dcCableM: v })} /></Field>
        </div>
      </Card>
    </>
  );
}

function WantsStep({ f, patch, units }: { f: F.SurveyForm; patch: Patch; units: U }) {
  const w = f.wants;
  return (
    <Card title="গ্রাহক কী চান">
      <Field label="কী স্ট্রাকচার লাগবে (Structure required)" need><Choice value={w.structure} options={F.STRUCTURES} onChange={(v) => patch("wants", { structure: v })} /></Field>
      {(w.structure === "MAN_HEIGHT" || w.structure === "ELEVATED" || w.structure === "CUSTOM") && (
        <Field label="স্ট্রাকচার কত উঁচু চান"><Len value={w.structureHeightM} units={units} onChange={(v) => patch("wants", { structureHeightM: v })} /></Field>
      )}
      <Field label="পিএম সূর্য ঘর ভর্তুকি নেবেন?"><YesNo value={w.pmSuryaGhar} onChange={(v) => patch("wants", { pmSuryaGhar: v })} /></Field>
      <Field label="অন্য কথা (নোট)"><Area value={w.notes} placeholder="গ্রাহক যা বললেন, বা ডিজাইনারের জানা দরকার" onChange={(v) => patch("wants", { notes: v })} /></Field>
    </Card>
  );
}

// ------------------------------------------------------------------ photos, documents, videos

const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

function FilesStep({ f, set }: { f: F.SurveyForm; set: (fn: (x: F.SurveyForm) => F.SurveyForm) => void }) {
  const defs = F.slotsFor(f);
  const groups: [F.SlotDef["group"], string, string?][] = [
    ["pverp", "সাইটের ছবি"],
    ["roof", "ছাদ, আকাশ ও কম্পাস", "ছায়া আর দিক বোঝার জন্য"],
    ["obstacle", "বাধার ছবি", "নকশায় বসানো প্রতিটা বাধার একটা করে"],
    ["doc", "কাগজপত্র"],
    ["video", "ভিডিও"],
  ];
  const missing = defs.filter((d) => d.required && !f.files[d.slot]).length;
  return (
    <>
      <p className={`rounded-xl px-3 py-2 text-[13px] ${missing ? "bg-red-50 text-red-700" : "bg-money-50 text-money-600"}`}>{missing ? `${missing}টা দরকারি ছবি / ফাইল বাকি (লাল তারা)` : "সব দরকারি ছবি নেওয়া হয়েছে ✓"}</p>
      {groups.map(([g, title, note]) => {
        const list = defs.filter((d) => d.group === g);
        if (!list.length) return null;
        return (
          <Card key={g} title={title} note={note}>
            <div className={`grid gap-2 ${g === "doc" || g === "video" ? "grid-cols-1" : "grid-cols-2"}`}>
              {list.map((d) => <SlotTile key={d.slot} f={f} d={d} set={set} wide={g === "doc" || g === "video"} />)}
            </div>
          </Card>
        );
      })}
      <p className="text-[11px] text-muted">ছবি ফোনেই ছোটো করে রাখা হয় (লম্বা দিক 2560 px)। ভিডিও যেমন তোলা তেমনই থাকে।</p>
    </>
  );
}

function SlotTile({ f, d, set, wide }: { f: F.SurveyForm; d: F.SlotDef; set: (fn: (x: F.SurveyForm) => F.SurveyForm) => void; wide: boolean }) {
  const meta = f.files[d.slot];
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const key = fileKey(f.id, d.slot);
  useEffect(() => {
    let u: string | null = null, live = true;
    if (meta && d.accept !== "video") getFile(key).then((b) => { if (b && live && b.type.startsWith("image/")) { u = URL.createObjectURL(b); setUrl(u); } }).catch(() => {});
    else setUrl(null);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [key, meta, d.accept]);
  const take = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const blob = d.accept === "photo" || (d.accept === "document" && file.type.startsWith("image/")) ? await shrinkPhoto(file) : file;
      await putFile(key, blob);
      set((x) => ({ ...x, files: { ...x.files, [d.slot]: { name: file.name, type: blob.type || file.type, size: blob.size, at: new Date().toISOString() } } }));
    } catch {
      alert("ফোনে জায়গা নেই বা রাখা গেল না। পুরনো সার্ভে মুছে আবার চেষ্টা করুন।");
    } finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  const drop = async () => {
    if (!confirm(`${d.label}: মুছবেন?`)) return;
    try { await delFile(key); } catch { /* gone */ }
    set((x) => { const files = { ...x.files }; delete files[d.slot]; return { ...x, files }; });
  };
  const accept = d.accept === "photo" ? "image/*" : d.accept === "video" ? "video/*" : "image/*,application/pdf";
  const icon = d.accept === "video" ? "🎬" : d.accept === "document" ? "📄" : "📷";
  return (
    <div className={`overflow-hidden rounded-xl ring-1 ${meta ? "ring-money-500/40" : d.required ? "ring-red-300" : "ring-slate-200"} bg-white`}>
      <input ref={input} type="file" accept={accept} capture={d.accept === "document" ? undefined : "environment"} className="hidden" onChange={(e) => take(e.target.files?.[0])} />
      <button type="button" onClick={() => input.current?.click()} className={`relative flex w-full items-center justify-center bg-slate-50 ${wide ? "h-16 gap-3 px-3 justify-start" : "aspect-[4/3] flex-col"}`}>
        {url ? <img src={url} alt="" className={wide ? "h-12 w-16 rounded object-cover" : "absolute inset-0 h-full w-full object-cover"} />
          : <span className="text-2xl opacity-70">{meta ? (d.accept === "video" ? "🎬✓" : "📄✓") : icon}</span>}
        {wide && <span className="text-left text-[13px] font-semibold">{d.label}{d.required && !meta && <span className="text-red-600"> *</span>}<span className="block text-[11px] font-normal text-muted">{meta ? `${meta.name} · ${kb(meta.size)}` : d.tip ?? d.en}</span></span>}
        {busy && <span className="absolute inset-0 grid place-items-center bg-white/70 text-xs">রাখা হচ্ছে…</span>}
      </button>
      {!wide && (
        <div className="flex items-center gap-1 px-2 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-semibold">{d.label}{d.required && !meta && <span className="text-red-600"> *</span>}</div>
            <div className="truncate text-[10px] text-muted">{meta ? kb(meta.size) : d.tip ?? d.en}</div>
          </div>
          {meta && <button type="button" onClick={drop} className="rounded px-1 text-xs text-red-600" aria-label="মুছুন">✕</button>}
        </div>
      )}
      {wide && meta && <div className="flex justify-end border-t border-slate-100 px-2 py-1"><button type="button" onClick={drop} className="text-xs text-red-600">মুছুন</button></div>}
    </div>
  );
}

// ------------------------------------------------------------------ check and send

function CheckStep({ f, issues, engineer, go, onRemove }: { f: F.SurveyForm; issues: { red: F.Issue[]; orange: F.Issue[] }; engineer: Engineer; go: (k: F.StepKey) => void; onRemove: () => void }) {
  const body = useMemo(() => F.toPayload(f, { id: engineer.id, name: engineer.name, mobile: engineer.mobile }), [f, engineer]);
  const json = JSON.stringify(body, null, 2);
  const stepName = (k: F.StepKey) => F.STEPS.find(([s]) => s === k)?.[1];
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    a.download = `survey-${f.request.enquiryNo}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  return (
    <>
      <Card title="যাচাই">
        {issues.red.length === 0 && issues.orange.length === 0 && <p className="rounded-lg bg-money-50 px-3 py-2 text-sm text-money-600">সব ঠিক আছে ✓</p>}
        {issues.red.length > 0 && (
          <div>
            <div className="text-[13px] font-bold text-red-700">বাকি আছে ({issues.red.length}): এগুলো না হলে পাঠানো যাবে না</div>
            <ul className="mt-1 space-y-1">{issues.red.map((i, k) => <li key={k}><button onClick={() => go(i.step)} className="w-full rounded-lg bg-red-50 px-3 py-2 text-left text-[13px] text-red-800">● {i.text} <span className="text-[11px] text-red-500">· {stepName(i.step)} ›</span></button></li>)}</ul>
          </div>
        )}
        {issues.orange.length > 0 && (
          <div>
            <div className="text-[13px] font-bold text-sun-600">একবার দেখে নিন ({issues.orange.length})</div>
            <ul className="mt-1 space-y-1">{issues.orange.map((i, k) => <li key={k}><button onClick={() => go(i.step)} className="w-full rounded-lg bg-sun-50 px-3 py-2 text-left text-[13px] text-sun-600">▲ {i.text} <span className="text-[11px]">· {stepName(i.step)} ›</span></button></li>)}</ul>
          </div>
        )}
      </Card>
      <Card title="পাঠানো">
        <button disabled className="w-full rounded-xl bg-brand-600 py-3 text-sm font-bold text-white opacity-40">PVERP / পোর্টালে পাঠান</button>
        <p className="text-[12px] text-muted">পরীক্ষার সংস্করণে পাঠানো বন্ধ। আসল অ্যাপে লাল কিছু না থাকলে তবেই পাঠানো যাবে; নেট না থাকলে পরে নিজে থেকে যাবে।</p>
        <details><summary className="text-[13px] font-semibold">যা পাঠানো হবে (JSON)</summary><pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-slate-900 p-2 text-[10px] text-slate-100">{json}</pre></details>
        <div className="flex gap-2">
          <button onClick={download} className="flex-1 rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">JSON ডাউনলোড</button>
          <button onClick={onRemove} className="rounded-xl bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-700">সার্ভে মুছুন</button>
        </div>
      </Card>
    </>
  );
}
