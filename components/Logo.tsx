export function LogoMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <defs>
        <linearGradient id="lg-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#1d3266" /><stop offset="1" stopColor="#0b1736" /></linearGradient>
        <linearGradient id="lg-sun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffd35c" /><stop offset="1" stopColor="#f5a300" /></linearGradient>
      </defs>
      <rect width="40" height="40" rx="12" fill="url(#lg-sky)" />
      <circle cx="26" cy="14" r="6" fill="url(#lg-sun)" />
      <path d="M8 29l7-9h17l-7 9z" fill="#fff" fillOpacity=".92" />
      <path d="M12 24.5h16M17 20l-4 9M24 20l-4 9" stroke="#0b1736" strokeOpacity=".35" strokeWidth="1.2" />
    </svg>
  );
}

export function Logo({ className = "", subtitle }: { className?: string; subtitle?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark />
      <span className="leading-tight">
        <span className="block text-[15px] font-bold tracking-tight text-ink">Evergreen Solar</span>
        {subtitle && <span className="block text-[11px] font-medium text-muted">{subtitle}</span>}
      </span>
    </span>
  );
}
