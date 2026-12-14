// Deepest zoom level that has real satellite imagery at a site. Esri's free World Imagery has zoom 19
// in cities but often stops at 17–18 in towns and villages; deeper tiles are a grey "Map data not yet
// available" image. Asking its tilemap service (free, CORS-enabled) lets the map stop at the last real
// level and simply enlarge it when zooming further.
const cache = new Map<string, Promise<number>>();

export function tileXY(lat: number, lng: number, z: number) {
  const n = 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: Math.floor(((lng + 180) / 360) * n), y: Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n) };
}

/** Tilemap URL for an Esri ArcGIS tile URL, else null (other providers: assume every level exists). */
export function tilemapUrl(tileUrl: string, lat: number, lng: number, z: number): string | null {
  const { x, y } = tileXY(lat, lng, z);
  // a Wayback release (an older capture): its own tilemap
  const w = tileUrl.match(/^(https:\/\/wayback\.maptiles\.arcgis\.com\/arcgis\/rest\/services\/World_Imagery)\/WMTS\/1\.0\.0\/default028mm\/MapServer\/tile\/(\d+)\/\{z\}\/\{y\}\/\{x\}$/);
  if (w) return `${w[1]}/MapServer/tilemap/${w[2]}/${z}/${y}/${x}/1/1`;
  const m = tileUrl.match(/^(https:\/\/[^?]+\/MapServer)\/tile\/\{z\}\/\{y\}\/\{x\}/);
  if (!m) return null;
  return `${m[1]}/tilemap/${z}/${y}/${x}/1/1`;
}

export function maxImageryZoom(tileUrl: string, lat: number, lng: number, max = 20, min = 15): Promise<number> {
  const key = `${tileUrl}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      if (!tilemapUrl(tileUrl, lat, lng, max)) return max;
      for (let z = max; z > min; z--) {
        try {
          const r = await fetch(tilemapUrl(tileUrl, lat, lng, z)!);
          const j = (await r.json()) as { data?: number[] };
          if (j.data?.[0] === 1) return z;
        } catch { return max; } // offline / blocked: behave as before
      }
      return min;
    })());
  }
  return cache.get(key)!;
}

// ---------------------------------------------------------------- older / other captures (Esri World Imagery Wayback)
// Esri keeps every release of World Imagery (free, CORS-enabled). At a site the photo changes only now and then; the
// releases where it changed are the different captures to choose from — a newer one, or an older one that is sharper
// or has no clouds / haze. Each comes with its capture date, resolution and satellite.

const WAYBACK_CONFIG = "https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json";
const WAYBACK = "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery";

/** Tile URL of one Wayback release (a whole number; anything else gives null). */
export function waybackTileUrl(release: unknown): string | null {
  return typeof release === "number" && Number.isInteger(release) && release > 0 && release < 1e7
    ? `${WAYBACK}/WMTS/1.0.0/default028mm/MapServer/tile/${release}/{z}/{y}/{x}` : null;
}
/** The imagery a design was drawn on: its chosen capture, else the portal's map. */
export function imageryFor(d: { site?: { imagery?: unknown } } | null | undefined, fallback: string): string {
  return waybackTileUrl(d?.site?.imagery) ?? fallback;
}

export interface Capture {
  release: number;
  /** When the satellite took the photo (yyyy-mm-dd), if known. */
  date: string | null;
  /** Metres per pixel, if known. */
  res: number | null;
  /** Who / which satellite. */
  source: string | null;
  /** The Wayback release it was published in. */
  published: string;
}

interface Release { num: number; published: string; meta: string }
let releases: Promise<Release[]> | null = null;
function waybackReleases(): Promise<Release[]> {
  releases ??= fetch(WAYBACK_CONFIG).then((r) => r.json()).then((j: Record<string, { itemTitle: string; metadataLayerUrl: string }>) =>
    Object.entries(j).map(([k, v]) => ({ num: Number(k), published: v.itemTitle.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "", meta: v.metadataLayerUrl }))
      .filter((r) => r.published && Number.isInteger(r.num))
      .sort((a, b) => b.published.localeCompare(a.published)))
    .catch((e) => { releases = null; throw e; });
  return releases;
}

async function captureMeta(r: Release, lat: number, lng: number): Promise<Pick<Capture, "date" | "res" | "source">> {
  // layer 4 = the 30 cm level, 5 = 60 cm (where nothing finer exists)
  for (const layer of [4, 5, 6]) {
    try {
      const u = `${r.meta}/${layer}/query?f=json&where=1%3D1&outFields=SRC_DATE2,SRC_DESC,NICE_DESC,SRC_RES&returnGeometry=false`
        + `&geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects`;
      const j = (await (await fetch(u)).json()) as { features?: { attributes: { SRC_DATE2?: number; SRC_DESC?: string; NICE_DESC?: string; SRC_RES?: number } }[] };
      const a = j.features?.[0]?.attributes;
      if (!a) continue;
      return {
        date: typeof a.SRC_DATE2 === "number" ? new Date(a.SRC_DATE2).toISOString().slice(0, 10) : null,
        res: typeof a.SRC_RES === "number" ? a.SRC_RES : null,
        source: [a.NICE_DESC, a.SRC_DESC].filter(Boolean).join(" ") || null,
      };
    } catch { /* try the next level */ }
  }
  return { date: null, res: null, source: null };
}

const captures = new Map<string, Promise<Capture[]>>();
/** The different photos of the site, newest first (at most `limit`). */
export function siteCaptures(lat: number, lng: number, limit = 8, z = 18): Promise<Capture[]> {
  const key = `${lat.toFixed(4)}|${lng.toFixed(4)}|${limit}|${z}`;
  if (!captures.has(key)) {
    const job = (async () => {
      const all = await waybackReleases();
      const { x, y } = tileXY(lat, lng, z);
      const found: Release[] = [];
      let i = 0;
      while (i < all.length && found.length < limit) {
        // the release this tile last changed in, as of release i
        const j = (await (await fetch(`${WAYBACK}/MapServer/tilemap/${all[i].num}/${z}/${y}/${x}`)).json()) as { data?: number[]; select?: number[] };
        if (j.data?.[0] !== 1) break;
        const num = j.select?.[0] ?? all[i].num;
        const k = all.findIndex((r) => r.num === num);
        const r = k >= 0 ? all[k] : all[i];
        if (!found.includes(r)) found.push(r);
        i = (k >= 0 ? k : i) + 1; // look for the photo before this one
      }
      return Promise.all(found.map(async (r) => ({ release: r.num, published: r.published, ...(await captureMeta(r, lat, lng)) })));
    })();
    job.catch(() => captures.delete(key));
    captures.set(key, job);
  }
  return captures.get(key)!;
}
