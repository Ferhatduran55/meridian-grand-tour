import {
  adaptiveQuality,
  frameBudget,
  frameVerdict,
  latencyGrade,
  percentile,
  perfSummary,
  QUALITY_LADDER,
  STEP_DOWN_STREAK,
  STEP_UP_STREAK,
} from "@/lib/perf";
import { queryNumber, queryString } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Performance policy inspector — budgets, verdicts and the adaptive ladder:
 *
 *   /api/perf?target=60&frame=18&index=1&over=4&under=0
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const target = num("target", 60);
  const budgetMs = frameBudget(target);
  const frameMs = num("frame", 16.2);
  const index = num("index", 1);
  const over = num("over", 4);
  const under = num("under", 0);

  const samples = [15.8, 16.1, 16.4, 17.2, 18.9, 21.4, 16.6, 16.2, 15.9, 24.8];

  return Response.json(
    {
      ok: true,
      budgetMs: Number(budgetMs.toFixed(2)),
      ladder: QUALITY_LADDER,
      summary: perfSummary(samples, target),
      verdict: frameVerdict(frameMs, budgetMs),
      adaptive: adaptiveQuality(index, frameMs, budgetMs, over, under),
      samples: {
        budget30: frameBudget(30),
        budget60: frameBudget(60),
        budget120: frameBudget(120),
        fast: frameVerdict(8, budgetMs),
        tight: frameVerdict(16.6, budgetMs),
        slow: frameVerdict(26, budgetMs),
        p50: percentile(samples, 50),
        p95: percentile(samples, 95),
        worst: percentile(samples, 100),
        downgrade: adaptiveQuality(1, 30, budgetMs, STEP_DOWN_STREAK, 0),
        holdDuringSpike: adaptiveQuality(1, 30, budgetMs, 1, 0),
        upgradeCautious: adaptiveQuality(2, 6, budgetMs, 0, STEP_UP_STREAK),
        upgradeTooSoon: adaptiveQuality(2, 6, budgetMs, 0, STEP_UP_STREAK - 1),
        floor: adaptiveQuality(4, 40, budgetMs, 20, 0),
        ceiling: adaptiveQuality(0, 6, budgetMs, 0, 50),
        latencyGood: latencyGrade(28),
        latencyPoor: latencyGrade(220),
      },
      rules: {
        budgetIsRight: Math.abs(frameBudget(60) - 16.666) < 0.01,
        fastIsOnTarget: frameVerdict(8, budgetMs) === "on-target",
        slowIsOverBudget: frameVerdict(26, budgetMs) === "over-budget",
        stepsDownWhenOverBudget:
          adaptiveQuality(1, 30, budgetMs, STEP_DOWN_STREAK, 0).action === "step-down",
        holdsDuringASpike: adaptiveQuality(1, 30, budgetMs, 1, 0).action === "hold",
        stepsUpOnlyAfterPatience:
          adaptiveQuality(2, 6, budgetMs, 0, STEP_UP_STREAK).action === "step-up" &&
          adaptiveQuality(2, 6, budgetMs, 0, STEP_UP_STREAK - 1).action === "hold",
        neverBelowTheFloor: adaptiveQuality(4, 40, budgetMs, 20, 0).index === 4,
        neverAboveTheCeiling: adaptiveQuality(0, 6, budgetMs, 0, 50).index === 0,
        p95IsWorseThanMedian: percentile(samples, 95) >= percentile(samples, 50),
        queryString: typeof queryString(url, "frame", "16.2") === "string",
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
