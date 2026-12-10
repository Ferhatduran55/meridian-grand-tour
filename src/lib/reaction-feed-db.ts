import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { players, reactions, tripLegs, tripPhotos } from "@/db/schema";
import { haversineKm } from "@/lib/sim/geo";
import { PLACES } from "@/lib/types";
import { REACTIONS, isReaction, type ReactionId } from "@/lib/social";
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

const missingTitle: Record<ReactionTargetType, string> = {
  photo: "A photo no longer in the journal",
  leg: "A leg no longer in the roadbook",
  trip: "A journey no longer available",
};

/** Give a reaction its place on the map without inventing a road name. */
function placeLabel(latitude: number, longitude: number): string {
  let closest = PLACES[0];
  let distance = Infinity;
  for (const place of PLACES) {
    const next = haversineKm({ latitude, longitude }, place);
    if (next < distance) {
      closest = place;
      distance = next;
    }
  }
  if (distance < 80) return `${closest.name} · ${closest.region}`;
  return `${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? "N" : "S"} · ${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? "E" : "W"}`;
}

/** Never put data-URI photographs in the JSON feed or on the SSE wire. */
function thumbnail(id: string, head: string): string | null {
  if (head.startsWith("data:image/")) return `/api/reaction-image?id=${encodeURIComponent(id)}`;
  if (/^images\/[a-z0-9_./-]+$/i.test(head) && !head.includes("..")) return `/${head}`;
  return null;
}

/** Hydrate a page in three bounded batch lookups, not one query per card. */
async function hydrate(rows: (typeof reactions.$inferSelect)[]): Promise<ReactionFeedItem[]> {
  if (rows.length === 0) return [];
  const actorIds = rows.map((r) => r.playerId).filter(isUuid);
  const tripIds = rows.filter((r) => r.targetType === "trip").map((r) => r.targetId).filter(isUuid);
  const personIds = [...new Set([...actorIds, ...tripIds])];
  const photoIds = [...new Set(rows.filter((r) => r.targetType === "photo").map((r) => r.targetId).filter(isUuid))];
  const legIds = [...new Set(rows.filter((r) => r.targetType === "leg").map((r) => r.targetId).filter(isUuid))];

  const [people, photos, legs] = await Promise.all([
    personIds.length
      ? db.select({ id: players.id, handle: players.handle, vehicle: players.vehicle, paint: players.paint, telemetry: players.telemetry })
          .from(players).where(inArray(players.id, personIds))
      : [],
    photoIds.length
      ? db.select({
          id: tripPhotos.id,
          title: tripPhotos.title,
          srcHead: sql<string>`left(${tripPhotos.src}, 100)`,
          meta: tripPhotos.meta,
          mood: tripPhotos.mood,
          latitude: tripPhotos.latitude,
          longitude: tripPhotos.longitude,
        }).from(tripPhotos).where(inArray(tripPhotos.id, photoIds))
      : [],
    legIds.length
      ? db.select({
          id: tripLegs.id,
          roadName: tripLegs.roadName,
          distanceKm: tripLegs.distanceKm,
          weather: tripLegs.weather,
          replayAvailable: sql<boolean>`coalesce(jsonb_array_length(${tripLegs.samples}) >= 2, false)`,
          startLatitude: tripLegs.startLatitude,
          startLongitude: tripLegs.startLongitude,
        }).from(tripLegs).where(inArray(tripLegs.id, legIds))
      : [],
  ]);

  const byPerson = new Map(people.map((p) => [p.id, p]));
  const byPhoto = new Map(photos.map((p) => [p.id, p]));
  const byLeg = new Map(legs.map((l) => [l.id, l]));

  return rows.map((row) => {
    const kind: ReactionId = isReaction(row.kind) ? row.kind : "loved";
    const reaction = REACTIONS.find((r) => r.id === kind)!;
    const type: ReactionTargetType = isReactionTargetType(row.targetType) ? row.targetType : "trip";
    const actor = row.playerId ? byPerson.get(row.playerId) : null;
    let title = missingTitle[type];
    let detail = "This moment has been removed, but the reaction remains.";
    let location: string | null = null;
    let imageUrl: string | null = null;
    let available = false;
    let replayAvailable = false;

    if (type === "photo") {
      const photo = byPhoto.get(row.targetId);
      if (photo) {
        title = photo.title;
        detail = photo.meta
          ? `${photo.meta.route} · ${photo.meta.weather.toLowerCase()} · ${photo.meta.clock}`
          : `Trip photograph · ${photo.mood.replaceAll("-", " ")}`;
        location = placeLabel(photo.latitude, photo.longitude);
        imageUrl = thumbnail(photo.id, photo.srcHead);
        available = true;
      }
    } else if (type === "leg") {
      const leg = byLeg.get(row.targetId);
      if (leg) {
        title = leg.roadName || "An uncharted stretch of road";
        detail = `${leg.distanceKm.toFixed(1)} km driven · ${leg.weather.toLowerCase()}`;
        location = placeLabel(leg.startLatitude, leg.startLongitude);
        available = true;
        replayAvailable = leg.replayAvailable;
      }
    } else {
      const driver = byPerson.get(row.targetId);
      if (driver) {
        title = `${driver.handle}’s roadbook`;
        detail = `A journey in the ${driver.vehicle}`;
        location = placeLabel(driver.telemetry.latitude, driver.telemetry.longitude);
        available = true;
      }
    }

    return {
      id: row.id,
      kind,
      label: reaction.label,
      note: reaction.note,
      createdAt: row.createdAt.toISOString(),
      actor: {
        id: row.playerId,
        handle: actor?.handle ?? "Traveller",
        vehicle: actor?.vehicle ?? "hatchback",
        paint: actor?.paint ?? "amber",
      },
      target: { type, id: row.targetId, title, detail, location, imageUrl, available, replayAvailable },
    } satisfies ReactionFeedItem;
  });
}

export type ReactionFeedOptions = {
  filter: ReactionFilter;
  limit: number;
  before?: string | null;
};

export async function listReactionFeed(options: ReactionFeedOptions): Promise<ReactionFeedPage> {
  const { filter } = options;
  const limit = Math.min(24, Math.max(1, Math.floor(options.limit)));
  const before = options.before ? decodeReactionCursor(options.before) : null;
  if (options.before && !before) throw new Error("Invalid reaction cursor.");

  const conditions: SQL[] = [];
  if (filter.kind !== "all") conditions.push(eq(reactions.kind, filter.kind));
  if (filter.targetType !== "all") conditions.push(eq(reactions.targetType, filter.targetType));
  if (before) {
    conditions.push(
      or(
        lt(reactions.createdAt, before.createdAt),
        and(eq(reactions.createdAt, before.createdAt), lt(reactions.id, before.id)),
      )!,
    );
  }

  const tallyCondition = filter.targetType === "all" ? undefined : eq(reactions.targetType, filter.targetType);
  const [rows, tallyRows] = await Promise.all([
    db.select().from(reactions).where(and(...conditions))
      .orderBy(desc(reactions.createdAt), desc(reactions.id)).limit(limit + 1),
    db.select({ kind: reactions.kind, count: sql<number>`count(*)::int` })
      .from(reactions).where(tallyCondition).groupBy(reactions.kind),
  ]);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const counts = emptyReactionCounts();
  for (const row of tallyRows) if (isReaction(row.kind)) counts[row.kind] = row.count;
  const last = page.at(-1);

  return {
    items: await hydrate(page),
    nextCursor: hasMore && last ? encodeReactionCursor(last.createdAt, last.id) : null,
    hasMore,
    total: filter.kind === "all" ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[filter.kind],
    counts,
    serverTime: Date.now(),
  };
}

export type CreateReactionInput = {
  playerId: string;
  targetId: string;
  targetType: ReactionTargetType;
  kind: string;
};

export async function createFeedReaction(
  input: CreateReactionInput,
): Promise<{ ok: true; item: ReactionFeedItem } | { ok: false; error: string }> {
  if (!isReaction(input.kind)) return { ok: false, error: "Unknown reaction." };
  if (!isReactionTargetType(input.targetType)) return { ok: false, error: "Unknown moment type." };
  if (!isUuid(input.playerId) || !isUuid(input.targetId)) {
    return { ok: false, error: "Choose a real traveller and a real moment." };
  }
  const [actor] = await db.select({ id: players.id }).from(players).where(eq(players.id, input.playerId)).limit(1);
  if (!actor) return { ok: false, error: "Traveller not found." };

  const target = input.targetType === "photo"
    ? await db.select({ id: tripPhotos.id }).from(tripPhotos).where(eq(tripPhotos.id, input.targetId)).limit(1)
    : input.targetType === "leg"
      ? await db.select({ id: tripLegs.id }).from(tripLegs).where(eq(tripLegs.id, input.targetId)).limit(1)
      : await db.select({ id: players.id }).from(players).where(eq(players.id, input.targetId)).limit(1);
  if (target.length === 0) return { ok: false, error: "That moment is no longer available." };

  const [created] = await db.insert(reactions).values({
    playerId: input.playerId,
    targetType: input.targetType,
    targetId: input.targetId,
    kind: input.kind,
  }).returning();
  const [item] = await hydrate([created]);
  return { ok: true, item };
}
