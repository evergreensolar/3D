// Thin-line icon set (1.75 stroke), used inside rounded-square tiles.
const P: Record<string, React.ReactNode> = {
  home: <><path d="M3 11l9-7 9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></>,
  folder: <><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><path d="M16 4.5a3.5 3.5 0 010 7M18 14.8c1.9.8 3.1 2.6 3.5 5.2" /></>,
  layers: <><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  bolt: <><path d="M13 2L4 14h7l-1 8 9-12h-7z" /></>,
  chat: <><path d="M4 5h16v11H8l-4 4z" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.5 2.5L16 9.5" /></>,
  bell: <><path d="M6 16V11a6 6 0 1112 0v5l2 2H4z" /><path d="M10 20a2 2 0 004 0" /></>,
  video: <><rect x="3" y="6" width="13" height="12" rx="3" /><path d="M16 10l5-3v10l-5-3" /></>,
  chart: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>,
  upload: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 002 2h12a2 2 0 002-2v-3" /></>,
  pin: <><path d="M12 21s-7-6-7-11a7 7 0 1114 0c0 5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></>,
  panel: <><path d="M4 18L7 6h13l-3 12z" /><path d="M5.5 12h13M10.5 6l-2 12M15.5 6l-2 12" /></>,
  rupee: <><path d="M7 4h10M7 8h10M7 4c5 0 7 2 7 4s-2 4-7 4l7 8" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></>,
  out: <><path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3" /><path d="M10 17l-5-5 5-5M5 12h11" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  ruler: <><path d="M3 17L17 3l4 4L7 21z" /><path d="M7 13l2 2M10 10l2 2M13 7l2 2" /></>,
  spark: <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
  menu: <><path d="M3.5 7h17M3.5 12h17M3.5 17h17" /></>,
  back: <><path d="M14.5 5.5L8 12l6.5 6.5" /></>,
  next: <><path d="M9.5 5.5L16 12l-6.5 6.5" /></>,
  close: <><path d="M6 6l12 12M18 6L6 18" /></>,
  user: <><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="9.8" r="3.2" fill="currentColor" stroke="none" /><path d="M6.3 18.2c1.1-2.4 3.2-3.7 5.7-3.7s4.6 1.3 5.7 3.7" /></>,
  file: <><path d="M6 3h8l4.5 4.5V21H6z" /><path d="M13.5 3v5h5M9 12.5h6M9 16.5h6" /></>,
  case: <><rect x="3" y="7" width="18" height="13" rx="2.5" /><path d="M8.5 7V5.5A1.5 1.5 0 0110 4h4a1.5 1.5 0 011.5 1.5V7M3 12.5h7M14 12.5h7M10 11.5h4v2.5h-4z" /></>,
  link: <><path d="M10 14a4.5 4.5 0 006.4 0l3-3A4.5 4.5 0 0013 4.6L11.8 5.8" /><path d="M14 10a4.5 4.5 0 00-6.4 0l-3 3A4.5 4.5 0 0011 19.4l1.2-1.2" /></>,
  plug: <><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4" /></>,
  key: <><circle cx="8" cy="15" r="4.5" /><path d="M11.3 11.7L20 3M16 7l3 3M13.5 9.5l2 2" /></>,
  clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" /></>,
};

export function Icon({ name, className = "h-5 w-5" }: { name: keyof typeof P | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {P[name] ?? P.grid}
    </svg>
  );
}

export type Tone = "sun" | "navy" | "money" | "energy" | "meet" | "alert" | "neutral";
const TILE: Record<Tone, string> = {
  sun: "bg-sun-50 text-sun-600", navy: "bg-brand-50 text-brand-600", money: "bg-money-50 text-money-600",
  energy: "bg-energy-50 text-energy-600", meet: "bg-meet-50 text-meet-600", alert: "bg-alert-50 text-alert-600", neutral: "bg-slate-100 text-slate-600",
};
export function IconTile({ name, tone = "neutral", className = "" }: { name: string; tone?: Tone; className?: string }) {
  return <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TILE[tone]} ${className}`}><Icon name={name} className="h-[18px] w-[18px]" /></span>;
}
