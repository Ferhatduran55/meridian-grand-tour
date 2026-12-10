import type { DriverProfile } from "@/lib/profiles";

/**
 * Legs and driver profiles written while PostgreSQL is unavailable.
 *
 * Both live on `globalThis` (like the bus and the lobby store) so every route
 * handler bundle sees the same records, and both are read by the inspector
 * routes' fallbacks so a database-less deployment behaves like a real one:
 * start a leg, end it, and the trip log and roadbook reflect it.
 */

export type MemoryLeg = {
  id: string;
  playerId: string;
  startedAt: number;
  endedAt: number | null;
  startLatitude: number;
  startLongitude: number;
  endLatitude: number | null;
  endLongitude: number | null;
  distanceKm: number;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  movingSeconds: number;
  roadName: string;
  weather: string;
  vehicle: string;
  samples: unknown;
};

type Store = {
  legs: MemoryLeg[];
  profiles: DriverProfile[];
  profileOrder: string[];
};

const globalForWrites = globalThis as typeof globalThis & {
  __meridianMemoryWrites?: Store;
};

function store(): Store {
  if (!globalForWrites.__meridianMemoryWrites) {
    globalForWrites.__meridianMemoryWrites = { legs: [], profiles: [], profileOrder: [] };
  }
  return globalForWrites.__meridianMemoryWrites;
}

const uuid = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `0f7b2c1a-a000-4a0a-8f0a-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`;

export function openMemoryLeg(input: {
  playerId: string;
  latitude: number;
  longitude: number;
  roadName: string;
  weather: string;
  vehicle: string;
}): MemoryLeg {
  // A driver never has two legs in flight — close anything still open.
  for (const leg of store().legs) {
    if (leg.playerId === input.playerId && leg.endedAt === null) leg.endedAt = Date.now();
  }
  const leg: MemoryLeg = {
    id: uuid(),
    playerId: input.playerId,
    startedAt: Date.now(),
    endedAt: null,
    startLatitude: input.latitude,
    startLongitude: input.longitude,
    endLatitude: null,
    endLongitude: null,
    distanceKm: 0,
    topSpeedKmh: 0,
    avgSpeedKmh: 0,
    movingSeconds: 0,
    roadName: input.roadName,
    weather: input.weather,
    vehicle: input.vehicle,
    samples: null,
  };
  store().legs.unshift(leg);
  return leg;
}

export function closeMemoryLeg(input: {
  playerId: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  movingSeconds: number;
  weather: string;
  samples?: unknown;
}): MemoryLeg | null {
  const open = store().legs.find((leg) => leg.playerId === input.playerId && leg.endedAt === null);
  if (!open) return null;
  open.endedAt = Date.now();
  open.endLatitude = input.latitude;
  open.endLongitude = input.longitude;
  open.distanceKm = Math.max(0, input.distanceKm);
  open.topSpeedKmh = Math.max(0, input.topSpeedKmh);
  open.avgSpeedKmh = Math.max(0, input.avgSpeedKmh);
  open.movingSeconds = Math.max(0, Math.round(input.movingSeconds));
  open.weather = input.weather;
  open.samples = input.samples ?? null;
  return open;
}

export function writtenLegs(): MemoryLeg[] {
  return store().legs;
}

export function saveMemoryProfile(profile: DriverProfile): void {
  const s = store();
  const index = s.profiles.findIndex((entry) => entry.id === profile.id);
  if (index === -1) {
    s.profiles.unshift(profile);
    s.profileOrder.unshift(profile.id);
  } else {
    s.profiles[index] = profile;
  }
}

export function deleteMemoryProfile(id: string): void {
  const s = store();
  s.profiles = s.profiles.filter((entry) => entry.id !== id);
  s.profileOrder = s.profileOrder.filter((entry) => entry !== id);
}

export function writtenProfiles(): DriverProfile[] {
  return store().profiles;
}

export function newMemoryId(): string {
  return uuid();
}
