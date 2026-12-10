import { db } from "@/db";
import { players, tripLegs } from "@/db/schema";
import { desc } from "drizzle-orm";
import type { TripSummary, WorldBoardEntry } from "@/lib/types";
import { readOrNull } from "@/lib/db-fallback";
import { fallbackTrips } from "@/lib/world-fallback";

export const dynamic = "force-dynamic";

/**
 * Trip log + world board.
 * `?playerId=` returns that driver's summary alongside the recent legs;
 * the board aggregates every traveller's history into four standings.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const playerId = url.searchParams.get("playerId");
  const limit = Math.min(40, Number(url.searchParams.get("limit") ?? 12) || 12);

  const rows = await readOrNull(() =>
    Promise.all([
      db.select().from(tripLegs).orderBy(desc(tripLegs.startedAt)),
      db.select().from(players),
    ]),
  );
  if (!rows) {
    return Response.json(fallbackTrips(playerId, limit), {
      headers: { "cache-control": "no-store, max-age=0" },
    });
  }
  const [allLegs, playerRows] = rows;
  const names = new Map(playerRows.map((p) => [p.id, p.handle]));

  const legs = allLegs.slice(0, limit).map((leg) => ({
    ...leg,
    handle: names.get(leg.playerId ?? "") ?? "Traveller",
    startedAt: leg.startedAt.toISOString(),
    endedAt: leg.endedAt ? leg.endedAt.toISOString() : null,
  }));

  const mine = allLegs.filter((leg) => leg.playerId === playerId);
  const summary: TripSummary = {
    legs: mine.filter((leg) => leg.endedAt !== null).length,
    distanceKm: Number(mine.reduce((sum, leg) => sum + leg.distanceKm, 0).toFixed(2)),
    movingMinutes: Number((mine.reduce((sum, leg) => sum + leg.movingSeconds, 0) / 60).toFixed(1)),
    topSpeedKmh: Number(mine.reduce((top, leg) => Math.max(top, leg.topSpeedKmh), 0).toFixed(1)),
    openLegs: mine.filter((leg) => leg.endedAt === null).length,
  };

  // Aggregate every traveller into standings.
  const perPlayer = new Map<string, { handle: string; distance: number; top: number; legs: number }>();
  for (const leg of allLegs) {
    const key = leg.playerId ?? "";
    const entry = perPlayer.get(key) ?? {
      handle: names.get(key) ?? "Traveller",
      distance: 0,
      top: 0,
      legs: 0,
    };
    entry.distance += leg.distanceKm;
    entry.top = Math.max(entry.top, leg.topSpeedKmh);
    entry.legs += 1;
    perPlayer.set(key, entry);
  }
  const standings = [...perPlayer.values()];

  const pick = (
    key: string,
    label: string,
    score: (entry: { handle: string; distance: number; top: number; legs: number }) => number,
    format: (value: number) => string,
  ): WorldBoardEntry | null => {
    if (standings.length === 0) return null;
    const best = standings.reduce((a, b) => (score(b) > score(a) ? b : a));
    return { key, label, handle: best.handle, value: format(score(best)) };
  };

  const board: WorldBoardEntry[] = [
    pick("distance", "Furthest travelled", (e) => e.distance, (v) => `${v.toFixed(1)} km`),
    pick("speed", "Highest speed", (e) => e.top, (v) => `${Math.round(v)} km/h`),
    pick("legs", "Most legs driven", (e) => e.legs, (v) => `${v}`),
    pick(
      "longest",
      "Longest single leg",
      (e) => e.distance / Math.max(1, e.legs),
      (v) => `${v.toFixed(1)} km avg`,
    ),
  ].filter((entry): entry is WorldBoardEntry => entry !== null);

  return Response.json(
    { ok: true, legs, summary, board, totalLegs: allLegs.length },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
