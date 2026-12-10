import {
  birdActivity,
  rainOnGlass,
  trafficBed,
  travellerPresence,
  worldAudio,
  worldAudioSummary,
} from "@/lib/worldaudio";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * World audio inspector — traffic, glass, birds and roadside presence:
 *
 *   /api/worldaudio?carM=40&cars=3&wetness=0.8&speed=90&trees=0.8&day=1&traveller=12
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const input = {
    nearestCarM: num("carM", 60),
    carCount: num("cars", 3),
    relativeSpeedKmh: num("relSpeed", 60),
    wetness: num("wetness", 0.7),
    speedKmh: num("speed", 90),
    treeDensity: num("trees", 0.7),
    daylight: num("day", 0.9),
    precipitation: num("precip", 0.4),
    nearestTravellerM: num("traveller", 40),
  };

  return Response.json(
    {
      ok: true,
      input,
      ...worldAudioSummary(input),
      samples: {
        quietDay: worldAudio({ ...input, nearestCarM: 500, carCount: 0, wetness: 0, precipitation: 0 }),
        busyWet: worldAudio({ ...input, nearestCarM: 15, carCount: 7, wetness: 1, speedKmh: 110 }),
        nightRain: worldAudio({ ...input, daylight: 0, wetness: 0.9, treeDensity: 0.8, precipitation: 1 }),
        roadside: worldAudio({ ...input, nearestTravellerM: 6 }),
        trafficFar: trafficBed(400, 4, 80),
        trafficNear: trafficBed(12, 4, 80),
        trafficEmpty: trafficBed(400, 0, 0),
        glassDry: rainOnGlass(0, 120),
        glassStorm: rainOnGlass(1, 120),
        birdsClear: birdActivity(0.9, 1, 0),
        birdsRain: birdActivity(0.9, 1, 1.3),
        birdsNight: birdActivity(0.9, 0, 0),
        presenceFar: travellerPresence(60),
        presenceNear: travellerPresence(4),
      },
      rules: {
        dryAndClearIsQuiet: worldAudio({ ...input, nearestCarM: 500, carCount: 0, wetness: 0, precipitation: 0 }).traffic === 0,
        trafficApproaching: trafficBed(12, 4, 80) > trafficBed(400, 4, 80),
        moreCarsIsLouder: trafficBed(20, 8, 80) > trafficBed(20, 1, 80),
        emptyRoadIsSilent: trafficBed(400, 0, 0) === 0,
        rainHitsTheGlass: rainOnGlass(1, 120).rate > rainOnGlass(0, 120).rate,
        fasterThrowsMore: rainOnGlass(0.8, 150).rate > rainOnGlass(0.8, 30).rate,
        rainSilencesBirds: birdActivity(0.9, 1, 1.3) < birdActivity(0.9, 1, 0),
        nightSilencesBirds: birdActivity(0.9, 0, 0) === 0,
        presenceNeedsCloseness: travellerPresence(4) > travellerPresence(60),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
