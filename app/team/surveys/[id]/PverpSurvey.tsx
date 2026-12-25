// PVERP's site survey as a designer's dashboard: a 3D model of the building built from the survey's sizes, the key
// numbers beside it, roof / electrical / survey cards, and the photos and videos. Server component; the 3D model and
// the gallery load in the browser.
import { formatIST } from "@/lib/time";
import type { PverpView } from "@/lib/erp/pverp-view";
import { SiteModel } from "./SiteModel";
import { MediaGallery, type GalleryTab } from "./MediaGallery";

const words = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null);
const when = (s: string | null) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : formatIST(d, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const ft = (v: number | null) => (v == null ? null : `${v} ft`);
const inr = (v: number | null) => (v == null ? null : `₹${v.toLocaleString("en-IN")}`);

function Tile({ value, unit, label, glow }: { value: string; unit?: string; label: string; glow?: string }) {
  return (
    <div className="relative overflow-hidden rounded-2xl bg-white/[0.06] p-3.5 ring-1 ring-white/10 backdrop-blur">
      <div className={`absolute -right-6 -top-6 h-20 w-20 rounded-full blur-2xl ${glow ?? "bg-sun-400/25"}`} />
      <p className="relative text-2xl font-extrabold tracking-tight text-white tabular-nums">{value}{unit && <span className="ml-1 text-sm font-bold text-white/60">{unit}</span>}</p>
      <p className="relative mt-0.5 text-[11px] font-semibold uppercase tracking-wider text-white/55">{label}</p>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string | null | undefined }) {
  if (!v) return null;
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 text-sm last:border-0">
      <dt className="text-muted">{k}</dt>
      <dd className="text-right font-semibold text-ink">{v}</dd>
    </div>
  );
}

function Card({ icon, title, tone, children }: { icon: string; title: string; tone: string; children: React.ReactNode }) {
  return (
    <section className="card card-hover p-5">
      <h3 className="flex items-center gap-2.5 font-bold text-ink">
        <span className={`grid h-9 w-9 place-items-center rounded-xl text-lg shadow-inner ${tone}`}>{icon}</span>{title}
      </h3>
      <dl className="mt-3">{children}</dl>
    </section>
  );
}

/** A length as a bar against the longest of its group. */
function Bars({ items }: { items: [string, number | null, string][] }) {
  const have = items.filter((x): x is [string, number, string] => x[1] != null);
  if (!have.length) return null;
  const max = Math.max(...have.map((x) => x[1]), 1);
  return (
    <div className="mt-3 space-y-2">
      {have.map(([k, v, c]) => (
        <div key={k}>
          <div className="flex justify-between text-xs"><span className="text-muted">{k}</span><b className="text-ink tabular-nums">{v} ft</b></div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-canvas"><div className={`h-full origin-left rounded-full ${c} [animation:grow-x_.9s_var(--ease)_both]`} style={{ width: `${Math.max(6, (v / max) * 100)}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

export function PverpSurvey({ v, linkOk }: { v: PverpView; linkOk: (u: string) => boolean }) {
  const r = v.report, c = v.customer, sv = v.survey, sy = v.system;
  const keep = (xs: { label: string; url: string; kind: GalleryTab["items"][number]["kind"] }[]) => xs.filter((x) => linkOk(x.url));
  const tabs: GalleryTab[] = [
    { key: "photos", title: "Site photos", items: keep(v.media.photos) },
    { key: "videos", title: "Videos", items: keep(v.media.videos) },
    { key: "drawings", title: "Drawings", items: keep(v.media.drawings) },
    { key: "request", title: "With the request", items: keep(v.media.requestPhotos) },
    { key: "docs", title: "Documents", items: keep(v.media.documents) },
    { key: "audio", title: "Audio", items: keep(v.media.audio) },
  ];
  const blocked = Object.values(v.media).flat().length - tabs.reduce((n, t) => n + t.items.length, 0);
  const lat = sv.lat, lng = sv.lng;
  const done = /complete/i.test(sv.status ?? "");
  const la = !!r.la.required && !/^(no|none|not required)$/i.test(r.la.required);
  return (
    <div className="space-y-4">
      {/* hero: the 3D model and the key numbers */}
      <section className="relative overflow-hidden rounded-3xl bg-[radial-gradient(120%_120%_at_0%_0%,#1d3a7a_0%,#0f1e45_45%,#070f26_100%)] p-3 text-white shadow-[0_30px_80px_-30px_rgba(15,30,69,.75)] sm:p-4">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-sun-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 h-72 w-72 rounded-full bg-energy-500/20 blur-3xl" />
        <div className="relative grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <div className="h-[380px] overflow-hidden rounded-2xl ring-1 ring-white/10 sm:h-[480px]">
            <SiteModel data={{
              floors: r.floors, floorHeight: r.floorHeight, area: r.shadowFreeArea, slope: r.slope, parapet: r.parapet, tank: r.tank, stair: r.stair,
              structure: r.structure, kw: sy.kw, la, acLength: r.cable.ac, dcLength: r.cable.dc, earthLength: r.earthing.length,
            }} />
          </div>
          <div className="flex flex-col p-1 sm:p-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${done ? "bg-emerald-400/15 text-emerald-300 ring-1 ring-emerald-400/30" : "bg-sun-400/15 text-sun-300 ring-1 ring-sun-400/30"}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${done ? "bg-emerald-400" : "bg-sun-400"} [animation:breathe_2s_ease-in-out_infinite]`} />
                Survey {words(sv.status) ?? "—"}
              </span>
              {sv.reference && <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white/75">{sv.reference}</span>}
              {v.request.reference && <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white/75">{v.request.reference}</span>}
            </div>
            <h2 className="mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl">{c.name ?? "Customer"}</h2>
            {(c.site ?? sv.place) && <p className="mt-1 text-sm leading-relaxed text-white/70">{c.site ?? sv.place}</p>}
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-bold">
              {sy.type && <span className="rounded-full bg-sun-400 px-2.5 py-1 text-ink">{words(sy.type)}</span>}
              {sy.connection && <span className="rounded-full bg-white/12 px-2.5 py-1">{words(sy.connection)}</span>}
              {c.discom && <span className="rounded-full bg-white/12 px-2.5 py-1">{c.discom}</span>}
              {c.type && <span className="rounded-full bg-white/12 px-2.5 py-1">{words(c.type)}</span>}
              {c.subsidy != null && <span className="rounded-full bg-white/12 px-2.5 py-1">{c.subsidy ? "Subsidy applied" : "No subsidy"}</span>}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <Tile value={sy.kw != null ? String(sy.kw) : "—"} unit="kW" label="System asked" />
              <Tile value={r.shadowFreeArea != null ? r.shadowFreeArea.toLocaleString("en-IN") : "—"} unit="sq ft" label="Shadow-free roof" glow="bg-emerald-400/25" />
              <Tile value={r.floors != null ? String(r.floors) : "—"} unit={r.floorHeight != null ? `× ${r.floorHeight} ft` : undefined} label="Floors" glow="bg-energy-500/30" />
              <Tile value={inr(c.monthlyBill) ?? "—"} unit="/ mo" label="Electricity bill" glow="bg-fuchsia-400/20" />
            </div>
            <ol className="mt-4 space-y-2.5 border-l border-white/15 pl-4 text-xs">
              {([["Asked", v.request.requestedAt, v.request.requestedBy], ["Survey booked", sv.scheduled, null], ["Surveyed", sv.completed, sv.incharge]] as const).filter(([, t]) => t).map(([k, t, who]) => (
                <li key={k} className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-sun-400 ring-4 ring-sun-400/20" />
                  <b className="text-white">{k}</b> <span className="text-white/60">{when(t)}{who ? ` · ${who}` : ""}</span>
                </li>
              ))}
            </ol>
            <div className="mt-auto flex flex-wrap gap-2 pt-4">
              {lat != null && lng != null && (
                <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-white px-3 py-2 text-xs font-bold text-ink shadow hover:bg-sun-50">📍 Open on map</a>
              )}
              {lat != null && lng != null && (
                <a href={`https://www.google.com/maps/@?api=1&map_action=map&center=${lat},${lng}&zoom=20&basemap=satellite`} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white ring-1 ring-white/20 hover:bg-white/20">🛰 Satellite view</a>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* roof / electrical / survey */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card icon="🏠" title="Roof and obstacles" tone="bg-sun-100 text-sun-700">
          <Row k="Roof" v={words(r.roofType)} />
          <Row k="Slope" v={r.slope != null ? `${r.slope}°` : null} />
          <Row k="Structure" v={r.structure} />
          <Row k="Parapet wall" v={r.parapet.h != null ? `${r.parapet.h} ft high${r.parapet.w != null ? ` · ${r.parapet.w} ft thick` : ""}` : null} />
          <Row k="Water tank" v={r.tank.h != null ? `${r.tank.h} ft high${r.tank.w != null ? ` · ${r.tank.w} ft wide` : ""}` : null} />
          <Row k="Staircase room" v={r.stair.h != null ? `${r.stair.h} ft high${r.stair.w != null ? ` · ${r.stair.w} ft wide` : ""}` : null} />
          <Row k="Shade" v={r.shadowDetails} />
          <Bars items={[["Building height", r.floors != null && r.floorHeight != null ? r.floors * r.floorHeight : null, "bg-brand-600"], ["Staircase room", r.stair.h, "bg-sun-500"], ["Water tank", r.tank.h, "bg-energy-500"], ["Parapet", r.parapet.h, "bg-emerald-500"]]} />
        </Card>
        <Card icon="⚡" title="Electrical" tone="bg-energy-50 text-energy-600">
          <Row k="Connection" v={words(sy.connection)} />
          <Row k="Earthing" v={[words(r.earthing.type), r.earthing.surface && `on ${words(r.earthing.surface)?.toLowerCase()}`].filter(Boolean).join(" ") || null} />
          <Row k="Earth strip" v={r.earthing.strip} />
          <Row k="Lightning arrester" v={r.la.required} />
          <Row k="Extend LA" v={r.la.extend} />
          <Bars items={[["AC cable", r.cable.ac, "bg-energy-500"], ["DC cable", r.cable.dc, "bg-sun-500"], ["AC/DC earthing", r.earthing.length, "bg-emerald-500"], ["LA earthing", r.la.cable, "bg-brand-600"], ["Extra cable", r.cable.extra, "bg-slate-400"]]} />
        </Card>
        <Card icon="📋" title="Survey and customer" tone="bg-emerald-50 text-emerald-700">
          <Row k="Site in-charge" v={sv.incharge} />
          <Row k="Survey type" v={words(sv.type)} />
          <Row k="Scheduled" v={when(sv.scheduled)} />
          <Row k="Completed" v={when(sv.completed)} />
          <Row k="Asked by" v={v.request.requestedBy} />
          <Row k="Asked on" v={when(v.request.requestedAt)} />
          <Row k="Mobile" v={c.mobile} />
          <Row k="Email" v={c.email} />
          <Row k="Bill" v={inr(c.monthlyBill) && `${inr(c.monthlyBill)} a month`} />
        </Card>
      </div>

      {(sv.notes || r.remarks || v.request.note || c.info) && (
        <section className="card p-5">
          <h3 className="font-bold text-ink">Notes</h3>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {[["Surveyor's notes", sv.notes], ["Remarks", r.remarks], ["With the request", v.request.note], ["About the customer", c.info]].filter(([, t]) => t).map(([k, t]) => (
              <blockquote key={k} className="rounded-2xl border-l-4 border-sun-400 bg-sun-50/60 px-4 py-3 text-sm whitespace-pre-line text-ink">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-muted">{k}</span>{t}
              </blockquote>
            ))}
          </div>
        </section>
      )}

      {/* photos and videos */}
      <section className="rounded-3xl bg-ink p-4 text-white shadow-[0_24px_60px_-30px_rgba(15,30,69,.8)] sm:p-5">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-lg font-bold">Photos and videos from site</h3>
          <p className="text-[11px] text-white/50">PVERP&apos;s links expire after a few minutes: use “Read again” above if one stops opening.</p>
        </div>
        <MediaGallery tabs={tabs} note={blocked > 0 ? `${blocked} file(s) hidden: their host is not on the PVERP lock list.` : v.filesNote} />
      </section>
    </div>
  );
}
