import { brakeEnergy, discTemperature, lightLabel, lightPattern, type LightState } from "@/lib/lights";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Light model inspector — the pattern the vehicles run, testable directly:
 *
 *   /api/lights?headlights=1&brake=0.6&indicator=2&reverse=0&fog=1&t=100
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const state: LightState = {
    headlights: url.searchParams.get("headlights") !== "0",
    brake: num("brake", 0),
    indicator: Math.max(-1, Math.min(2, Math.round(num("indicator", 0)))) as LightState["indicator"],
    reverse: url.searchParams.get("reverse") === "1",
    fogLamps: url.searchParams.get("fog") === "1",
  };
  const timeMs = num("t", 0);
  const speedKmh = num("speed", 80);

  const now = lightPattern(state, timeMs);
  const later = lightPattern(state, timeMs + 430);

  return Response.json(
    {
      ok: true,
      state,
      timeMs,
      pattern: now,
      atNextHalfFlash: later,
      label: lightLabel(now, state.indicator),
      brakeEnergy: brakeEnergy(state.brake, speedKmh),
      discAfterTwoSeconds: discTemperature(0, brakeEnergy(state.brake, speedKmh), speedKmh, 2),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
