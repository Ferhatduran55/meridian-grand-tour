import type { LatLon } from "@/lib/sim/geo";

export type GeoBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export type WorldDataPoint = {
  latitude: number;
  longitude: number;
};

export type OSMRoadFeature = {
  id: number;
  tags: Record<string, string>;
  geometry: WorldDataPoint[];
};

export type OSMBuildingFeature = {
  id: number;
  tags: Record<string, string>;
  geometry: WorldDataPoint[];
};

export type OSMRoadResponse = {
  ok: true;
  source: "OpenStreetMap";
  attribution: "© OpenStreetMap contributors";
  fetchedAt: string;
  osmTimestamp: string | null;
  bounds: GeoBounds[];
  roads: OSMRoadFeature[];
  buildings: OSMBuildingFeature[];
  truncated: boolean;
};

export type TerrariumTile = {
  x: number;
  y: number;
  z: number;
  png: ArrayBuffer;
  source: string;
  attribution: string;
};

export type SatelliteTile = {
  x: number;
  y: number;
  z: number;
  image: ArrayBuffer;
  contentType: string;
  source: string;
  attribution: string;
};

export type WorldDataRegion = {
  origin: LatLon;
  radiusM: number;
  fetchedAt: string;
  demTiles: TerrariumTile[];
  satelliteTiles: SatelliteTile[];
  osm: OSMRoadResponse | null;
  errors: string[];
};

export const MAX_WORLD_DATA_RADIUS_M = 8000;
export const MAX_MERCATOR_LATITUDE = 85.05112878;
const DEG = Math.PI / 180;

export function isValidLatLon(point: LatLon): boolean {
  return (
    Number.isFinite(point.latitude) &&
    point.latitude >= -90 &&
    point.latitude <= 90 &&
    Number.isFinite(point.longitude) &&
    point.longitude >= -180 &&
    point.longitude <= 180
  );
}

export function boundsForRadius(origin: LatLon, radiusM: number): GeoBounds[] {
  if (!isValidLatLon(origin)) throw new RangeError("Invalid geographic origin");
  if (!Number.isFinite(radiusM) || radiusM < 250 || radiusM > MAX_WORLD_DATA_RADIUS_M) {
    throw new RangeError(`Radius must be between 250 and ${MAX_WORLD_DATA_RADIUS_M} metres`);
  }

  const latDelta = radiusM / 111_320;
  const cosLatitude = Math.max(0.01, Math.cos(origin.latitude * DEG));
  const lonDelta = Math.min(180, radiusM / (111_320 * cosLatitude));
  const south = Math.max(-90, origin.latitude - latDelta);
  const north = Math.min(90, origin.latitude + latDelta);
  const west = origin.longitude - lonDelta;
  const east = origin.longitude + lonDelta;

  if (west < -180) {
    return [
      { south, west: west + 360, north, east: 180 },
      { south, west: -180, north, east },
    ];
  }
  if (east > 180) {
    return [
      { south, west, north, east: 180 },
      { south, west: -180, north, east: east - 360 },
    ];
  }
  return [{ south, west, north, east }];
}

export function terrariumElevation(red: number, green: number, blue: number): number {
  if (![red, green, blue].every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255)) {
    throw new RangeError("Terrarium channels must be integers from 0 to 255");
  }
  return red * 256 + green + blue / 256 - 32768;
}

export function mercatorTile(point: LatLon, zoom: number): { x: number; y: number; z: number } {
  if (!isValidLatLon(point)) throw new RangeError("Invalid geographic point");
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 16) {
    throw new RangeError("Zoom must be an integer from 0 to 16");
  }
  const size = 2 ** zoom;
  const latitude = Math.max(-MAX_MERCATOR_LATITUDE, Math.min(MAX_MERCATOR_LATITUDE, point.latitude));
  const sinLatitude = Math.sin(latitude * DEG);
  const x = Math.floor(((point.longitude + 180) / 360) * size);
  const y = Math.floor(((1 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (2 * Math.PI)) / 2) * size);
  return {
    x: Math.max(0, Math.min(size - 1, x)),
    y: Math.max(0, Math.min(size - 1, y)),
    z: zoom,
  };
}

export function mercatorTilesForBounds(
  bounds: GeoBounds[],
  zoom: number,
): { x: number; y: number; z: number }[] {
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 16) {
    throw new RangeError("Zoom must be an integer from 0 to 16");
  }
  if (bounds.length === 0) throw new RangeError("At least one geographic bound is required");

  const tiles = new Map<string, { x: number; y: number; z: number }>();
  for (const bound of bounds) {
    if (
      ![bound.south, bound.west, bound.north, bound.east].every(Number.isFinite) ||
      bound.south < -90 ||
      bound.north > 90 ||
      bound.south > bound.north ||
      bound.west < -180 ||
      bound.east > 180 ||
      bound.west > bound.east
    ) {
      throw new RangeError("Invalid geographic bounds");
    }

    const northWest = mercatorTile({ latitude: bound.north, longitude: bound.west }, zoom);
    const southEast = mercatorTile({ latitude: bound.south, longitude: bound.east }, zoom);
    const tileCount = (southEast.x - northWest.x + 1) * (southEast.y - northWest.y + 1);
    if (tileCount > 256 || tiles.size + tileCount > 256) {
      throw new RangeError("Bounds cover too many map tiles");
    }
    for (let x = northWest.x; x <= southEast.x; x++) {
      for (let y = northWest.y; y <= southEast.y; y++) {
        tiles.set(`${zoom}/${x}/${y}`, { x, y, z: zoom });
      }
    }
  }

  return [...tiles.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}
