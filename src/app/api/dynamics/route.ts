import {
  CSV_COLUMNS,
  CSV_HEADER,
  dynamicsSummary,
  formatDynamics,
  histogram,
  reportValid,
  sampleRow,
  toCsv,
  type TelemetrySample,
} from "@/lib/telemetryreport";
import { queryString } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Dynamics report inspector — the CSV codec and the summary maths, run over
 * a canonical drive (a hard corner, a braking zone and a cruise):
 *
 *   /api/dynamics?format=csv
 */
function canonicalDrive(): TelemetrySample[] {
  const samples: TelemetrySample[] = [];
  for (let i = 0; i < 60; i++) {
    const t = i * 0.5;
    const cornering = i > 18 && i < 32;
    const braking = i > 30 && i < 38;
    samples.push({
      t,
      speedKmh: braking ? 120 - (i - 30) * 9 : cornering ? 96 : 60 + i * 1.2,
      rpm: cornering ? 5200 : braking ? 6400 : 2800,
      gear: i < 12 ? 3 : i < 30 ? 4 : braking ? 3 : 5,
      throttle: braking ? 0 : cornering ? 0.72 : 0.55,
      brake: braking ? 0.82 : cornering ? 0.12 : 0,
      steering: cornering ? 0.42 : 0.04,
      heading: 42 + i * 1.6,
      gLateral: cornering ? 0.92 : 0.08,
      gLongitudinal: braking ? -0.78 : 0.12,
      altitude: 40 + i * 0.6,
      latitude: 36.27 + i * 0.0002,
      longitude: -121.81 + i * 0.0003,
      surface: "asphalt",
    });
  }
  return samples;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = queryString(url, "format", "json");
  const samples = canonicalDrive();
  const csv = toCsv(samples);
  const summary = dynamicsSummary(samples);

  if (format === "csv") {
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="meridian-dynamics.csv"',
      },
    });
  }

  return Response.json(
    {
      ok: true,
      summary,
      report: formatDynamics(summary),
      validation: reportValid(csv),
      samples: {
        header: CSV_HEADER,
        firstRow: sampleRow(samples[0]),
        lastRow: sampleRow(samples[samples.length - 1]),
        rows: samples.length,
        columns: CSV_COLUMNS,
        histogramSum: summary.speedBuckets.reduce((sum, count) => sum + count, 0),
        empty: dynamicsSummary([]),
        singleBucket: histogram([5, 5, 5], 1, 0, 10),
      },
      rules: {
        headerIsExact: reportValid(csv).header,
        everyRowHasAllColumns: reportValid(csv).columns === CSV_COLUMNS,
        rowsMatchSamples: reportValid(csv).rows === samples.length,
        maxSpeedIsReal: Math.abs(summary.maxSpeedKmh - 120) < 20,
        avgSpeedBetweenMinAndMax:
          summary.avgSpeedKmh >= summary.speedRange[0] && summary.avgSpeedKmh <= summary.speedRange[1],
        distanceIsIntegral: summary.distanceKm > 0 && summary.distanceKm < 20,
        histogramCountsEverySample: summary.speedBuckets.reduce((a, b) => a + b, 0) === samples.length,
        shiftsMatchGearChanges: summary.shifts > 0,
        brakeEventsDetected: summary.brakeEvents >= 1,
        emptyReportIsSafe: dynamicsSummary([]).samples === 0,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
