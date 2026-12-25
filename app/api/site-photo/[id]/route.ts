import { NextResponse } from "next/server";
import { verify } from "@/lib/storage/sign";
import { sitePhotoNow, sitePhotoTicket } from "@/lib/site-photo";

export const runtime = "nodejs";

/**
 * Asked by an open 3D view while its site's satellite photo is being made: the photo's (signed) link once it is there.
 * The address itself is signed and time-limited like a file link: only a page that shows the model gives it out.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = new URL(req.url).searchParams;
  if (!/^[0-9a-f]{32}$/.test(id) || !verify(sitePhotoTicket(id), Number(q.get("exp")), q.get("sig") ?? "")) {
    return NextResponse.json({ error: "Link expired or invalid" }, { status: 403 });
  }
  return NextResponse.json(await sitePhotoNow(id), { headers: { "cache-control": "no-store" } });
}
