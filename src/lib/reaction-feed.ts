import { REACTIONS, isReaction, type ReactionId } from "@/lib/social";

/** The five reactions available everywhere a journey can be appreciated. */
export type ReactionTargetType = "photo" | "leg" | "trip";
export type ReactionFilter = {
  kind: ReactionId | "all";
  targetType: ReactionTargetType | "all";
};

export const DEFAULT_REACTION_FILTER: ReactionFilter = { kind: "all", targetType: "all" };
export const REACTION_TARGETS: ReactionTargetType[] = ["photo", "leg", "trip"];
export const REACTION_PAGE_SIZE = 8;
export const REACTION_MAX_PAGE_SIZE = 24;

export type ReactionFeedItem = {
  id: string;
  kind: ReactionId;
  label: string;
  note: string;
  createdAt: string;
  actor: { id: string | null; handle: string; vehicle: string; paint: string };
  target: {
    type: ReactionTargetType;
    id: string;
    title: string;
    detail: string;
    location: string | null;
    imageUrl: string | null;
    available: boolean;
    replayAvailable: boolean;
  };
};

export type ReactionFeedPage = {
  items: ReactionFeedItem[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  counts: Record<ReactionId, number>;
  serverTime: number;
};

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Cursor uses creation time plus UUID, so equal timestamps paginate without gaps. */
export function encodeReactionCursor(createdAt: Date | string, id: string): string {
  const millis = new Date(createdAt).getTime();
  return `${millis.toString(36)}.${id}`;
}

export function decodeReactionCursor(cursor: string): { createdAt: Date; id: string } | null {
  const match = /^([0-9a-z]{1,12})\.([0-9a-f-]{36})$/i.exec(cursor);
  if (!match || !isUuid(match[2])) return null;
  const millis = parseInt(match[1], 36);
  if (!Number.isSafeInteger(millis) || millis < 0 || millis > Date.now() + 86_400_000) return null;
  return { createdAt: new Date(millis), id: match[2] };
}

export function isReactionTargetType(value: string): value is ReactionTargetType {
  return REACTION_TARGETS.some((type) => type === value);
}

export function matchesReactionFilter(item: ReactionFeedItem, filter: ReactionFilter): boolean {
  return (
    (filter.kind === "all" || filter.kind === item.kind) &&
    (filter.targetType === "all" || filter.targetType === item.target.type)
  );
}

/** A single merge routine serves live events, pagination and the first fetch. */
export function mergeReactionFeed(
  previous: ReactionFeedItem[],
  incoming: ReactionFeedItem[],
  limit = 100,
): ReactionFeedItem[] {
  const seen = new Map<string, ReactionFeedItem>();
  for (const item of previous) seen.set(item.id, item);
  for (const item of incoming) seen.set(item.id, item);
  return [...seen.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, limit);
}

export function emptyReactionCounts(): Record<ReactionId, number> {
  return Object.fromEntries(REACTIONS.map(({ id }) => [id, 0])) as Record<ReactionId, number>;
}

export function reactionCounts(kinds: string[]): Record<ReactionId, number> {
  const counts = emptyReactionCounts();
  for (const kind of kinds) if (isReaction(kind)) counts[kind]++;
  return counts;
}

export function isReactionFeedItem(value: unknown): value is ReactionFeedItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<ReactionFeedItem>;
  return (
    isUuid(item.id) &&
    typeof item.kind === "string" &&
    isReaction(item.kind) &&
    typeof item.actor?.handle === "string" &&
    typeof item.target?.title === "string" &&
    typeof item.createdAt === "string"
  );
}

/** Human-scale timestamps, with an explicit clock input for deterministic tests. */
export function reactionAge(createdAt: string, now = Date.now()): string {
  const age = Math.max(0, now - new Date(createdAt).getTime());
  if (!Number.isFinite(age)) return "—";
  if (age < 60_000) return "just now";
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m ago`;
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h ago`;
  return `${Math.floor(age / 86_400_000)}d ago`;
}
