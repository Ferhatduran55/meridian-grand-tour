"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_REACTION_FILTER,
  REACTION_PAGE_SIZE,
  emptyReactionCounts,
  isReactionFeedItem,
  matchesReactionFilter,
  mergeReactionFeed,
  type ReactionFeedItem,
  type ReactionFeedPage,
  type ReactionFilter,
} from "@/lib/reaction-feed";

const emptyPage = (): ReactionFeedPage => ({
  items: [],
  nextCursor: null,
  hasMore: false,
  total: 0,
  counts: emptyReactionCounts(),
  serverTime: 0,
});

type FeedResponse = (ReactionFeedPage & { ok: true }) | { ok: false; error: string };

async function readPage(filter: ReactionFilter, before?: string): Promise<ReactionFeedPage> {
  const params = new URLSearchParams({
    kind: filter.kind,
    type: filter.targetType,
    limit: String(REACTION_PAGE_SIZE),
  });
  if (before) params.set("before", before);
  const response = await fetch(`/api/reactions?${params}`, { cache: "no-store" });
  const result = (await response.json()) as FeedResponse;
  if (!response.ok || !result.ok) {
    throw new Error(result.ok ? "The world feed is unavailable." : result.error);
  }
  return result;
}

/**
 * A single feed for the phone: HTTP supplies the durable history; the
 * existing lobby SSE connection calls `receive` for immediate new moments.
 * Event IDs de-duplicate the optimistic response against its SSE echo.
 */
export function useReactionFeed() {
  const [filter, setFilterState] = useState<ReactionFilter>(DEFAULT_REACTION_FILTER);
  const [feed, setFeed] = useState<ReactionFeedPage>(emptyPage);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const seen = useRef(new Set<string>());
  const filterRef = useRef(filter);
  // Keep the live filter readable from the SSE callback without re-creating
  // it. Assigned in an effect: writing a ref during render is unsafe.
  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);
  const generation = useRef(0);
  const firstPageLoaded = useRef(false);
  const busyMore = useRef(false);

  const setFilter = useCallback((next: ReactionFilter) => {
    generation.current++;
    firstPageLoaded.current = false;
    setFeed(emptyPage());
    setFilterState(next);
  }, []);

  const refresh = useCallback(async () => {
    const sequence = ++generation.current;
    if (!firstPageLoaded.current) setLoading(true);
    try {
      const page = await readPage(filter);
      if (sequence !== generation.current) return;
      const newcomers = firstPageLoaded.current
        ? page.items.filter((item) => !seen.current.has(item.id)).length
        : 0;
      if (newcomers > 0) setUnread((count) => count + newcomers);
      for (const item of page.items) seen.current.add(item.id);
      firstPageLoaded.current = true;
      setFeed((previous) => {
        // Preserve an event received during this fetch. Pagination remains
        // anchored to the server's cursor, not to the live insertion.
        const newest = page.items[0];
        const fresh = newest
          ? previous.items.filter(
              (item) =>
                matchesReactionFilter(item, filter) &&
                (item.createdAt > newest.createdAt ||
                  (item.createdAt === newest.createdAt && item.id > newest.id)),
            )
          : [];
        return { ...page, items: mergeReactionFeed(page.items, fresh) };
      });
      setError(null);
    } catch (cause) {
      if (sequence === generation.current) {
        setError(cause instanceof Error ? cause.message : "The world feed is unavailable.");
      }
    } finally {
      if (sequence === generation.current) setLoading(false);
    }
  }, [filter]);

  const loadMore = useCallback(async () => {
    if (busyMore.current || !feed.nextCursor) return;
    busyMore.current = true;
    setLoadingMore(true);
    const sequence = generation.current;
    try {
      const page = await readPage(filter, feed.nextCursor);
      if (sequence !== generation.current) return;
      for (const item of page.items) seen.current.add(item.id);
      setFeed((previous) => ({
        ...page,
        items: mergeReactionFeed(previous.items, page.items),
      }));
      setError(null);
    } catch (cause) {
      if (sequence === generation.current) {
        setError(cause instanceof Error ? cause.message : "Older moments could not be loaded.");
      }
    } finally {
      busyMore.current = false;
      setLoadingMore(false);
    }
  }, [feed.nextCursor, filter]);

  const receive = useCallback((value: unknown, own = false) => {
    if (!isReactionFeedItem(value) || seen.current.has(value.id)) return;
    const item: ReactionFeedItem = value;
    seen.current.add(item.id);
    const currentFilter = filterRef.current;
    const sameType = currentFilter.targetType === "all" || currentFilter.targetType === item.target.type;
    const matches = matchesReactionFilter(item, currentFilter);
    if (sameType) {
      setFeed((previous) => ({
        ...previous,
        items: matches ? mergeReactionFeed(previous.items, [item]) : previous.items,
        total: previous.total + (matches ? 1 : 0),
        counts: { ...previous.counts, [item.kind]: previous.counts[item.kind] + 1 },
      }));
    }
    if (!own) setUnread((count) => count + 1);
  }, []);

  const markRead = useCallback(() => setUnread(0), []);

  useEffect(() => {
    void refresh();
    // SSE is primary. This quiet poll repairs missed events after a
    // disconnect, without opening another long-lived connection.
    const timer = window.setInterval(() => void refresh(), 30_000);
    // Captured so the cleanup invalidates in-flight fetches through the ref
    // object rather than reading a possibly-stale `.current` at teardown.
    const sequence = generation;
    return () => {
      window.clearInterval(timer);
      sequence.current++;
    };
  }, [refresh]);

  return { feed, filter, setFilter, loading, loadingMore, error, unread, receive, markRead, refresh, loadMore };
}

export type ReactionFeedController = ReturnType<typeof useReactionFeed>;
