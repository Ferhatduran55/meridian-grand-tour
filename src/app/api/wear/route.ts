import { applyWear, clampWear, FRESH_WEAR, wearEffects, wearRates, type DriveSample } from "@/lib/wear";
import { queryNumber } from "@/lib/api";
import type { SurfaceKind } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Wear model inspector. The same pure functions the simulation runs are
 * exposed here so the accumulation rules can be tested directly:
 *
 *   /api/wear?speed=120&rpm=7000&redline=8200&throttle=1&brake=0&slip=0.4&g=0.9&surface=asphalt&seconds=600
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const sample: DriveSample = {
    speedKmh: num("speed", 80),
    rpm: num("rpm", 3200),
    redline: num("redline", 6400),
    throttle: num("throttle", 0.5),
    brake: num("brake", 0),
    slip: num("slip", 0),
    surface: (url.searchParams.get("surface") === "gravel" ? "gravel" : "asphalt") as SurfaceKind,
    offroad: url.searchParams.get("offroad") === "1",
    gForce: num("g", 0.3),
  };
  const seconds = num("seconds", 60);
  const wear = clampWear(
    Object.fromEntries(
      (["engine", "tyres", "brakes", "suspension", "body"] as const).map((key) => [
        key,
        num(key, 0),
      ]),
    ),
  );

  const rates = wearRates(sample);
  const projected = applyWear(wear, rates, seconds);

  return Response.json(
    {
      ok: true,
      sample,
      seconds,
      ratesPerSecond: rates,
      projected,
      fresh: FRESH_WEAR,
      effects: wearEffects(projected),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
