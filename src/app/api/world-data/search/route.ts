import { readLimitedResponse } from "@/lib/world-data-server";
import type { Place } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NOMINATIM_ENDPOINT =
  process.env.MERIDIAN_NOMINATIM_ENDPOINT ?? "https://nominatim.openstreetmap.org/search";
const MAX_QUERY_LENGTH = 120;
const MAX_UPSTREAM_BYTES = 512 * 1024;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_QUERIES = 64;
const MIN_REQUEST_INTERVAL_MS = 1100;

type NominatimResult = {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  type?: string;
  address?: Record<string, unknown>;
};

const responseCache = new Map<string, { expiresAt: number; places: Place[] }>();
const inFlight = new Map<string, Promise<Place[]>>();
let lastUpstreamRequestAt = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 180) : fallback;
}

function normalizeResults(payload: unknown): Place[] {
  if (!Array.isArray(payload)) throw new Error("Nominatim response is not a result list");
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const item of payload) {
    if (!isRecord(item)) continue;
    const latitude = Number(item.lat);
    const longitude = Number(item.lon);
    if (
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      continue;
    }
    const coordinateKey = `${latitude.toFixed(5)}:${longitude.toFixed(5)}`;
    if (seen.has(coordinateKey)) continue;
    seen.add(coordinateKey);

    const address = isRecord(item.address) ? item.address : {};
    const locality = [address.city, address.town, address.village, address.municipality, address.county]
      .find((value) => typeof value === "string" && value.trim());
    const region = [locality, address.state, address.country]
      .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
      .join(", ");
    const displayName = text(item.display_name, "Selected location");
    const road = text(address.road, text(address.neighbourhood, text(item.name, "Nearby road")));
    places.push({
      name: text(item.name, displayName.split(",")[0] || "Selected location"),
      region: region || "OpenStreetMap location",
      latitude,
      longitude,
      road,
    });
    if (places.length === 6) break;
  }
  return places;
}

async function loadPlaces(query: string): Promise<Place[]> {
  const url = new URL(NOMINATIM_ENDPOINT);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "6");

  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "accept-language": "en",
      "user-agent": "MERIDIAN-Grand-Tour/1.0 (OpenStreetMap place search)",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`Nominatim returned HTTP ${response.status}`), {
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
    });
  }
  const bytes = await readLimitedResponse(response, MAX_UPSTREAM_BYTES);
  return normalizeResults(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
}

function errorResponse(message: string, status: number, retryAfter?: string | null) {
  const headers = new Headers({ "cache-control": "no-store" });
  if (retryAfter && /^\d+$/.test(retryAfter)) headers.set("retry-after", retryAfter);
  return Response.json({ ok: false, error: message }, { status, headers });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > MAX_QUERY_LENGTH) {
    return errorResponse(`q must contain between 2 and ${MAX_QUERY_LENGTH} characters`, 400);
  }

  const key = query.toLocaleLowerCase();
  const cached = responseCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(
      { ok: true, places: cached.places, attribution: "© OpenStreetMap contributors" },
      { headers: { "cache-control": "public, max-age=300, s-maxage=1800" } },
    );
  }
  if (cached) responseCache.delete(key);

  let pending = inFlight.get(key);
  if (!pending) {
    if (Date.now() - lastUpstreamRequestAt < MIN_REQUEST_INTERVAL_MS) {
      return errorResponse("Place search is rate-limited; wait a moment and retry", 429, "1");
    }
    lastUpstreamRequestAt = Date.now();
    pending = loadPlaces(query);
    inFlight.set(key, pending);
  }

  try {
    const places = await pending;
    if (responseCache.size >= MAX_CACHED_QUERIES) {
      const oldest = responseCache.keys().next().value;
      if (oldest) responseCache.delete(oldest);
    }
    responseCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, places });
    return Response.json(
      { ok: true, places, attribution: "© OpenStreetMap contributors" },
      { headers: { "cache-control": "public, max-age=300, s-maxage=1800" } },
    );
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : null;
    const retryAfter =
      error && typeof error === "object" && "retryAfter" in error && typeof error.retryAfter === "string"
        ? error.retryAfter
        : null;
    console.error("[world-data] place search failed", error);
    if (status === 429) return errorResponse("OpenStreetMap place search is rate-limited", 503, retryAfter);
    if (error instanceof Error && error.name === "TimeoutError") {
      return errorResponse("OpenStreetMap place search timed out", 504);
    }
    return errorResponse("OpenStreetMap place search is unavailable", 502);
  } finally {
    if (inFlight.get(key) === pending) inFlight.delete(key);
  }
}
