import { test } from "node:test";
import assert from "node:assert/strict";
import { imageryFor, tilemapUrl, waybackTileUrl } from "@/lib/design/imagery";

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

test("a design's chosen satellite photo: only a whole release number makes a tile URL", () => {
  assert.equal(waybackTileUrl(6543), "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/6543/{z}/{y}/{x}");
  for (const bad of ["6543", 1.5, -2, 0, null, undefined, "https://evil.example/{z}", 1e9]) assert.equal(waybackTileUrl(bad), null);
  assert.equal(imageryFor({ site: { imagery: 6543 } }, ESRI), waybackTileUrl(6543));
  assert.equal(imageryFor({ site: { imagery: "javascript:alert(1)" } }, ESRI), ESRI); // anything else: the portal's map
  assert.equal(imageryFor(null, ESRI), ESRI);
});

test("the deepest-zoom check works for the newest map and for an older capture", () => {
  const u = tilemapUrl(ESRI, 22.5806, 88.3639, 19)!;
  assert.match(u, /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tilemap\/19\/228372\/390833\/1\/1$/);
  const w = tilemapUrl(waybackTileUrl(32246)!, 22.5806, 88.3639, 19)!;
  assert.equal(w, "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/32246/19/228372/390833/1/1");
});
