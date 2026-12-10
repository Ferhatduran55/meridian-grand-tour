import { haversineKm } from "@/lib/sim/geo";
import type { PlayerRecord, RoomRecord } from "@/lib/types";

/**
 * Spatial interest management for the world server.
 *
 * The globe is partitioned into ~55 km hash cells. Clients only receive
 * high-frequency transform/telemetry payloads for travellers inside their
 * interest radius; everything beyond it is reduced to lightweight lobby
 * metadata (handle, vehicle, coarse region) so discovery stays global
 * while bandwidth stays local.
 */

export const CELL_LAT = 0.5;
export const CELL_LON = 0.5;
export const INTEREST_RADIUS_KM = 45;
export const HITCHHIKE_RADIUS_KM = 25;

export type GeoPoint = { latitude: number; longitude: number };

export function cellKey(latitude: number, longitude: number): string {
  const lat = Math.floor(latitude / CELL_LAT);
  const lon = Math.floor(longitude / CELL_LON);
  return `${lat}:${lon}`;
}

export function neighbourKeys(latitude: number, longitude: number): string[] {
  const lat = Math.floor(latitude / CELL_LAT);
  const lon = Math.floor(longitude / CELL_LON);
  const keys: string[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) keys.push(`${lat + dx}:${lon + dy}`);
  }
  return keys;
}

/** Generic latitude/longitude hash grid used for vehicles, players and rooms. */
export class SpatialGrid<T extends GeoPoint> {
  private cells = new Map<string, T[]>();

  constructor(private cellLat = CELL_LAT, private cellLon = CELL_LON) {}

  clear() {
    this.cells.clear();
  }

  insert(item: T) {
    const key = cellKey(item.latitude, item.longitude);
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(item);
    else this.cells.set(key, [item]);
  }

  rebuild(items: T[]) {
    this.clear();
    for (const item of items) this.insert(item);
  }

  /** All items within `radiusKm`, sorted nearest-first. */
  query(origin: GeoPoint, radiusKm: number): { item: T; distanceKm: number }[] {
    const out: { item: T; distanceKm: number }[] = [];
    const seen = new Set<T>();
    const lat = Math.floor(origin.latitude / this.cellLat);
    const lon = Math.floor(origin.longitude / this.cellLon);
    const spanLat = Math.ceil(radiusKm / 110.5 / this.cellLat) + 1;
    const spanLon = Math.ceil(radiusKm / (111.32 * Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180))) / this.cellLon) + 1;
    for (let dx = -spanLon; dx <= spanLon; dx++) {
      for (let dy = -spanLat; dy <= spanLat; dy++) {
        const bucket = this.cells.get(`${lat + dy}:${lon + dx}`);
        if (!bucket) continue;
        for (const item of bucket) {
          if (seen.has(item)) continue;
          seen.add(item);
          const distanceKm = haversineKm(origin, item);
          if (distanceKm <= radiusKm) out.push({ item, distanceKm });
        }
      }
    }
    return out.sort((a, b) => a.distanceKm - b.distanceKm);
  }

  get cellCount() {
    return this.cells.size;
  }
}

export type InterestView = {
  nearby: { player: PlayerRecord; distanceKm: number }[];
  distant: { player: PlayerRecord; distanceKm: number }[];
};

/**
 * Split a player list into full-telemetry and metadata-only bands.
 * Distant travellers keep their identity and room presence but their
 * telemetry is coarsened to a 0.05° grid to keep packets small.
 */
export function interestView(players: PlayerRecord[], origin: GeoPoint | null): InterestView {
  const nearby: InterestView["nearby"] = [];
  const distant: InterestView["distant"] = [];
  for (const player of players) {
    const distanceKm = origin
      ? haversineKm(origin, { latitude: player.telemetry.latitude, longitude: player.telemetry.longitude })
      : 0;
    if (!origin || distanceKm <= INTEREST_RADIUS_KM) {
      nearby.push({ player: { ...player, distanceKm }, distanceKm });
    } else {
      distant.push({
        player: {
          ...player,
          distanceKm,
          coarse: true,
          telemetry: {
            ...player.telemetry,
            latitude: Math.round(player.telemetry.latitude * 20) / 20,
            longitude: Math.round(player.telemetry.longitude * 20) / 20,
            speed: Math.round(player.telemetry.speed / 10) * 10,
            rpm: 0,
          },
        },
        distanceKm,
      });
    }
  }
  return { nearby, distant };
}

export function nearbyRooms<T extends GeoPoint>(rooms: T[], origin: GeoPoint, radiusKm = INTEREST_RADIUS_KM) {
  const grid = new SpatialGrid<T>();
  grid.rebuild(rooms);
  return grid.query(origin, radiusKm);
}

/* ------------------------------------------------------------------ */
/* Rate limiting + packet guards                                       */
/* ------------------------------------------------------------------ */

type Bucket = { tokens: number; updated: number };

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private limit = 40,
    private windowMs = 10_000,
  ) {}

  /** Returns true when the call is allowed. */
  check(key: string, cost = 1): boolean {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.limit, updated: now };
      this.buckets.set(key, bucket);
    }
    const refill = ((now - bucket.updated) / this.windowMs) * this.limit;
    bucket.tokens = Math.min(this.limit, bucket.tokens + refill);
    bucket.updated = now;
    if (bucket.tokens < cost) return false;
    bucket.tokens -= cost;
    return true;
  }

  /** Drop stale buckets so the map never grows without bound. */
  sweep() {
    const cutoff = Date.now() - this.windowMs * 4;
    for (const [key, bucket] of this.buckets) {
      if (bucket.updated < cutoff) this.buckets.delete(key);
    }
  }
}

export const actionLimiter = new RateLimiter(180, 10_000);
/** Reaction bursts should not flood every traveller's global feed. */
const globalForReactions = globalThis as typeof globalThis & { __meridianReactionLimiter?: RateLimiter };
export const reactionLimiter = globalForReactions.__meridianReactionLimiter ?? new RateLimiter(12, 60_000);
globalForReactions.__meridianReactionLimiter = reactionLimiter;
/** Profile saves are cheap but identity churn is not — 5 per minute. */
export const profileLimiter = new RateLimiter(5, 60_000);

export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip") ?? "local";
}

/** Hitchhike broker rule: proximity gating for public rooms. */
export function canRequestRide(
  origin: GeoPoint | null,
  room: Pick<RoomRecord, "privacy" | "latitude" | "longitude">,
): { allowed: boolean; reason?: string } {
  if (!origin) return { allowed: true };
  if (room.privacy === "private") return { allowed: true };
  const distanceKm = haversineKm(origin, { latitude: room.latitude, longitude: room.longitude });
  if (distanceKm > HITCHHIKE_RADIUS_KM) {
    return {
      allowed: false,
      reason: `Too far to hitchhike — ${distanceKm.toFixed(0)} km away (limit ${HITCHHIKE_RADIUS_KM} km)`,
    };
  }
  return { allowed: true };
}
