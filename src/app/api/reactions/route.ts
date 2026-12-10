import { listReactionFeed } from "@/lib/reaction-feed-db";
import {
  REACTION_MAX_PAGE_SIZE,
  REACTION_PAGE_SIZE,
  decodeReactionCursor,
  isReactionTargetType,
  type ReactionFilter,
} from "@/lib/reaction-feed";
import { isReaction } from "@/lib/social";
import { queryNumber } from "@/lib/api";
import { readWithFallback } from "@/lib/db-fallback";
import { fallbackReactionFeed } from "@/lib/reaction-feed-memory";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Globally discover reactions, with stable, filterable keyset pagination. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "all";
  const type = url.searchParams.get("type") ?? "all";
  const before = url.searchParams.get("before");

  if (kind !== "all" && !isReaction(kind)) {
    return Response.json({ ok: false, error: "Unknown reaction filter." }, { status: 400 });
  }
  if (type !== "all" && !isReactionTargetType(type)) {
    return Response.json({ ok: false, error: "Unknown moment filter." }, { status: 400 });
  }
  if (before !== null && !decodeReactionCursor(before)) {
    return Response.json({ ok: false, error: "Invalid reaction cursor." }, { status: 400 });
  }

  const filter: ReactionFilter = { kind, targetType: type };
  const limit = Math.min(REACTION_MAX_PAGE_SIZE, Math.max(1, Math.floor(queryNumber(url, "limit", REACTION_PAGE_SIZE))));
  try {
    const page = await readWithFallback(
      () => listReactionFeed({ filter, limit, before }),
      () => fallbackReactionFeed(filter, limit, before),
    );
    return Response.json({ ok: true, ...page }, { headers: { "cache-control": "no-store, max-age=0" } });
  } catch (error) {
    console.error("[meridian] reaction feed read failed", error);
    return Response.json({ ok: false, error: "The world feed is unavailable. Try again." }, { status: 503 });
  }
}
