import {
  boundsForRadius,
  isValidLatLon,
  MAX_WORLD_DATA_RADIUS_M,
  type GeoBounds,
  type OSMBuildingFeature,
  type OSMRoadFeature,
  type OSMRoadResponse,
  type WorldDataPoint,
} from "@/lib/sim/world-data";
import { readLimitedResponse } from "@/lib/world-data-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PRIMARY_OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter";
const MAX_UPSTREAM_BYTES = 12 * 1024 * 1024;
const MAX_FEATURES = 3000;
const MAX_GEOMETRY_POINTS = 100_000;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHED_RESPONSES = 16;
const MAX_CACHED_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_UPSTREAM_REQUESTS = 2;

type OverpassElement = {
  type?: string;
  id?: number;
  tags?: Record<string, unknown>;
  geometry?: Array<{ lat?: number; lon?: number }>;
};

type OverpassResponse = {
  elements?: OverpassElement[];
  osm3s?: { timestamp_osm_base?: string };
};

const responseCache = new Map<string, { expiresAt: number; body: OSMRoadResponse }>();
const inFlight = new Map<string, Promise<OSMRoadResponse>>();

function isTagRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeTags(value: unknown): Record<string, string> {
  if (!isTagRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .slice(0, 40),
  );
}

function normalizeGeometry(value: OverpassElement["geometry"]): WorldDataPoint[] {
  if (!Array.isArray(value)) return [];
  const points: WorldDataPoint[] = [];
  for (const point of value) {
    if (
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lon) &&
      point.lat! >= -90 &&
      point.lat! <= 90 &&
      point.lon! >= -180 &&
      point.lon! <= 180
    ) {
      points.push({ latitude: point.lat!, longitude: point.lon! });
    }
  }
  return points;
}

function overpassQuery(origin: { latitude: number; longitude: number }, radiusM: number): string {
  const around = `around:${radiusM},${origin.latitude},${origin.longitude}`;
  const selectors = [
    `way(${around})["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track)$"];`,
    `way(${around})["building"];`,
  ];
  return `[out:json][timeout:20][maxsize:12582912];(${selectors.join("")});out body geom;`;
}

function regionalOverpassEndpoint(origin: { latitude: number; longitude: number }): string {
  const { latitude, longitude } = origin;
  let region = "api-as";
  if (longitude >= 110 && latitude < -5) {
    region = "api-oc";
  } else if (longitude >= -20 && longitude <= 55 && latitude >= -35 && latitude < 35) {
    region = "api-af";
  } else if (longitude >= -30 && longitude <= 45) {
    region = "api";
  } else if (longitude < -30 && longitude > -120 && latitude < 8) {
    region = "api-sa";
  } else if (longitude < -30 && longitude > -120 && latitude < 25) {
    region = "api-ca";
  } else if (longitude < -30) {
    region = "api-na";
  }
  return `https://ovp.dresel.systems/${region}/interpreter`;
}

async function loadRoadData(origin: { latitude: number; longitude: number }, radiusM: number): Promise<OSMRoadResponse> {
  const bounds = boundsForRadius(origin, radiusM);
  let response: Response | null = null;
  let lastFailure: unknown;
  for (const endpoint of [PRIMARY_OVERPASS_ENDPOINT, regionalOverpassEndpoint(origin)]) {
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          "user-agent": "MERIDIAN-Grand-Tour/1.0 (OpenStreetMap world-data client)",
          accept: "application/json",
        },
        body: new URLSearchParams({ data: overpassQuery(origin, radiusM) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok || response.status === 429) break;
      lastFailure = Object.assign(new Error(`Overpass returned HTTP ${response.status}`), {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
      });
    } catch (error) {
      lastFailure = error;
    }
  }
  if (!response?.ok) {
    if (response?.status === 429) {
      throw Object.assign(new Error("Overpass is rate-limited"), {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
      });
    }
    throw lastFailure ?? new Error("No Overpass endpoint responded");
  }

  let payload: OverpassResponse;
  try {
    const bytes = await readLimitedResponse(response, MAX_UPSTREAM_BYTES);
    payload = JSON.parse(new TextDecoder().decode(bytes)) as OverpassResponse;
  } catch {
    throw new Error("Overpass returned an oversized or invalid response");
  }
  if (!Array.isArray(payload.elements)) {
    throw new Error("Overpass response is missing its elements array");
  }

  const roads: OSMRoadFeature[] = [];
  const buildings: OSMBuildingFeature[] = [];
  let pointCount = 0;
  let truncated = false;
  for (const element of payload.elements) {
    if (element.type !== "way" || !Number.isSafeInteger(element.id)) continue;
    const tags = normalizeTags(element.tags);
    const isRoad = typeof tags.highway === "string";
    const isBuilding = typeof tags.building === "string";
    if (!isRoad && !isBuilding) continue;

    const geometry = normalizeGeometry(element.geometry);
    if (geometry.length < (isBuilding ? 3 : 2)) continue;
    if (roads.length + buildings.length >= MAX_FEATURES || pointCount + geometry.length > MAX_GEOMETRY_POINTS) {
      truncated = true;
      break;
    }
    pointCount += geometry.length;
    if (isRoad) roads.push({ id: element.id!, tags, geometry });
    if (isBuilding) buildings.push({ id: element.id!, tags, geometry });
  }

  return {
    ok: true,
    source: "OpenStreetMap",
    attribution: "© OpenStreetMap contributors",
    fetchedAt: new Date().toISOString(),
    osmTimestamp: typeof payload.osm3s?.timestamp_osm_base === "string" ? payload.osm3s.timestamp_osm_base : null,
    bounds,
    roads,
    buildings,
    truncated,
  };
}

function errorResponse(message: string, status: number, retryAfter?: string | null) {
  const headers = new Headers({ "cache-control": "no-store" });
  if (retryAfter && /^\d+$/.test(retryAfter)) headers.set("retry-after", retryAfter);
  return Response.json({ ok: false, error: message }, { status, headers });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawLatitude = url.searchParams.get("lat");
  const rawLongitude = url.searchParams.get("lon");
  const rawRadius = url.searchParams.get("radius");
  if (
    rawLatitude === null ||
    rawLongitude === null ||
    !rawLatitude.trim() ||
    !rawLongitude.trim()
  ) {
    return errorResponse("lat and lon are required", 400);
  }
  const latitude = Number(rawLatitude);
  const longitude = Number(rawLongitude);
  const radiusM = Number(rawRadius ?? "3000");
  const origin = { latitude, longitude };

  if (!isValidLatLon(origin)) {
    return errorResponse("lat and lon must be valid geographic coordinates", 400);
  }
  if (!Number.isFinite(radiusM) || radiusM < 250 || radiusM > MAX_WORLD_DATA_RADIUS_M) {
    return errorResponse(`radius must be between 250 and ${MAX_WORLD_DATA_RADIUS_M} metres`, 400);
  }

  const key = `${latitude.toFixed(4)}:${longitude.toFixed(4)}:${Math.round(radiusM)}`;
  const cached = responseCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(cached.body, {
      headers: { "cache-control": "public, max-age=60, s-maxage=900, stale-while-revalidate=3600" },
    });
  }
  if (cached) responseCache.delete(key);

  let pending = inFlight.get(key);
  if (!pending) {
    if (inFlight.size >= MAX_CONCURRENT_UPSTREAM_REQUESTS) {
      return errorResponse("OpenStreetMap data source is busy; retry shortly", 503, "2");
    }
    pending = loadRoadData(origin, radiusM);
    inFlight.set(key, pending);
  }

  try {
    const body = await pending;
    const bodyBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
    if (bodyBytes <= MAX_CACHED_RESPONSE_BYTES) {
      if (responseCache.size >= MAX_CACHED_RESPONSES) {
        const oldest = responseCache.keys().next().value;
        if (oldest) responseCache.delete(oldest);
      }
      responseCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, body });
    }
    return Response.json(body, {
      headers: { "cache-control": "public, max-age=60, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    const upstreamStatus =
      error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : null;
    const retryAfter =
      error && typeof error === "object" && "retryAfter" in error && typeof error.retryAfter === "string"
        ? error.retryAfter
        : null;
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    console.error("[world-data] OSM fetch failed", error);
    if (upstreamStatus === 429) return errorResponse("OpenStreetMap data source is rate-limited", 503, retryAfter);
    if (isTimeout) return errorResponse("OpenStreetMap data source timed out", 504);
    return errorResponse("OpenStreetMap data source is unavailable", 502);
  } finally {
    if (inFlight.get(key) === pending) inFlight.delete(key);
  }
}
