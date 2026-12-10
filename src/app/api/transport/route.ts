import {
  batchTicks,
  bandwidthEstimate,
  compressionRatio,
  mergeDeltas,
  packetBudget,
  throttleFor,
  transportSummary,
  DEFAULT_BUDGET_BYTES,
} from "@/lib/transport";
import type { TickPacket } from "@/lib/protocol";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Transport inspector — batching, bandwidth budgets and the adaptive rate:
 *
 *   /api/transport?players=12&rate=4&frame=141&full=80808&merged=6
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const players = num("players", 12);
  const rateHz = num("rate", 4);
  const frameBytes = num("frame", 141);
  const fullBytes = num("full", 80_808);
  const budget = num("budget", DEFAULT_BUDGET_BYTES);

  // two players' deltas coalesced into one frame
  const first: TickPacket = { t: 1000, d: { a: { m: 3, v: [1, 2] }, b: { m: 1, v: [7] } } };
  const second: TickPacket = { t: 1120, d: { a: { m: 4, v: [3] }, c: { m: 2, v: [9] } } };
  const batch = batchTicks([first, second]);

  return Response.json(
    {
      ok: true,
      summary: transportSummary({
        players,
        rateHz,
        frameBytes,
        fullBytes,
        budget,
        mergedPackets: num("merged", 1),
      }),
      batch: { players: batch.players, sources: batch.sources, bytes: batch.bytes, deltas: batch.d },
      mergeSample: mergeDeltas({ m: 3, v: [1, 2] }, { m: 2, v: [5] }),
      samples: {
        budgetFor12: packetBudget(12, 4),
        budgetFor60: packetBudget(60, 4),
        bandwidthAt4Hz: bandwidthEstimate(frameBytes, 4),
        bandwidthAt1Hz: bandwidthEstimate(frameBytes, 1),
        rateFor12: throttleFor(12, budget),
        rateFor200: throttleFor(200, budget),
        ratio: compressionRatio(fullBytes, frameBytes),
      },
      rules: {
        batchKeepsEveryPlayer: batch.players === 3,
        batchCountsSources: batch.sources === 2,
        laterDeltaWins: JSON.stringify(mergeDeltas({ m: 2, v: [1] }, { m: 2, v: [5] }).v) === "[5]",
        maskUnion: mergeDeltas({ m: 1, v: [1] }, { m: 2, v: [2] }).m === 3,
        throttleNeverZero: throttleFor(1000, 10) >= 1,
        throttleCapsAtTickRate: throttleFor(1, 10_000_000) <= 4,
        bandwidthGrowsWithRate:
          bandwidthEstimate(frameBytes, 4) > bandwidthEstimate(frameBytes, 1),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
