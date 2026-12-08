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
  const m = tileUrl.match(/^(https:\/\/[^?]+\/MapServer)\/tile\/\{z\}\/\{y\}\/\{x\}/);
  if (!m) return null;
  const { x, y } = tileXY(lat, lng, z);
  return `${m[1]}/tilemap/${z}/${y}/${x}/1/1`;
}

export function maxImageryZoom(tileUrl: string, lat: number, lng: number, max = 19, min = 15): Promise<number> {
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
