import {
  presenceLine,
  reactionLabel,
  reactionTally,
  socialSummary,
  statusMessage,
  waveReply,
} from "@/lib/social";
import { queryNumber, queryString } from "@/lib/api";
import { db } from "@/db";
import { players, reactions, roomSeats } from "@/db/schema";
import { desc } from "drizzle-orm";
import { readOrNull } from "@/lib/db-fallback";

export const dynamic = "force-dynamic";

/**
 * Social presence inspector — status lines, reaction tallies and the
 * roadside wave rule:
 *
 *   /api/social?distance=12&waved=1&since=3000
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const distance = queryNumber(url, "distance", 12);
  const waved = url.searchParams.get("waved") !== "0";
  const since = queryNumber(url, "since", 3000);

  const rows = await readOrNull(() =>
    Promise.all([
      db.select().from(reactions).orderBy(desc(reactions.createdAt)).limit(200),
      db.select().from(players),
      db.select().from(roomSeats),
    ]),
  );

  // No database: keep the inspector answering with an empty world feed.
  const [reactionRows, playerRows, seatRows] = rows ?? [[], [], []];

  const names = new Map(playerRows.map((p) => [p.id, p.handle]));
  const kinds = reactionRows.map((row) => row.kind);

  return Response.json(
    {
      ok: true,
      wave: waveReply(distance, waved, since),
      statuses: [
        statusMessage({ seatIndex: 0, pose: "seated", phone: false, emote: 0, speedKmh: 88 }),
        statusMessage({ seatIndex: 1, pose: "seated", phone: true, emote: 0, speedKmh: 88 }),
        statusMessage({ seatIndex: 2, pose: "seated", phone: false, emote: 1, speedKmh: 0 }),
        statusMessage({ seatIndex: 0, pose: "hitchhiking", phone: false, emote: 0, speedKmh: 0 }),
        statusMessage({ seatIndex: 1, pose: "seated", phone: false, emote: 5, speedKmh: 0 }),
      ],
      presence: presenceLine({
        handle: "Mika Aoyama",
        distanceKm: 2.4,
        speedKmh: 82,
        phone: false,
        seatIndex: 0,
      }),
      summary: socialSummary({
        reactions: kinds,
        occupants: seatRows.length,
        travellers: 8,
        waves: queryNumber(url, "waves", 0),
      }),
      tally: reactionTally(kinds),
      recent: reactionRows.slice(0, 6).map((row) => ({
        kind: row.kind,
        label: reactionLabel(row.kind),
        handle: names.get(row.playerId ?? "") ?? "Traveller",
        target: row.targetType,
      })),
      rules: {
        driverStatus: statusMessage({ seatIndex: 0, pose: "seated", phone: false, emote: 0, speedKmh: 88 }) === "driving",
        passengerStatus:
          statusMessage({ seatIndex: 2, pose: "seated", phone: false, emote: 0, speedKmh: 88 }) === "riding along",
        phoneBeatsDriving: statusMessage({ seatIndex: 0, pose: "seated", phone: true, emote: 0, speedKmh: 88 }) === "on their phone",
        emoteBeatsPhone: statusMessage({ seatIndex: 1, pose: "seated", phone: true, emote: 1, speedKmh: 0 }) === "waving",
        hailingIsDistinct: statusMessage({ seatIndex: 0, pose: "hitchhiking", phone: false, emote: 0, speedKmh: 0 }) === "waiting for a lift",
        waveBackInRange: waveReply(12, true, 4000).reply === true,
        noWaveOutOfRange: waveReply(400, true, 4000).reply === false,
        cooldownRespected: waveReply(12, true, 500).reply === false,
        noWaveNoReply: waveReply(12, false, 4000).reply === false,
        unknownReactionIgnored: Object.keys(reactionTally(["loved", "banana", "scenic"])).length === 2,
        presenceShowsDistance: presenceLine({ handle: "A", distanceKm: 2.4, speedKmh: 82, phone: false, seatIndex: 0 }).label.includes("2.4 km"),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
