"use client";
// Isometric rooftop scene on a sky gradient: house with solar rows, inverter, grid pole, tree,
// animated energy flow lines, breathing sun, drifting clouds and frosted chips with the work pipeline:
// to design, in progress, waiting for approval, approved.
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { CountUp } from "@/components/ui/CountUp";

const W = 800, H = 430, S = 30, CX = 360, CY = 205;
const C = Math.cos(Math.PI / 6), N = Math.sin(Math.PI / 6);
const iso = (x: number, y: number, z: number): [number, number] => [CX + (x - y) * C * S, CY + (x + y) * N * S - z * S];
const poly = (pts: [number, number, number][]) => pts.map((p) => iso(...p).join(",")).join(" ");
const pct = (x: number, y: number, z: number) => { const [a, b] = iso(x, y, z); return { left: `${(a / W) * 100}%`, top: `${(b / H) * 100}%` }; };
const path = (...pts: [number, number, number][]) => "M" + pts.map((p) => iso(...p).join(",")).join(" L");

const HX = 6, HY = 5, HZ = 3.6; // house size

function Panels() {
  const out: React.ReactNode[] = [];
  [0.5, 1.9, 3.3].forEach((y0, r) => {
    for (let k = 0; k < 5; k++) {
      const x0 = 0.45 + k * 1.03, x1 = x0 + 0.95;
      const back = HZ + 0.75, front = HZ + 0.35, y1 = y0 + 1.15;
      const leg = (x: number, y: number, z: number) => { const a = iso(x, y, HZ), b = iso(x, y, z); return <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#94a3b8" strokeWidth={1.2} />; };
      out.push(
        <g key={`${r}-${k}`} className="pop-in" style={{ ["--i" as string]: r * 5 + k, transformBox: "fill-box", transformOrigin: "center" }}>
          {leg(x0 + 0.1, y1 - 0.1, front)}
          {leg(x1 - 0.1, y0 + 0.1, back)}
          <polygon points={poly([[x0, y0, back], [x1, y0, back], [x1, y1, front], [x0, y1, front]])} fill="url(#pv)" stroke="#c7d2fe" strokeWidth={0.8} />
          <polyline points={poly([[x0, (y0 + y1) / 2, (back + front) / 2], [x1, (y0 + y1) / 2, (back + front) / 2]])} stroke="#fff" strokeOpacity={0.22} strokeWidth={0.8} />
          <polyline points={poly([[(x0 + x1) / 2, y0, back], [(x0 + x1) / 2, y1, front]])} stroke="#fff" strokeOpacity={0.22} strokeWidth={0.8} />
        </g>,
      );
    }
  });
  return <>{out}</>;
}

function Win({ face, a, b, z0, z1 }: { face: "left" | "right"; a: number; b: number; z0: number; z1: number }) {
  const pts: [number, number, number][] = face === "left"
    ? [[a, HY, z0], [b, HY, z0], [b, HY, z1], [a, HY, z1]]
    : [[HX, a, z0], [HX, b, z0], [HX, b, z1], [HX, a, z1]];
  return <polygon points={poly(pts)} fill="url(#glass)" stroke="#fff" strokeWidth={1.5} />;
}

function Flow({ d, color, delay = 0 }: { d: string; color: string; delay?: number }) {
  return (
    <g>
      <path d={d} fill="none" stroke={color} strokeOpacity={0.18} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <path d={d} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="flow" style={{ animationDelay: `${delay}s` }} />
    </g>
  );
}

/** One step of the work pipeline: how many projects are there, and the one to pick up next. */
export interface HeroStage { key: string; label: string; count: number; sub: string; next?: { id: string; name: string } | null; href: string }

const LOOK: Record<string, { icon: string; tone: string; bar: string }> = {
  todo: { icon: "ruler", tone: "text-alert-600 bg-alert-50", bar: "bg-alert-500" },
  ongoing: { icon: "bolt", tone: "text-sun-600 bg-sun-50", bar: "bg-sun-500" },
  approval: { icon: "arrow", tone: "text-energy-600 bg-energy-50", bar: "bg-energy-500" },
  approved: { icon: "shield", tone: "text-money-600 bg-money-50", bar: "bg-money-500" },
};

export function HeroScene({ stages, total }: { stages: HeroStage[]; total: number }) {
  const day = true;
  const at = [pct(-6, 3, 1), pct(6.5, -1.5, HZ + 1.5), pct(12, 1, 2.5), pct(0.5, 7.5, 1.6)];
  const open = stages.filter((s) => s.key !== "approved").reduce((a, s) => a + s.count, 0);

  return (
    <div className={`hero-scene relative h-full overflow-hidden rounded-[28px] bg-gradient-to-b transition-colors duration-700 ${day ? "from-[#d9e8ff] via-[#eef5ff] to-[#fff4dc]" : "from-[#c8d3ec] via-[#e4e9f5] to-[#f3f0ea]"} ring-1 ring-black/5 shadow-[var(--shadow-card)]`}>
      <div className="relative z-10 flex flex-wrap items-start justify-between gap-3 p-5 sm:p-7">
        <div className="max-w-md">
          <p className="eyebrow text-brand-500">Work pipeline · {total} projects</p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-ink sm:text-[28px]">{open ? `${open} rooftop${open > 1 ? "s" : ""} in progress` : "Nothing waiting"}</h2>
          <p className="mt-1 text-sm text-muted">From the first design to the customer&apos;s approval: how many are at each step, and which one to pick up next.</p>
        </div>
        <Link href="/team/projects" className="rounded-full bg-white/70 px-3.5 py-1.5 text-xs font-semibold text-ink ring-1 ring-black/5 backdrop-blur hover:bg-white">All projects →</Link>
      </div>

      <div className="relative -mt-10 sm:-mt-20">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Illustration of a house with a rooftop solar design">
          <defs>
            <radialGradient id="sunglow"><stop offset="0" stopColor="#ffd35c" stopOpacity="0.9" /><stop offset="1" stopColor="#ffd35c" stopOpacity="0" /></radialGradient>
            <linearGradient id="pv" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#3a5aa3" /><stop offset="0.55" stopColor="#14275a" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
            <linearGradient id="wallL" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#eef2f8" /></linearGradient>
            <linearGradient id="wallR" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e3e9f3" /><stop offset="1" stopColor="#d3dbe8" /></linearGradient>
            <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#c9defd" /><stop offset="1" stopColor="#86aee9" /></linearGradient>
            <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e9f4e5" /><stop offset="1" stopColor="#d4e9cc" /></linearGradient>
          </defs>

          <g opacity={day ? 1 : 0.3}>
            <circle cx={660} cy={80} r={95} fill="url(#sunglow)" className="breathe" />
            <circle cx={660} cy={80} r={30} fill="#ffc233" />
          </g>
          <g className="drift"><g fill="#fff"><ellipse cx={130} cy={110} rx={46} ry={15} /><ellipse cx={160} cy={100} rx={30} ry={18} /><ellipse cx={108} cy={104} rx={22} ry={13} /></g></g>
          <g className="drift" style={{ animationDuration: "13s", animationDelay: "-4s" }} opacity={0.85}><g fill="#fff"><ellipse cx={540} cy={150} rx={36} ry={11} /><ellipse cx={562} cy={143} rx={22} ry={12} /></g></g>

          <polygon points={poly([[-4, -3, 0], [12, -3, 0], [12, 10, 0], [-4, 10, 0]])} fill="url(#ground)" />
          <polygon points={poly([[-0.5, -0.5, 0], [HX + 0.7, -0.5, 0], [HX + 0.7, HY + 0.7, 0], [-0.5, HY + 0.7, 0]])} fill="#0f1e45" opacity={0.06} />
          <polygon points={poly([[2.2, HY, 0], [3.0, HY, 0], [3.0, 9.8, 0], [2.2, 9.8, 0]])} fill="#fff" opacity={0.75} />

          {(() => { const a = iso(-1.6, 6.5, 0), b = iso(-1.6, 6.5, 1.6), t = iso(-1.6, 6.5, 2.5); return (
            <g><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#8b6b4a" strokeWidth={5} strokeLinecap="round" />
              <circle cx={t[0]} cy={t[1]} r={30} fill="#86cc88" /><circle cx={t[0] + 17} cy={t[1] + 11} r={19} fill="#63b467" /></g>); })()}

          <polygon points={poly([[0, HY, 0], [HX, HY, 0], [HX, HY, HZ], [0, HY, HZ]])} fill="url(#wallL)" stroke="#dfe5ef" />
          <polygon points={poly([[HX, 0, 0], [HX, HY, 0], [HX, HY, HZ], [HX, 0, HZ]])} fill="url(#wallR)" stroke="#d3dbe8" />
          <polygon points={poly([[0, 0, HZ], [HX, 0, HZ], [HX, HY, HZ], [0, HY, HZ]])} fill="#f6f8fc" stroke="#dfe5ef" />
          <polygon points={poly([[0, HY, HZ], [HX, HY, HZ], [HX, HY, HZ + 0.25], [0, HY, HZ + 0.25]])} fill="#fff" stroke="#e5e9f1" />
          <polygon points={poly([[HX, 0, HZ], [HX, HY, HZ], [HX, HY, HZ + 0.25], [HX, 0, HZ + 0.25]])} fill="#e9eef6" stroke="#dfe5ef" />
          <Win face="left" a={0.6} b={1.8} z0={2.1} z1={3.0} />
          <Win face="left" a={4.0} b={5.3} z0={2.1} z1={3.0} />
          <Win face="left" a={4.0} b={5.3} z0={0.6} z1={1.5} />
          <polygon points={poly([[2.2, HY, 0], [3.0, HY, 0], [3.0, HY, 1.9], [2.2, HY, 1.9]])} fill="#0f1e45" />
          <Win face="right" a={2.2} b={3.2} z0={2.1} z1={3.0} />
          <Win face="right" a={3.7} b={4.6} z0={2.1} z1={3.0} />
          <polygon points={poly([[HX, 0.6, 0.9], [HX, 1.5, 0.9], [HX, 1.5, 1.9], [HX, 0.6, 1.9]])} fill="#fff" stroke="#c3cfea" strokeWidth={1.5} />
          {(() => { const p = iso(HX, 1.05, 1.5); return <circle cx={p[0]} cy={p[1]} r={3} fill="#16a34a" className="breathe" />; })()}

          <Panels />

          {(() => { const a = iso(9.5, 2.5, 0), b = iso(9.5, 2.5, 5), c = iso(9.5, 2.5, 4.6); return (
            <g stroke="#64748b" strokeLinecap="round"><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={4} /><line x1={c[0] - 18} y1={c[1]} x2={c[0] + 18} y2={c[1]} strokeWidth={3} /></g>); })()}

          {day && <>
            <Flow color="#f5a300" d={path([3, 2.5, HZ + 0.6], [HX, 1.05, HZ + 0.6], [HX, 1.05, 1.9])} />
            <Flow color="#16a34a" delay={0.4} d={path([HX, 1.5, 1.2], [HX, HY, 1.2], [3.0, HY, 1.2])} />
            <Flow color="#3b82f6" delay={0.8} d={path([HX, 0.6, 1.4], [8.2, 0.6, 1.4], [9.5, 2.5, 4.6])} />
          </>}
        </svg>

        {stages.map((c, i) => (
          <Link key={c.key} href={c.href} className="glass pop-in absolute hidden w-[190px] -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-2xl px-3 py-2 transition hover:scale-[1.03] md:flex" style={{ ...at[i % at.length], ["--i" as string]: 16 + i * 2 }}>
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${LOOK[c.key]?.tone}`}><Icon name={LOOK[c.key]?.icon ?? "sun"} className="h-4 w-4" /></span>
            <span className="min-w-0">
              <span className="block text-[10px] font-semibold tracking-wide text-muted uppercase">{c.label}</span>
              <span className="num block text-xl leading-tight font-bold text-ink"><CountUp value={c.count} decimals={0} /> <span className="text-[11px] font-semibold text-muted">{c.sub}</span></span>
              {c.next && <span className="block truncate text-[10.5px] text-slate-500">Next: {c.next.name}</span>}
            </span>
          </Link>
        ))}
      </div>
      {/* pipeline bar */}
      <div className="relative z-10 px-5 pb-5 sm:px-7">
        <div className="flex h-2.5 overflow-hidden rounded-full bg-white/70 ring-1 ring-black/5">
          {stages.map((c) => c.count > 0 && <span key={c.key} className={`${LOOK[c.key]?.bar} transition-all`} style={{ width: `${((c.count / Math.max(1, total)) * 100).toFixed(2)}%` }} title={`${c.label}: ${c.count}`} />)}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 md:hidden">
          {stages.map((c) => (
            <Link key={c.key} href={c.href} className="glass flex items-center gap-2 rounded-2xl px-3 py-2">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${LOOK[c.key]?.tone}`}><Icon name={LOOK[c.key]?.icon ?? "sun"} className="h-3.5 w-3.5" /></span>
              <span className="min-w-0">
                <span className="block truncate text-[10px] font-semibold text-muted uppercase">{c.label}</span>
                <span className="num block text-base leading-tight font-bold text-ink">{c.count} <span className="text-[10px] text-muted">{c.sub}</span></span>
              </span>
            </Link>
          ))}
        </div>
        <div className="mt-2 hidden flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted md:flex">
          {stages.map((c) => <span key={c.key} className="flex items-center gap-1.5"><i className={`h-2 w-2 rounded-full ${LOOK[c.key]?.bar}`} />{c.label} {c.count}</span>)}
        </div>
      </div>
    </div>
  );
}
