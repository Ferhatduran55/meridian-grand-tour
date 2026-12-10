/* ------------------------------------------------------------------ *
 * MERIDIAN // GRAND TOUR — shared protocol layer
 * Client, API routes and simulation modules all speak these types.
 * ------------------------------------------------------------------ */

export type VehicleArchetype = "hatchback" | "gt" | "offroad";
export type AtmospherePreset =
  | "golden-hour"
  | "daylight"
  | "dusk"
  | "night"
  | "mist";
export type CameraMode = "chase" | "cockpit" | "passenger" | "phone" | "infotainment";
export type SurfaceKind = "asphalt" | "gravel";
export type SeatIndex = 0 | 1 | 2 | 3;

export const SEAT_LABELS = ["Driver", "Front passenger", "Rear left", "Rear right"] as const;

export type AvatarSpec = {
  name: string;
  age: number;
  pronouns: string;
  skin: string;
  eyes: string;
  hair: string;
  facialHair: string;
  glasses: boolean;
  hat: string;
  outfit: string;
};

export type Telemetry = {
  latitude: number;
  longitude: number;
  altitude: number;
  heading: number;
  speed: number; // km/h
  rpm: number;
  gear: number;
  surface: SurfaceKind;
  lights: boolean;
  hazards: boolean;
  /** Optional high-frequency vehicle state carried by the tick channel. */
  steering?: number;
  wheelSpin?: number;
  throttle?: number;
  brake?: number;
  /** Exterior lamps: −1 left indicator · 0 off · 1 right · 2 hazards. */
  indicator?: number;
  /** Mechanical wear — replicated with the vehicle (0 fresh – 1 worn). */
  wear?: WearState;
  /** Occupant IK — replicated with the vehicle (radians / flags). */
  lookYaw?: number;
  lookPitch?: number;
  phoneRaised?: boolean;
  grip?: number;
  /** Quick-emote gesture id (see EMOTES). Sent as a one-shot on change. */
  emote?: number;
};

/** Replicated gesture vocabulary. 0 = none. */
export const EMOTES = [
  { id: 0, key: "0", label: "None", hint: "clear" },
  { id: 1, key: "1", label: "Wave", hint: "out the window" },
  { id: 2, key: "2", label: "Nod", hint: "to the passenger" },
  { id: 3, key: "3", label: "Glance left", hint: "check the mirror" },
  { id: 4, key: "4", label: "Glance right", hint: "over the shoulder" },
  { id: 5, key: "5", label: "Thumbs up", hint: "good to go" },
] as const;

export type PlayerRecord = {
  id: string;
  handle: string;
  avatar: AvatarSpec;
  vehicle: VehicleArchetype;
  paint: string;
  telemetry: Telemetry;
  tuning: TuningSetup;
  wear: WearState;
  isLocal: boolean;
  isNpc: boolean;
  mood: AtmospherePreset;
  updatedAt: string;
  /** Interest-management metadata (added by the spatial layer). */
  distanceKm?: number;
  coarse?: boolean;
};

export type SeatRecord = {
  id: string;
  roomId: string;
  playerId: string;
  seatIndex: number;
  joinedAt: string;
  player?: PlayerRecord;
};

export type RoomRecord = {
  id: string;
  code: string;
  name: string;
  privacy: "public" | "private";
  hostId: string | null;
  vehicle: VehicleArchetype;
  paint: string;
  latitude: number;
  longitude: number;
  heading: number;
  roadName: string;
  mediaVideoId: string | null;
  mediaTitle: string | null;
  mediaPlaying: boolean;
  mediaBaseSeconds: number;
  mediaUpdatedAt: string;
  seats: SeatRecord[];
};

export type RideRequestRecord = {
  id: string;
  fromPlayerId: string;
  roomId: string;
  seatIndex: number;
  message: string;
  status: "pending" | "accepted" | "declined";
  createdAt: string;
  fromHandle?: string;
  roomName?: string;
};

export type TripLeg = {
  id: string;
  playerId: string;
  handle?: string;
  startedAt: string;
  endedAt: string | null;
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
};

export type TripSummary = {
  legs: number;
  distanceKm: number;
  movingMinutes: number;
  topSpeedKmh: number;
  openLegs: number;
};

export type WorldBoardEntry = {
  key: string;
  label: string;
  handle: string;
  value: string;
};

export type WaypointRecord = {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  note: string;
};

export type PhotoRecord = {
  id: string;
  title: string;
  src: string;
  latitude: number;
  longitude: number;
  mood: string;
  createdAt: string;
  meta?: PhotoMeta | null;
  /** derived — never stored */
  caption?: string;
};

export type LobbyState = {
  players: PlayerRecord[];
  rooms: RoomRecord[];
  requests: RideRequestRecord[];
  waypoints: WaypointRecord[];
  photos: PhotoRecord[];
  serverTime: number;
};

import type { PhotoMeta } from "@/lib/journal";

/* ------------------------------------------------------------------ *
 * Vehicle catalogue — used by the studio, physics and audio engine.
 * ------------------------------------------------------------------ */

export type VehicleSpec = {
  id: VehicleArchetype;
  marque: string;
  model: string;
  klass: string;
  silhouette: "hatch" | "gt" | "suv";
  massKg: number;
  powerKw: number;
  drive: "FWD" | "AWD" | "RWD";
  topSpeedKmh: number;
  zeroToHundred: number;
  gearCount: number;
  redline: number;
  idleRpm: number;
  engineCylinders: number;
  engineTone: "inline4" | "v6sport" | "diesel";
  suspensionTravel: number;
  rideHeight: number;
  grip: number;
  downforce: number;
  blurb: string;
};

export const VEHICLES: Record<VehicleArchetype, VehicleSpec> = {
  hatchback: {
    id: "hatchback",
    marque: "Kadre",
    model: "1.4 Touring",
    klass: "Urban hatchback",
    silhouette: "hatch",
    massKg: 1180,
    powerKw: 86,
    drive: "FWD",
    topSpeedKmh: 186,
    zeroToHundred: 10.4,
    gearCount: 6,
    redline: 6400,
    idleRpm: 820,
    engineCylinders: 4,
    engineTone: "inline4",
    suspensionTravel: 0.16,
    rideHeight: 0.15,
    grip: 0.92,
    downforce: 0.1,
    blurb: "Light, honest, endlessly forgiving. The car you learn a coastline in.",
  },
  gt: {
    id: "gt",
    marque: "Veloce",
    model: "GT-6 Berlinetta",
    klass: "Grand tourer",
    silhouette: "gt",
    massKg: 1460,
    powerKw: 294,
    drive: "RWD",
    topSpeedKmh: 302,
    zeroToHundred: 4.1,
    gearCount: 7,
    redline: 8200,
    idleRpm: 980,
    engineCylinders: 6,
    engineTone: "v6sport",
    suspensionTravel: 0.11,
    rideHeight: 0.1,
    grip: 1.12,
    downforce: 0.42,
    blurb: "Flat-six howl, long gearing, and a chassis that settles at 220.",
  },
  offroad: {
    id: "offroad",
    marque: "Terrano",
    model: "X8 Expedition",
    klass: "Off-road 4x4",
    silhouette: "suv",
    massKg: 2140,
    powerKw: 184,
    drive: "AWD",
    topSpeedKmh: 178,
    zeroToHundred: 9.2,
    gearCount: 6,
    redline: 4800,
    idleRpm: 720,
    engineCylinders: 6,
    engineTone: "diesel",
    suspensionTravel: 0.26,
    rideHeight: 0.31,
    grip: 0.84,
    downforce: 0.05,
    blurb: "Torque down low, long travel, and a low range for the road that isn't.",
  },
};

/* ------------------------------------------------------------------ *
 * Live vehicle tuning — persisted per driver and replicated with the
 * vehicle so onlookers see the setup they are running.
 * ------------------------------------------------------------------ */

/** Mechanical wear — 0 (fresh) → 1 (fully worn) per assembly. */
export type WearState = {
  engine: number;
  tyres: number;
  brakes: number;
  suspension: number;
  body: number;
};

export type TuningSetup = {
  /** 0.85 – 1.25 · ride height multiplier */
  rideHeight: number;
  /** 0 – 1 · soft ↔ firm damper character */
  suspension: number;
  /** 0.85 – 1.2 · tyre grip multiplier */
  grip: number;
  /** 0.45 – 0.75 · front brake bias */
  brakeBias: number;
  /** 0.85 – 1.25 · final drive (acceleration vs top speed) */
  finalDrive: number;
  /** 0.8 – 1.3 · steering ratio */
  steeringRatio: number;
  /** 0 – 2 · exhaust: quiet / sport / track */
  exhaust: number;
};

export const DEFAULT_TUNING: TuningSetup = {
  rideHeight: 1,
  suspension: 0.5,
  grip: 1,
  brakeBias: 0.62,
  finalDrive: 1,
  steeringRatio: 1,
  exhaust: 1,
};

export const TUNING_PRESETS: Record<string, TuningSetup> = {
  comfort: {
    rideHeight: 1.06,
    suspension: 0.22,
    grip: 0.96,
    brakeBias: 0.64,
    finalDrive: 0.92,
    steeringRatio: 0.94,
    exhaust: 0.4,
  },
  sport: {
    rideHeight: 0.92,
    suspension: 0.72,
    grip: 1.1,
    brakeBias: 0.6,
    finalDrive: 1.12,
    steeringRatio: 1.08,
    exhaust: 1.2,
  },
  "off-road": {
    rideHeight: 1.22,
    suspension: 0.3,
    grip: 0.92,
    brakeBias: 0.68,
    finalDrive: 1.05,
    steeringRatio: 1.12,
    exhaust: 0.8,
  },
  track: {
    rideHeight: 0.86,
    suspension: 0.94,
    grip: 1.18,
    brakeBias: 0.57,
    finalDrive: 1.22,
    steeringRatio: 1.18,
    exhaust: 2,
  },
};

const clamp = (value: number, lo: number, hi: number) =>
  Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : (lo + hi) / 2;

export function clampTuning(partial: Partial<TuningSetup> | null | undefined): TuningSetup {
  const source = { ...DEFAULT_TUNING, ...(partial ?? {}) };
  return {
    rideHeight: clamp(source.rideHeight, 0.85, 1.25),
    suspension: clamp(source.suspension, 0, 1),
    grip: clamp(source.grip, 0.85, 1.2),
    brakeBias: clamp(source.brakeBias, 0.45, 0.75),
    finalDrive: clamp(source.finalDrive, 0.85, 1.25),
    steeringRatio: clamp(source.steeringRatio, 0.8, 1.3),
    exhaust: clamp(source.exhaust, 0, 2),
  };
}

/** Effective numbers for the tuning sheet — derived, never stored. */
export function effectiveStats(spec: VehicleSpec, tuning: TuningSetup) {
  const driveFactor = tuning.finalDrive;
  return {
    topSpeedKmh: Math.round(spec.topSpeedKmh / (0.86 + driveFactor * 0.14)),
    zeroToHundred: Number((spec.zeroToHundred / (0.82 + driveFactor * 0.22)).toFixed(1)),
    grip: Number((spec.grip * tuning.grip).toFixed(2)),
    rideHeightMm: Math.round(spec.rideHeight * 1000 * tuning.rideHeight),
    brakeBias: Math.round(tuning.brakeBias * 100),
  };
}

export type PaintSpec = { id: string; name: string; hex: string; metalness: number };

export const PAINTS: PaintSpec[] = [
  { id: "amber", name: "Signal Amber", hex: "#E8873A", metalness: 0.55 },
  { id: "green", name: "Route Green", hex: "#2FA97F", metalness: 0.5 },
  { id: "glacier", name: "Glacier White", hex: "#DCE3E2", metalness: 0.35 },
  { id: "oxide", name: "Oxide Red", hex: "#A93B2C", metalness: 0.5 },
  { id: "graphite", name: "Graphite", hex: "#2A322F", metalness: 0.7 },
  { id: "cobalt", name: "Midnight Cobalt", hex: "#2B3C63", metalness: 0.62 },
];

export const ATMOSPHERES: Record<
  AtmospherePreset,
  {
    label: string;
    skyTop: string;
    skyHorizon: string;
    fog: string;
    sun: string;
    sunIntensity: number;
    ambient: number;
    fogDensity: number;
    lampsOn: number;
    clock: string;
  }
> = {
  "golden-hour": {
    label: "Golden Hour",
    skyTop: "#2A4A6B",
    skyHorizon: "#F0A15C",
    fog: "#D9945C",
    sun: "#FFC489",
    sunIntensity: 2.5,
    ambient: 0.75,
    fogDensity: 0.00019,
    lampsOn: 0.35,
    clock: "19:24",
  },
  daylight: {
    label: "Crisp Daylight",
    skyTop: "#2E6FB7",
    skyHorizon: "#BFD9EC",
    fog: "#C7DCEA",
    sun: "#FFF4E2",
    sunIntensity: 3.1,
    ambient: 1.05,
    fogDensity: 0.00013,
    lampsOn: 0,
    clock: "13:07",
  },
  dusk: {
    label: "Warm Dusk",
    skyTop: "#22314F",
    skyHorizon: "#C9724B",
    fog: "#8E5F52",
    sun: "#FFA66B",
    sunIntensity: 1.6,
    ambient: 0.55,
    fogDensity: 0.00026,
    lampsOn: 0.7,
    clock: "20:41",
  },
  night: {
    label: "Starry Night",
    skyTop: "#070C18",
    skyHorizon: "#1B2A44",
    fog: "#111C2C",
    sun: "#8FB4E8",
    sunIntensity: 0.45,
    ambient: 0.28,
    fogDensity: 0.00034,
    lampsOn: 1,
    clock: "23:52",
  },
  mist: {
    label: "Misty Morning",
    skyTop: "#7C8B93",
    skyHorizon: "#C6C9C2",
    fog: "#B9BEB8",
    sun: "#E7E2D2",
    sunIntensity: 1.1,
    ambient: 0.9,
    fogDensity: 0.00072,
    lampsOn: 0.45,
    clock: "06:38",
  },
};

/* ------------------------------------------------------------------ *
 * Global geospatial reference points (NavMap teleport targets)
 * ------------------------------------------------------------------ */

export type Place = {
  name: string;
  region: string;
  latitude: number;
  longitude: number;
  road: string;
  elevation?: number;
};

export const PLACES: Place[] = [
  { name: "Kyoto", region: "Japan", latitude: 35.0116, longitude: 135.7681, road: "Kanmon Coast Route", elevation: 56 },
  { name: "Reykjavík", region: "Iceland", latitude: 64.1466, longitude: -21.9426, road: "Þingvallavegur 36", elevation: 12 },
  { name: "Queenstown", region: "New Zealand", latitude: -45.0312, longitude: 168.6626, road: "Crown Range Road", elevation: 312 },
  { name: "Moab", region: "Utah, USA", latitude: 38.5733, longitude: -109.5498, road: "Utah 128 — River Road", elevation: 1227 },
  { name: "Interlaken", region: "Switzerland", latitude: 46.6863, longitude: 7.8632, road: "Sustenpassstrasse", elevation: 568 },
  { name: "Cape Town", region: "South Africa", latitude: -33.9249, longitude: 18.4241, road: "Chapman's Peak Drive", elevation: 24 },
  { name: "Banff", region: "Alberta, Canada", latitude: 51.1784, longitude: -115.5708, road: "Icefields Parkway 93", elevation: 1383 },
  { name: "Big Sur", region: "California, USA", latitude: 36.2704, longitude: -121.8081, road: "Cabrillo Highway 1", elevation: 42 },
  { name: "Tromsø", region: "Norway", latitude: 69.6492, longitude: 18.9553, road: "E8 Kvaløya Loop", elevation: 10 },
  { name: "San Pedro de Atacama", region: "Chile", latitude: -22.9087, longitude: -68.1997, road: "Ruta 23 — Salar", elevation: 2438 },
  { name: "Betws-y-Coed", region: "Wales, UK", latitude: 53.0911, longitude: -3.7964, road: "A4069 Black Mountain", elevation: 145 },
  { name: "Tórshavn", region: "Faroe Islands", latitude: 62.0079, longitude: -6.7719, road: "Oyggjarvegur 10", elevation: 34 },
  { name: "Ushuaia", region: "Argentina", latitude: -54.8019, longitude: -68.303, road: "Ruta 3 — Fin del Mundo", elevation: 23 },
  { name: "Niseko", region: "Hokkaido, Japan", latitude: 42.8048, longitude: 140.6874, road: "Niseko Panorama Line", elevation: 210 },
  { name: "Sedona", region: "Arizona, USA", latitude: 34.8697, longitude: -111.761, road: "Red Rock Scenic Byway", elevation: 1320 },
];

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export type GraphicsPreset = "low" | "medium" | "high" | "ultra";

export type GraphicsSettings = {
  preset: GraphicsPreset;
  renderScale: number; // 0.5 – 1.5
  streamingRadius: number; // 1.0 – 8.0 km
  shadowQuality: 0 | 1 | 2 | 3; // off / 1024 / 2048 / 4096
  foliageDensity: number; // 0 – 1
  reflections: boolean;
  antiAliasing: "off" | "fxaa" | "smaa";
  bloom: boolean;
  motionBlur: boolean;
};

export type AudioSettings = {
  master: number;
  engine: number;
  road: number;
  foley: number;
  environment: number;
  media: number;
  muted: boolean;
};

export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsSettings> = {
  low: {
    preset: "low",
    renderScale: 0.7,
    streamingRadius: 1.6,
    shadowQuality: 0,
    foliageDensity: 0.25,
    reflections: false,
    antiAliasing: "off",
    bloom: false,
    motionBlur: false,
  },
  medium: {
    preset: "medium",
    renderScale: 1,
    streamingRadius: 3,
    shadowQuality: 1,
    foliageDensity: 0.55,
    reflections: true,
    antiAliasing: "fxaa",
    bloom: true,
    motionBlur: false,
  },
  high: {
    preset: "high",
    renderScale: 1.15,
    streamingRadius: 5,
    shadowQuality: 2,
    foliageDensity: 0.85,
    reflections: true,
    antiAliasing: "smaa",
    bloom: true,
    motionBlur: true,
  },
  ultra: {
    preset: "ultra",
    renderScale: 1.4,
    streamingRadius: 8,
    shadowQuality: 3,
    foliageDensity: 1,
    reflections: true,
    antiAliasing: "smaa",
    bloom: true,
    motionBlur: true,
  },
};

export const DEFAULT_AUDIO: AudioSettings = {
  master: 0.8,
  engine: 0.75,
  road: 0.55,
  foley: 0.6,
  environment: 0.45,
  media: 0.7,
  muted: false,
};

/* ------------------------------------------------------------------ *
 * Action protocol (POST /api/actions)
 * ------------------------------------------------------------------ */

export type Action =
  | {
      type: "upsertPlayer";
      id?: string;
      handle: string;
      avatar: AvatarSpec;
      vehicle: VehicleArchetype;
      paint: string;
      mood: AtmospherePreset;
      telemetry: Telemetry;
      tuning?: TuningSetup;
      wear?: WearState;
    }
  | { type: "telemetry"; playerId: string; telemetry: Telemetry }
  | {
      type: "createRoom";
      hostId: string;
      name: string;
      privacy: "public" | "private";
      vehicle: VehicleArchetype;
      paint: string;
    }
  | { type: "joinRoom"; roomId: string; playerId: string; seatIndex?: number }
  | { type: "leaveRoom"; roomId: string; playerId: string }
  | { type: "setPrivacy"; roomId: string; privacy: "public" | "private" }
  | { type: "kickSeat"; roomId: string; seatIndex: number }
  | { type: "requestRide"; fromPlayerId: string; roomId: string; seatIndex: number; message: string }
  | { type: "respondRide"; requestId: string; accept: boolean }
  | {
      type: "setMedia";
      roomId: string;
      videoId: string | null;
      title: string | null;
      playing: boolean;
      seconds: number;
    }
  | { type: "addWaypoint"; label: string; latitude: number; longitude: number; note: string }
  | { type: "removeWaypoint"; id: string }
  | {
      type: "addPhoto";
      title: string;
      src: string;
      latitude: number;
      longitude: number;
      mood: string;
      meta?: PhotoMeta;
    }
  | { type: "removePhoto"; id: string }
  | {
      type: "annotate";
      playerId: string;
      targetType: "photo" | "leg" | "waypoint";
      targetId: string;
      note: string;
      author: string;
    }
  | { type: "teleport"; playerId: string; latitude: number; longitude: number }
  | {
      type: "honk";
      playerId: string;
      latitude: number;
      longitude: number;
      on: boolean;
      vehicle: VehicleArchetype;
    }
  | {
      type: "react";
      playerId: string;
      targetType: "photo" | "leg" | "trip";
      targetId: string;
      kind: string;
    }
  | { type: "setTuning"; playerId: string; tuning: TuningSetup }
  | { type: "setWear"; playerId: string; wear: WearState }
  | { type: "serviceVehicle"; playerId: string }
  | {
      type: "saveProfile";
      id?: string;
      name: string;
      handle: string;
      avatar: AvatarSpec;
      vehicle: VehicleArchetype;
      paint: string;
      mood: AtmospherePreset;
      tuning: TuningSetup;
      wear: WearState;
      homeLatitude: number;
      homeLongitude: number;
    }
  | { type: "deleteProfile"; id: string }
  | {
      type: "startLeg";
      playerId: string;
      latitude: number;
      longitude: number;
      roadName: string;
      weather: string;
      vehicle: VehicleArchetype;
    }
  | {
      type: "endLeg";
      playerId: string;
      latitude: number;
      longitude: number;
      distanceKm: number;
      topSpeedKmh: number;
      avgSpeedKmh: number;
      movingSeconds: number;
      weather: string;
      /** downsampled telemetry for replay */
      samples?: {
        t: number;
        latitude: number;
        longitude: number;
        altitude: number;
        heading: number;
        speedKmh: number;
        gear: number;
      }[];
    };

/**
 * High-frequency actions (`telemetry`, `honk`) answer with a lite ack and
 * publish a compact tick frame instead of recomputing the whole lobby.
 */
export type ActionResponse =
  | { ok: true; state?: LobbyState; reaction?: import("@/lib/reaction-feed").ReactionFeedItem }
  | { ok: false; error: string };
