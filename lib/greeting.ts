// Small time helpers for the dashboard (IST).
import { IST_OFFSET_MIN } from "@/lib/time";

export function greetingFor(d: Date) {
  const h = ((d.getUTCHours() * 60 + d.getUTCMinutes() + IST_OFFSET_MIN) % 1440) / 60;
  return h < 4 ? "Good evening" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
