// Satellite imagery: Esri World Imagery (free) by default; set MAP_TILE_URL (with {z}/{x}/{y}) and
// MAP_ATTRIBUTION to use another provider.
const TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

export function mapTiles() {
  return { tileUrl: process.env.MAP_TILE_URL || TILE_URL, attribution: process.env.MAP_ATTRIBUTION || "Imagery © Esri, Maxar, Earthstar Geographics" };
}
