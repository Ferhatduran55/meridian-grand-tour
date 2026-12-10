import {
  gravelSpray,
  headlightScatter,
  surfaceSummary,
  surfaceVisual,
  tyreTrack,
  wetReflection,
  type SurfaceState,
} from "@/lib/surface";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Surface interaction inspector — reflections, beam scatter and spray:
 *
 *   /api/surface?wetness=0.8&speed=90&offroad=1&fog=0.4&precip=0.8&lights=1
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const state: SurfaceState = {
    wetness: num("wetness", 0.7),
    speedKmh: num("speed", 90),
    offroad: url.searchParams.get("offroad") === "1",
    fog: num("fog", 0.25),
    precipitation: num("precip", 0.5),
    lightsOn: url.searchParams.get("lights") !== "0",
  };

  return Response.json(
    {
      ok: true,
      state,
      ...surfaceSummary(state),
      samples: {
        dry: surfaceVisual({ ...state, wetness: 0, precipitation: 0, fog: 0 }),
        soaked: surfaceVisual({ ...state, wetness: 1, precipitation: 1.2 }),
        nightFog: surfaceVisual({ ...state, wetness: 0.3, fog: 0.95, precipitation: 0.2 }),
        lightsOff: surfaceVisual({ ...state, lightsOn: false }),
        gravel: surfaceVisual({ ...state, offroad: true, speedKmh: 60 }),
        reflectionDry: wetReflection(0, 120),
        reflectionSoaked: wetReflection(1, 120),
        reflectionSlow: wetReflection(1, 20),
        beamClear: headlightScatter(true, 0, 0, 0),
        beamFog: headlightScatter(true, 0.2, 0.95, 0),
        sprayRoad: gravelSpray(false, 120, 1),
        sprayGravel: gravelSpray(true, 120, 1),
        spraySlow: gravelSpray(true, 10, 1),
        tracksDry: tyreTrack(0, false),
        tracksWet: tyreTrack(0.8, false),
        tracksGravel: tyreTrack(0.8, true),
      },
      rules: {
        dryRoadDoesNotReflect: wetReflection(0, 120) === 0,
        reflectionsRiseWithRain: wetReflection(1, 120) > wetReflection(0.2, 120),
        speedSmoothsTheFilm: wetReflection(1, 120) > wetReflection(1, 20),
        fogShortensTheBeam: headlightScatter(true, 0, 0.95, 0).lengthM < headlightScatter(true, 0, 0, 0).lengthM,
        fogBrightensTheBeam: headlightScatter(true, 0, 0.95, 0).opacity > headlightScatter(true, 0, 0, 0).opacity,
        lightsOffMeansDark: headlightScatter(false, 1, 1, 1).opacity === 0,
        gravelSpraysMore: gravelSpray(true, 120, 1).intensity > gravelSpray(false, 120, 1).intensity,
        sprayRisesWithSpeed: gravelSpray(true, 120, 1).intensity > gravelSpray(true, 10, 1).intensity,
        wetLeavesTracks: tyreTrack(0.8, false) > tyreTrack(0, false),
        gravelLeavesMore: tyreTrack(0.8, true) > tyreTrack(0.8, false),
        wipersFollowTheRain: surfaceVisual({ ...state, precipitation: 1.4 }).wipersNeeded === true,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
