import {
  aquaplanRisk,
  brakePenalty,
  sprayAmount,
  standingWater,
  wetGrip,
  wetLabel,
  wetSummary,
  wiperCadence,
} from "@/lib/wetroad";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Wet-road inspector — water, aquaplaning, grip and the wiper bed:
 *
 *   /api/wetroad?wetness=0.9&speed=110&tread=0.4&camber=0.03&brake=0.8
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const input = {
    wetness: num("wetness", 0.85),
    speedKmh: num("speed", 90),
    tread: num("tread", 0.72),
    camber: num("camber", 0.025),
    brake: num("brake", 0.6),
  };

  const state = wetSummary(input);

  return Response.json(
    {
      ok: true,
      input,
      state,
      label: wetLabel(state),
      samples: {
        dryRoad: wetSummary({ ...input, wetness: 0 }),
        soaked: wetSummary({ ...input, wetness: 1, tread: 0.25, speedKmh: 130 }),
        slowWet: wetSummary({ ...input, wetness: 0.9, speedKmh: 35 }),
        depthDry: standingWater(0, 0.025, 90),
        depthSoaked: standingWater(1, 0.025, 90),
        depthCrowned: standingWater(1, 0.12, 90),
        riskSlow: aquaplanRisk(4, 40, 0.9),
        riskFast: aquaplanRisk(4, 150, 0.9),
        gripWorn: wetGrip(5, 120, 0.2, 1),
        gripNew: wetGrip(5, 120, 1, 1),
        brakeDry: brakePenalty(0, 0),
        brakeFlood: brakePenalty(8, 1, 120),
        wipersLight: wiperCadence(0.2, 40),
        wipersHeavy: wiperCadence(1, 130),
        spraySlow: sprayAmount(1, 30),
        sprayFast: sprayAmount(1, 130),
      },
      rules: {
        dryRoadIsUnaffected: wetSummary({ ...input, wetness: 0 }).gripMultiplier === 1,
        waterRisesWithRain: standingWater(1, 0.025, 90) > standingWater(0.2, 0.025, 90),
        crownedRoadSheds: standingWater(1, 0.12, 90) < standingWater(1, 0, 90),
        riskRisesWithSpeed: aquaplanRisk(4, 150, 0.9) > aquaplanRisk(4, 40, 0.9),
        wornTreadRisksMore: aquaplanRisk(5, 120, 0.2) > aquaplanRisk(5, 120, 1),
        gripFallsWithDepth: wetGrip(8, 120, 0.7, 1) < wetGrip(1, 120, 0.7, 1),
        brakingCostsMore: brakePenalty(8, 1, 120) > brakePenalty(0, 0, 120),
        wipersSpeedUp: wiperCadence(1, 130).intervalMs < wiperCadence(0.2, 40).intervalMs,
        sprayRisesWithSpeed: sprayAmount(1, 130) > sprayAmount(1, 30),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
