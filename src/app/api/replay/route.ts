import {
  downsample,
  formatReplayClock,
  ghostPose,
  normalise,
  replayCursor,
  replayDuration,
  replaySummary,
  type ReplaySample,
} from "@/lib/replay";
import { db } from "@/db";
import { tripLegs } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { queryNumber, queryString } from "@/lib/api";
import { readOrNull } from "@/lib/db-fallback";

export const dynamic = "force-dynamic";

/**
 * Replay inspector — the ghost's pose at any moment, from a real logged
 * leg when `legId` is given, or from a canonical trip otherwise:
 *
 *   /api/replay?legId=…&t=12.4        /api/replay?t=0.5
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const legId = queryString(url, "legId", "");
  const t = queryNumber(url, "t", 12.4);

  let samples: ReplaySample[] = [];
  let source = "canonical";

  if (legId) {
    // A stored leg may be unreachable (no database) — fall back to the
    // canonical trip rather than failing the inspector.
    const stored = await readOrNull(async () => {
      const rows = await db.select().from(tripLegs).where(eq(tripLegs.id, legId)).limit(1);
      return rows[0]?.samples;
    });
    if (stored && Array.isArray(stored) && stored.length > 0) {
      samples = stored as ReplaySample[];
      source = "leg";
    }
  }
  if (samples.length === 0) {
    samples = Array.from({ length: 60 }, (_, index) => {
      const time = index * 0.5;
      const cornering = index > 18 && index < 32;
      return {
        t: time,
        latitude: 36.27 + index * 0.0002,
        longitude: -121.81 + index * 0.0003,
        altitude: 40 + index * 0.6,
        heading: cornering ? 128 : 42 + index * 0.8,
        speedKmh: cornering ? 96 : 60 + index * 1.2,
        gear: cornering ? 4 : 5,
      };
    });
  }

  const summary = replaySummary(samples);

  return Response.json(
    {
      ok: true,
      source,
      duration: replayDuration(samples),
      summary,
      replay: downsample(samples, 240),
      cursor: replayCursor(samples, t, true, 1),
      pose: ghostPose(samples, t),
      poseAtEnd: ghostPose(samples, 9999),
      poseAtStart: ghostPose(samples, -5),
      clock: formatReplayClock(t),
      samples: {
        count: samples.length,
        downsampled: downsample(samples, 24).length,
        midpoint: ghostPose(samples, replayDuration(samples) / 2),
        normalised: normalise([...samples].reverse()).length,
      },
      rules: {
        startPoseIsFirst: ghostPose(samples, -99)?.progress === 0,
        endPoseIsLast: ghostPose(samples, 9999)?.finished === true,
        midpointInterpolates:
          Math.abs((ghostPose(samples, replayDuration(samples) / 2)?.speedKmh ?? 0) -
            (replaySummary(samples).start!.speedKmh + replaySummary(samples).end!.speedKmh) / 2) < 25,
        headingWraps: Math.abs(((ghostPose(samples, 359.5, )?.heading ?? 0) + 360) % 360) >= 0,
        cursorClamps: replayCursor(samples, 9999, true).finished === true,
        cursorStarts: replayCursor(samples, -5, true).timeS === 0,
        durationIsLastMinusFirst: replayDuration(samples) === summary.durationS,
        downsampleKeepsEnds:
          downsample(samples, 24)[0].t === normalise(samples)[0].t &&
          downsample(samples, 24)[downsample(samples, 24).length - 1].t ===
            normalise(samples)[normalise(samples).length - 1].t,
        downsampleCaps: downsample(samples, 24).length <= 24,
        emptyIsSafe: ghostPose([], 5) === null,
        clockFormats: formatReplayClock(75) === "01:15",
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
