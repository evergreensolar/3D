// Minimal, animated SVG charts: sparkline, ring gauge, bars (current highlighted, latest striped),
// and a time area chart with a NOW marker and a dashed forecast after now.
import type { Tone } from "./Icon";

// --chart-*: the dark phone look (app/styles/app-dark.css); everywhere else the fallback colour
const alpha = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;
const HEX: Record<Tone, string> = { sun: "#f5a300", navy: "var(--chart-navy, #0f1e45)", money: "#16a34a", energy: "#3b82f6", meet: "#8b5cf6", alert: "#f43f5e", neutral: "#94a3b8" };

function smooth(pts: [number, number][]) {
  if (pts.length < 2) return "";
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[Math.max(0, i - 1)], [x1, y1] = pts[i], [x2, y2] = pts[i + 1], [x3, y3] = pts[Math.min(pts.length - 1, i + 2)];
    d += ` C${x1 + (x2 - x0) / 6},${y1 + (y2 - y0) / 6} ${x2 - (x3 - x1) / 6},${y2 - (y3 - y1) / 6} ${x2},${y2}`;
  }
  return d;
}

export function Sparkline({ data, tone = "energy", w = 120, h = 36 }: { data: number[]; tone?: Tone; w?: number; h?: number }) {
  const max = Math.max(...data, 1), min = Math.min(...data, 0);
  const pts = data.map((v, i) => [(i / Math.max(1, data.length - 1)) * w, h - 3 - ((v - min) / (max - min || 1)) * (h - 6)] as [number, number]);
  const id = `sp${tone}${data.length}`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-9 w-28" aria-hidden>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={HEX[tone]} stopOpacity="0.25" /><stop offset="1" stopColor={HEX[tone]} stopOpacity="0" /></linearGradient></defs>
      <path className="area-fade" d={`${smooth(pts)} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} />
      <path className="line-draw" style={{ ["--len" as string]: 400 }} d={smooth(pts)} fill="none" stroke={HEX[tone]} strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

export function Ring({ value, tone = "money", size = 120, label }: { value: number; tone?: Tone; size?: number; label?: string }) {
  const r = 42, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value));
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--chart-grid, #eef1f6)" strokeWidth="10" />
        <circle cx="50" cy="50" r={r} fill="none" stroke={HEX[tone]} strokeWidth="10" strokeLinecap="round" strokeDasharray={c}
          className="ring-sweep" style={{ strokeDashoffset: c * (1 - v / 100), ["--c" as string]: c }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num text-xl font-bold text-ink">{Math.round(v)}<span className="text-[10px] text-muted">%</span></span>
        {label && <span className="text-[10px] text-muted">{label}</span>}
      </div>
    </div>
  );
}

export function Bars({ data, labels, tone = "sun", current, striped, unit = "", h = 150 }: {
  data: number[]; labels: string[]; tone?: Tone; current?: number; striped?: number; unit?: string; h?: number;
}) {
  const max = Math.max(...data, 1);
  return (
    <div className="flex items-end gap-2" style={{ height: h }}>
      {data.map((v, i) => {
        const hi = i === current;
        return (
          <div key={i} className="group flex h-full flex-1 flex-col items-center justify-end gap-1.5">
            <span className={`num text-[11px] font-semibold ${hi ? "text-ink" : "text-transparent group-hover:text-muted"} transition-colors`}>{v.toLocaleString("en-IN", { maximumFractionDigits: 1 })}{unit}</span>
            <div className="bar-grow relative w-full max-w-10 overflow-hidden rounded-t-xl rounded-b-md" style={{ ["--i" as string]: i, height: `${Math.max(4, (v / max) * (h - 40))}px`, background: hi ? `linear-gradient(180deg, ${HEX[tone]}, ${alpha(HEX[tone], 80)})` : alpha(HEX[tone], 20), boxShadow: hi ? `0 8px 18px ${alpha(HEX[tone], 33.33)}` : undefined }}>
              {i === striped && <div className="stripes absolute inset-0" />}
            </div>
            <span className={`text-[11px] ${hi ? "font-semibold text-ink" : "text-muted"}`}>{labels[i]}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Hourly area chart: actual (solid + gradient) until now, forecast (dashed) after, NOW pill. */
export function AreaNow({ hours, actual, forecast, nowHour, tone = "sun", unit = "kW", h = 170, ticks, label = "Actual until now and forecast after" }: {
  hours: number[]; actual: number[]; forecast: number[]; nowHour: number; tone?: Tone; unit?: string; h?: number;
  ticks?: { x: number; label: string }[]; label?: string;
}) {
  const W = 600, H = h, L = 8, B = 22, T = 14;
  const all = [...actual, ...forecast];
  const max = Math.max(...all, 0.1) * 1.15;
  const h0 = hours[0], h1 = hours[hours.length - 1];
  const x = (hr: number) => L + ((hr - h0) / (h1 - h0)) * (W - 2 * L);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const nowIdx = hours.findIndex((hr) => hr > nowHour);
  const cut = nowIdx < 0 ? hours.length : Math.max(1, nowIdx);
  const actPts = hours.slice(0, cut).map((hr, i) => [x(hr), y(actual[i])] as [number, number]);
  const fcPts = hours.slice(cut - 1).map((hr, i) => [x(hr), y(forecast[cut - 1 + i])] as [number, number]);
  const id = `an${tone}`;
  const nx = x(Math.max(h0, Math.min(h1, nowHour)));
  const nowVal = actual[Math.max(0, cut - 1)] ?? 0;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={HEX[tone]} stopOpacity="0.35" /><stop offset="1" stopColor={HEX[tone]} stopOpacity="0" /></linearGradient></defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={L} x2={W - L} y1={T + (H - T - B) * f} y2={T + (H - T - B) * f} stroke="var(--chart-grid, #eef1f6)" />)}
      {actPts.length > 1 && <path className="area-fade" d={`${smooth(actPts)} L${actPts[actPts.length - 1][0]},${H - B} L${actPts[0][0]},${H - B} Z`} fill={`url(#${id})`} />}
      {actPts.length > 1 && <path className="line-draw" style={{ ["--len" as string]: 1400 }} d={smooth(actPts)} fill="none" stroke={HEX[tone]} strokeWidth={3} strokeLinecap="round" />}
      {fcPts.length > 1 && <path d={smooth(fcPts)} fill="none" stroke={HEX[tone]} strokeOpacity={0.55} strokeWidth={2.5} strokeDasharray="6 6" className="area-fade" />}
      {nowHour >= h0 && nowHour <= h1 && (
        <g className="area-fade">
          <line x1={nx} x2={nx} y1={T} y2={H - B} stroke="var(--chart-ink, #0f1e45)" strokeDasharray="3 4" strokeOpacity={0.5} />
          <circle cx={nx} cy={y(nowVal)} r={6} fill="var(--chart-dot, #fff)" stroke={HEX[tone]} strokeWidth={3} />
          <rect x={Math.max(L, Math.min(W - L - 44, nx - 22))} y={T - 12} width={44} height={18} rx={9} fill="var(--chart-tag, #0f1e45)" />
          <text x={Math.max(L, Math.min(W - L - 44, nx - 22)) + 22} y={T + 1} textAnchor="middle" fontSize={10} fontWeight={700} fill="#fff">NOW</text>
          <text x={nx > W - 140 ? nx - 12 : nx + 10} textAnchor={nx > W - 140 ? "end" : "start"} y={y(nowVal) - 12} fontSize={12} fontWeight={700} fill="var(--chart-ink, #0f1e45)">{nowVal.toLocaleString("en-IN", { maximumFractionDigits: nowVal < 10 ? 1 : 0 })} {unit}</text>
        </g>
      )}
      {(ticks ?? [6, 9, 12, 15, 18].map((hr) => ({ x: hr, label: hr === 12 ? "12 PM" : hr < 12 ? `${hr} AM` : `${hr - 12} PM` })))
        .filter((t) => t.x >= h0 && t.x <= h1).map((t) => (
          <text key={t.x} x={x(t.x)} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--chart-tick, #8a94a8)">{t.label}</text>
        ))}
    </svg>
  );
}

/** Liquid fill gauge: water rises to `value`% with a gentle wave. */
export function Liquid({ value, tone = "sun", size = 128, label }: { value: number; tone?: Tone; size?: number; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  const y = 100 - v;
  const wave = (o: number) => `M${-100 + o},${y} q12.5,-5 25,0 t25,0 t25,0 t25,0 t25,0 t25,0 t25,0 t25,0 V110 H${-100 + o} Z`;
  const id = `lq${tone}`;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden>
        <defs>
          <clipPath id={id}><circle cx="50" cy="50" r="44" /></clipPath>
          <linearGradient id={id + "g"} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={HEX[tone]} stopOpacity="0.85" /><stop offset="1" stopColor={HEX[tone]} /></linearGradient>
        </defs>
        <circle cx="50" cy="50" r="48" fill="none" stroke={HEX[tone]} strokeOpacity="0.25" strokeWidth="2" />
        <circle cx="50" cy="50" r="44" fill={alpha(HEX[tone], 7.84)} />
        <g clipPath={`url(#${id})`}>
          <g className="liquid-rise">
            <g className="wave"><path d={wave(0)} fill={HEX[tone]} fillOpacity="0.35" /></g>
            <g className="wave" style={{ animationDuration: "6s", animationDirection: "reverse" }}><path d={wave(12)} fill={`url(#${id}g)`} /></g>
          </g>
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num text-3xl font-bold text-ink drop-shadow-[0_1px_0_rgba(255,255,255,0.8)]">{Math.round(v)}<span className="text-sm">%</span></span>
        {label && <span className="text-[10px] font-semibold text-ink/70">{label}</span>}
      </div>
    </div>
  );
}
