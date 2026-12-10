import { ambientStripLevels, backlightLevel, cabinSummary, stitchDashes } from "@/lib/cabin";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Cabin model inspector — ambient strip, backlight curve and stitch pattern:
 *
 *   /api/cabin?color=%23FFB25C&intensity=0.8&headlights=1&ambient=0.3&hour=21
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);
  const color = url.searchParams.get("color") ?? "#FFB25C";
  const headlights = url.searchParams.get("headlights") !== "0";

  const summary = cabinSummary({
    color,
    intensity: num("intensity", 0.8),
    headlights,
    ambient: num("ambient", 0.4),
    wetness: num("wetness", 0),
    timeMs: num("t", 0),
    seamMm: num("seam", 2400),
  });

  return Response.json(
    {
      ok: true,
      ...summary,
      samples: {
        pulseNow: ambientStripLevels(color, 0.8, 0).brightness,
        pulseLater: ambientStripLevels(color, 0.8, 1300).brightness,
        daylight: backlightLevel(false, 1, 0),
        night: backlightLevel(true, 0.2, 0),
        wetNight: backlightLevel(true, 0.2, 0.8),
      },
      stitchSample: stitchDashes(120).slice(0, 4),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
