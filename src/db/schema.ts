import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

/* ------------------------------------------------------------------ */
/* Shared payload shapes (kept in sync with src/lib/types.ts)          */
/* ------------------------------------------------------------------ */

export type TuningSetup = {
  rideHeight: number;
  suspension: number;
  grip: number;
  brakeBias: number;
  finalDrive: number;
  steeringRatio: number;
  exhaust: number;
};

export type PhotoMeta = {
  route: string;
  distanceKm: number;
  topSpeedKmh: number;
  weather: string;
  clock: string;
  latitude: number;
  longitude: number;
  driver: string;
  vehicle: string;
  camera: string;
  mood: string;
};

export type WearState = {
  engine: number;
  tyres: number;
  brakes: number;
  suspension: number;
  body: number;
};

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
  speed: number;
  rpm: number;
  gear: number;
  surface: "asphalt" | "gravel";
  lights: boolean;
  hazards: boolean;
};

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

export const players = pgTable("players", {
  id: uuid("id").defaultRandom().primaryKey(),
  handle: text("handle").notNull(),
  avatar: jsonb("avatar").$type<AvatarSpec>().notNull(),
  vehicle: text("vehicle").notNull().default("hatchback"),
  paint: text("paint").notNull().default("amber"),
  telemetry: jsonb("telemetry").$type<Telemetry>().notNull(),
  tuning: jsonb("tuning").$type<TuningSetup | null>(),
  wear: jsonb("wear").$type<WearState | null>(),
  isLocal: boolean("is_local").notNull().default(false),
  isNpc: boolean("is_npc").notNull().default(false),
  mood: text("mood").notNull().default("golden-hour"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const vehicleRooms = pgTable("vehicle_rooms", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  privacy: text("privacy").notNull().default("public"),
  hostId: uuid("host_id").references(() => players.id, { onDelete: "set null" }),
  vehicle: text("vehicle").notNull().default("hatchback"),
  paint: text("paint").notNull().default("amber"),
  latitude: doublePrecision("latitude").notNull().default(0),
  longitude: doublePrecision("longitude").notNull().default(0),
  heading: real("heading").notNull().default(0),
  roadName: text("road_name").notNull().default("Uncharted"),
  mediaVideoId: text("media_video_id"),
  mediaTitle: text("media_title"),
  mediaPlaying: boolean("media_playing").notNull().default(false),
  mediaBaseSeconds: real("media_base_seconds").notNull().default(0),
  mediaUpdatedAt: timestamp("media_updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const roomSeats = pgTable("room_seats", {
  id: uuid("id").defaultRandom().primaryKey(),
  roomId: uuid("room_id")
    .references(() => vehicleRooms.id, { onDelete: "cascade" })
    .notNull(),
  playerId: uuid("player_id")
    .references(() => players.id, { onDelete: "cascade" })
    .notNull(),
  seatIndex: integer("seat_index").notNull(),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
});

export const rideRequests = pgTable("ride_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  fromPlayerId: uuid("from_player_id")
    .references(() => players.id, { onDelete: "cascade" })
    .notNull(),
  roomId: uuid("room_id")
    .references(() => vehicleRooms.id, { onDelete: "cascade" })
    .notNull(),
  seatIndex: integer("seat_index").notNull().default(1),
  message: text("message").notNull().default(""),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const waypoints = pgTable("waypoints", {
  id: uuid("id").defaultRandom().primaryKey(),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  note: text("note").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const tripPhotos = pgTable("trip_photos", {
  id: uuid("id").defaultRandom().primaryKey(),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  src: text("src").notNull(),
  meta: jsonb("meta").$type<PhotoMeta | null>(),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  mood: text("mood").notNull().default("golden-hour"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** One continuous leg of a journey — started on ignition, closed on arrival. */
export const tripLegs = pgTable("trip_legs", {
  id: uuid("id").defaultRandom().primaryKey(),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  startLatitude: doublePrecision("start_latitude").notNull().default(0),
  startLongitude: doublePrecision("start_longitude").notNull().default(0),
  endLatitude: doublePrecision("end_latitude"),
  endLongitude: doublePrecision("end_longitude"),
  distanceKm: real("distance_km").notNull().default(0),
  topSpeedKmh: real("top_speed_kmh").notNull().default(0),
  avgSpeedKmh: real("avg_speed_kmh").notNull().default(0),
  movingSeconds: integer("moving_seconds").notNull().default(0),
  roadName: text("road_name").notNull().default(""),
  weather: text("weather").notNull().default("clear"),
  vehicle: text("vehicle").notNull().default("hatchback"),
  /** downsampled telemetry so anyone can watch this leg again */
  samples: jsonb("samples").$type<
    {
      t: number;
      latitude: number;
      longitude: number;
      altitude: number;
      heading: number;
      speedKmh: number;
      gear: number;
    }[] | null
  >(),
});

/** Named driver slot — who you are, what you drive and where you left off. */
export const driverProfiles = pgTable("driver_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  handle: text("handle").notNull(),
  avatar: jsonb("avatar").$type<AvatarSpec>().notNull(),
  vehicle: text("vehicle").notNull().default("hatchback"),
  paint: text("paint").notNull().default("amber"),
  mood: text("mood").notNull().default("golden-hour"),
  tuning: jsonb("tuning").$type<TuningSetup | null>(),
  wear: jsonb("wear").$type<WearState | null>(),
  homeLatitude: doublePrecision("home_latitude").notNull().default(0),
  homeLongitude: doublePrecision("home_longitude").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** A note pinned to a photo, a leg or a waypoint. */
export const annotations = pgTable("annotations", {
  id: uuid("id").defaultRandom().primaryKey(),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  targetType: text("target_type").notNull().default("photo"),
  targetId: text("target_id").notNull().default(""),
  note: text("note").notNull().default(""),
  author: text("author").notNull().default(""),
  tags: jsonb("tags").$type<string[] | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** A reaction to a moment — a photo, a leg or a whole trip. */
export const reactions = pgTable("reactions", {
  id: uuid("id").defaultRandom().primaryKey(),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  targetType: text("target_type").notNull().default("photo"),
  targetId: text("target_id").notNull().default(""),
  kind: text("kind").notNull().default("loved"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("reactions_feed_order_idx").on(table.createdAt.desc(), table.id.desc()),
  index("reactions_type_order_idx").on(table.targetType, table.createdAt.desc(), table.id.desc()),
  index("reactions_target_idx").on(table.targetType, table.targetId),
]);

export const playersRelations = relations(players, ({ many }) => ({
  seats: many(roomSeats),
  legs: many(tripLegs),
}));

export const tripLegsRelations = relations(tripLegs, ({ one }) => ({
  player: one(players, { fields: [tripLegs.playerId], references: [players.id] }),
}));

export const roomsRelations = relations(vehicleRooms, ({ many }) => ({
  seats: many(roomSeats),
  requests: many(rideRequests),
}));

export const seatsRelations = relations(roomSeats, ({ one }) => ({
  room: one(vehicleRooms, { fields: [roomSeats.roomId], references: [vehicleRooms.id] }),
  player: one(players, { fields: [roomSeats.playerId], references: [players.id] }),
}));

export const requestsRelations = relations(rideRequests, ({ one }) => ({
  from: one(players, { fields: [rideRequests.fromPlayerId], references: [players.id] }),
  room: one(vehicleRooms, { fields: [rideRequests.roomId], references: [vehicleRooms.id] }),
}));

export const seedNow = sql`select 1`;
