// Shared building blocks: page header, stat strip, card header, status chips, reveal helper.
import type { Tone } from "./Icon";
import { IconTile } from "./Icon";
import { CountUp } from "./CountUp";

/** Staggered entrance: spread onto any element. */
export const rv = (i: number) => ({ className: "reveal", style: { ["--i" as string]: i } as React.CSSProperties });

const CHIP: Record<Tone, string> = {
  sun: "bg-sun-50 text-sun-600 ring-sun-100", navy: "bg-brand-50 text-brand-600 ring-brand-100", money: "bg-money-50 text-money-600 ring-money-500/15",
  energy: "bg-energy-50 text-energy-600 ring-energy-500/15", meet: "bg-meet-50 text-meet-600 ring-meet-500/15", alert: "bg-alert-50 text-alert-600 ring-alert-500/15",
  neutral: "bg-slate-50 text-slate-600 ring-slate-200",
};
export function Chip({ tone = "neutral", dot, children, className = "" }: { tone?: Tone; dot?: boolean; children: React.ReactNode; className?: string }) {
  return <span className={`chip ${CHIP[tone]} ${className}`}>{dot && <i className="h-1.5 w-1.5 rounded-full bg-current breathe" />}{children}</span>;
}

export function PageHeader({ eyebrow, title, sentence, right }: { eyebrow: string[]; title: React.ReactNode; sentence: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="page-head flex flex-wrap items-end justify-between gap-6">
      <div className="min-w-0 max-w-2xl">
        <div {...rv(0)}><p className="eyebrow">{eyebrow.join(" · ")}</p></div>
        <h1 {...rv(1)} className="reveal mt-2 text-3xl font-bold tracking-tight text-ink sm:text-[40px] sm:leading-[1.1]">{title}</h1>
        <p {...rv(2)} className="reveal mt-2 text-[15px] text-muted">{sentence}</p>
      </div>
      {right && <div {...rv(3)} className="reveal w-full sm:w-auto">{right}</div>}
    </div>
  );
}

export interface Stat { label: string; value: number; unit?: string; decimals?: number; context?: string; tone?: Tone }
export function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <div className={`card grid ${stats.length === 4 ? "grid-cols-4" : "grid-cols-3"} divide-x divide-slate-100 px-1 py-3`}>
      {stats.map((s) => (
        <div key={s.label} className="min-w-0 px-4">
          <div className="truncate text-[11px] font-medium text-muted">{s.label}</div>
          <div className="num mt-0.5 text-2xl font-bold text-ink"><CountUp value={s.value} decimals={s.decimals ?? 0} />{s.unit && <span className="ml-1 text-xs font-semibold text-muted">{s.unit}</span>}</div>
          {s.context && <div className="truncate text-[11px] text-muted">{s.context}</div>}
        </div>
      ))}
    </div>
  );
}

export function CardHead({ icon, tone, title, subtitle, chip }: { icon: string; tone: Tone; title: string; subtitle?: string; chip?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <IconTile name={icon} tone={tone} />
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
      </div>
      {chip}
    </div>
  );
}

/** Big number with unit and context line. */
export function BigNumber({ value, unit, decimals = 0, context, size = "lg" }: { value: number; unit?: string; decimals?: number; context?: React.ReactNode; size?: "lg" | "xl" }) {
  return (
    <div>
      <div className={`num font-bold text-ink ${size === "xl" ? "text-5xl sm:text-6xl" : "text-4xl"}`}>
        <CountUp value={value} decimals={decimals} />{unit && <span className="ml-1.5 text-base font-semibold text-muted">{unit}</span>}
      </div>
      {context && <div className="mt-1 text-xs text-muted">{context}</div>}
    </div>
  );
}

export function Progress({ value, tone = "energy" }: { value: number; tone?: Tone }) {
  const bg: Record<Tone, string> = { sun: "bg-sun-400", navy: "bg-brand-600", money: "bg-money-500", energy: "bg-energy-500", meet: "bg-meet-500", alert: "bg-alert-500", neutral: "bg-slate-400" };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={`bar-grow-x h-full rounded-full ${bg[tone]}`} style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
    </div>
  );
}
