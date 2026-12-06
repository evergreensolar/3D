// Design temperatures from the site location: the coldest early morning (for the highest string Voc) and the
// hottest afternoon air temperature (for the lowest Vmp and heat loss). Long-term extremes (IMD normals / record
// lows and highs, rounded) of reference stations, interpolated by distance; hill stations are kept separate by
// also weighting height-like differences through the nearest station. Rounded to whole °C — the designer can edit.

interface Station { name: string; lat: number; lng: number; minC: number; maxC: number }

const STATIONS: Station[] = [
  // West Bengal and neighbours (dense, the company's area)
  { name: "Kolkata", lat: 22.57, lng: 88.36, minC: 8, maxC: 41 },
  { name: "Digha", lat: 21.63, lng: 87.5, minC: 9, maxC: 39 },
  { name: "Haldia", lat: 22.06, lng: 88.07, minC: 9, maxC: 40 },
  { name: "Kharagpur", lat: 22.35, lng: 87.23, minC: 6, maxC: 44 },
  { name: "Bankura", lat: 23.23, lng: 87.07, minC: 5, maxC: 45 },
  { name: "Purulia", lat: 23.33, lng: 86.36, minC: 3, maxC: 46 },
  { name: "Asansol", lat: 23.68, lng: 86.98, minC: 5, maxC: 46 },
  { name: "Bardhaman", lat: 23.24, lng: 87.86, minC: 6, maxC: 44 },
  { name: "Krishnanagar", lat: 23.4, lng: 88.5, minC: 6, maxC: 42 },
  { name: "Berhampore", lat: 24.1, lng: 88.25, minC: 5, maxC: 43 },
  { name: "Malda", lat: 25.0, lng: 88.14, minC: 5, maxC: 42 },
  { name: "Raiganj", lat: 25.62, lng: 88.12, minC: 4, maxC: 40 },
  { name: "Siliguri", lat: 26.72, lng: 88.43, minC: 4, maxC: 37 },
  { name: "Jalpaiguri", lat: 26.52, lng: 88.72, minC: 5, maxC: 37 },
  { name: "Cooch Behar", lat: 26.32, lng: 89.45, minC: 5, maxC: 37 },
  { name: "Darjeeling", lat: 27.04, lng: 88.26, minC: -3, maxC: 26 },
  { name: "Kalimpong", lat: 27.06, lng: 88.47, minC: 1, maxC: 30 },
  { name: "Bhubaneswar", lat: 20.3, lng: 85.82, minC: 10, maxC: 45 },
  { name: "Ranchi", lat: 23.34, lng: 85.31, minC: 2, maxC: 42 },
  { name: "Jamshedpur", lat: 22.8, lng: 86.18, minC: 6, maxC: 46 },
  { name: "Patna", lat: 25.6, lng: 85.1, minC: 3, maxC: 45 },
  { name: "Guwahati", lat: 26.14, lng: 91.74, minC: 6, maxC: 38 },
  { name: "Agartala", lat: 23.83, lng: 91.28, minC: 5, maxC: 38 },
  // rest of India (coarse)
  { name: "Delhi", lat: 28.61, lng: 77.21, minC: 1, maxC: 47 },
  { name: "Lucknow", lat: 26.85, lng: 80.95, minC: 2, maxC: 46 },
  { name: "Jaipur", lat: 26.91, lng: 75.79, minC: 1, maxC: 47 },
  { name: "Ahmedabad", lat: 23.02, lng: 72.57, minC: 5, maxC: 47 },
  { name: "Bhopal", lat: 23.26, lng: 77.41, minC: 3, maxC: 46 },
  { name: "Nagpur", lat: 21.15, lng: 79.09, minC: 5, maxC: 47 },
  { name: "Raipur", lat: 21.25, lng: 81.63, minC: 6, maxC: 46 },
  { name: "Mumbai", lat: 19.07, lng: 72.88, minC: 12, maxC: 40 },
  { name: "Pune", lat: 18.52, lng: 73.86, minC: 5, maxC: 42 },
  { name: "Hyderabad", lat: 17.38, lng: 78.48, minC: 8, maxC: 44 },
  { name: "Visakhapatnam", lat: 17.69, lng: 83.22, minC: 15, maxC: 42 },
  { name: "Bengaluru", lat: 12.97, lng: 77.59, minC: 10, maxC: 38 },
  { name: "Chennai", lat: 13.08, lng: 80.27, minC: 17, maxC: 44 },
  { name: "Kochi", lat: 9.93, lng: 76.27, minC: 20, maxC: 37 },
  { name: "Chandigarh", lat: 30.73, lng: 76.78, minC: 0, maxC: 45 },
  { name: "Shimla", lat: 31.1, lng: 77.17, minC: -4, maxC: 31 },
  { name: "Srinagar", lat: 34.08, lng: 74.8, minC: -10, maxC: 36 },
  { name: "Gangtok", lat: 27.33, lng: 88.61, minC: 0, maxC: 28 },
  { name: "Shillong", lat: 25.58, lng: 91.89, minC: 0, maxC: 30 },
];

const R = 6371;
function km(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Coldest morning and hottest day for the site, with the stations used. */
export function siteExtremes(lat: number, lng: number): { minC: number; maxAmbC: number; from: string } {
  const near = STATIONS.map((s) => ({ s, d: km(lat, lng, s.lat, s.lng) })).sort((a, b) => a.d - b.d).slice(0, 3);
  // very close to a station (or a hill station nearest): use it as is, hills differ too much from the plains
  if (near[0].d < 8 || near[0].s.maxC < 32) return { minC: near[0].s.minC, maxAmbC: near[0].s.maxC, from: `${near[0].s.name} (${Math.round(near[0].d)} km)` };
  const plains = near.filter((x) => x.s.maxC >= 32);
  let w = 0, mn = 0, mx = 0;
  for (const { s, d } of plains) { const k = 1 / (d * d); w += k; mn += s.minC * k; mx += s.maxC * k; }
  return { minC: Math.round(mn / w), maxAmbC: Math.round(mx / w), from: plains.map((x) => `${x.s.name} ${Math.round(x.d)} km`).join(", ") };
}
