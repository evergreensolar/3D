"use client";
// The site's saved satellite photo for the 3D viewer (lib/site-photo.ts): downloaded like the model (from R2 with the
// portal as fallback, lib/net/fetchFile.ts), its edge faded into the plain ground, ready to be the ground's texture.
// While the server is still making it, it is asked for a few times, so it appears without a reload.
import { useEffect, useRef, useState } from "react";
import { fetchFile, fileOf } from "@/lib/net/fetchFile";
import type { TilePack } from "@/lib/scene/sitePhoto";
import { GROUND_COLOR } from "@/lib/scene/ground";
import type { SiteGround, SitePhotoView } from "@/lib/site-photo";

const ASK_AFTER_S = [3, 4, 6, 10, 20, 40, 60];

export interface LaidPhoto { sheet: HTMLCanvasElement; across: number; atOrigin: boolean; attribution: string }

export function useSitePhoto(ground: SiteGround | null, start: boolean): { photo: LaidPhoto | null; tiles: SiteGround["tiles"] } {
  const [asked, setAsked] = useState<{ poll: string; photo: SitePhotoView } | null>(null);
  const [laid, setLaid] = useState<(LaidPhoto & { file: string }) | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // a page refresh signs the links afresh: the same photo (or question) is not started again
  const poll = ground?.poll ?? null, pollFile = poll && fileOf(poll);
  const known = ground?.photo ?? (asked && asked.poll === pollFile ? asked.photo : null);
  const file = known && fileOf(known.url);
  const now = useRef({ poll, known });
  now.current = { poll, known };

  useEffect(() => {
    if (!start || !pollFile || file) return;
    let timer: ReturnType<typeof setTimeout>, on = true, n = 0;
    const next = () => { if (on && n < ASK_AFTER_S.length) timer = setTimeout(ask, ASK_AFTER_S[n++] * 1000); };
    const ask = async () => {
      if (document.hidden) { n--; next(); return; }
      try {
        const r = await fetch(now.current.poll!, { cache: "no-store" });
        if (on && r.status >= 500) { next(); return; } // the server restarts
        const j = r.ok ? ((await r.json()) as { photo: SitePhotoView | null; again: boolean }) : null;
        if (!on || !j) return;
        if (j.photo) setAsked({ poll: pollFile, photo: j.photo });
        else if (j.again) next();
      } catch { next(); } // the connection dropped
    };
    next();
    return () => { on = false; clearTimeout(timer); };
  }, [start, pollFile, file]);

  const atOrigin = !!ground?.atOrigin;
  useEffect(() => {
    if (!start || !file) return;
    const ac = new AbortController(), p = now.current.known!;
    fetchFile(p.url, { signal: ac.signal, tries: 3, stallMs: 20_000 }).then(drawSheet)
      .then((sheet) => { if (!ac.signal.aborted) setLaid({ file, sheet, across: p.across, atOrigin, attribution: p.attribution }); })
      .catch((e) => { if (!ac.signal.aborted) { console.warn("The satellite photo could not be loaded.", (e as Error).message); setFailed(file); } });
    return () => ac.abort();
  }, [start, file, atOrigin]);

  const photo = laid && laid.file === file ? laid : null;
  // live tiles only where no photo is coming in a moment
  return { photo, tiles: photo || (file && failed !== file) ? null : ground?.tiles ?? null };
}

async function picture(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    await new Promise<void>((ok, no) => { img.onload = () => ok(); img.onerror = () => no(new Error("not a picture")); img.src = url; });
    return img;
  } finally { URL.revokeObjectURL(url); }
}

/** The photo on a canvas, round, fading into the plain ground's colour (which the canvas' own edge is). */
async function drawSheet(buf: ArrayBuffer): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas"), c = canvas.getContext("2d")!;
  if (new Uint8Array(buf, 0, 1)[0] === 0x7b) {
    // "{": the map tiles as they are, from a server without an image library
    const pack = JSON.parse(new TextDecoder().decode(buf)) as TilePack;
    const px = Math.min(1536, Math.max(1024, pack.n)), k = px / pack.n;
    canvas.width = canvas.height = px;
    // the bytes stand for themselves: the browser finds out the kind of picture
    const tiles = await Promise.all(pack.tiles.map((t) => picture(new Blob([Uint8Array.from(atob(t.data), (x) => x.charCodeAt(0))]))));
    // whole pixels, so no line shows between two tiles
    pack.tiles.forEach((t, i) => {
      const x = Math.round(t.dx * k), y = Math.round(t.dy * k);
      c.drawImage(tiles[i], x, y, Math.round((t.dx + 256) * k) - x, Math.round((t.dy + 256) * k) - y);
    });
  } else {
    const img = await picture(new Blob([buf]));
    canvas.width = canvas.height = img.naturalWidth;
    c.drawImage(img, 0, 0);
  }
  const h = canvas.width / 2, fade = c.createRadialGradient(h, h, h * 0.72, h, h, h * 0.98);
  fade.addColorStop(0, "rgba(0,0,0,1)");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  c.globalCompositeOperation = "destination-in";
  c.fillStyle = fade;
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.globalCompositeOperation = "destination-over";
  c.fillStyle = GROUND_COLOR;
  c.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}
