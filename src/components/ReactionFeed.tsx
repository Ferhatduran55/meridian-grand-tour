"use client";

import { PAINTS, VEHICLES } from "@/lib/types";
import { REACTIONS } from "@/lib/social";
import {
  reactionAge,
  type ReactionFeedItem,
  type ReactionTargetType,
} from "@/lib/reaction-feed";
import type { ReactionFeedController } from "@/lib/reactions-client";

export type ReactionFeedProps = {
  controller: ReactionFeedController;
  live: boolean;
  playerId: string | null;
  onReact: (type: "photo" | "leg" | "trip", id: string, kind: string) => void;
  onOpenMoment: (item: ReactionFeedItem) => void;
  onWatchLeg: (id: string) => void;
};

const TARGET_LABELS: Record<ReactionTargetType, string> = {
  photo: "Photo",
  leg: "Driven leg",
  trip: "Journey",
};

export default function ReactionFeed({
  controller,
  live,
  playerId,
  onReact,
  onOpenMoment,
  onWatchLeg,
}: ReactionFeedProps) {
  const { feed, filter, setFilter, loading, loadingMore, error, unread, markRead, refresh, loadMore } = controller;

  return (
    <section aria-label="Worldwide reactions" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="label">The road is talking</p>
          <h3 className="font-display mt-1 text-xl leading-none font-bold">World reactions</h3>
        </div>
        <div className="flex items-center gap-1.5 border border-[var(--rule)] px-2 py-1.5">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: live ? "var(--route)" : "var(--muted)" }}
          />
          <span className="font-mono text-[0.57rem] tracking-widest uppercase text-[var(--muted)]">
            {live ? "Live · worldwide" : "Reconnecting"}
          </span>
        </div>
      </div>

      <div className="panel-amber flex items-center justify-between gap-3 px-3 py-2.5">
        <div>
          <p className="font-mono text-[0.72rem] font-semibold text-[var(--amber-soft)]">
            {feed.total} {feed.total === 1 ? "reaction" : "reactions"}
          </p>
          <p className="label mt-1">Across every road</p>
        </div>
        {unread > 0 ? (
          <button onClick={markRead} className="btn btn-primary px-2.5 py-1.5">
            {unread} new · seen
          </button>
        ) : (
          <button onClick={() => void refresh()} className="btn px-2.5 py-1.5">
            Refresh
          </button>
        )}
      </div>

      <div aria-label="Moment type" className="flex gap-1 overflow-x-auto pb-0.5 scroll-thin">
        {(["all", "photo", "leg", "trip"] as const).map((type) => (
          <button
            key={type}
            aria-pressed={filter.targetType === type}
            onClick={() => setFilter({ ...filter, targetType: type })}
            className={`btn shrink-0 px-2.5 py-1.5 ${filter.targetType === type ? "btn-primary" : ""}`}
          >
            {type === "all" ? "All moments" : TARGET_LABELS[type]}
          </button>
        ))}
      </div>
      <div aria-label="Reaction" className="flex gap-1 overflow-x-auto pb-0.5 scroll-thin">
        <button
          aria-pressed={filter.kind === "all"}
          className={`btn shrink-0 px-2.5 py-1.5 ${filter.kind === "all" ? "btn-primary" : ""}`}
          onClick={() => setFilter({ ...filter, kind: "all" })}
        >
          All
        </button>
        {REACTIONS.map(({ id, label }) => (
          <button
            key={id}
            aria-pressed={filter.kind === id}
            className={`btn shrink-0 px-2.5 py-1.5 ${filter.kind === id ? "btn-primary" : ""}`}
            onClick={() => setFilter({ ...filter, kind: id })}
          >
            {label} <span className="opacity-60">{feed.counts[id] || ""}</span>
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="border border-[var(--tail)]/50 bg-[var(--vinyl-3)] px-3 py-2.5">
          <p className="text-[0.72rem] text-[var(--amber-soft)]">{error}</p>
          <button className="label mt-2 text-[var(--amber)]" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      )}

      <div aria-live="polite" className="space-y-2">
        {loading && feed.items.length === 0 && (
          <p className="panel px-3 py-4 text-[0.74rem] text-[var(--muted)]">Tuning in to the world…</p>
        )}
        {!loading && !error && feed.items.length === 0 && (
          <div className="panel px-3 py-4">
            <p className="font-display text-base">The road is quiet for now.</p>
            <p className="mt-2 text-[0.72rem] leading-relaxed text-[var(--muted)]">
              React to a trip card in SnapCam. When someone else joins in, their moment appears here live.
            </p>
          </div>
        )}
        {feed.items.map((item) => {
          const colour = PAINTS.find((paint) => paint.id === item.actor.paint)?.hex ?? "#FFB25C";
          const marque = VEHICLES[item.actor.vehicle as keyof typeof VEHICLES]?.marque ?? "Roadtrip";
          const initials = item.actor.handle
            .split(" ")
            .slice(0, 2)
            .map((word) => word[0]?.toUpperCase() ?? "")
            .join("");
          return (
            <article key={item.id} className="panel overflow-hidden border-l-2" style={{ borderLeftColor: colour }}>
              <div className="p-3">
                <div className="flex items-start gap-2.5">
                  <div
                    aria-hidden="true"
                    className="font-mono flex h-8 w-8 shrink-0 items-center justify-center border text-[0.64rem] font-semibold"
                    style={{ color: colour, borderColor: colour }}
                  >
                    {initials || "M"}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[0.76rem] leading-tight font-semibold">{item.actor.handle}</p>
                        <p className="label mt-1">{marque} · {item.actor.id === playerId ? "you" : "traveller"}</p>
                      </div>
                      <time
                        dateTime={item.createdAt}
                        title={new Date(item.createdAt).toLocaleString()}
                        className="font-mono shrink-0 text-[0.58rem] text-[var(--muted)]"
                      >
                        {reactionAge(item.createdAt)}
                      </time>
                    </div>
                    <p className="mt-2 text-[0.78rem] leading-snug">
                      <span className="text-[var(--amber)]">{item.label}</span>{" "}
                      <span className="text-[var(--muted)]">· {item.note}</span>
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex border-y border-[var(--rule-soft)] bg-[var(--vinyl)]">
                {item.target.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.target.imageUrl}
                    alt={item.target.title}
                    loading="lazy"
                    className="h-[78px] w-[82px] shrink-0 object-cover"
                  />
                )}
                <div className="min-w-0 flex-1 p-2.5">
                  <p className="label text-[var(--amber)]">{TARGET_LABELS[item.target.type]}</p>
                  <p className="mt-1 truncate text-[0.76rem] leading-tight">{item.target.title}</p>
                  <p className="mt-1 truncate text-[0.62rem] text-[var(--muted)]">{item.target.detail}</p>
                  {item.target.location && (
                    <p className="font-mono mt-1.5 truncate text-[0.58rem] text-[var(--route)]">
                      {item.target.location}
                    </p>
                  )}
                </div>
              </div>

              {item.target.available && (
                <div className="flex flex-wrap items-center justify-between gap-1 p-2">
                  <button
                    className="btn px-2 py-1.5"
                    onClick={() => {
                      if (item.target.type === "leg" && item.target.replayAvailable) onWatchLeg(item.target.id);
                      else onOpenMoment(item);
                    }}
                  >
                    {item.target.type === "photo"
                      ? "Open frame"
                      : item.target.type === "leg" && item.target.replayAvailable
                        ? "Watch ghost"
                        : "Open roadbook"}
                  </button>
                  <button
                    disabled={!playerId}
                    className="btn px-2 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
                    onClick={() => onReact(item.target.type, item.target.id, item.kind)}
                    title={`React ${item.label} to this moment`}
                  >
                    {item.actor.id === playerId ? "React again" : "Feel the same"}
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {feed.hasMore && (
        <button disabled={loadingMore} className="btn w-full disabled:opacity-50" onClick={() => void loadMore()}>
          {loadingMore ? "Reading older moments…" : "Older moments ↓"}
        </button>
      )}
    </section>
  );
}
