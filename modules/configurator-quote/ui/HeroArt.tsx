"use client";
// Small pieces that make the customer pages feel alive: the welcome illustration (a house with panels under a
// moving sun, drawn in SVG so it costs nothing to load) and a number that counts to its new value.
import { useEffect, useRef, useState } from "react";

/** A rooftop solar house at sunrise. Pure SVG + the CSS animations already in globals.css. */
/** The sky of the illustration as a CSS background, for a container the art sits in with `fit="meet"`. */
export const HERO_SKY = "linear-gradient(180deg, #1b3a7a 0%, #4f86d1 55%, #ffd9a0 100%)";

export function HeroArt({ className = "", fit = "slice" }: { className?: string; fit?: "slice" | "meet" }) {
  return (
    <svg viewBox="0 0 400 240" className={className} role="img" aria-label="Rooftop solar" preserveAspectRatio={fit === "slice" ? "xMidYMid slice" : "xMidYMax meet"}>
      <defs>
        <linearGradient id="ha-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1b3a7a" /><stop offset="0.55" stopColor="#4f86d1" /><stop offset="1" stopColor="#ffd9a0" /></linearGradient>
        <radialGradient id="ha-sun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stopColor="#fff6d6" /><stop offset="0.35" stopColor="#ffc233" /><stop offset="1" stopColor="#ffc233" stopOpacity="0" /></radialGradient>
        <linearGradient id="ha-panel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2a4f9c" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
        <linearGradient id="ha-wall" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fbf7ef" /><stop offset="1" stopColor="#e4dccd" /></linearGradient>
        <linearGradient id="ha-shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.55" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <clipPath id="ha-clip"><rect width="148" height="24" /></clipPath>
      </defs>
      {fit === "slice" && <rect width="400" height="240" fill="url(#ha-sky)" />}
      {/* sun */}
      <g className="breathe"><circle cx="312" cy="78" r="70" fill="url(#ha-sun)" /></g>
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
      <rect x="128" y="128" width="170" height="80" rx="3" fill="url(#ha-wall)" />
      <rect x="122" y="120" width="182" height="10" rx="2" fill="#f7f4ee" />
      <rect x="122" y="164" width="182" height="4" fill="#d9d0c0" />
      {[146, 200, 254].map((x) => <rect key={x} x={x} y={138} width="24" height="20" rx="2" fill="#27405f" stroke="#fff" strokeWidth="2" />)}
      {[146, 254].map((x) => <rect key={x} x={x} y={176} width="24" height="20" rx="2" fill="#27405f" stroke="#fff" strokeWidth="2" />)}
      <rect x="201" y="174" width="22" height="34" rx="2" fill="#7a5232" />
      {/* panels on the roof, tilted to the sun */}
      <g>
        {[0, 1, 2, 3].map((i) => (
          <g key={i} transform={`translate(${140 + i * 38} 96) skewX(-18)`}>
            <rect width="34" height="24" rx="1.5" fill="url(#ha-panel)" stroke="#dfe5ee" strokeWidth="1.4" />
            <path d="M11.3 0V24M22.6 0V24M0 8H34M0 16H34" stroke="#9fb3d9" strokeWidth="0.5" opacity="0.7" />
          </g>
        ))}
        {/* a glint sliding over the glass */}
        <g transform="translate(140 96) skewX(-18)" clipPath="url(#ha-clip)"><rect className="ha-glint" x="-30" width="26" height="24" fill="url(#ha-shine)" /></g>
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
