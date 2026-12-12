"use client";
// Small pieces that make the customer pages feel alive: the welcome illustration (a house with panels under a
// moving sun, drawn in SVG so it costs nothing to load) and a number that counts to its new value.
import { useEffect, useId, useRef, useState } from "react";

/** A rooftop solar house at sunrise. Pure SVG + the CSS animations already in globals.css. */
/** The sky of the illustration as a CSS background, for a container the art sits in with `fit="meet"`. */
export const HERO_SKY = "linear-gradient(180deg, #1b3a7a 0%, #4f86d1 55%, #ffd9a0 100%)";

export function HeroArt({ className = "", fit = "slice" }: { className?: string; fit?: "slice" | "meet" }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, ""); // gradient ids unique per copy: a hidden copy's ids would blank the visible one
  return (
    <svg viewBox="0 0 400 240" className={className} role="img" aria-label="Rooftop solar" preserveAspectRatio={fit === "slice" ? "xMidYMid slice" : "xMidYMax meet"}>
      <defs>
        <linearGradient id={`ha-sky${uid}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1b3a7a" /><stop offset="0.55" stopColor="#4f86d1" /><stop offset="1" stopColor="#ffd9a0" /></linearGradient>
        <radialGradient id={`ha-sun${uid}`} cx="0.5" cy="0.5" r="0.5"><stop offset="0" stopColor="#fff6d6" /><stop offset="0.35" stopColor="#ffc233" /><stop offset="1" stopColor="#ffc233" stopOpacity="0" /></radialGradient>
        <linearGradient id={`ha-panel${uid}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2a4f9c" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
        <linearGradient id={`ha-wall${uid}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fbf7ef" /><stop offset="1" stopColor="#e4dccd" /></linearGradient>
        <linearGradient id={`ha-shine${uid}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.55" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <clipPath id={`ha-clip${uid}`}><rect width="148" height="24" /></clipPath>
      </defs>
      {fit === "slice" && <rect width="400" height="240" fill={`url(#ha-sky${uid})`} />}
      {/* sun */}
      <g className="breathe"><circle cx="312" cy="78" r="70" fill={`url(#ha-sun${uid})`} /></g>
      <circle cx="312" cy="78" r="20" fill="#ffe08a" />
      {/* clouds */}
      <g className="drift" fill="#fff" opacity="0.2"><ellipse cx="86" cy="52" rx="38" ry="9" /><ellipse cx="108" cy="45" rx="22" ry="8" /></g>
      <g className="drift" fill="#fff" opacity="0.14" style={{ animationDuration: "13s" }}><ellipse cx="230" cy="34" rx="30" ry="7" /></g>
      {/* far hills and ground */}
      <path d="M0 196 C60 170 120 182 170 174 S300 160 400 184 V240 H0Z" fill="#1c3a2c" opacity="0.55" />
      <path d="M0 210 C90 196 210 204 400 198 V240 H0Z" fill="#234a34" />
      {/* tree */}
      <rect x="62" y="172" width="6" height="34" rx="2" fill="#5b3f27" />
      <circle cx="65" cy="160" r="22" fill="#2f6b3d" /><circle cx="80" cy="170" r="14" fill="#3a7d48" /><circle cx="50" cy="171" r="13" fill="#275933" />
      {/* house */}
      <rect x="128" y="128" width="170" height="80" rx="3" fill={`url(#ha-wall${uid})`} />
      <rect x="122" y="120" width="182" height="10" rx="2" fill="#f7f4ee" />
      <rect x="122" y="164" width="182" height="4" fill="#d9d0c0" />
      {[146, 200, 254].map((x) => <rect key={x} x={x} y={138} width="24" height="20" rx="2" fill="#27405f" stroke="#fff" strokeWidth="2" />)}
      {[146, 254].map((x) => <rect key={x} x={x} y={176} width="24" height="20" rx="2" fill="#27405f" stroke="#fff" strokeWidth="2" />)}
      <rect x="201" y="174" width="22" height="34" rx="2" fill="#7a5232" />
      {/* panels on the roof, tilted to the sun */}
      <g>
        {[0, 1, 2, 3].map((i) => (
          <g key={i} transform={`translate(${140 + i * 38} 96) skewX(-18)`}>
            <rect width="34" height="24" rx="1.5" fill={`url(#ha-panel${uid})`} stroke="#dfe5ee" strokeWidth="1.4" />
            <path d="M11.3 0V24M22.6 0V24M0 8H34M0 16H34" stroke="#9fb3d9" strokeWidth="0.5" opacity="0.7" />
          </g>
        ))}
        {/* a glint sliding over the glass */}
        <g transform="translate(140 96) skewX(-18)" clipPath={`url(#ha-clip${uid})`}><rect className="ha-glint" x="-30" width="26" height="24" fill={`url(#ha-shine${uid})`} /></g>
        {[150, 188, 226, 264].map((x) => <path key={x} d={`M${x} 120V112`} stroke="#aeb6bf" strokeWidth="2" />)}
      </g>
      {/* energy running into the house */}
      <path className="flow" d="M298 108 C318 112 318 150 300 156" fill="none" stroke="#ffc233" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/** The brand mark + name at the left of the customer top bar. `compact` hides the name on phones. */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2 text-sm font-bold text-ink">
      <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 shadow-md">
        <svg viewBox="0 0 24 24" className="h-5 w-5"><circle cx="16.5" cy="7.5" r="4" fill="#ffc233" /><path d="M3 20l3.2-8h9.6l3.2 8z" fill="#fff" opacity=".95" /><path d="M8 12l-1.6 8M12 12v8M16 12l1.6 8M4.4 16h15.2" stroke="#2d4a8a" strokeWidth="1" /></svg>
      </span>
      <span className={compact ? "hidden sm:inline" : ""}>Evergreen Solar</span>
    </span>
  );
}

/** The welcome picture as a rounded card with a line of text on its sky. */
export function HeroCard({ title }: { title: string }) {
  return (
    <div className="relative overflow-hidden rounded-3xl shadow-xl ring-1 ring-black/5">
      <HeroArt className="block h-48 w-full sm:h-56" />
      <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-brand-900/70 to-transparent px-4 pb-8 pt-3 text-white">
        <p className="text-lg font-bold leading-tight drop-shadow">{title}</p>
      </div>
    </div>
  );
}

/** Counts from the last value to the new one (about a third of a second), so price changes are felt, not missed. */
export function AnimatedNumber({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { from.current = value; setShown(value); return; }
    const t0 = performance.now(), dur = 380;
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      const v = Math.round(start + (value - start) * e);
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

export type ArtFacing = "S" | "N" | "E" | "W" | "EW" | "NS";

export interface IntroArtText {
  /** "G+2" … shown beside the building. */
  floors: string;
  /** Compass words: N, S, E, W. */
  dir: Record<"N" | "S" | "E" | "W", string>;
  /** Where the sun is (one line), and what the chosen slope means for the panels. */
  sun?: string;
  verdict?: string;
}

/**
 * The house of the first two questions, drawn to the answers: it grows or shrinks with the floors picked, and with
 * a tin roof it shows which way the roof slopes, the compass sides and where the sun travels — so "north only"
 * and "south only" are seen, not just read. A side view: north (or east) on the left, south (or west) on the right.
 */
export function IntroArt({ floors, roof, facing, text, className = "" }: { floors: number; roof: "RCC" | "TIN" | null; facing: ArtFacing | null; text: IntroArtText; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, ""); // see HeroArt
  const n = Math.min(6, Math.max(1, floors + 1)); // storeys drawn (taller buildings stop at six)
  const sh = Math.min(40, 186 / n); // storey height
  const G = 262, X = 128, W = 144; // ground line, house left edge and width
  const top = G - n * sh;
  // short houses are drawn larger, so a G or G+1 fills the picture like a tall one does
  const zoom = Math.min(1.25, 196 / (n * sh));
  const cx = X + W / 2 + 10;
  const ease = { transition: "transform 520ms cubic-bezier(0.22,1,0.36,1)" } as const;
  const tin = roof === "TIN";
  const ew = facing === "E" || facing === "W" || facing === "EW";
  const gable = facing === "EW" || facing === "NS";
  const toRight = facing === "S" || facing === "W" || !facing; // the low (rain) side
  const rise = 30;
  const D = 20; // depth of the side wall (drawn in perspective)
  // roof line, relative to the top of the wall (y = 0), from x = -8 to W + 8
  const L = -8, R = W + 8, M = W / 2;
  const roofLine = !tin ? "" : gable ? `M${L} 0 L${M} ${-rise} L${R} 0` : toRight ? `M${L} ${-rise} L${R} -2` : `M${L} -2 L${R} ${-rise}`;
  const infill = !tin ? "" : gable ? `M0 0 L${M} ${-rise + 3} L${W} 0Z` : toRight ? `M0 0 L0 ${-rise + 4} L${W} -1 L${W} 0Z` : `M0 0 L0 -1 L${W} ${-rise + 4} L${W} 0Z`;
  const slopeDeg = (Math.atan2(rise - 2, R - L) * 180) / Math.PI, gableDeg = (Math.atan2(rise, M - L) * 180) / Math.PI;
  // panels lying on a slope: [x, y, angle] of the strip's centre
  const strips: [number, number, number][] = !tin ? [] : gable
    ? [[(L + M) / 2, -rise / 2 - 4, -gableDeg], [(M + R) / 2, -rise / 2 - 4, gableDeg]]
    : [[M, -rise / 2 - 5, toRight ? slopeDeg : -slopeDeg]];
  const left = ew ? text.dir.E : text.dir.N, right = ew ? text.dir.W : text.dir.S;
  return (
    <svg viewBox="0 0 400 300" className={className} role="img" aria-label={`${text.floors}${text.verdict ? ` · ${text.verdict}` : ""}`} preserveAspectRatio="xMidYMax meet">
      <defs>
        <radialGradient id={`ia-sun${uid}`} cx="0.5" cy="0.5" r="0.5"><stop offset="0" stopColor="#fff6d6" /><stop offset="0.35" stopColor="#ffc233" /><stop offset="1" stopColor="#ffc233" stopOpacity="0" /></radialGradient>
        <linearGradient id={`ia-panel${uid}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2a4f9c" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
        <linearGradient id={`ia-wall${uid}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fbf7ef" /><stop offset="1" stopColor="#e4dccd" /></linearGradient>
        <linearGradient id={`ia-glass${uid}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7fa3d1" /><stop offset="0.6" stopColor="#2d4f7e" /><stop offset="1" stopColor="#17304f" /></linearGradient>
        <linearGradient id={`ia-side${uid}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#cfc5b1" /><stop offset="1" stopColor="#a99d86" /></linearGradient>
      </defs>
      {/* the sun: over the whole day from east to west (east–west view), or standing to the south */}
      {tin && ew ? (
        <g>
          <path d="M30 236 Q200 -40 370 236" fill="none" stroke="#ffe08a" strokeWidth="1.5" strokeDasharray="3 7" opacity="0.7" />
          <g>
            <circle r="34" fill={`url(#ia-sun${uid})`} /><circle r="11" fill="#ffe08a" />
            <animateMotion dur="9s" repeatCount="indefinite" path="M30 236 Q200 -40 370 236" />
          </g>
        </g>
      ) : (
        <g style={{ ...ease, transform: `translate(${tin ? 338 : 318}px, ${tin ? 70 : 60}px)` }}>
          <g className="breathe"><circle r="60" fill={`url(#ia-sun${uid})`} /></g><circle r="17" fill="#ffe08a" />
        </g>
      )}
      <g className="drift" fill="#fff" opacity="0.2"><ellipse cx="70" cy="60" rx="34" ry="8" /><ellipse cx="90" cy="53" rx="20" ry="7" /></g>
      {/* hills, ground, tree */}
      <path d="M0 244 C70 222 130 232 190 226 S310 214 400 236 V300 H0Z" fill="#1c3a2c" opacity="0.5" />
      <path d="M0 262 H400 V300 H0Z" fill="#234a34" />
      <rect x="50" y="226" width="6" height="36" rx="2" fill="#5b3f27" />
      <circle cx="53" cy="214" r="21" fill="#2f6b3d" /><circle cx="68" cy="224" r="13" fill="#3a7d48" /><circle cx="39" cy="225" r="12" fill="#275933" />
      <g style={{ ...ease, transform: `translate(${cx}px, ${G}px) scale(${zoom}) translate(${-cx}px, ${-G}px)` }}>
      <ellipse cx={X + W / 2 + 10} cy={G + 2} rx={W / 2 + 22} ry="6" fill="#0d2416" opacity="0.35" />
      {/* storeys: each one slides into place; new ones rise in */}
      {Array.from({ length: n }, (_, i) => {
        const wy = sh * 0.24, wh = sh * 0.46; // window top and height inside the storey
        const win = (x: number, k: number) => (
          <g key={k}>
            <rect x={x - 2} y={wy - 2} width="28" height={wh + 4} rx="2" fill="#f3eee4" />
            <rect x={x} y={wy} width="24" height={wh} rx="1.2" fill={`url(#ia-glass${uid})`} />
            <path d={`M${x + 3} ${wy + wh - 3} L${x + 11} ${wy + 3} L${x + 15} ${wy + 3} L${x + 5} ${wy + wh - 3}Z`} fill="#ffffff" opacity="0.22" />
            <path d={`M${x + 12} ${wy} V${wy + wh}`} stroke="#f3eee4" strokeWidth="1.3" />
            <rect x={x - 4} y={wy + wh + 2} width="32" height="2.5" rx="1" fill="#e2d9c8" />
          </g>
        );
        return (
          <g key={i} style={{ ...ease, transform: `translate(${X}px, ${G - (i + 1) * sh}px)` }}>
            <g className="reveal">
              {/* the side wall, in shade: gives the building depth */}
              <path d={`M${W} 0 L${W + D} ${-D * 0.5} L${W + D} ${sh - D * 0.5} L${W} ${sh}Z`} fill={`url(#ia-side${uid})`} />
              <rect width={W} height={sh} fill={`url(#ia-wall${uid})`} />
              {/* floor slab: a lighter lip and a shadow line under it */}
              <rect x="-4" y={sh - 4} width={W + 8} height="4" rx="1" fill="#f1ebdf" />
              <rect x="-4" y={sh} width={W + 8} height="2" fill="#8d8170" opacity="0.35" />
              {i === 0 ? (
                <>
                  {/* shop front: door with a canopy, and the two windows */}
                  <rect x="-2" y={sh * 0.14} width={W + 4} height="3" rx="1.5" fill="#6b5d4a" opacity="0.55" />
                  {win(14, 0)}
                  <rect x="58" y={sh * 0.22} width="22" height={sh * 0.78} rx="1.5" fill="#7a5232" />
                  <rect x="60" y={sh * 0.22 + 3} width="18" height={sh * 0.78 - 3} rx="1" fill="#5c3c22" />
                  {win(98, 2)}
                </>
              ) : (
                [14, 56, 98].map((x, k) => (
                  <g key={k}>
                    {win(x, k)}
                    {/* a balcony with a rail on the middle window */}
                    {k === 1 && (
                      <g>
                        <rect x="50" y={wy + wh + 1} width="40" height="3" rx="1" fill="#f7f3ea" />
                        <path d={`M50 ${wy + wh + 1} V${wy + wh - 9} H90 V${wy + wh + 1}`} fill="none" stroke="#f3eee4" strokeWidth="1.2" />
                        {[56, 62, 68, 74, 80, 86].map((bx) => <path key={bx} d={`M${bx} ${wy + wh - 9} V${wy + wh + 1}`} stroke="#f3eee4" strokeWidth="0.9" />)}
                      </g>
                    )}
                    {/* an air conditioner on the outer window of alternate floors */}
                    {k === 0 && i % 2 === 1 && (
                      <g>
                        <rect x="12" y={wy + wh - 6} width="14" height="7" rx="1" fill="#eef1f4" stroke="#b9c2cc" strokeWidth="0.7" />
                      </g>
                    )}
                  </g>
                ))
              )}
            </g>
          </g>
        );
      })}
      {/* the roof rides on top of the highest storey */}
      <g style={{ ...ease, transform: `translate(${X}px, ${top}px)` }}>
        {tin ? (
          <g key={`t${facing ?? ""}`} className="page-in">
            <path d={infill} fill="#ece5d8" />
            <path d={roofLine} fill="none" stroke="#8fa2b8" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            {facing && strips.map(([x, y, a], k) => (
              <g key={k} transform={`translate(${x} ${y}) rotate(${a})`}>
                <rect x="-30" y="-3.5" width="60" height="7" rx="1.5" fill={`url(#ia-panel${uid})`} stroke="#dfe5ee" strokeWidth="1.2" />
                <path d="M-10 -3.5V3.5M10 -3.5V3.5" stroke="#9fb3d9" strokeWidth="0.8" />
              </g>
            ))}
          </g>
        ) : (
          <g key="rcc" className="page-in">
            <path d={`M${W + 6} -8 L${W + 6 + D} ${-8 - D * 0.5} L${W + 6 + D} ${-D * 0.5} L${W + 6} 0Z`} fill="#b3aa98" />
            <rect x="-6" y="-8" width={W + 12} height="8" rx="2" fill="#f7f4ee" />
            {/* water tank on the roof */}
            <rect x="104" y="-30" width="22" height="20" rx="6" fill="#e9eef2" stroke="#b7c1cb" strokeWidth="1" />
            <rect x="104" y="-30" width="22" height="4" rx="2" fill="#f7f9fb" />
            {[0, 1, 2, 3].map((k) => (
              <g key={k} transform={`translate(${10 + k * 32} -31) skewX(-18)`}>
                <rect width="28" height="20" rx="1.5" fill={`url(#ia-panel${uid})`} stroke="#dfe5ee" strokeWidth="1.3" />
                <path d="M9.3 0V20M18.6 0V20M0 10H28" stroke="#9fb3d9" strokeWidth="0.5" opacity="0.7" />
              </g>
            ))}
            {[18, 50, 82, 114].map((x) => <path key={x} d={`M${x} -8V-12`} stroke="#aeb6bf" strokeWidth="2" />)}
          </g>
        )}
      </g>
      {/* height: a bracket beside the house with the floors picked */}
      <g style={{ ...ease, transform: `translate(${X + W + D + 12}px, ${top}px)` }}>
        <path d={`M0 0 H8 M4 0 V${n * sh} M0 ${n * sh} H8`} stroke="#fff" strokeWidth="1.5" opacity="0.85" fill="none" />
        <g transform={`translate(12 ${(n * sh) / 2 - 11})`}>
          <rect width={Math.max(44, text.floors.length * 9 + 16)} height="22" rx="11" fill="#0f1e45" opacity="0.92" />
          <text x={Math.max(44, text.floors.length * 9 + 16) / 2} y="15.5" textAnchor="middle" fontSize="12" fontWeight="700" fill="#fff">{text.floors}</text>
        </g>
      </g>
      </g>
      {/* compass sides and what the slope means */}
      {tin && (
        <g fontSize="11" fontWeight="700" fill="#fff">
          <g transform="translate(14 272)"><rect width={left.length * 7 + 22} height="20" rx="10" fill="#0f1e45" opacity="0.85" /><text x="11" y="14">← {left}</text></g>
          <g transform={`translate(${386 - (right.length * 7 + 22)} 272)`}><rect width={right.length * 7 + 22} height="20" rx="10" fill="#0f1e45" opacity="0.85" /><text x="11" y="14">{right} →</text></g>
        </g>
      )}
      {tin && facing && text.sun && <text x="200" y="20" textAnchor="middle" fontSize="11" fontWeight="600" fill="#fff" opacity="0.9">☀ {text.sun}</text>}
      {tin && facing && text.verdict && (
        <g key={facing} className="tip-in">
          <rect x="60" y="28" width="280" height="24" rx="12" fill={facing === "N" ? "#b45309" : "#15803d"} opacity="0.95" />
          <text x="200" y="44.5" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#fff">{text.verdict}</text>
        </g>
      )}
    </svg>
  );
}
