import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db, isConnectionError, isDatabaseAvailable, markDatabaseUnavailable } from "@/db";
import {
  dispatchMemoryAction,
  ensureMemorySeed,
  getMemoryLobbyState,
  getMemoryRoomMedia,
  getMemoryRoomsBroadcasting,
} from "@/lib/lobby-memory";
import {
  players,
  rideRequests,
  roomSeats,
  tripLegs,
  reactions,
  tripPhotos,
  vehicleRooms,
  waypoints,
  type Telemetry,
} from "@/db/schema";
import type {
  Action,
  ActionResponse,
  AvatarSpec,
  LobbyState,
  PlayerRecord,
  RideRequestRecord,
  RoomRecord,
  SeatRecord,
} from "@/lib/types";
import { actionLimiter, canRequestRide, interestView, profileLimiter, reactionLimiter } from "@/lib/spatial";
import { createFeedReaction } from "@/lib/reaction-feed-db";
import { createMemoryReaction } from "@/lib/reaction-feed-memory";
import { addMemoryPhoto, removeMemoryPhoto } from "@/lib/lobby-memory";
import {
  closeMemoryLeg,
  deleteMemoryProfile,
  newMemoryId,
  openMemoryLeg,
  saveMemoryProfile,
} from "@/lib/memory-writes";
import { claimSeat, reapPlan } from "@/lib/session";
import { isReaction } from "@/lib/social";
import { annotate } from "@/lib/annotations";
import { annotations } from "@/db/schema";
import { bus } from "@/lib/bus";
import { clampTuning, DEFAULT_TUNING } from "@/lib/types";
import { clampWear, FRESH_WEAR } from "@/lib/wear";
import { formatCaption } from "@/lib/journal";
import { validateProfile } from "@/lib/profiles";
import { driverProfiles } from "@/db/schema";
import {
  deltaEncode,
  encodeTelemetry,
  type QuantisedVector,
  type TickPacket,
  type WireTelemetry,
} from "@/lib/protocol";

/**
 * Last quantised vector per player — the base every delta is coded against.
 * Kept on `globalThis` like the event bus: route handlers are bundled
 * separately, so a module-scoped map would be re-created per bundle and the
 * codec would silently fall back to sending full vectors.
 */
const globalForVectors = globalThis as typeof globalThis & {
  __meridianVectors?: Map<string, QuantisedVector>;
};
const lastVectors =
  globalForVectors.__meridianVectors ?? new Map<string, QuantisedVector>();
globalForVectors.__meridianVectors = lastVectors;

export type ViewOrigin = { latitude: number; longitude: number } | null;

/* ------------------------------------------------------------------ */
/* Serialisation                                                       */
/* ------------------------------------------------------------------ */

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : new Date(0).toISOString());

const playerOut = (p: typeof players.$inferSelect): PlayerRecord => ({
  id: p.id,
  handle: p.handle,
  avatar: p.avatar,
  vehicle: p.vehicle as PlayerRecord["vehicle"],
  paint: p.paint,
  telemetry: p.telemetry,
  tuning: clampTuning(p.tuning),
  wear: clampWear(p.wear),
  isLocal: p.isLocal,
  isNpc: p.isNpc,
  mood: p.mood as PlayerRecord["mood"],
  updatedAt: iso(p.updatedAt),
});

/* ------------------------------------------------------------------ */
/* Seeding — the world is never empty on first boot                    */
/* ------------------------------------------------------------------ */

const NPC_SEED: Array<{
  handle: string;
  avatar: Partial<AvatarSpec>;
  vehicle: "hatchback" | "gt" | "offroad";
  paint: string;
  mood: "golden-hour" | "daylight" | "dusk" | "night" | "mist";
  telemetry: Telemetry;
}> = [
  {
    handle: "Mika Aoyama",
    avatar: { name: "Mika Aoyama", age: 29, pronouns: "she/her", skin: "#E8B891", hair: "crop", outfit: "olive-field-jacket" },
    vehicle: "gt",
    paint: "oxide",
    mood: "golden-hour",
    telemetry: { latitude: 35.0116, longitude: 135.7681, altitude: 56, heading: 214, speed: 82, rpm: 3200, gear: 4, surface: "asphalt", lights: true, hazards: false },
  },
  {
    handle: "Ólafur Reynis",
    avatar: { name: "Ólafur Reynis", age: 41, pronouns: "he/him", skin: "#EFD6BE", hair: "shaggy", facialHair: "full-beard", outfit: "wool-crew" },
    vehicle: "offroad",
    paint: "green",
    mood: "mist",
    telemetry: { latitude: 64.1466, longitude: -21.9426, altitude: 12, heading: 88, speed: 46, rpm: 2100, gear: 3, surface: "gravel", lights: true, hazards: false },
  },
  {
    handle: "Tessa Marchetti",
    avatar: { name: "Tessa Marchetti", age: 24, pronouns: "she/her", skin: "#C98F63", hair: "long-waves", glasses: true, outfit: "denim-trucker" },
    vehicle: "hatchback",
    paint: "glacier",
    mood: "daylight",
    telemetry: { latitude: -45.0312, longitude: 168.6626, altitude: 312, heading: 302, speed: 64, rpm: 2600, gear: 4, surface: "asphalt", lights: false, hazards: false },
  },
  {
    handle: "Rowan Whitfield",
    avatar: { name: "Rowan Whitfield", age: 35, pronouns: "they/them", skin: "#8D5A3B", hair: "locs", outfit: "canvas-parka" },
    vehicle: "offroad",
    paint: "amber",
    mood: "dusk",
    telemetry: { latitude: 38.5733, longitude: -109.5498, altitude: 1227, heading: 143, speed: 58, rpm: 2400, gear: 4, surface: "gravel", lights: true, hazards: true },
  },
  {
    handle: "Ingrid Solheim",
    avatar: { name: "Ingrid Solheim", age: 31, pronouns: "she/her", skin: "#F0D2B6", hair: "braided", glasses: true, outfit: "tech-anorak" },
    vehicle: "hatchback",
    paint: "cobalt",
    mood: "night",
    telemetry: { latitude: 69.6492, longitude: 18.9553, altitude: 10, heading: 22, speed: 71, rpm: 2900, gear: 5, surface: "asphalt", lights: true, hazards: false },
  },
  {
    handle: "Diego Ferrer",
    avatar: { name: "Diego Ferrer", age: 27, pronouns: "he/him", skin: "#B87A4E", hair: "fade", facialHair: "stubble", outfit: "rally-gilet" },
    vehicle: "gt",
    paint: "graphite",
    mood: "golden-hour",
    telemetry: { latitude: -33.9249, longitude: 18.4241, altitude: 24, heading: 275, speed: 96, rpm: 4400, gear: 5, surface: "asphalt", lights: true, hazards: false },
  },
];

export async function ensureSeed(): Promise<void> {
  if (!(await isDatabaseAvailable())) {
    ensureMemorySeed();
    return;
  }
  try {
    const existing = await db.select({ id: players.id }).from(players).limit(1);
    if (existing.length > 0) return;

  const inserted = await db
    .insert(players)
    .values(
      NPC_SEED.map((npc) => ({
        handle: npc.handle,
        vehicle: npc.vehicle,
        paint: npc.paint,
        mood: npc.mood,
        isNpc: true,
        telemetry: npc.telemetry,
        avatar: {
          name: npc.avatar.name ?? npc.handle,
          age: npc.avatar.age ?? 30,
          pronouns: npc.avatar.pronouns ?? "they/them",
          skin: npc.avatar.skin ?? "#E8B891",
          eyes: npc.avatar.eyes ?? "#4A3728",
          hair: npc.avatar.hair ?? "crop",
          facialHair: npc.avatar.facialHair ?? "none",
          glasses: npc.avatar.glasses ?? false,
          hat: npc.avatar.hat ?? "none",
          outfit: npc.avatar.outfit ?? "wool-crew",
        } satisfies AvatarSpec,
      })),
    )
    .returning({ id: players.id, handle: players.handle });

  const byHandle = new Map(inserted.map((p) => [p.handle, p.id]));

  const roomSeeds = [
    {
      code: "KANMON7",
      name: "Kanmon Coast sunset run",
      privacy: "public",
      host: "Mika Aoyama",
      vehicle: "gt" as const,
      paint: "oxide",
      latitude: 35.0116,
      longitude: 135.7681,
      heading: 214,
      roadName: "Kanmon Coast Route",
      mediaVideoId: "jfKfPfyJRdk",
      mediaTitle: "Late night lo-fi radio — continuous mix",
      mediaPlaying: true,
      mediaBaseSeconds: 1842,
    },
    {
      code: "RING36",
      name: "Þingvellir gravel loop",
      privacy: "public",
      host: "Ólafur Reynis",
      vehicle: "offroad" as const,
      paint: "green",
      latitude: 64.1466,
      longitude: -21.9426,
      heading: 88,
      roadName: "Þingvallavegur 36",
      mediaVideoId: "5qap5aO4i9A",
      mediaTitle: "Ambient drift — rain on the windscreen",
      mediaPlaying: true,
      mediaBaseSeconds: 640,
    },
    {
      code: "CROWN9",
      name: "Crown Range dawn patrol",
      privacy: "private",
      host: "Tessa Marchetti",
      vehicle: "hatchback" as const,
      paint: "glacier",
      latitude: -45.0312,
      longitude: 168.6626,
      heading: 302,
      roadName: "Crown Range Road",
      mediaVideoId: null,
      mediaTitle: null,
      mediaPlaying: false,
      mediaBaseSeconds: 0,
    },
  ];

  const rooms = await db
    .insert(vehicleRooms)
    .values(roomSeeds.map((r) => ({ ...r, hostId: byHandle.get(r.host) ?? null })))
    .returning({ id: vehicleRooms.id, code: vehicleRooms.code });

  const seatRows: (typeof roomSeats.$inferInsert)[] = [];
  rooms.forEach((room, i) => {
    const hostId = byHandle.get(roomSeeds[i].host);
    if (hostId) seatRows.push({ roomId: room.id, playerId: hostId, seatIndex: 0 });
    const passenger = inserted.find((p) => p.handle !== roomSeeds[i].host);
    if (passenger && i < 2) seatRows.push({ roomId: room.id, playerId: passenger.id, seatIndex: 1 });
  });
  if (seatRows.length) await db.insert(roomSeats).values(seatRows);

  const tessa = byHandle.get("Tessa Marchetti");
  const rowan = byHandle.get("Rowan Whitfield");
  const kanmon = rooms.find((r) => r.code === "KANMON7");
  const ring = rooms.find((r) => r.code === "RING36");
  if (tessa && kanmon) {
    await db.insert(rideRequests).values({
      fromPlayerId: tessa,
      roomId: kanmon.id,
      seatIndex: 2,
      message: "Two of us, one backpack. Happy to take rear left.",
      status: "pending",
    });
  }
  if (rowan && ring) {
    await db.insert(rideRequests).values({
      fromPlayerId: rowan,
      roomId: ring.id,
      seatIndex: 1,
      message: "Riding shotgun — I have the paper map.",
      status: "pending",
    });
  }

  await db.insert(waypoints).values([
    { label: "Cape Byron lookout", latitude: -28.6474, longitude: 153.6431, note: "Fuel + coffee before the ridge" },
    { label: "Susten pass summit", latitude: 46.7287, longitude: 8.4511, note: "Snow gates close at 18:00" },
  ]);

  const seededPhotos = await db.insert(tripPhotos).values([
    {
      title: "Last light on the coast road",
      src: "images/photo-coast.jpg",
      latitude: 36.2704,
      longitude: -121.8081,
      mood: "golden-hour",
    },
    {
      title: "Dawn over the pass",
      src: "images/photo-pass.jpg",
      latitude: 46.7287,
      longitude: 8.4511,
      mood: "mist",
    },
  ]).returning({ id: tripPhotos.id });

  // These are reactions to the two actual seeded photographs, not entries
  // pointing at imaginary cards. A new world has an honest shared feed.
  const reactionSeeds = [
    { handle: "Mika Aoyama", photo: seededPhotos[0].id, kind: "scenic", minutesAgo: 14 },
    { handle: "Tessa Marchetti", photo: seededPhotos[0].id, kind: "loved", minutesAgo: 9 },
    { handle: "Rowan Whitfield", photo: seededPhotos[1].id, kind: "wild", minutesAgo: 5 },
    { handle: "Ingrid Solheim", photo: seededPhotos[1].id, kind: "cosy", minutesAgo: 2 },
  ];
  await db.insert(reactions).values(reactionSeeds.flatMap((seed) => {
    const playerId = byHandle.get(seed.handle);
    return playerId
      ? [{ playerId, targetType: "photo", targetId: seed.photo, kind: seed.kind,
          createdAt: new Date(Date.now() - seed.minutesAgo * 60_000) }]
      : [];
  }));
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      ensureMemorySeed();
      return;
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

/** Stale sessions are reaped at most once a minute, off the hot path. */
const globalForReap = globalThis as typeof globalThis & { __meridianLastReap?: number };

async function reapStale(): Promise<void> {
  const now = Date.now();
  const last = globalForReap.__meridianLastReap ?? 0;
  if (now - last < 60_000) return;
  globalForReap.__meridianLastReap = now;

  const [playerRows, roomRows, seatRows, requestRows] = await Promise.all([
    db.select().from(players),
    db.select().from(vehicleRooms),
    db.select().from(roomSeats),
    db.select().from(rideRequests),
  ]);
  const seatCounts = new Map<string, number>();
  for (const seat of seatRows) {
    seatCounts.set(seat.roomId, (seatCounts.get(seat.roomId) ?? 0) + 1);
  }

  const plan = reapPlan(
    {
      players: playerRows.map((p) => ({
        id: p.id,
        updatedAt: p.updatedAt.getTime(),
        isLocal: p.isLocal,
        isNpc: p.isNpc,
      })),
      rooms: roomRows.map((r) => ({
        id: r.id,
        seatCount: seatCounts.get(r.id) ?? 0,
        updatedAt: r.updatedAt.getTime(),
      })),
      requests: requestRows.map((r) => ({ id: r.id, roomId: r.roomId })),
    },
    now,
  );

  for (const entry of plan) {
    if (entry.kind === "player") await db.delete(players).where(eq(players.id, entry.id));
    else if (entry.kind === "room") await db.delete(vehicleRooms).where(eq(vehicleRooms.id, entry.id));
    else await db.delete(rideRequests).where(eq(rideRequests.id, entry.id));
  }
}

export async function getLobbyState(view: ViewOrigin = null): Promise<LobbyState> {
  if (!(await isDatabaseAvailable())) {
    return getMemoryLobbyState(view);
  }
  try {
    await ensureSeed();
    void reapStale();

  const [playerRows, roomRows, seatRows, requestRows, waypointRows, photoRows] = await Promise.all([
    db.select().from(players).orderBy(desc(players.updatedAt)),
    db.select().from(vehicleRooms).orderBy(desc(vehicleRooms.updatedAt)),
    db.select().from(roomSeats),
    db.select().from(rideRequests).orderBy(desc(rideRequests.createdAt)),
    db.select().from(waypoints).orderBy(desc(waypoints.createdAt)),
    db.select().from(tripPhotos).orderBy(desc(tripPhotos.createdAt)),
  ]);

  const playerMap = new Map(playerRows.map((p) => [p.id, playerOut(p)]));

  const rooms: RoomRecord[] = roomRows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    privacy: r.privacy as "public" | "private",
    hostId: r.hostId,
    vehicle: r.vehicle as RoomRecord["vehicle"],
    paint: r.paint,
    latitude: r.latitude,
    longitude: r.longitude,
    heading: r.heading,
    roadName: r.roadName,
    mediaVideoId: r.mediaVideoId,
    mediaTitle: r.mediaTitle,
    mediaPlaying: r.mediaPlaying,
    mediaBaseSeconds: r.mediaBaseSeconds,
    mediaUpdatedAt: iso(r.mediaUpdatedAt),
    seats: seatRows
      .filter((s) => s.roomId === r.id)
      .map<SeatRecord>((s) => ({
        id: s.id,
        roomId: s.roomId,
        playerId: s.playerId,
        seatIndex: s.seatIndex,
        joinedAt: iso(s.joinedAt),
        player: playerMap.get(s.playerId),
      }))
      .sort((a, b) => a.seatIndex - b.seatIndex),
  }));

  const requests: RideRequestRecord[] = requestRows.map((rq) => ({
    id: rq.id,
    fromPlayerId: rq.fromPlayerId,
    roomId: rq.roomId,
    seatIndex: rq.seatIndex,
    message: rq.message,
    status: rq.status as RideRequestRecord["status"],
    createdAt: iso(rq.createdAt),
    fromHandle: playerMap.get(rq.fromPlayerId)?.handle,
    roomName: rooms.find((r) => r.id === rq.roomId)?.name,
  }));

  // Spatial interest management: full telemetry nearby, metadata beyond.
  const allPlayers = playerRows.map(playerOut);
  const { nearby, distant } = interestView(allPlayers, view);

  return {
    players: [...nearby, ...distant]
      .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0))
      .map((entry) => (entry.player ?? entry) as PlayerRecord),
    rooms,
    requests,
    waypoints: waypointRows.map((w) => ({
      id: w.id,
      label: w.label,
      latitude: w.latitude,
      longitude: w.longitude,
      note: w.note,
    })),
    photos: photoRows.map((p) => ({
      id: p.id,
      title: p.title,
      src: p.src,
      latitude: p.latitude,
      longitude: p.longitude,
      mood: p.mood,
      createdAt: iso(p.createdAt),
      meta: p.meta ?? null,
      caption: p.meta ? formatCaption(p.meta) : `${p.title} · ${p.mood}`,
    })),
    serverTime: Date.now(),
    };
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return getMemoryLobbyState(view);
    }
    throw err;
  }
}

export async function getRoomMedia(roomId: string) {
  if (!(await isDatabaseAvailable())) {
    return getMemoryRoomMedia(roomId);
  }
  try {
    const rows = await db
      .select()
      .from(vehicleRooms)
      .where(eq(vehicleRooms.id, roomId))
      .limit(1);
    return rows[0] ?? null;
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return getMemoryRoomMedia(roomId);
    }
    throw err;
  }
}

export async function getRoomsBroadcasting() {
  if (!(await isDatabaseAvailable())) {
    return getMemoryRoomsBroadcasting();
  }
  try {
    return await db
      .select()
      .from(vehicleRooms)
      .where(and(isNotNull(vehicleRooms.mediaVideoId), eq(vehicleRooms.mediaPlaying, true)));
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return getMemoryRoomsBroadcasting();
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Writes — single dispatch for every mutation                         */
/* ------------------------------------------------------------------ */

const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const makeCode = () =>
  Array.from({ length: 6 }, () => codeAlphabet[Math.floor(Math.random() * codeAlphabet.length)]).join("");

export async function dispatch(action: Action): Promise<ActionResponse> {
  if (!(await isDatabaseAvailable())) {
    return dispatchMemoryAction(action);
  }
  try {
    switch (action.type) {
      case "upsertPlayer": {
        const telemetry = action.telemetry;
        const payload = {
          handle: action.handle,
          avatar: action.avatar,
          vehicle: action.vehicle,
          paint: action.paint,
          mood: action.mood,
          telemetry,
          tuning: clampTuning(action.tuning ?? null),
          wear: clampWear(action.wear ?? null),
          isLocal: true,
        };
        if (action.id) {
          await db
            .update(players)
            .set({ ...payload, updatedAt: new Date() })
            .where(eq(players.id, action.id));
        } else {
          await db.insert(players).values(payload);
        }
        break;
      }

      case "honk": {
        bus.publishNotice({
          kind: "honk",
          playerId: action.playerId,
          latitude: action.latitude,
          longitude: action.longitude,
          on: action.on,
          vehicle: action.vehicle,
        });
        return { ok: true };
      }

      case "saveProfile": {
        if (!profileLimiter.check("profile")) {
          return {
            ok: false,
            error: "Too many profile changes — wait a moment before saving again.",
          };
        }
        const validated = validateProfile(action);
        try {
          if (action.id) {
            await db
              .update(driverProfiles)
              .set({ ...validated, updatedAt: new Date() })
              .where(eq(driverProfiles.id, action.id));
          } else {
            await db.insert(driverProfiles).values(validated);
          }
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          saveMemoryProfile({
            id: action.id ?? newMemoryId(),
            ...validated,
            updatedAt: new Date().toISOString(),
          });
        }
        return { ok: true };
      }

      case "deleteProfile": {
        try {
          await db.delete(driverProfiles).where(eq(driverProfiles.id, action.id));
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          deleteMemoryProfile(action.id);
        }
        return { ok: true };
      }

      case "setWear": {
        await db
          .update(players)
          .set({ wear: clampWear(action.wear), updatedAt: new Date() })
          .where(eq(players.id, action.playerId));
        return { ok: true };
      }

      case "serviceVehicle": {
        await db
          .update(players)
          .set({ wear: { ...FRESH_WEAR }, updatedAt: new Date() })
          .where(eq(players.id, action.playerId));
        return { ok: true };
      }

      case "startLeg": {
        try {
        // A driver never has two legs in flight — close anything still open.
        await db
          .update(tripLegs)
          .set({ endedAt: new Date() })
          .where(and(eq(tripLegs.playerId, action.playerId), isNull(tripLegs.endedAt)));
        await db.insert(tripLegs).values({
          playerId: action.playerId,
          startLatitude: action.latitude,
          startLongitude: action.longitude,
          roadName: action.roadName,
          weather: action.weather,
          vehicle: action.vehicle,
        });
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          openMemoryLeg(action);
        }
        return { ok: true };
      }

      case "endLeg": {
        try {
        const [open] = await db
          .select()
          .from(tripLegs)
          .where(and(eq(tripLegs.playerId, action.playerId), isNull(tripLegs.endedAt)))
          .orderBy(desc(tripLegs.startedAt))
          .limit(1);
        if (open) {
          await db
            .update(tripLegs)
            .set({
              endedAt: new Date(),
              endLatitude: action.latitude,
              endLongitude: action.longitude,
              distanceKm: Math.max(0, action.distanceKm),
              topSpeedKmh: Math.max(0, action.topSpeedKmh),
              avgSpeedKmh: Math.max(0, action.avgSpeedKmh),
              movingSeconds: Math.max(0, Math.round(action.movingSeconds)),
              weather: action.weather,
              samples: action.samples ?? null,
            })
            .where(eq(tripLegs.id, open.id));
        }
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          closeMemoryLeg(action);
        }
        return { ok: true };
      }

      case "annotate": {
        const result = annotate(
          {
            targetType: action.targetType,
            targetId: action.targetId,
            note: action.note,
            author: action.author,
          },
          new Date(),
        );
        if (!result.ok) return { ok: false, error: result.error };
        await db.insert(annotations).values({
          playerId: action.playerId,
          targetType: result.annotation.targetType,
          targetId: result.annotation.targetId,
          note: result.annotation.note,
          author: result.annotation.author,
          tags: result.annotation.tags,
        });
        break;
      }

      case "react": {
        if (!isReaction(action.kind)) return { ok: false, error: "Unknown reaction." };
        if (!reactionLimiter.check(`react:${action.playerId}`)) {
          return { ok: false, error: "A little breathing room — try reacting again in a minute." };
        }
        const created = await createFeedReaction(action).catch((err) => {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          return createMemoryReaction(action);
        });
        if (!created.ok) return created;
        // A resolved, compact moment goes to every connected traveller.
        // Unlike a full lobby push, this frame cannot contain photo data URIs.
        bus.publishNotice({ kind: "reaction", item: created.item });
        return { ok: true, reaction: created.item };
      }

      case "setTuning": {
        await db
          .update(players)
          .set({ tuning: clampTuning(action.tuning), updatedAt: new Date() })
          .where(eq(players.id, action.playerId));
        break;
      }

      case "telemetry": {
        await db
          .update(players)
          .set({ telemetry: action.telemetry, updatedAt: new Date() })
          .where(eq(players.id, action.playerId));

        // Hot path: quantise, diff against the peer's last known vector and
        // broadcast only what changed. No lobby recompute, no full snapshot.
        const vector = encodeTelemetry(action.telemetry as WireTelemetry);
        const previous = lastVectors.get(action.playerId) ?? null;
        lastVectors.set(action.playerId, vector);
        const frame = deltaEncode(previous, vector);
        if (frame.v.length > 0) {
          const tick: TickPacket = {
            t: Date.now(),
            d: { [action.playerId]: frame },
          };
          bus.publish("tick", tick);
        }
        const seat = await db
          .select()
          .from(roomSeats)
          .where(eq(roomSeats.playerId, action.playerId))
          .limit(1);
        if (seat[0]) {
          await db
            .update(vehicleRooms)
            .set({
              latitude: action.telemetry.latitude,
              longitude: action.telemetry.longitude,
              heading: action.telemetry.heading,
              updatedAt: new Date(),
            })
            .where(eq(vehicleRooms.id, seat[0].roomId));
        }
        return { ok: true };
      }

      case "createRoom": {
        await db
          .update(roomSeats)
          .set({ seatIndex: 3 })
          .where(eq(roomSeats.playerId, action.hostId));
        await db.delete(roomSeats).where(eq(roomSeats.playerId, action.hostId));
        const [room] = await db
          .insert(vehicleRooms)
          .values({
            code: makeCode(),
            name: action.name,
            privacy: action.privacy,
            hostId: action.hostId,
            vehicle: action.vehicle,
            paint: action.paint,
          })
          .returning({ id: vehicleRooms.id });
        await db.insert(roomSeats).values({ roomId: room.id, playerId: action.hostId, seatIndex: 0 });
        break;
      }

      case "joinRoom": {
        const taken = await db.select().from(roomSeats).where(eq(roomSeats.roomId, action.roomId));
        // Seat claims go through the shared policy: a contested seat falls
        // back to the next free one, and the driver's seat is never handed
        // to a passenger who did not ask for it.
        const claim = claimSeat({
          requested: action.seatIndex,
          taken: taken.map((s) => s.seatIndex),
          isHost: false,
        });
        if (claim.granted === null) return { ok: false, error: "That vehicle is full." };
        await db.delete(roomSeats).where(eq(roomSeats.playerId, action.playerId));
        await db
          .insert(roomSeats)
          .values({ roomId: action.roomId, playerId: action.playerId, seatIndex: claim.granted });
        const [joined] = await db
          .select()
          .from(players)
          .where(eq(players.id, action.playerId))
          .limit(1);
        bus.publishNotice({
          kind: "seat-change",
          roomId: action.roomId,
          seatIndex: claim.granted,
          handle: joined?.handle ?? null,
        });
        break;
      }

      case "leaveRoom": {
        await db
          .delete(roomSeats)
          .where(
            and(eq(roomSeats.roomId, action.roomId), eq(roomSeats.playerId, action.playerId)),
          );
        const remaining = await db
          .select()
          .from(roomSeats)
          .where(eq(roomSeats.roomId, action.roomId));
        if (remaining.length === 0) {
          await db.delete(rideRequests).where(eq(rideRequests.roomId, action.roomId));
          await db.delete(vehicleRooms).where(eq(vehicleRooms.id, action.roomId));
          bus.publishNotice({ kind: "room-closed", roomId: action.roomId });
        } else if (remaining.some((s) => s.seatIndex === 0) === false) {
          await db
            .update(roomSeats)
            .set({ seatIndex: 0 })
            .where(eq(roomSeats.id, remaining[0].id));
        }
        break;
      }

      case "setPrivacy": {
        await db
          .update(vehicleRooms)
          .set({ privacy: action.privacy, updatedAt: new Date() })
          .where(eq(vehicleRooms.id, action.roomId));
        break;
      }

      case "kickSeat": {
        const target = await db
          .select()
          .from(roomSeats)
          .where(
            and(eq(roomSeats.roomId, action.roomId), eq(roomSeats.seatIndex, action.seatIndex)),
          );
        if (target[0]) await db.delete(roomSeats).where(eq(roomSeats.id, target[0].id));
        break;
      }

      case "requestRide": {
        const [room] = await db
          .select()
          .from(vehicleRooms)
          .where(eq(vehicleRooms.id, action.roomId))
          .limit(1);
        const [requester] = action.fromPlayerId
          ? await db.select().from(players).where(eq(players.id, action.fromPlayerId)).limit(1)
          : [];
        const gate = canRequestRide(
          requester
            ? { latitude: requester.telemetry.latitude, longitude: requester.telemetry.longitude }
            : null,
          {
            privacy: room?.privacy === "private" ? "private" : "public",
            latitude: room?.latitude ?? 0,
            longitude: room?.longitude ?? 0,
          },
        );
        if (!gate.allowed) return { ok: false, error: gate.reason ?? "Ride request rejected." };
        if (!actionLimiter.check(`ride:${action.fromPlayerId}`)) {
          return { ok: false, error: "Too many ride requests — try again in a moment." };
        }
        await db.insert(rideRequests).values({
          fromPlayerId: action.fromPlayerId,
          roomId: action.roomId,
          seatIndex: action.seatIndex,
          message: action.message,
        });
        bus.publishNotice({
          kind: "ride-request",
          toPlayerId: room?.hostId ?? null,
          roomId: action.roomId,
          fromHandle: requester?.handle ?? "Traveller",
          message: action.message,
        });
        break;
      }

      case "respondRide": {
        const [req] = await db
          .select()
          .from(rideRequests)
          .where(eq(rideRequests.id, action.requestId))
          .limit(1);
        if (!req) return { ok: false, error: "Request no longer exists." };
        await db
          .update(rideRequests)
          .set({ status: action.accept ? "accepted" : "declined" })
          .where(eq(rideRequests.id, action.requestId));
        if (action.accept) {
          await db.delete(roomSeats).where(eq(roomSeats.playerId, req.fromPlayerId));
          await db
            .insert(roomSeats)
            .values({ roomId: req.roomId, playerId: req.fromPlayerId, seatIndex: req.seatIndex });
        }
        bus.publishNotice({
          kind: "ride-response",
          toPlayerId: req.fromPlayerId,
          roomId: req.roomId,
          accepted: action.accept,
          seatIndex: req.seatIndex,
        });
        break;
      }

      case "setMedia": {
        await db
          .update(vehicleRooms)
          .set({
            mediaVideoId: action.videoId,
            mediaTitle: action.title,
            mediaPlaying: action.playing,
            mediaBaseSeconds: action.seconds,
            mediaUpdatedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(vehicleRooms.id, action.roomId));
        bus.publishNotice({
          kind: "media",
          roomId: action.roomId,
          title: action.title,
          playing: action.playing,
        });
        break;
      }

      case "addWaypoint": {
        await db.insert(waypoints).values({
          label: action.label,
          latitude: action.latitude,
          longitude: action.longitude,
          note: action.note,
        });
        break;
      }

      case "removeWaypoint": {
        await db.delete(waypoints).where(eq(waypoints.id, action.id));
        break;
      }

      case "addPhoto": {
        try {
          await db.insert(tripPhotos).values({
            title: action.title,
            src: action.src,
            latitude: action.latitude,
            longitude: action.longitude,
            mood: action.mood,
            meta: action.meta ?? null,
          });
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          addMemoryPhoto(action);
        }
        break;
      }

      case "removePhoto": {
        try {
          await db.delete(tripPhotos).where(eq(tripPhotos.id, action.id));
        } catch (err) {
          if (!isConnectionError(err)) throw err;
          markDatabaseUnavailable();
          removeMemoryPhoto(action.id);
        }
        break;
      }

      case "teleport": {
        await db
          .update(players)
          .set({
            telemetry: {
              latitude: action.latitude,
              longitude: action.longitude,
              altitude: 0,
              heading: 0,
              speed: 0,
              rpm: 800,
              gear: 1,
              surface: "asphalt",
              lights: true,
              hazards: false,
            },
            updatedAt: new Date(),
          })
          .where(eq(players.id, action.playerId));
        break;
      }
    }

    const state = await getLobbyState();
    bus.publish("lobby", state);
    return { ok: true, state };
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return dispatchMemoryAction(action);
    }
    return { ok: false, error: err instanceof Error ? err.message : "Unknown server error" };
  }
}
