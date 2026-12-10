import { getRoadNetwork } from "@/lib/sim/world";
import {
  furnitureSummary,
  placeFurniture,
  STANDING_KINDS,
  type RoadFrame,
} from "@/lib/sim/furniture";
import { queryPositive } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Roadside furniture inspector — runs the placement model over the real road
 * network server-side, so the rule set can be checked without a browser:
 *
 *   /api/furniture?chevronThreshold=0.34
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
    curvature: sample.curvature,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));

  const placements = placeFurniture(frames, {
    chevronThreshold: num("chevronThreshold", 0.34),
    markerSpacing: num("markerSpacing", 92),
    chevronSpacing: num("chevronSpacing", 34),
  });

  const maxCurve = frames.reduce((max, frame) => Math.max(max, Math.abs(frame.curvature)), 0);
  const chevrons = placements.filter((p) => p.kind === "chevron");
  const threshold = num("chevronThreshold", 0.34);

  return Response.json(
    {
      ok: true,
      frames: frames.length,
      roadLengthM: Math.round(network.totalLength),
      maxCurvature: Number(maxCurve.toFixed(3)),
      counts: furnitureSummary(placements),
      sample: placements.slice(0, 6),
      rules: {
        chevronsOnlyOnTightBends: chevrons.every((p) => p.value >= threshold),
        arrowsOnlyOnApproach: placements
          .filter((p) => p.kind === "roadArrow")
          .every((p) => p.label === "turn"),
        mildChevrons: chevrons.filter((p) => p.label === "bend").length,
        tightChevrons: chevrons.filter((p) => p.label === "tight").length,
        standingFurnitureOnBridge: placements.filter(
          (p) => p.isBridge && STANDING_KINDS.includes(p.kind),
        ).length,
        arrowsOnBridge: placements.filter((p) => p.kind === "roadArrow" && p.isBridge).length,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
