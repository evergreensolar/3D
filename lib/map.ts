// Satellite imagery: Esri World Imagery (free) by default; set MAP_TILE_URL (with {z}/{x}/{y}) and
// MAP_ATTRIBUTION to use another provider.
const TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const ESRI = "Imagery © Esri, Maxar, Earthstar Geographics";

export function mapTiles() {
  return { tileUrl: process.env.MAP_TILE_URL || TILE_URL, attribution: process.env.MAP_ATTRIBUTION || ESRI };
}
/** Whose imagery it is when a design uses an older capture: those are always Esri's (lib/design/imagery.ts Wayback). */
export const WAYBACK_ATTRIBUTION = ESRI;
