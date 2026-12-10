/// <reference lib="webworker" />
import {
  boundsForRadius,
  isValidLatLon,
  MAX_WORLD_DATA_RADIUS_M,
  mercatorTilesForBounds,
  type OSMRoadResponse,
  type SatelliteTile,
  type TerrariumTile,
  type WorldDataRegion,
} from "@/lib/sim/world-data";
import type { LatLon } from "@/lib/sim/geo";

type LoadRequest = {
  type: "load";
  id: number;
  origin: LatLon;
  radiusM: number;
};

type CancelRequest = {
  type: "cancel";
  id: number;
};

type WorkerRequest = LoadRequest | CancelRequest;

type WorkerResponse = {
  id: number;
  region?: WorldDataRegion;
  error?: string;
};

type CacheEntry = {
  key: string;
  expiresAt: number;
  sizeBytes: number;
  value: unknown;
};

const DB_NAME = "meridian-world-data";
const STORE_NAME = "providers";
const DEM_ZOOM = 13;
const SATELLITE_ZOOM = 14;
const MAX_DEM_TILES = 64;
const MAX_SATELLITE_TILES = 64;
const MAX_CACHE_RECORDS = 128;
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
const DEM_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const OSM_CACHE_MS = 15 * 60 * 1000;
const SATELLITE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PNG_BYTES = 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const ctx = self as unknown as DedicatedWorkerGlobalScope;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let cacheDisabled = false;
let cacheWarningLogged = false;
let activeRequestId = 0;
let activeController: AbortController | null = null;

function warnCache(error: unknown) {
  if (cacheWarningLogged) return;
  cacheWarningLogged = true;
  console.warn("[meridian] world-data cache unavailable; using live providers", error);
}

function openCache(): Promise<IDBDatabase | null> {
  if (cacheDisabled || typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => {
        cacheDisabled = true;
        warnCache(request.error);
        resolve(null);
      };
      request.onblocked = () => {
        cacheDisabled = true;
        warnCache(new Error("World-data cache upgrade was blocked"));
        resolve(null);
      };
    } catch (error) {
      cacheDisabled = true;
      warnCache(error);
      resolve(null);
    }
  });
  return dbPromise;
}

async function readCache<T>(key: string): Promise<T | null> {
  const db = await openCache();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      request.onsuccess = () => {
        const entry = request.result as CacheEntry | undefined;
        if (!entry || entry.expiresAt <= Date.now()) {
          if (entry) {
            try {
              db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(key);
            } catch (error) {
              warnCache(error);
            }
          }
          resolve(null);
          return;
        }
        resolve(entry.value as T);
      };
      request.onerror = () => {
        warnCache(request.error);
        resolve(null);
      };
    } catch (error) {
      warnCache(error);
      resolve(null);
    }
  });
}

async function writeCache(key: string, value: unknown, ttlMs: number): Promise<void> {
  const db = await openCache();
  if (!db) return;
  const imageBytes =
    value && typeof value === "object"
      ? "png" in value && value.png instanceof ArrayBuffer
        ? value.png.byteLength
        : "image" in value && value.image instanceof ArrayBuffer
          ? value.image.byteLength
          : 0
      : 0;
  const sizeBytes = imageBytes || new TextEncoder().encode(JSON.stringify(value)).byteLength;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({
        key,
        expiresAt: Date.now() + ttlMs,
        sizeBytes,
        value,
      } satisfies CacheEntry);
      const entries: CacheEntry[] = [];
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (current) {
          entries.push(current.value as CacheEntry);
          current.continue();
          return;
        }
        let totalBytes = entries.reduce((sum, entry) => sum + (entry.sizeBytes || 0), 0);
        entries.sort((a, b) => a.expiresAt - b.expiresAt);
        while (
          entries.length > MAX_CACHE_RECORDS ||
          totalBytes > MAX_CACHE_BYTES
        ) {
          const oldest = entries.shift();
          if (!oldest) break;
          store.delete(oldest.key);
          totalBytes -= oldest.sizeBytes || 0;
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        warnCache(tx.error);
        resolve();
      };
      tx.onabort = () => {
        warnCache(tx.error);
        resolve();
      };
    } catch (error) {
      warnCache(error);
      resolve();
    }
  });
}

async function loadDemTile(
  tile: { x: number; y: number; z: number },
  signal: AbortSignal,
): Promise<TerrariumTile> {
  const key = `dem:${tile.z}/${tile.x}/${tile.y}`;
  const cached = await readCache<TerrariumTile>(key);
  if (cached) return cached;

  const response = await fetch(
    `${ctx.location.origin}/api/world-data/dem?z=${tile.z}&x=${tile.x}&y=${tile.y}`,
    { signal, cache: "no-store" },
  );
  if (!response.ok) throw new Error(`DEM tile ${tile.z}/${tile.x}/${tile.y} returned HTTP ${response.status}`);
  if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("image/png")) {
    throw new Error(`DEM tile ${tile.z}/${tile.x}/${tile.y} was not a PNG image`);
  }
  const png = await response.arrayBuffer();
  if (png.byteLength < PNG_SIGNATURE.length || png.byteLength > MAX_PNG_BYTES) {
    throw new Error(`DEM tile ${tile.z}/${tile.x}/${tile.y} has an invalid size`);
  }
  const signature = new Uint8Array(png, 0, PNG_SIGNATURE.length);
  if (PNG_SIGNATURE.some((byte, index) => signature[index] !== byte)) {
    throw new Error(`DEM tile ${tile.z}/${tile.x}/${tile.y} has an invalid PNG signature`);
  }

  const value: TerrariumTile = {
    ...tile,
    png,
    source: response.headers.get("x-world-data-source") ?? "AWS Terrarium DEM",
    attribution: response.headers.get("x-world-data-attribution") ?? "Elevation data: Mapzen terrain",
  };
  await writeCache(key, value, DEM_CACHE_MS);
  return value;
}

async function loadSatelliteTile(
  tile: { x: number; y: number; z: number },
  signal: AbortSignal,
): Promise<SatelliteTile> {
  const key = `satellite:${tile.z}/${tile.x}/${tile.y}`;
  const cached = await readCache<SatelliteTile>(key);
  if (cached) return cached;

  const response = await fetch(
    `${ctx.location.origin}/api/world-data/imagery?z=${tile.z}&x=${tile.x}&y=${tile.y}`,
    { signal, cache: "no-store" },
  );
  if (!response.ok) throw new Error(`Satellite imagery tile ${tile.z}/${tile.x}/${tile.y} returned HTTP ${response.status}`);
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
    throw new Error(`Satellite imagery tile ${tile.z}/${tile.x}/${tile.y} has an invalid image type`);
  }
  const image = await response.arrayBuffer();
  if (image.byteLength < 16 || image.byteLength > 2 * 1024 * 1024) {
    throw new Error(`Satellite imagery tile ${tile.z}/${tile.x}/${tile.y} has an invalid size`);
  }

  const value: SatelliteTile = {
    ...tile,
    image,
    contentType,
    source: response.headers.get("x-world-data-source") ?? "Satellite imagery",
    attribution: response.headers.get("x-world-data-attribution") ?? "Imagery provider attribution unavailable",
  };
  await writeCache(key, value, SATELLITE_CACHE_MS);
  return value;
}

function isOSMRoadResponse(value: unknown): value is OSMRoadResponse {
  if (!value || typeof value !== "object") return false;
  const response = value as Partial<OSMRoadResponse>;
  return (
    response.ok === true &&
    response.source === "OpenStreetMap" &&
    Array.isArray(response.roads) &&
    Array.isArray(response.buildings)
  );
}

async function loadOsm(origin: LatLon, radiusM: number, signal: AbortSignal): Promise<OSMRoadResponse> {
  const key = `osm:${origin.latitude.toFixed(4)}:${origin.longitude.toFixed(4)}:${Math.round(radiusM)}`;
  const cached = await readCache<OSMRoadResponse>(key);
  if (cached) return cached;

  const params = new URLSearchParams({
    lat: String(origin.latitude),
    lon: String(origin.longitude),
    radius: String(Math.round(radiusM)),
  });
  const response = await fetch(`${ctx.location.origin}/api/world-data/roads?${params}`, {
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`OpenStreetMap data returned HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!isOSMRoadResponse(value)) throw new Error("OpenStreetMap response has an invalid shape");
  await writeCache(key, value, OSM_CACHE_MS);
  return value;
}

async function mapLimit<T, R>(
  values: T[],
  limit: number,
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, async () => {
      while (next < values.length) {
        const index = next++;
        output[index] = await map(values[index]);
      }
    }),
  );
  return output;
}

async function loadRegion(
  request: LoadRequest,
  signal: AbortSignal,
): Promise<WorldDataRegion> {
  if (!isValidLatLon(request.origin)) throw new RangeError("Invalid geographic origin");
  if (
    !Number.isFinite(request.radiusM) ||
    request.radiusM < 250 ||
    request.radiusM > MAX_WORLD_DATA_RADIUS_M
  ) {
    throw new RangeError(`Radius must be between 250 and ${MAX_WORLD_DATA_RADIUS_M} metres`);
  }

  const bounds = boundsForRadius(request.origin, request.radiusM);
  const tiles = mercatorTilesForBounds(bounds, DEM_ZOOM);
  if (tiles.length > MAX_DEM_TILES) {
    throw new RangeError(`World-data region requires ${tiles.length} DEM tiles; maximum is ${MAX_DEM_TILES}`);
  }
  const errors: string[] = [];
  const satelliteTileCoords = mercatorTilesForBounds(bounds, SATELLITE_ZOOM);
  const [demTiles, satelliteTiles] = await Promise.all([
    mapLimit(tiles, 4, async (tile) => {
      try {
        return await loadDemTile(tile, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        errors.push(error instanceof Error ? error.message : "DEM tile request failed");
        return null;
      }
    }).then((results) => results.filter((tile): tile is TerrariumTile => tile !== null)),
    (async () => {
      if (satelliteTileCoords.length > MAX_SATELLITE_TILES) {
        errors.push(`Satellite imagery region requires ${satelliteTileCoords.length} tiles; maximum is ${MAX_SATELLITE_TILES}`);
        return [];
      }
      return (await mapLimit(satelliteTileCoords, 3, async (tile) => {
        try {
          return await loadSatelliteTile(tile, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          errors.push(error instanceof Error ? error.message : "Satellite imagery request failed");
          return null;
        }
      })).filter((tile): tile is SatelliteTile => tile !== null);
    })(),
  ]);

  let osm: OSMRoadResponse | null = null;
  try {
    osm = await loadOsm(request.origin, request.radiusM, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    errors.push(error instanceof Error ? error.message : "OpenStreetMap request failed");
  }

  if (signal.aborted) throw new DOMException("World-data request cancelled", "AbortError");
  if (demTiles.length === 0 && satelliteTiles.length === 0 && !osm) {
    throw new Error(errors.join("; ") || "No world-data providers returned data");
  }

  return {
    origin: request.origin,
    radiusM: request.radiusM,
    fetchedAt: new Date().toISOString(),
    demTiles,
    satelliteTiles,
    osm,
    errors,
  };
}

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "cancel") {
    if (request.id === activeRequestId) activeController?.abort();
    return;
  }

  activeController?.abort();
  activeRequestId = request.id;
  const controller = new AbortController();
  activeController = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30_000);

  void loadRegion(request, controller.signal)
    .then((region) => {
      if (request.id !== activeRequestId || controller.signal.aborted) return;
      const response: WorkerResponse = { id: request.id, region };
      ctx.postMessage(response, [
        ...region.demTiles.map((tile) => tile.png),
        ...region.satelliteTiles.map((tile) => tile.image),
      ]);
    })
    .catch((error: unknown) => {
      if (request.id !== activeRequestId || (controller.signal.aborted && !timedOut)) return;
      const response: WorkerResponse = {
        id: request.id,
        error: timedOut
          ? "World-data request timed out"
          : error instanceof Error
            ? error.message
            : "World-data request failed",
      };
      ctx.postMessage(response);
    })
    .finally(() => {
      clearTimeout(timeout);
      if (activeRequestId === request.id) activeController = null;
    });
};
