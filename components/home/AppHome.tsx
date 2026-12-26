// The top of Home on phones and small tablets (below lg), arranged like the company's mobile app: greeting card,
// "waiting on you", big tiles, scrolling pills, compact report cards, "This month". Only draws what the page has
// already worked out; the desktop header shows the same figures. Styles: app/styles/app-shell.css.
import Link from "next/link";
import { greetingFor } from "@/lib/greeting";
import { formatIST } from "@/lib/time";
import { Icon } from "@/components/ui/Icon";
import { WaitingCard, type WaitingItem } from "./WaitingCard";

export interface HomeLink { href: string; label: string; icon: string; tone?: string; sub?: string; count?: number }
export interface HomeFigure { label: string; value: string; unit?: string; sub?: string; icon: string; tone: string; href: string }

export function SectionHead({ children, count, aside }: { children: React.ReactNode; count?: number; aside?: string }) {
  return (
    <div className="mt-6 mb-2.5 flex items-center gap-2.5">
      <h2 className="evg-section">{children}</h2>
      {count !== undefined && <span className="evg-pill-count" data-tone="money">{count}</span>}
      {aside && <span className="ml-auto text-[13px] text-muted">{aside}</span>}
    </div>
  );
}

export function AppHome({ now, name, role, waiting, tiles, pills, reports = [], month = [] }: {
  now: Date; name: string; role: string;
  waiting: { count: number; items: WaitingItem[]; more?: { href: string; label: string } };
  tiles: HomeLink[]; pills: HomeLink[]; reports?: HomeLink[]; month?: HomeFigure[];
}) {
  return (
    <div className="lg:hidden" data-app-home>
      <section className="evg-card px-[18px] pt-4 pb-[18px]">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-[14px] font-medium text-muted">{formatIST(now, { weekday: "long", day: "numeric", month: "long" })}</p>
          <span className="evg-role"><Icon name="case" className="h-4 w-4" />{role}</span>
        </div>
        <h1 className="mt-2 text-[22px] leading-tight font-bold tracking-tight text-ink">{greetingFor(now)}, {name.split(/\s+/)[0]}</h1>
      </section>

      <WaitingCard {...waiting} />

      <nav aria-label="Main sections" className="mt-3.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <Link key={t.href} href={t.href} className="evg-card evg-tile">
            <span className="evg-round evg-round-lg" data-tone={t.tone}><Icon name={t.icon} className="h-6 w-6" /></span>
            <span className="mt-auto block pt-3 text-[14.5px] font-bold text-ink">{t.label}</span>
          </Link>
        ))}
      </nav>

      <SectionHead aside="Tap to open">Sections</SectionHead>
      <nav aria-label="Sections" className="evg-pills">
        {pills.map((t) => (
          <Link key={t.href + t.label} href={t.href} className="evg-card evg-pill">
            <Icon name={t.icon} className="h-5 w-5 text-brand-600" />{t.label}{t.count !== undefined && <span className="evg-pill-count">{t.count}</span>}
          </Link>
        ))}
      </nav>

      {reports.length > 0 && <SectionHead count={reports.length}>Reports</SectionHead>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {reports.map((t) => (
          <Link key={t.href + t.label} href={t.href} className="evg-card evg-report">
            <span className="evg-round" data-tone={t.tone}><Icon name={t.icon} className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] leading-snug font-bold text-ink">{t.label}</span>
              {t.sub && <span className="block text-[12.5px] leading-snug text-muted">{t.sub}</span>}
            </span>
          </Link>
        ))}
      </div>

      {month.length > 0 && <SectionHead>This month</SectionHead>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {month.map((f) => (
          <Link key={f.label} href={f.href} className="evg-card block px-4 py-3.5">
            <span className="flex items-center justify-between gap-2">
              <span className="min-w-0 text-[13px] leading-snug text-muted">{f.label}</span>
              <span className="evg-square" data-tone={f.tone}><Icon name={f.icon} className="h-[18px] w-[18px]" /></span>
            </span>
            <span className="num mt-2 block truncate text-[26px] leading-tight font-bold text-ink">{f.value}{f.unit && <span className="ml-1 text-[13px] font-semibold text-muted">{f.unit}</span>}</span>
            {f.sub && <span className="block text-[12.5px] leading-snug text-muted">{f.sub}</span>}
          </Link>
        ))}
      </div>
    </div>
  );
}
