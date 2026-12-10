import {
  conditionsAt,
  formatHour,
  serverConditions,
  soundscapeFor,
  WEATHERS,
  type WeatherKey,
} from "@/lib/atmosphere";

export const dynamic = "force-dynamic";

/**
 * Authoritative conditions. Every client reads the same sky from here, so
 * two drivers meeting on the ridge see the same light, the same rain and
 * the same wet tarmac.
 *
 * Optional `?hour=` and `?weather=` let a client (or a test) ask for the
 * interpolated state at any point on the cycle.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const hourParam = url.searchParams.get("hour");
  const weatherParam = url.searchParams.get("weather") as WeatherKey | null;

  const live = serverConditions();
  const validWeather = weatherParam && weatherParam in WEATHERS ? weatherParam : live.weather;
  const hour = hourParam !== null && Number.isFinite(Number(hourParam)) ? Number(hourParam) : live.hour;

  const state = conditionsAt(hour, validWeather);

  return Response.json(
    {
      ok: true,
      hour,
      clock: formatHour(hour),
      weather: validWeather,
      label: WEATHERS[validWeather].label,
      nextChangeSeconds: hourParam || weatherParam ? null : live.nextChangeSeconds,
      state,
      soundscape: soundscapeFor(state),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
