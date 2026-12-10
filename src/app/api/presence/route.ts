import { getRoadNetwork } from "@/lib/sim/world";
import {
  hitchhikePose,
  poseFrame,
  presenceSummary,
  roadsideTravellers,
  type OccupantState,
  type RoadFrame,
} from "@/lib/presence";
import { queryPositive } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Presence model inspector — pose blending and roadside placement, run over
 * the real road network so the rules can be checked without a browser:
 *
 *   /api/presence?spacing=1180&t=700
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryPositive(url, key, fallback);

  const network = getRoadNetwork();
  const frames: RoadFrame[] = network.samples.map((sample) => ({
    x: sample.position.x,
    y: sample.position.y,
    z: sample.position.z,
    tangentX: sample.tangent.x,
    tangentZ: sample.tangent.z,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));

  const spacing = num("spacing", 1180);
  const spots = roadsideTravellers(frames, spacing);
  const timeMs = num("t", 700);

  // a seat change: driver → rear left, mid-transition
  const from: OccupantState = {
    seatIndex: 0,
    pose: "seated",
    lookYaw: 0,
    lookPitch: 0,
    emote: 0,
    phone: false,
  };
  const to: OccupantState = { ...from, seatIndex: 2, pose: "entering" };
  const mid = poseFrame(to, from, 0.5, timeMs);
  const done = poseFrame({ ...to, pose: "seated" }, to, 1, timeMs);

  return Response.json(
    {
      ok: true,
      frames: frames.length,
      spacing,
      travellers: presenceSummary(spots),
      spots: spots.slice(0, 5),
      pose: {
        midTransition: mid,
        settled: done,
        hitchhike: hitchhikePose(timeMs),
      },
      rules: {
        noneOnBridge: spots.every((s) => {
          const frame = frames.find((f) => f.distance === s.distance);
          return !frame || !frame.isBridge;
        }),
        spacedEvenly: spots.every((spot, i) => i === 0 || spot.distance - spots[i - 1].distance >= spacing - 1),
        armCycles: Math.abs(hitchhikePose(0).armRaise - hitchhikePose(225).armRaise) > 0.05,
        doorOpensMidTransition: mid.doorOpen > 0.5,
        doorClosedWhenSettled: done.doorOpen === 0,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
