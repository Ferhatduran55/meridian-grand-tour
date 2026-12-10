import { db } from "@/db";
import { players, rideRequests, roomSeats, vehicleRooms } from "@/db/schema";
import {
  claimSeat,
  profileSwitchAllowed,
  reapPlan,
  sessionSummary,
  STALE_TTL_MS,
} from "@/lib/session";
import { readOrNull } from "@/lib/db-fallback";
import { fallbackSessionSummary } from "@/lib/world-fallback";

export const dynamic = "force-dynamic";

/**
 * Session lifecycle inspector — seat claims, stale presence and the profile
 * switching budget, all through the same policy the server enforces:
 *
 *   /api/session?seat=2&taken=0,2&host=1
 */
export async function GET(request: Request) {
  const url = new URL(request.url);

  const input = await readOrNull(async () => {
    const [playerRows, roomRows, seatRows, requestRows] = await Promise.all([
      db.select().from(players),
      db.select().from(vehicleRooms),
      db.select().from(roomSeats),
      db.select().from(rideRequests),
    ]);

    const seatCounts = new Map<string, number>();
    for (const seat of seatRows) {
      seatCounts.set(seat.roomId, (seatCounts.get(seat.roomId) ?? 0) + 1);
    }

    return {
      players: playerRows.map((p) => ({
        id: p.id,
        updatedAt: p.updatedAt.getTime(),
        isLocal: p.isLocal,
        isNpc: p.isNpc,
      })),
      rooms: roomRows.map((r) => ({
        id: r.id,
        seatCount: seatCounts.get(r.id) ?? 0,
        updatedAt: r.updatedAt.getTime(),
      })),
      requests: requestRows.map((r) => ({ id: r.id, roomId: r.roomId })),
    };
  });

  const seatParam = url.searchParams.get("seat");
  const takenParam = url.searchParams.get("taken");
  const seat = seatParam !== null ? claimSeat({
    requested: Number(seatParam),
    taken: (takenParam ?? "").split(",").filter(Boolean).map(Number),
    isHost: url.searchParams.get("host") === "1",
  }) : null;

  return Response.json(
    {
      ok: true,
      ttlMs: STALE_TTL_MS,
      summary: input ? sessionSummary(input) : fallbackSessionSummary(),
      reapPlan: input ? reapPlan(input).slice(0, 12) : [],
      seatClaim: seat,
      switchBudget: profileSwitchAllowed(
        (url.searchParams.get("switches") ?? "").split(",").filter(Boolean).map(Number),
      ),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
