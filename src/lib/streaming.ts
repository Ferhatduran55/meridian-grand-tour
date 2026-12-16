/**
 * Streaming policy — what is resident, at what detail, and how it enters
 * the world. Pure so the budget maths, the LOD blending and the fade curve
 * are identical everywhere and testable directly.
 */

export type LodRing = 0 | 1 | 2;

export const RING_NEAR = 900;
export const RING_MID = 2400;
export const FADE_MS = 380;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Stable per-instance hash — the same instance blends at the same point everywhere. */
export function hash01(index: number): number {
  let x = (index * 2654435761) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return x / 4294967296;
}

export function lodRing(distanceM: number): LodRing {
  if (distanceM < RING_NEAR) return 0;
  if (distanceM < RING_MID) return 1;
  return 2;
}

/**
 * LOD scale for one instance at a distance. Rather than a hard ring
 * boundary, each instance fades on its own jittered radius, so detail
 * dissolves through the ring instead of popping at a line.
 */
export function lodScale(index: number, distanceM: number, kind: "tree" | "grass" | "rock" | "building" = "tree"): number {
  const jitter = hash01(index);
  const near = RING_NEAR * (kind === "grass" ? 0.42 : kind === "rock" ? 0.8 : 1) + jitter * 320;
  const far = RING_MID * (kind === "grass" ? 0.5 : kind === "building" ? 1.6 : 1) + jitter * 760;
  if (distanceM <= near) return 1;
  if (distanceM >= far) return 0;
  return clamp01(1 - (distanceM - near) / (far - near));
}

/** Fade-in for a chunk that has just streamed in. */
export function fadeFor(ageMs: number, durationMs = FADE_MS): number {
  return clamp01(ageMs / Math.max(1, durationMs));
}

/**
 * Terrain LOD ring a chunk should be baked at for its distance from the
 * player. `current` carries hysteresis so a chunk straddling a ring border
 * does not rebuild itself back and forth every frame — it only upgrades or
 * downgrades once the player has clearly crossed the boundary.
 */
export function lodForDistance(distanceM: number, current: LodRing = 0): LodRing {
  const HYSTERESIS = 140;
  if (current === 0) {
    if (distanceM <= RING_NEAR + HYSTERESIS) return 0;
    return distanceM <= RING_MID + HYSTERESIS ? 1 : 2;
  }
  if (current === 1) {
    if (distanceM < RING_NEAR - HYSTERESIS) return 0;
    return distanceM <= RING_MID + HYSTERESIS ? 1 : 2;
  }
  if (distanceM < RING_MID - HYSTERESIS)
    return distanceM < RING_NEAR - HYSTERESIS ? 0 : 1;
  return 2;
}

/**
 * Instance-density scale for a chunk at a distance: grass dissolves early,
 * trees and roadside furniture hold further out, so the far field keeps its
 * silhouette without paying for detail nobody can resolve.
 */
export function instanceLodScale(
  distanceM: number,
  kind: "grass" | "tree" | "rock" | "furniture",
): number {
  const bands: Record<typeof kind, [number, number]> = {
    grass: [380, 900],
    tree: [1300, 2400],
    rock: [1500, 2400],
    furniture: [1400, 2300],
  };
  const [near, far] = bands[kind];
  if (distanceM <= near) return 1;
  if (distanceM >= far) return 0;
  return clamp01(1 - (distanceM - near) / (far - near));
}

export type PoolCounts = {
  trees: number;
  grass: number;
  rocks: number;
  buildings: number;
  chunks: number;
};

/** Resident budget for a streaming radius — what the pools are sized to. */
export function chunkBudget(radiusM: number, chunkSize: number, density: number) {
  const area = Math.PI * radiusM * radiusM;
  const maxChunks = Math.ceil(area / (chunkSize * chunkSize)) + 12;
  const treeCapacity = Math.round(clamp01(density) * (radiusM * radiusM) / 2600);
  return {
    maxChunks,
    treeCapacity: Math.max(600, Math.min(26000, treeCapacity)),
    grassCapacity: Math.max(240, Math.min(42000, Math.round(treeCapacity * 1.6))),
    buildingCapacity: Math.max(60, Math.min(3200, Math.round(treeCapacity * 0.12))),
  };
}

/** Bytes held by the resident pools — a pressure figure, not a profiler. */
export function vramEstimate(counts: PoolCounts): number {
  const PER_TREE = 8 * 4 + 3 * 4 + 64; // matrix + colour + share
  const PER_GRASS = 8 * 4;
  const PER_ROCK = 8 * 4;
  const PER_BUILDING = 8 * 4 + 3 * 4 + 128;
  const PER_CHUNK = 2600; // cached typed arrays
  return Math.round(
    counts.trees * PER_TREE +
      counts.grass * PER_GRASS +
      counts.rocks * PER_ROCK +
      counts.buildings * PER_BUILDING +
      counts.chunks * PER_CHUNK,
  );
}

export function pressureLevel(bytes: number, budgetBytes: number): "comfortable" | "high" | "critical" {
  const ratio = bytes / Math.max(1, budgetBytes);
  if (ratio < 0.62) return "comfortable";
  if (ratio < 0.88) return "high";
  return "critical";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function streamingSummary(input: {
  radiusM: number;
  chunkSize: number;
  density: number;
  counts: PoolCounts;
}) {
  const budget = chunkBudget(input.radiusM, input.chunkSize, input.density);
  const bytes = vramEstimate(input.counts);
  const budgetBytes = vramEstimate({
    trees: budget.treeCapacity,
    grass: budget.grassCapacity,
    rocks: Math.round(budget.treeCapacity * 0.25),
    buildings: budget.buildingCapacity,
    chunks: budget.maxChunks,
  });
  return {
    budget,
    resident: input.counts,
    bytes,
    budgetBytes,
    pressure: pressureLevel(bytes, budgetBytes),
    fadeMs: FADE_MS,
  };
}
