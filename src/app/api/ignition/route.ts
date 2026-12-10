import {
  engineRpm,
  idleSettle,
  ignitionPhase,
  ignitionState,
  ignitionSummary,
  PHASES,
  selfTestSweep,
  starterLoad,
} from "@/lib/ignition";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Ignition inspector — the phase machine, the cranking speed, the gauge
 * sweep and the idle settle:
 *
 *   /api/ignition?t=1200&idle=820&redline=6400
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);
  const options = { idleRpm: num("idle", 820), redline: num("redline", 6400) };
  const t = num("t", 1200);

  return Response.json(
    {
      ok: true,
      t,
      state: ignitionState(t, options),
      summary: ignitionSummary(options),
      timeline: [0, 300, 900, 1400, 1750, 2100, 2600].map((ms) => ({
        ms,
        ...ignitionState(ms, options),
      })),
      samples: {
        phaseOff: ignitionPhase(100).phase,
        phaseSelfTest: ignitionPhase(400).phase,
        phaseCranking: ignitionPhase(1000).phase,
        phaseFiring: ignitionPhase(1900).phase,
        phaseRunning: ignitionPhase(3000).phase,
        crankRpm: engineRpm(1200, options.idleRpm, options.redline),
        fireRpm: engineRpm(1750, options.idleRpm, options.redline),
        settledRpm: engineRpm(3000, options.idleRpm, options.redline),
        starterDuringCrank: starterLoad(1200),
        starterAfter: starterLoad(3000),
        sweepStart: selfTestSweep(260).sweep,
        sweepMiddle: selfTestSweep(520).sweep,
        sweepEnd: selfTestSweep(780).sweep,
        settle: idleSettle(1400, options.idleRpm, 2300),
      },
      rules: {
        phasesAdvanceInOrder: PHASES.every((def, index) => index === 0 || def.atMs > PHASES[index - 1].atMs),
        crankingIsSlow: engineRpm(1200, options.idleRpm, options.redline) < 400,
        firingSpikes: engineRpm(1750, options.idleRpm, options.redline) > options.idleRpm * 1.3,
        settlesToIdle: Math.abs(engineRpm(3000, options.idleRpm, options.redline) - options.idleRpm) < 0.01,
        starterDisengages: starterLoad(3000) === 0,
        sweepGoesOutAndBack:
          selfTestSweep(260).sweep === 0 && selfTestSweep(520).sweep > 0.9 && selfTestSweep(780).sweep === 0,
        warningsBeforeRunning: ignitionState(400, options).warnings && !ignitionState(3000, options).warnings,
        runningIsSettled: ignitionState(3000, options).settled === true,
        idleSettleReachesOne: idleSettle(1400, options.idleRpm, 2300) === 1,
        runningPhaseLasts: ignitionPhase(99999).phase === "running",
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
