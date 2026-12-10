import { bodyRoll, frictionCircle, kerbImpulse, tyreLoads, tyreSummary } from "@/lib/tyres";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Tyre model inspector — load transfer, friction circle, kerb strikes and
 * body roll, through the same functions the solver runs:
 *
 *   /api/tyres?mass=1460&g=0.9&speed=42&kerb=0.09&wet=0.4
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const input = {
    massKg: num("mass", 1460),
    weightBiasFront: num("bias", 0.44),
    wheelbase: num("wheelbase", 2.74),
    trackWidth: num("track", 1.62),
    gLateral: num("g", 0.4),
    gLongitudinal: num("glong", 0.1),
    speedMs: num("speed", 30),
    grip: num("grip", 1.08),
    wetness: num("wet", 0),
  };

  const summary = tyreSummary(input);
  const loads = tyreLoads(input);

  return Response.json(
    {
      ok: true,
      input,
      summary,
      kerb: kerbImpulse(num("kerb", 0.06), input.speedMs),
      samples: {
        lightCorner: tyreLoads({ ...input, gLateral: 0.2 }).frontLeft,
        hardCorner: tyreLoads({ ...input, gLateral: 1.1 }).frontLeft,
        braking: tyreLoads({ ...input, gLongitudinal: -0.9 }).frontLeft,
        circleDry: frictionCircle(4200, 1.1, 1).lateral,
        circleWet: frictionCircle(4200, 1.1, 0.76).lateral,
        rollSoft: bodyRoll(0.9, 0.2, 0.1),
        rollFirm: bodyRoll(0.9, 0.2, 0.95),
      },
      rules: {
        loadsSumToWeight:
          Math.abs(
            loads.frontLeft + loads.frontRight + loads.rearLeft + loads.rearRight -
              input.massKg * 9.81,
          ) < input.massKg * 9.81 * 0.02,
        brakingShiftsLoadForward:
          tyreLoads({ ...input, gLongitudinal: -0.9 }).frontLeft > tyreLoads({ ...input, gLongitudinal: 0 }).frontLeft,
        corneringUnloadsInside:
          tyreLoads({ ...input, gLateral: 1.1 }).frontLeft < tyreLoads({ ...input, gLateral: 0 }).frontLeft,
        wetShrinksTheCircle: frictionCircle(4200, 1.1, 0.76).lateral < frictionCircle(4200, 1.1, 1).lateral,
        firmDampingRollsLess: Math.abs(bodyRoll(0.9, 0.2, 0.95)) < Math.abs(bodyRoll(0.9, 0.2, 0.1)),
        fastKerbHitsHarder: kerbImpulse(0.1, 40).vertical > kerbImpulse(0.1, 10).vertical,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
