import {
  bodyCondition,
  classify,
  damageFrom,
  impactEnergy,
  impactEvent,
  impactFeedback,
  impactSeverity,
  impactSummary,
  nearMiss,
} from "@/lib/impact";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Impact inspector — energy, severity, near-misses and chassis damage:
 *
 *   /api/impact?speed=18&mass=1460&angle=0.4&distance=1.4
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const input = {
    relativeSpeedMs: num("speed", 18),
    massKg: num("mass", 1460),
    angleRad: num("angle", 0.4),
    distanceM: num("distance", 1.4),
  };

  const event = impactEvent(input);
  const events = [
    impactEvent({ ...input, distanceM: 2.9, relativeSpeedMs: 9 }),
    impactEvent({ ...input, distanceM: 1.2, relativeSpeedMs: 16 }),
    impactEvent({ ...input, distanceM: 0.2, relativeSpeedMs: 22 }),
    impactEvent({ ...input, distanceM: 40, relativeSpeedMs: 30 }),
  ];

  return Response.json(
    {
      ok: true,
      input,
      event,
      summary: impactSummary(events),
      samples: {
        slow: impactEnergy(5, 1460),
        fast: impactEnergy(25, 1460),
        headOn: impactSeverity(18, 1460, 0),
        sideswipe: impactSeverity(18, 1460, Math.PI / 2),
        nearFar: nearMiss(20, 18),
        nearClose: nearMiss(0.6, 18),
        nearSlow: nearMiss(0.6, 2),
        kindClear: classify(40, 0.02),
        kindNearMiss: classify(1.5, 0.03),
        kindScrape: classify(1.5, 0.2),
        kindImpact: classify(0.2, 0.6),
        damageFirst: damageFrom(0.4, 0),
        damageTenth: Array.from({ length: 10 }, (_, index) => index).reduce(
          (damage) => damageFrom(0.4, damage),
          0,
        ),
        bodyFresh: bodyCondition(0),
        bodyMarked: bodyCondition(0.3),
        bodyBattered: bodyCondition(0.8),
        feedback: impactFeedback(0.5),
      },
      rules: {
        energyIsHalfMV2: Math.abs(impactEnergy(10, 1000) - 50_000) < 0.01,
        energyRisesWithSpeed: impactEnergy(25, 1460) > impactEnergy(5, 1460),
        severityRisesWithSpeed: impactSeverity(25, 1460, 0) > impactSeverity(5, 1460, 0),
        headOnIsWorse: impactSeverity(18, 1460, 0) > impactSeverity(18, 1460, Math.PI / 2),
        nearMissFallsWithDistance: nearMiss(0.6, 18) > nearMiss(20, 18),
        nearMissNeedsSpeed: nearMiss(0.6, 2) < nearMiss(0.6, 18),
        farIsClear: classify(40, 0.02) === "clear",
        thresholdsAreOrdered:
          classify(1.5, 0.03) === "near-miss" &&
          classify(1.5, 0.2) === "scrape" &&
          classify(0.2, 0.6) === "impact",
        damageAccumulates: damageFrom(0.4, 0) > 0,
        damageSaturates: damageFrom(0.9, 0.98) === 1,
        feedbackRises: impactFeedback(0.9).shake > impactFeedback(0.1).shake,
        clearMeansNoFeedback: impactEvent({ ...input, distanceM: 40 }).shake === 0,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
