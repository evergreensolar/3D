import { NextResponse } from "next/server";
import { health } from "@/lib/health";

export const dynamic = "force-dynamic";

/** Public and cheap: up time, longest recent pause and memory — no names, no data. */
export function GET() {
  return NextResponse.json(health(), { headers: { "cache-control": "no-store" } });
}
