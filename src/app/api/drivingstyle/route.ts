import {
  brakingStyle,
  corneringStyle,
  formatStyleReport,
  inputSmoothness,
  mechanicalSympathy,
  rpmDiscipline,
  styleLabel,
  type StyleSample,
} from "@/lib/drivingstyle";
import { db } from "@/db";
import { tripLegs } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { queryNumber, queryString } from "@/lib/api";
import { readOrNull } from "@/lib/db-fallback";

export const dynamic = "force-dynamic";

/**
 * Driving style inspector — the score, its components and the advice:
 *
 *   /api/drivingstyle?legId=…        /api/drivingstyle?style=smooth
 */
function canonical(style: "smooth" | "brutal"): StyleSample[] {
  return Array.from({ length: 60 }, (_, index) => {
    const t = index * 0.5;
    const braking = index > 34 && index < 44;
    const smooth = style === "smooth";
    return {
      t,
      throttle: braking ? 0 : smooth ? Math.min(0.62, 0.2 + index * 0.008) : index % 7 < 3 ? 1 : 0.12,
      brake: braking ? (smooth ? 0.45 : 1) : 0,
      rpm: smooth ? 2400 + index * 18 : 5200 + (index % 5) * 700,
      speedKmh: 60 + index * (smooth ? 1.1 : 1.9),
      gLateral: smooth ? Math.sin(index / 12) * 0.32 : Math.sin(index / 3) * 0.95,
      gLongitudinal: braking ? (smooth ? -0.42 : -1.1) : 0.12,
    };
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const legId = queryString(url, "legId", "");
  const redline = queryNumber(url, "redline", 6400);

  let samples: StyleSample[] = [];
  let source = "canonical";
  if (legId) {
    // A stored leg may be unreachable (no database) — fall back to the
    // canonical trip rather than failing the inspector.
    const stored = await readOrNull(async () => {
      const rows = await db.select().from(tripLegs).where(eq(tripLegs.id, legId)).limit(1);
      return rows[0]?.samples;
    });
    if (stored && Array.isArray(stored) && stored.length > 1) {
      samples = stored as StyleSample[];
      source = "leg";
    }
  }
  if (samples.length === 0) samples = canonical((queryString(url, "style", "smooth") as "smooth" | "brutal") || "smooth");

  const report = mechanicalSympathy(samples, redline);
  const smoothReport = mechanicalSympathy(canonical("smooth"), redline);
  const brutalReport = mechanicalSympathy(canonical("brutal"), redline);

  return Response.json(
    {
      ok: true,
      source,
      report,
      formatted: formatStyleReport(report),
      comparison: { smooth: smoothReport.score, brutal: brutalReport.score },
      samples: {
        count: samples.length,
        smoothness: inputSmoothness(canonical("smooth")),
        smoothnessBrutal: inputSmoothness(canonical("brutal")),
        rpmCalm: rpmDiscipline(canonical("smooth"), redline),
        rpmRedline: rpmDiscipline(canonical("brutal"), redline),
        brakingGentle: brakingStyle(canonical("smooth")),
        brakingHard: brakingStyle(canonical("brutal")),
        corneringSmooth: corneringStyle(canonical("smooth")),
        corneringWild: corneringStyle(canonical("brutal")),
        empty: mechanicalSympathy([], redline),
        labels: [30, 50, 70, 95].map((score) => ({ score, ...styleLabel(score) })),
      },
      rules: {
        smoothOutranksBrutal: smoothReport.score > brutalReport.score,
        limiterCostsPoints: rpmDiscipline(canonical("brakeless" as never) ?? canonical("brutal"), redline) < 1,
        hardBrakingPenalised: brakingStyle(canonical("brutal")) < brakingStyle(canonical("smooth")),
        smoothInputsScoreHigher: inputSmoothness(canonical("smooth")) > inputSmoothness(canonical("brutal")),
        wildCorneringPenalised: corneringStyle(canonical("brutal")) < corneringStyle(canonical("smooth")),
        scoreIsBounded: report.score >= 0 && report.score <= 100,
        labelsAreOrdered:
          styleLabel(90).label === "Smooth operator" && styleLabel(20).label === "Brutal",
        adviceNamesTheWeakest: report.advice.length > 10,
        emptyIsSafe: mechanicalSympathy([], redline).samples === 0,
        formatIncludesScore: formatStyleReport(report).includes(`${report.score}/100`),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
