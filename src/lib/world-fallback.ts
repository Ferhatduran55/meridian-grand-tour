import { getMemoryLobbyState } from "@/lib/lobby-memory";
import { DEFAULT_TUNING, type AtmospherePreset, type PlayerRecord } from "@/lib/types";
import { FRESH_WEAR } from "@/lib/wear";
import { roadbookSummary, type RoadbookInput, type RoadbookSummary } from "@/lib/roadbook";
import type { TripSummary, WorldBoardEntry } from "@/lib/types";
import type { DriverProfile } from "@/lib/profiles";
import { PLACES } from "@/lib/types";
import { writtenLegs, writtenProfiles } from "@/lib/memory-writes";

/**
 * Seeded world used when PostgreSQL is unavailable or unprovisioned.
 *
 * The lobby has always fallen back to `lobby-memory`; the inspector routes
 * (trips, profiles, roadbook, session, social) call the helpers below so the
 * same seeded travellers answer every read in production. Without this a
 * database-less deployment (Vercel, no `DATABASE_URL`) returns 500 for all of
 * them while the lobby itself keeps working.
 */

const MINUTE = 60_000;
const now = () => Date.now();

function seededPlayers(): PlayerRecord[] {
  return getMemoryLobbyState(null).players;
}

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

export type SessionSummary = {
  players: number;
  stale: number;
  rooms: number;
  emptyRooms: number;
  openRequests: number;
  orphanedRequests: number;
  reapCandidates: number;
};

export function fallbackSessionSummary(): SessionSummary {
  const state = getMemoryLobbyState(null);
  return {
    players: state.players.length,
    stale: 0,
    rooms: state.rooms.length,
    emptyRooms: 0,
    openRequests: state.requests.length,
    orphanedRequests: 0,
    reapCandidates: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Trips                                                               */
/* ------------------------------------------------------------------ */

export type FallbackTripLeg = {
  id: string;
  playerId: string;
  handle: string;
  startedAt: string;
  endedAt: string | null;
  distanceKm: number;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  movingSeconds: number;
  roadName: string;
  weather: string;
  vehicle: string;
  startLatitude: number;
  startLongitude: number;
  endLatitude: number | null;
  endLongitude: number | null;
  /** at least two samples — the replay ghost can be rebuilt */
  replayAvailable: boolean;
  samples: null;
};

type SeedLeg = Omit<FallbackTripLeg, "playerId" | "handle"> & { handle: string };

const SEED_LEGS: SeedLeg[] = [
  {
    id: "seed-leg-kanmon",
    handle: "Mika Aoyama",
    startedAt: new Date(now() - 42 * MINUTE).toISOString(),
    endedAt: new Date(now() - 8 * MINUTE).toISOString(),
    distanceKm: 38.4,
    topSpeedKmh: 118,
    avgSpeedKmh: 82,
    movingSeconds: 1682,
    roadName: "Kanmon Coast Route",
    weather: "golden-hour",
    vehicle: "gt",
    startLatitude: 34.9871,
    startLongitude: 135.7211,
    endLatitude: 35.0116,
    endLongitude: 135.7681,
    replayAvailable: false,
    samples: null,
  },
  {
    id: "seed-leg-thingvellir",
    handle: "Ólafur Reynis",
    startedAt: new Date(now() - 3 * 60 * MINUTE).toISOString(),
    endedAt: new Date(now() - 2 * 60 * MINUTE).toISOString(),
    distanceKm: 51.2,
    topSpeedKmh: 84,
    avgSpeedKmh: 61,
    movingSeconds: 3010,
    roadName: "Þingvallavegur 36",
    weather: "mist",
    vehicle: "offroad",
    startLatitude: 64.1466,
    startLongitude: -21.9426,
    endLatitude: 64.2559,
    endLongitude: -21.1296,
    replayAvailable: false,
    samples: null,
  },
  {
    id: "seed-leg-crown-range",
    handle: "Tessa Marchetti",
    startedAt: new Date(now() - 26 * 60 * MINUTE).toISOString(),
    endedAt: new Date(now() - 25 * 60 * MINUTE).toISOString(),
    distanceKm: 24.8,
    topSpeedKmh: 96,
    avgSpeedKmh: 68,
    movingSeconds: 1310,
    roadName: "Crown Range Road",
    weather: "daylight",
    vehicle: "hatchback",
    startLatitude: -45.0312,
    startLongitude: 168.6626,
    endLatitude: -44.9601,
    endLongitude: 168.7723,
    replayAvailable: false,
    samples: null,
  },
  {
    id: "seed-leg-moab",
    handle: "Rowan Whitfield",
    startedAt: new Date(now() - 5 * 60 * MINUTE).toISOString(),
    endedAt: new Date(now() - 4 * 60 * MINUTE).toISOString(),
    distanceKm: 66.9,
    topSpeedKmh: 72,
    avgSpeedKmh: 48,
    movingSeconds: 5010,
    roadName: "Potash Road",
    weather: "dusk",
    vehicle: "offroad",
    startLatitude: 38.5733,
    startLongitude: -109.5498,
    endLatitude: 38.6621,
    endLongitude: -109.7012,
    replayAvailable: false,
    samples: null,
  },
];

export function fallbackTripLegs(): FallbackTripLeg[] {
  const players = seededPlayers();
  const byHandle = new Map(players.map((p) => [p.handle, p.id]));
  const byId = new Map(players.map((p) => [p.id, p.handle]));

  // Legs written in this process come first, exactly as the database would
  // return them (newest first).
  const written: FallbackTripLeg[] = writtenLegs().map((leg) => ({
    id: leg.id,
    playerId: leg.playerId,
    handle: byId.get(leg.playerId) ?? "Traveller",
    startedAt: new Date(leg.startedAt).toISOString(),
    endedAt: leg.endedAt ? new Date(leg.endedAt).toISOString() : null,
    distanceKm: leg.distanceKm,
    topSpeedKmh: leg.topSpeedKmh,
    avgSpeedKmh: leg.avgSpeedKmh,
    movingSeconds: leg.movingSeconds,
    roadName: leg.roadName,
    weather: leg.weather,
    vehicle: leg.vehicle,
    startLatitude: leg.startLatitude,
    startLongitude: leg.startLongitude,
    endLatitude: leg.endLatitude,
    endLongitude: leg.endLongitude,
    replayAvailable: Array.isArray(leg.samples) && leg.samples.length >= 2,
    samples: null,
  }));

  const seeded = SEED_LEGS.map((leg) => ({
    ...leg,
    playerId: byHandle.get(leg.handle) ?? "seed-driver",
  }));

  return [...written, ...seeded].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function fallbackTrips(playerId: string | null, limit: number) {
  const all = fallbackTripLegs();
  const mine = playerId ? all.filter((leg) => leg.playerId === playerId) : all;
  const summary: TripSummary = {
    legs: mine.filter((leg) => leg.endedAt !== null).length,
    distanceKm: Number(mine.reduce((sum, leg) => sum + leg.distanceKm, 0).toFixed(2)),
    movingMinutes: Number((mine.reduce((sum, leg) => sum + leg.movingSeconds, 0) / 60).toFixed(1)),
    topSpeedKmh: Number(mine.reduce((top, leg) => Math.max(top, leg.topSpeedKmh), 0).toFixed(1)),
    openLegs: mine.filter((leg) => leg.endedAt === null).length,
  };

  const standings = new Map<string, { handle: string; distance: number; top: number; legs: number }>();
  for (const leg of all) {
    const entry = standings.get(leg.handle) ?? { handle: leg.handle, distance: 0, top: 0, legs: 0 };
    entry.distance += leg.distanceKm;
    entry.top = Math.max(entry.top, leg.topSpeedKmh);
    entry.legs += 1;
    standings.set(leg.handle, entry);
  }
  const ranked = [...standings.values()];
  const pick = (
    key: string,
    label: string,
    score: (entry: { distance: number; top: number; legs: number }) => number,
    format: (value: number) => string,
  ): WorldBoardEntry | null => {
    if (ranked.length === 0) return null;
    const best = ranked.reduce((a, b) => (score(b) > score(a) ? b : a));
    return { key, label, handle: best.handle, value: format(score(best)) };
  };
  const board = [
    pick("distance", "Furthest travelled", (e) => e.distance, (v) => `${v.toFixed(1)} km`),
    pick("speed", "Highest speed", (e) => e.top, (v) => `${Math.round(v)} km/h`),
    pick("legs", "Most legs driven", (e) => e.legs, (v) => `${v}`),
    pick("longest", "Longest single leg", (e) => e.distance / Math.max(1, e.legs), (v) => `${v.toFixed(1)} km avg`),
  ].filter((entry): entry is WorldBoardEntry => entry !== null);

  return {
    ok: true as const,
    legs: all.slice(0, limit),
    summary,
    board,
    totalLegs: all.length,
    source: "seed" as const,
  };
}

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

const SEED_PROFILE_META: Record<string, { mood: AtmospherePreset; home: keyof typeof HOME_COORDS }> = {
  "Mika Aoyama": { mood: "golden-hour", home: "Kyoto" },
  "Ólafur Reynis": { mood: "mist", home: "Reykjavík" },
  "Tessa Marchetti": { mood: "daylight", home: "Queenstown" },
  "Rowan Whitfield": { mood: "dusk", home: "Moab" },
  "Ingrid Solheim": { mood: "night", home: "Tromsø" },
  "Diego Ferrer": { mood: "golden-hour", home: "Cape Town" },
};

const HOME_COORDS: Record<string, { latitude: number; longitude: number }> = {
  Kyoto: { latitude: 35.0116, longitude: 135.7681 },
  "Reykjavík": { latitude: 64.1466, longitude: -21.9426 },
  Queenstown: { latitude: -45.0312, longitude: 168.6626 },
  Moab: { latitude: 38.5733, longitude: -109.5498 },
  "Tromsø": { latitude: 69.6492, longitude: 18.9553 },
  "Cape Town": { latitude: -33.9249, longitude: 18.4241 },
};

export function fallbackProfiles() {
  const players = seededPlayers();
  const written = writtenProfiles();
  const seeded = players.map((player, index) => {
    const meta = SEED_PROFILE_META[player.handle] ?? { mood: player.mood, home: "Kyoto" };
    const home = HOME_COORDS[meta.home] ?? { latitude: player.telemetry.latitude, longitude: player.telemetry.longitude };
    return {
      id: `seed-profile-${index + 1}`,
      name: player.avatar.name || player.handle,
      handle: player.handle,
      avatar: player.avatar,
      vehicle: player.vehicle,
      paint: player.paint,
      mood: meta.mood,
      tuning: player.tuning ?? DEFAULT_TUNING,
      wear: player.wear ?? FRESH_WEAR,
      homeLatitude: home.latitude,
      homeLongitude: home.longitude,
      updatedAt: player.updatedAt,
    } satisfies DriverProfile;
  });
  return [...written, ...seeded];
}

/* ------------------------------------------------------------------ */
/* Roadbook                                                            */
/* ------------------------------------------------------------------ */

export function fallbackRoadbookInput(playerId: string | null): RoadbookInput {
  const state = getMemoryLobbyState(null);
  const legs = fallbackTripLegs();
  const driver =
    state.players.find((p) => p.id === playerId) ??
    state.players.find((p) => p.isLocal) ??
    state.players[0];

  return {
    driver: driver?.handle ?? "Traveller",
    vehicle: driver?.vehicle ?? "hatchback",
    legs: (playerId ? legs.filter((leg) => leg.playerId === playerId) : legs).map((leg) => ({
      id: leg.id,
      distanceKm: leg.distanceKm,
      topSpeedKmh: leg.topSpeedKmh,
      avgSpeedKmh: leg.avgSpeedKmh,
      movingSeconds: leg.movingSeconds,
      roadName: leg.roadName,
      weather: leg.weather,
      vehicle: leg.vehicle,
      startedAt: leg.startedAt,
      endedAt: leg.endedAt,
    })),
    photos: state.photos.map((photo) => ({
      id: photo.id,
      title: photo.title,
      caption: photo.caption ?? null,
      createdAt: photo.createdAt,
    })),
    waypoints: [
      { id: "seed-wp-1", label: "Cape Byron lookout", note: "Fuel + coffee before the ridge", latitude: -28.6474, longitude: 153.6431 },
      { id: "seed-wp-2", label: "Susten pass summit", note: "Snow gates close at 18:00", latitude: 46.7287, longitude: 8.4511 },
    ],
    notes: [],
  };
}

export function fallbackRoadbookSummary(input: RoadbookInput): RoadbookSummary {
  return roadbookSummary(input);
}

/** Nearest well-known place, used by the social and feed inspectors. */
export function placeFor(latitude: number, longitude: number) {
  let best = PLACES[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const place of PLACES) {
    const d = (place.latitude - latitude) ** 2 + (place.longitude - longitude) ** 2;
    if (d < bestDistance) {
      best = place;
      bestDistance = d;
    }
  }
  return best;
}
