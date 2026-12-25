"use client";
// Small client pieces for the home page: ticking date chip and periodic refresh.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** "Thu, 3 Dec · 10:42 AM IST" chip that ticks. */
export function ClockChip() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const t = setInterval(() => setNow(new Date()), 15000); return () => clearInterval(t); }, []);
  const text = now ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(now) + " IST" : " ";
  return <span className="chip bg-white text-ink ring-black/5 shadow-[0_4px_14px_rgba(20,30,60,0.05)]"><i className="h-1.5 w-1.5 rounded-full bg-sun-500 breathe" />{text}</span>;
}

/** Re-fetch server data every few seconds so the activity feed and counts stay current. */
export function AutoRefresh({ ms = 45000 }: { ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, ms);
    return () => clearInterval(t);
  }, [router, ms]);
  return null;
}

/** The India time as plain text ("Fri, 25 Dec, 2:46 pm IST"), ticking: the phone menu's header. */
export function ClockText() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const t = setInterval(() => setNow(new Date()), 15000); return () => clearInterval(t); }, []);
  return <>{now ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(now) + " IST" : "\u00a0"}</>;
}
