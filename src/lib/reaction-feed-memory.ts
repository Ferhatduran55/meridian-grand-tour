import { getMemoryLobbyState, ensureMemorySeed } from "@/lib/lobby-memory";
import { bus } from "@/lib/bus";
import { REACTIONS, isReaction, type ReactionId } from "@/lib/social";
import type { PhotoMeta } from "@/lib/journal";
import {
  decodeReactionCursor,
  emptyReactionCounts,
  encodeReactionCursor,
  isReactionTargetType,
  isUuid,
  type ReactionFeedItem,
  type ReactionFeedPage,
  type ReactionFilter,
  type ReactionTargetType,
} from "@/lib/reaction-feed";
import { fallbackTripLegs, placeFor } from "@/lib/world-fallback";


/**
 * The world feed without PostgreSQL.
 *
 * The seeded lobby is already served in memory, so reactions must live in
 * memory too: reading, creating and broadcasting them all go through this
 * module when no database is reachable. Rows are plain records, and the same
 * `ReactionFeedPage` shape the database path returns is produced here.
 */

type MemoryReaction = {
  id: string;
  playerId: string | null;
  targetType: ReactionTargetType;
  targetId: string;
  kind: ReactionId;
  createdAt: number;
  /** reactions created in this process — the only ones that can be removed */
  transient: boolean;
};

type FeedStore = {
  seeded: boolean;
  rows: MemoryReaction[];
};

const globalForFeed = globalThis as typeof globalThis & {
  __meridianMemoryFeed?: FeedStore;
};

function getFeed(): FeedStore {
  if (!globalForFeed.__meridianMemoryFeed) {
    globalForFeed.__meridianMemoryFeed = { seeded: false, rows: [] };
  }
  return globalForFeed.__meridianMemoryFeed;
}

const uuid = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `0f7b2c1a-9000-4a09-8f09-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`;

/** Stable ids for the seeded reactions, so paging and refresh are repeatable. */
const SEED_ROWS: Array<{
  id: string;
  handle: string;
  kind: ReactionId;
  minutesAgo: number;
  target: { type: ReactionTargetType; index: number };
}> = [
  { id: "0f7b2c1a-4001-4e01-8f01-500000000001", handle: "Mika Aoyama", kind: "scenic", minutesAgo: 14, target: { type: "photo", index: 0 } },
  { id: "0f7b2c1a-4002-4e02-8f02-500000000002", handle: "Tessa Marchetti", kind: "loved", minutesAgo: 9, target: { type: "photo", index: 0 } },
  { id: "0f7b2c1a-4003-4e03-8f03-500000000003", handle: "Rowan Whitfield", kind: "wild", minutesAgo: 5, target: { type: "leg", index: 0 } },
  { id: "0f7b2c1a-4004-4e04-8f04-500000000004", handle: "Ingrid Solheim", kind: "cosy", minutesAgo: 2, target: { type: "photo", index: 1 } },
  { id: "0f7b2c1a-4005-4e05-8f05-500000000005", handle: "Diego Ferrer", kind: "quick", minutesAgo: 26, target: { type: "leg", index: 2 } },
  { id: "0f7b2c1a-4006-4e06-8f06-500000000006", handle: "Ólafur Reynis", kind: "scenic", minutesAgo: 41, target: { type: "trip", index: 0 } },
];

function seedFeed(): FeedStore {
  const feed = getFeed();
  if (feed.seeded) return feed;
  feed.seeded = true;

  const lobby = getMemoryLobbyState(null);
  const legs = fallbackTripLegs();
  const byHandle = new Map(lobby.players.map((player) => [player.handle, player.id]));
  const base = Date.now();

  feed.rows = SEED_ROWS.flatMap((seed) => {
    const playerId = byHandle.get(seed.handle) ?? null;
    const targetId =
      seed.target.type === "photo"
        ? lobby.photos[seed.target.index]?.id
        : seed.target.type === "leg"
          ? legs[seed.target.index % legs.length]?.id
          : lobby.players[seed.target.index % lobby.players.length]?.id;
    if (!playerId || !targetId) return [];
    return [
      {
        id: seed.id,
        playerId,
        targetType: seed.target.type,
        targetId,
        kind: seed.kind,
        createdAt: base - seed.minutesAgo * 60_000,
        transient: false,
      },
    ];
  });

  return feed;
}

/** Resolve one row into the compact, self-contained moment the UI renders. */
function toItem(row: MemoryReaction): ReactionFeedItem {
  const lobby = getMemoryLobbyState(null);
  const legs = fallbackTripLegs();
  const actor = lobby.players.find((player) => player.id === row.playerId) ?? null;
  const reaction = REACTIONS.find((entry) => entry.id === row.kind)!;

  let title = "A moment no longer in the journal";
  let detail = "This moment has been removed, but the reaction remains.";
  let location: string | null = null;
  let imageUrl: string | null = null;
  let available = false;
  let replayAvailable = false;

  if (row.targetType === "photo") {
    const photo = lobby.photos.find((entry) => entry.id === row.targetId);
    if (photo) {
      const meta = photo.meta as PhotoMeta | undefined;
      title = photo.title;
      detail = meta
        ? `${meta.route} · ${meta.weather.toLowerCase()} · ${meta.clock}`
        : `Trip photograph · ${photo.mood.replaceAll("-", " ")}`;
      location = placeFor(photo.latitude, photo.longitude).name;
      // Never put a data URI in the feed — the proxy serves it on demand.
      imageUrl = photo.src.startsWith("data:image/")
        ? `/api/reaction-image?id=${encodeURIComponent(photo.id)}`
        : /^images\/[a-z0-9_./-]+$/i.test(photo.src) && !photo.src.includes("..")
          ? `/${photo.src}`
          : null;
      available = true;
    }
  } else if (row.targetType === "leg") {
    const leg = legs.find((entry) => entry.id === row.targetId);
    if (leg) {
      title = leg.roadName || "An uncharted stretch of road";
      detail = `${leg.distanceKm.toFixed(1)} km driven · ${leg.weather.replaceAll("-", " ")}`;
      location = placeFor(leg.startLatitude, leg.startLongitude).name;
      available = true;
      replayAvailable = leg.replayAvailable;
    }
  } else {
    const driver = lobby.players.find((player) => player.id === row.targetId);
    if (driver) {
      title = `${driver.handle}’s roadbook`;
      detail = `A journey in the ${driver.vehicle}`;
      location = placeFor(driver.telemetry.latitude, driver.telemetry.longitude).name;
      available = true;
    }
  }

  return {
    id: row.id,
    kind: row.kind,
    label: reaction.label,
    note: reaction.note,
    createdAt: new Date(row.createdAt).toISOString(),
    actor: {
      id: row.playerId,
      handle: actor?.handle ?? "Traveller",
      vehicle: actor?.vehicle ?? "hatchback",
      paint: actor?.paint ?? "amber",
    },
    target: { type: row.targetType, id: row.targetId, title, detail, location, imageUrl, available, replayAvailable },
  };
}

export function fallbackReactionFeed(
  filter: ReactionFilter,
  limit: number,
  before?: string | null,
): ReactionFeedPage {
  ensureMemorySeed();
  const feed = seedFeed();

  const matched = feed.rows
    .filter(
      (row) =>
        (filter.kind === "all" || row.kind === filter.kind) &&
        (filter.targetType === "all" || row.targetType === filter.targetType),
    )
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

  const counts = emptyReactionCounts();
  for (const row of matched) counts[row.kind] += 1;

  const cursor = before ? decodeReactionCursor(before) : null;
  const remaining = cursor
    ? matched.filter(
        (row) => row.createdAt < cursor.createdAt.getTime() || (row.createdAt === cursor.createdAt.getTime() && row.id < cursor.id),
      )
    : matched;

  const page = remaining.slice(0, limit);
  const hasMore = remaining.length > limit;
  const last = page.at(-1);

  return {
    items: page.map(toItem),
    nextCursor: hasMore && last ? encodeReactionCursor(new Date(last.createdAt), last.id) : null,
    hasMore,
    total: filter.kind === "all" ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[filter.kind],
    counts,
    serverTime: Date.now(),
  };
}

export type CreateMemoryReactionInput = {
  playerId: string;
  targetType: string;
  targetId: string;
  kind: string;
};

/** The in-memory twin of `createFeedReaction`. */
export function createMemoryReaction(
  input: CreateMemoryReactionInput,
): { ok: true; item: ReactionFeedItem } | { ok: false; error: string } {
  ensureMemorySeed();
  if (!isReaction(input.kind)) return { ok: false, error: "Unknown reaction." };
  if (!isReactionTargetType(input.targetType)) return { ok: false, error: "Unknown moment type." };
  if (!isUuid(input.playerId) || !isUuid(input.targetId)) {
    return { ok: false, error: "Choose a real traveller and a real moment." };
  }

  const lobby = getMemoryLobbyState(null);
  const actor = lobby.players.find((player) => player.id === input.playerId);
  if (!actor) return { ok: false, error: "Traveller not found." };

  const targetExists =
    input.targetType === "photo"
      ? lobby.photos.some((photo) => photo.id === input.targetId)
      : input.targetType === "leg"
        ? fallbackTripLegs().some((leg) => leg.id === input.targetId)
        : lobby.players.some((player) => player.id === input.targetId);
  if (!targetExists) return { ok: false, error: "That moment is no longer available." };

  const row: MemoryReaction = {
    id: uuid(),
    playerId: input.playerId,
    targetType: input.targetType,
    targetId: input.targetId,
    kind: input.kind,
    createdAt: Date.now(),
    transient: true,
  };
  seedFeed().rows.push(row);

  return { ok: true, item: toItem(row) };
}

/** Remove a reaction this process created; seeded history stays. */
export function removeMemoryReaction(id: string): boolean {
  const feed = seedFeed();
  const index = feed.rows.findIndex((row) => row.id === id && row.transient);
  if (index === -1) return false;
  feed.rows.splice(index, 1);
  return true;
}

/** Broadcast a freshly created moment to every connected traveller. */
export function publishMemoryReaction(item: ReactionFeedItem): void {
  bus.publishNotice({ kind: "reaction", item });
}
