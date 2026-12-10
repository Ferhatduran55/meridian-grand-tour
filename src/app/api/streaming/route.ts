import {
  chunkBudget,
  fadeFor,
  lodRing,
  lodScale,
  streamingSummary,
  type PoolCounts,
} from "@/lib/streaming";
import { queryPositive } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Streaming policy inspector — budgets, LOD blending and the fade curve:
 *
 *   /api/streaming?radius=5000&density=0.85&trees=4200
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryPositive(url, key, fallback);

  const radiusM = num("radius", 5000);
  const density = num("density", 0.85);
  const counts: PoolCounts = {
    trees: Math.round(num("trees", 4200)),
    grass: Math.round(num("grass", 8200)),
    rocks: Math.round(num("rocks", 700)),
    buildings: Math.round(num("buildings", 320)),
    chunks: Math.round(num("chunks", 210)),
  };

  const summary = streamingSummary({ radiusM, chunkSize: 520, density, counts });

  // LOD blend sample: the same instance index at increasing distances
  const blend = [200, 900, 1100, 1600, 2400, 3200].map((distance) => ({
    distance,
    ring: lodRing(distance),
    scale: Number(lodScale(7, distance).toFixed(3)),
  }));

  return Response.json(
    {
      ok: true,
      ...summary,
      lodBlend: blend,
      fadeCurve: [0, 95, 190, 380, 900].map((ms) => ({ ms, fade: Number(fadeFor(ms).toFixed(3)) })),
      rules: {
        fadeStartsAtZero: fadeFor(0) === 0,
        fadeCompletes: fadeFor(400) === 1,
        lodBlends: blend.some((s) => s.scale > 0 && s.scale < 1),
        nearRingFull: lodScale(7, 100) === 1,
        farRingCulled: lodScale(7, 9000) === 0,
        budgetGrowsWithRadius:
          chunkBudget(8000, 520, density).treeCapacity > chunkBudget(1000, 520, density).treeCapacity,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
