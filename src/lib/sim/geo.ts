/**
 * WGS84 ↔ local ENU tangent-plane projection.
 * The whole simulation runs in a local East-North-Up frame; geodetic
 * coordinates are only ever used at the network / UI boundary so that
 * players stay aligned anywhere on Earth without float jitter.
 */

export type LatLon = { latitude: number; longitude: number };

const EARTH_RADIUS = 6378137;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Local metres (east, north) → geodetic coordinates. */
export function enuToLatLon(origin: LatLon, east: number, north: number): LatLon {
  const lat0 = origin.latitude * DEG;
  const dLat = (north / EARTH_RADIUS) * RAD;
  const dLon = (east / (EARTH_RADIUS * Math.cos(lat0))) * RAD;
  return { latitude: origin.latitude + dLat, longitude: origin.longitude + dLon };
}

/** Geodetic coordinates → local metres (east, north) relative to origin. */
export function latLonToEnu(origin: LatLon, point: LatLon): { east: number; north: number } {
  const lat0 = origin.latitude * DEG;
  const north = (point.latitude - origin.latitude) * DEG * EARTH_RADIUS;
  const east = (point.longitude - origin.longitude) * DEG * EARTH_RADIUS * Math.cos(lat0);
  return { east, north };
}

export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = (b.latitude - a.latitude) * DEG;
  const dLon = (b.longitude - a.longitude) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * DEG) * Math.cos(b.latitude * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(s))) / 1000;
}

export function formatDms(value: number, axis: "lat" | "lon"): string {
  const hemi = axis === "lat" ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${deg}°${String(min).padStart(2, "0")}′${sec.toFixed(1)}″${hemi}`;
}

export function compassLabel(heading: number): string {
  const points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round((((heading % 360) + 360) % 360) / 45) % 8;
  return points[idx];
}

/** Road names in the local procedural world, resolved from bearing + distance. */
const ROAD_SEEDS = [
  "Meridian Ridge Road",
  "Cape Kanmon Coast Route",
  "Old Quarry Pass",
  "Terrace Valley Highway",
  "Wharf Tunnel Approach",
  "Sundown Ridge Parkway",
  "Windmill Flats Road",
  "Harbour Bridge Link",
];

export function roadNameFor(distanceKm: number): string {
  return ROAD_SEEDS[Math.floor(distanceKm / 3.2) % ROAD_SEEDS.length];
}

export function formatClock(date = new Date()): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
