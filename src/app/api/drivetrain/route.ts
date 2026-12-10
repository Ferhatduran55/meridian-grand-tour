import { drivetrainFor, shiftLabel, type DrivetrainSample, type EngineTone } from "@/lib/drivetrain";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Drivetrain model inspector — the same pure function the audio engine
 * runs, exposed so the layer mapping can be checked directly:
 *
 *   /api/drivetrain?rpm=7200&throttle=0&speed=140&gear=4&prevGear=5&prevRpm=8100&tone=v6sport
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);
  const tone = (url.searchParams.get("tone") as EngineTone) ?? "inline4";

  const sample: DrivetrainSample = {
    speedKmh: num("speed", 90),
    rpm: num("rpm", 3200),
    redline: num("redline", 6400),
    idleRpm: num("idle", 820),
    gear: num("gear", 4),
    previousGear: num("prevGear", 4),
    previousRpm: num("prevRpm", 3200),
    throttle: num("throttle", 0.5),
    brake: num("brake", 0),
    engineTone: ["inline4", "v6sport", "diesel"].includes(tone) ? tone : "inline4",
  };

  const layers = drivetrainFor(sample);

  return Response.json(
    { ok: true, sample, layers, shift: shiftLabel(layers) },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
