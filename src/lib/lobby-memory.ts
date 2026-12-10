import type {
  Action,
  ActionResponse,
  AvatarSpec,
  LobbyState,
  PhotoRecord,
  PlayerRecord,
  RideRequestRecord,
  RoomRecord,
  WaypointRecord,
} from "@/lib/types";
import { clampTuning, DEFAULT_TUNING } from "@/lib/types";
import { clampWear, FRESH_WEAR } from "@/lib/wear";
import { interestView } from "@/lib/spatial";
import { bus } from "@/lib/bus";
import { formatCaption, type PhotoMeta } from "@/lib/journal";
import type { Telemetry } from "@/db/schema";
import { createMemoryReaction, publishMemoryReaction } from "@/lib/reaction-feed-memory";
import { closeMemoryLeg, openMemoryLeg } from "@/lib/memory-writes";
import { reactionLimiter } from "@/lib/spatial";

interface MemoryStore {
  seeded: boolean;
  players: Map<string, PlayerRecord>;
  rooms: Map<string, RoomRecord>;
  requests: Map<string, RideRequestRecord>;
  waypoints: Map<string, WaypointRecord>;
  photos: Map<string, PhotoRecord>;
}

const globalForMemory = globalThis as typeof globalThis & {
  __meridianMemoryLobby?: MemoryStore;
};

function getStore(): MemoryStore {
  if (!globalForMemory.__meridianMemoryLobby) {
    globalForMemory.__meridianMemoryLobby = {
      seeded: false,
      players: new Map(),
      rooms: new Map(),
      requests: new Map(),
      waypoints: new Map(),
      photos: new Map(),
    };
  }
  return globalForMemory.__meridianMemoryLobby;
}

const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const makeCode = () =>
  Array.from({ length: 6 }, () => codeAlphabet[Math.floor(Math.random() * codeAlphabet.length)]).join("");

const makeId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `mem-${Math.random().toString(36).slice(2, 10)}`;

const NPC_SEED: Array<{
  id: string;
  handle: string;
  avatar: Partial<AvatarSpec>;
  vehicle: "hatchback" | "gt" | "offroad";
  paint: string;
  mood: "golden-hour" | "daylight" | "dusk" | "night" | "mist";
  telemetry: Telemetry;
}> = [
  {
    id: "0f7b2c1a-0001-4a01-8f01-100000000001",
    handle: "Mika Aoyama",
    avatar: { name: "Mika Aoyama", age: 29, pronouns: "she/her", skin: "#E8B891", hair: "crop", outfit: "olive-field-jacket" },
    vehicle: "gt",
    paint: "oxide",
    mood: "golden-hour",
    telemetry: { latitude: 35.0116, longitude: 135.7681, altitude: 56, heading: 214, speed: 82, rpm: 3200, gear: 4, surface: "asphalt", lights: true, hazards: false },
  },
  {
    id: "0f7b2c1a-0002-4a02-8f02-100000000002",
    handle: "Ólafur Reynis",
    avatar: { name: "Ólafur Reynis", age: 41, pronouns: "he/him", skin: "#EFD6BE", hair: "shaggy", facialHair: "full-beard", outfit: "wool-crew" },
    vehicle: "offroad",
    paint: "green",
    mood: "mist",
    telemetry: { latitude: 64.1466, longitude: -21.9426, altitude: 12, heading: 88, speed: 46, rpm: 2100, gear: 3, surface: "gravel", lights: true, hazards: false },
  },
  {
    id: "0f7b2c1a-0003-4a03-8f03-100000000003",
    handle: "Tessa Marchetti",
    avatar: { name: "Tessa Marchetti", age: 24, pronouns: "she/her", skin: "#C98F63", hair: "long-waves", glasses: true, outfit: "denim-trucker" },
    vehicle: "hatchback",
    paint: "glacier",
    mood: "daylight",
    telemetry: { latitude: -45.0312, longitude: 168.6626, altitude: 312, heading: 302, speed: 64, rpm: 2600, gear: 4, surface: "asphalt", lights: false, hazards: false },
  },
  {
    id: "0f7b2c1a-0004-4a04-8f04-100000000004",
    handle: "Rowan Whitfield",
    avatar: { name: "Rowan Whitfield", age: 35, pronouns: "they/them", skin: "#8D5A3B", hair: "locs", outfit: "canvas-parka" },
    vehicle: "offroad",
    paint: "amber",
    mood: "dusk",
    telemetry: { latitude: 38.5733, longitude: -109.5498, altitude: 1227, heading: 143, speed: 58, rpm: 2400, gear: 4, surface: "gravel", lights: true, hazards: true },
  },
];

export function ensureMemorySeed(): void {
  const store = getStore();
  if (store.seeded) return;
  store.seeded = true;

  const now = new Date().toISOString();
  for (const npc of NPC_SEED) {
    const player: PlayerRecord = {
      id: npc.id,
      handle: npc.handle,
      avatar: {
        name: npc.avatar.name ?? npc.handle,
        age: npc.avatar.age ?? 30,
        pronouns: npc.avatar.pronouns ?? "they/them",
        skin: npc.avatar.skin ?? "#E8B891",
        eyes: "#2B3A4A",
        hair: npc.avatar.hair ?? "short",
        facialHair: npc.avatar.facialHair ?? "none",
        glasses: npc.avatar.glasses ?? false,
        hat: "none",
        outfit: npc.avatar.outfit ?? "jacket",
      },
      vehicle: npc.vehicle,
      paint: npc.paint,
      telemetry: npc.telemetry,
      tuning: DEFAULT_TUNING,
      wear: FRESH_WEAR,
      isLocal: false,
      isNpc: true,
      mood: npc.mood,
      updatedAt: now,
    };
    store.players.set(player.id, player);
  }

  const host = store.players.get(NPC_SEED[0].id);
  if (host) {
    const roomId = "0f7b2c1a-1000-4b01-8f01-200000000001";
    store.rooms.set(roomId, {
      id: roomId,
      code: "KYOTO1",
      name: "Kyoto Sunset Tour",
      privacy: "public",
      hostId: host.id,
      vehicle: host.vehicle,
      paint: host.paint,
      latitude: host.telemetry.latitude,
      longitude: host.telemetry.longitude,
      heading: host.telemetry.heading,
      roadName: "Lakefront Route",
      mediaVideoId: null,
      mediaTitle: null,
      mediaPlaying: false,
      mediaBaseSeconds: 0,
      mediaUpdatedAt: now,
      seats: [
        {
          id: "0f7b2c1a-2000-4c01-8f01-300000000001",
          roomId,
          playerId: host.id,
          seatIndex: 0,
          joinedAt: now,
          player: host,
        },
      ],
    });
  }

  // Two genuine seeded photographs — the reaction feed and the roadbook
  // export both reference them, and the files ship in /public/images.
  const photos: PhotoRecord[] = [
    {
      id: "0f7b2c1a-3000-4d01-8f01-400000000001",
      title: "Last light on the coast road",
      src: "images/photo-coast.jpg",
      latitude: 36.2704,
      longitude: -121.8081,
      mood: "golden-hour",
      createdAt: now,
      meta: {
        route: "Big Sur · Hwy 1",
        distanceKm: 412.6,
        topSpeedKmh: 118,
        weather: "golden-hour",
        clock: "19:24",
        latitude: 36.2704,
        longitude: -121.8081,
        driver: "Mika Aoyama",
        vehicle: "gt",
        camera: "Chase cam",
        mood: "golden-hour",
      },
    },
    {
      id: "0f7b2c1a-3001-4d02-8f02-400000000002",
      title: "Dawn over the pass",
      src: "images/photo-pass.jpg",
      latitude: 46.7287,
      longitude: 8.4511,
      mood: "mist",
      createdAt: now,
      meta: {
        route: "Susten Pass",
        distanceKm: 88.2,
        topSpeedKmh: 92,
        weather: "mist",
        clock: "06:12",
        latitude: 46.7287,
        longitude: 8.4511,
        driver: "Ólafur Reynis",
        vehicle: "offroad",
        camera: "Cockpit",
        mood: "mist",
      },
    },
  ];
  for (const photo of photos) store.photos.set(photo.id, photo);
}

export function getMemoryLobbyState(
  view: { latitude: number; longitude: number } | null = null,
): LobbyState {
  ensureMemorySeed();
  const store = getStore();
  const allPlayers = Array.from(store.players.values());
  const { nearby, distant } = interestView(allPlayers, view);

  const rooms = Array.from(store.rooms.values()).map((room) => ({
    ...room,
    seats: room.seats.map((s) => ({
      ...s,
      player: store.players.get(s.playerId) ?? s.player,
    })),
  }));

  return {
    players: [...nearby, ...distant]
      .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0))
      .map((entry) => (entry.player ?? entry) as PlayerRecord),
    rooms,
    requests: Array.from(store.requests.values()),
    waypoints: Array.from(store.waypoints.values()),
    photos: Array.from(store.photos.values()),
    serverTime: Date.now(),
  };
}

export function getMemoryRoomMedia(roomId: string) {
  ensureMemorySeed();
  const room = getStore().rooms.get(roomId);
  if (!room) return null;
  return {
    id: room.id,
    code: room.code,
    name: room.name,
    mediaVideoId: room.mediaVideoId,
    mediaTitle: room.mediaTitle,
    mediaPlaying: room.mediaPlaying,
    mediaBaseSeconds: room.mediaBaseSeconds,
    mediaUpdatedAt: new Date(room.mediaUpdatedAt),
  };
}

export function getMemoryRoomsBroadcasting() {
  ensureMemorySeed();
  return Array.from(getStore().rooms.values())
    .filter((r) => Boolean(r.mediaVideoId) && r.mediaPlaying)
    .map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      mediaVideoId: r.mediaVideoId,
      mediaTitle: r.mediaTitle,
      mediaPlaying: r.mediaPlaying,
      mediaBaseSeconds: r.mediaBaseSeconds,
      mediaUpdatedAt: new Date(r.mediaUpdatedAt),
    }));
}

export function dispatchMemoryAction(action: Action): ActionResponse {
  ensureMemorySeed();
  const store = getStore();
  const now = new Date().toISOString();

  switch (action.type) {
    case "upsertPlayer": {
      const id = action.id ?? makeId();
      const existing = store.players.get(id);
      const record: PlayerRecord = {
        id,
        handle: action.handle,
        avatar: action.avatar,
        vehicle: action.vehicle,
        paint: action.paint,
        telemetry: action.telemetry,
        tuning: clampTuning(action.tuning ?? existing?.tuning ?? null),
        wear: clampWear(action.wear ?? existing?.wear ?? null),
        isLocal: true,
        isNpc: false,
        mood: action.mood,
        updatedAt: now,
      };
      store.players.set(id, record);
      const state = getMemoryLobbyState();
      bus.publish("lobby", state);
      return { ok: true, state };
    }

    case "telemetry": {
      const p = store.players.get(action.playerId);
      if (p) {
        p.telemetry = action.telemetry;
        p.updatedAt = now;
      }
      break;
    }

    case "react": {
      if (!reactionLimiter.check(`react:${action.playerId}`)) {
        return { ok: false, error: "A little breathing room — try reacting again in a minute." };
      }
      const created = createMemoryReaction(action);
      if (!created.ok) return created;
      // A reaction is a broadcast to every traveller, never a private reply.
      publishMemoryReaction(created.item);
      return { ok: true, reaction: created.item };
    }

    case "startLeg": {
      openMemoryLeg(action);
      break;
    }

    case "endLeg": {
      closeMemoryLeg(action);
      break;
    }

    case "setTuning": {
      const p = store.players.get(action.playerId);
      if (p) {
        p.tuning = clampTuning(action.tuning);
        p.updatedAt = now;
      }
      break;
    }

    case "setWear": {
      const p = store.players.get(action.playerId);
      if (p) {
        p.wear = clampWear(action.wear);
        p.updatedAt = now;
      }
      break;
    }

    case "createRoom": {
      const host = store.players.get(action.hostId);
      const roomId = makeId();
      const room: RoomRecord = {
        id: roomId,
        code: makeCode(),
        name: action.name,
        privacy: action.privacy,
        hostId: action.hostId,
        vehicle: action.vehicle,
        paint: action.paint,
        latitude: host?.telemetry.latitude ?? 46.5197,
        longitude: host?.telemetry.longitude ?? 6.6323,
        heading: host?.telemetry.heading ?? 0,
        roadName: "Open Road",
        mediaVideoId: null,
        mediaTitle: null,
        mediaPlaying: false,
        mediaBaseSeconds: 0,
        mediaUpdatedAt: now,
        seats: [
          {
            id: makeId(),
            roomId,
            playerId: action.hostId,
            seatIndex: 0,
            joinedAt: now,
            player: host,
          },
        ],
      };
      store.rooms.set(roomId, room);
      const state = getMemoryLobbyState();
      bus.publish("lobby", state);
      return { ok: true, state };
    }

    case "joinRoom": {
      const target = store.rooms.get(action.roomId);
      if (!target) return { ok: false, error: "Room not found" };
      const taken = new Set(target.seats.map((s) => s.seatIndex));
      let seatIndex = action.seatIndex ?? 1;
      if (taken.has(seatIndex)) {
        seatIndex = 1;
        while (taken.has(seatIndex) && seatIndex < 4) seatIndex++;
      }
      if (seatIndex >= 4) return { ok: false, error: "Vehicle is full" };
      if (!target.seats.some((s) => s.playerId === action.playerId)) {
        target.seats.push({
          id: makeId(),
          roomId: target.id,
          playerId: action.playerId,
          seatIndex,
          joinedAt: now,
          player: store.players.get(action.playerId),
        });
      }
      const state = getMemoryLobbyState();
      bus.publish("lobby", state);
      return { ok: true, state };
    }

    case "leaveRoom": {
      const room = store.rooms.get(action.roomId);
      if (room) {
        room.seats = room.seats.filter((s) => s.playerId !== action.playerId);
        if (room.seats.length === 0) store.rooms.delete(room.id);
      }
      break;
    }

    case "setPrivacy": {
      const room = store.rooms.get(action.roomId);
      if (room) room.privacy = action.privacy;
      break;
    }

    case "requestRide": {
      const reqId = makeId();
      store.requests.set(reqId, {
        id: reqId,
        fromPlayerId: action.fromPlayerId,
        roomId: action.roomId,
        seatIndex: action.seatIndex ?? null,
        message: action.message ?? "",
        status: "pending",
        createdAt: now,
        fromHandle: store.players.get(action.fromPlayerId)?.handle,
        roomName: store.rooms.get(action.roomId)?.name,
      });
      break;
    }

    case "respondRide": {
      const req = store.requests.get(action.requestId);
      if (req) {
        req.status = action.accept ? "accepted" : "declined";
        if (action.accept) {
          const room = store.rooms.get(req.roomId);
          if (room && room.seats.length < 4) {
            const taken = new Set(room.seats.map((s) => s.seatIndex));
            let seatIndex = req.seatIndex ?? 1;
            while (taken.has(seatIndex) && seatIndex < 4) seatIndex++;
            if (seatIndex < 4) {
              room.seats.push({
                id: makeId(),
                roomId: room.id,
                playerId: req.fromPlayerId,
                seatIndex,
                joinedAt: now,
                player: store.players.get(req.fromPlayerId),
              });
            }
          }
        }
      }
      break;
    }

    case "setMedia": {
      const room = store.rooms.get(action.roomId);
      if (room) {
        room.mediaVideoId = action.videoId;
        room.mediaTitle = action.title;
        room.mediaPlaying = action.playing;
        room.mediaBaseSeconds = action.seconds;
        room.mediaUpdatedAt = now;
      }
      break;
    }

    case "addWaypoint": {
      const id = makeId();
      store.waypoints.set(id, {
        id,
        label: action.label,
        latitude: action.latitude,
        longitude: action.longitude,
        note: action.note ?? "",
      });
      break;
    }

    case "removeWaypoint": {
      store.waypoints.delete(action.id);
      break;
    }

    case "addPhoto": {
      addMemoryPhoto(action);
      break;
    }

    case "removePhoto": {
      removeMemoryPhoto(action.id);
      break;
    }

    case "teleport": {
      const p = store.players.get(action.playerId);
      if (p) {
        p.telemetry = {
          ...p.telemetry,
          latitude: action.latitude,
          longitude: action.longitude,
          speed: 0,
          rpm: 800,
          gear: 1,
        };
        p.updatedAt = now;
      }
      break;
    }

    default:
      break;
  }

  const state = getMemoryLobbyState();
  bus.publish("lobby", state);
  return { ok: true, state };
}

/* ------------------------------------------------------------------ */
/* Photos — shared by the in-memory dispatch and the DB-death fallback  */
/* ------------------------------------------------------------------ */

export type PhotoInsert = {
  title: string;
  src: string;
  latitude: number;
  longitude: number;
  mood: string;
  meta?: PhotoMeta | null;
};

/** Store a captured or added photograph in the memory lobby. */
export function addMemoryPhoto(input: PhotoInsert): PhotoRecord {
  ensureMemorySeed();
  const photo: PhotoRecord = {
    id: makeId(),
    title: input.title,
    src: input.src,
    latitude: input.latitude,
    longitude: input.longitude,
    mood: input.mood,
    createdAt: new Date().toISOString(),
    meta: input.meta ?? null,
    caption: input.meta ? formatCaption(input.meta) : `${input.title} · ${input.mood}`,
  };
  getStore().photos.set(photo.id, photo);
  return photo;
}

export function removeMemoryPhoto(id: string): void {
  ensureMemorySeed();
  getStore().photos.delete(id);
}

/** Look up a memory photo by id — used by the image proxy when offline. */
export function getMemoryPhoto(id: string): PhotoRecord | undefined {
  ensureMemorySeed();
  return getStore().photos.get(id);
}
