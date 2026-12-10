import { fbm2, mulberry32, clamp } from "@/lib/sim/noise";
import { getRoadNetwork, terrainHeight, terrainNormal } from "@/lib/sim/world";
import * as THREE from "three";

/**
 * Deterministic per-chunk world generation.
 * Runs off the main thread inside `chunk.worker.ts`, and can also run
 * synchronously as a fallback when Workers are unavailable.
 *
 * Each chunk owns biome foliage, roadside rocks, near-field grass and
 * settlement buildings, all scattered deterministically from the chunk
 * coordinates and kept clear of the road corridor (solved from the
 * shared spline).
 */

export type ChunkData = {
  key: string;
  cx: number;
  cz: number;
  treeCount: number;
  treePos: Float32Array;
  treeScale: Float32Array;
  treeRot: Float32Array;
  treeColor: Float32Array;
  rockCount: number;
  rockPos: Float32Array;
  rockScale: Float32Array;
  rockRot: Float32Array;
  grassCount: number;
  grassPos: Float32Array;
  grassScale: Float32Array;
  grassRot: Float32Array;
  buildingCount: number;
  buildingPos: Float32Array;
  buildingScale: Float32Array;
  buildingRot: Float32Array;
  buildingColor: Float32Array;
  bytes: number;
};

export type ChunkRequest = {
  id: number;
  key: string;
  cx: number;
  cz: number;
  chunkSize: number;
};

export type ChunkResponse = {
  id: number;
  key: string;
  cx: number;
  cz: number;
  chunkSize: number;
  treeCount: number;
  treePos: ArrayBuffer;
  treeScale: ArrayBuffer;
  treeRot: ArrayBuffer;
  treeColor: ArrayBuffer;
  rockCount: number;
  rockPos: ArrayBuffer;
  rockScale: ArrayBuffer;
  rockRot: ArrayBuffer;
  grassCount: number;
  grassPos: ArrayBuffer;
  grassScale: ArrayBuffer;
  grassRot: ArrayBuffer;
  buildingCount: number;
  buildingPos: ArrayBuffer;
  buildingScale: ArrayBuffer;
  buildingRot: ArrayBuffer;
  buildingColor: ArrayBuffer;
  bytes: number;
};

export const CHUNK_SIZE = 520;

const CANOPY_COLORS = ["#4E6239", "#5E7442", "#6E7C4A", "#43562F", "#7C8152"];
const FACADE_COLORS = ["#C8B9A2", "#A89279", "#8C7B6B", "#B9A88F", "#7E8A8C", "#9C8E7A"];

function hashChunk(cx: number, cz: number): number {
  return ((cx * 73856093) ^ (cz * 19349663) ^ 0x9e3779b9) >>> 0;
}

export function chunkKey(cx: number, cz: number): string {
  return `${cx}:${cz}`;
}

/** Generate the scattered detail for one chunk. Pure and deterministic. */
export function generateChunk(cx: number, cz: number, chunkSize = CHUNK_SIZE): ChunkData {
  const rng = mulberry32(hashChunk(cx, cz));
  const network = getRoadNetwork();
  const originX = cx * chunkSize;
  const originZ = cz * chunkSize;
  const normal = new THREE.Vector3();

  const treeCount = Math.round((chunkSize * chunkSize) / 8600);
  const rockCount = Math.round((chunkSize * chunkSize) / 34000) + 1;
  const grassCount = Math.round((chunkSize * chunkSize) / 1500);
  const buildingCount = Math.round((chunkSize * chunkSize) / 46000);

  const treePos = new Float32Array(treeCount * 3);
  const treeScale = new Float32Array(treeCount);
  const treeRot = new Float32Array(treeCount);
  const treeColor = new Float32Array(treeCount * 3);
  const rockPos = new Float32Array(rockCount * 3);
  const rockScale = new Float32Array(rockCount);
  const rockRot = new Float32Array(rockCount);
  const grassPos = new Float32Array(grassCount * 3);
  const grassScale = new Float32Array(grassCount);
  const grassRot = new Float32Array(grassCount);
  const buildingPos = new Float32Array(buildingCount * 3);
  const buildingScale = new Float32Array(buildingCount * 3);
  const buildingRot = new Float32Array(buildingCount);
  const buildingColor = new Float32Array(buildingCount * 3);

  const color = new THREE.Color();
  let trees = 0;
  let rocks = 0;
  let grass = 0;
  let buildings = 0;

  const place = (minLateral: number) => {
    const x = originX + rng() * chunkSize;
    const z = originZ + rng() * chunkSize;
    const near = network.nearest(x, z);
    if (near.distance < minLateral) return null;
    const y = terrainHeight(x, z);
    terrainNormal(x, z, normal);
    return { x, y, z, steep: clamp(1 - normal.y, 0, 1), lateral: near.distance };
  };

  // Trees: avoid the road corridor and sheer slopes, prefer mid-slopes.
  let guard = 0;
  while (trees < treeCount && guard < treeCount * 6) {
    guard++;
    const spot = place(18);
    if (!spot) continue;
    if (spot.steep > 0.42) continue;
    const canopyNoise = fbm2(spot.x * 0.0016, spot.z * 0.0016, 3);
    if (canopyNoise < 0.36) continue;
    const i3 = trees * 3;
    treePos[i3] = spot.x;
    treePos[i3 + 1] = spot.y;
    treePos[i3 + 2] = spot.z;
    const scale = 0.58 + rng() * 1.15;
    treeScale[trees] = scale;
    treeRot[trees] = rng() * Math.PI * 2;
    color.set(CANOPY_COLORS[Math.floor(rng() * CANOPY_COLORS.length)]);
    treeColor[i3] = color.r;
    treeColor[i3 + 1] = color.g;
    treeColor[i3 + 2] = color.b;
    trees++;
  }

  // Rocks: hug the embankments just off the tarmac.
  guard = 0;
  while (rocks < rockCount && guard < rockCount * 8) {
    guard++;
    const spot = place(9);
    if (!spot) continue;
    const i3 = rocks * 3;
    rockPos[i3] = spot.x;
    rockPos[i3 + 1] = spot.y + 0.28;
    rockPos[i3 + 2] = spot.z;
    rockScale[rocks] = 0.6 + rng() * 1.25;
    rockRot[rocks] = rng() * Math.PI * 2;
    rocks++;
  }

  // Grass tufts: near-field micro detail, densest beside the verge.
  guard = 0;
  while (grass < grassCount && guard < grassCount * 4) {
    guard++;
    const spot = place(7);
    if (!spot) continue;
    if (spot.steep > 0.3) continue;
    const i3 = grass * 3;
    grassPos[i3] = spot.x;
    grassPos[i3 + 1] = spot.y;
    grassPos[i3 + 2] = spot.z;
    grassScale[grass] = 0.55 + rng() * 0.95;
    grassRot[grass] = rng() * Math.PI * 2;
    grass++;
  }

  // Settlements: clusters of extruded buildings on flat ground near the road.
  guard = 0;
  while (buildings < buildingCount && guard < buildingCount * 10) {
    guard++;
    const spot = place(16);
    if (!spot) continue;
    if (spot.steep > 0.11) continue;
    if (spot.lateral > 340) continue;
    const settlement = fbm2(spot.x * 0.00085 + 21, spot.z * 0.00085 - 13, 3);
    if (settlement < 0.54) continue;
    const i3 = buildings * 3;
    buildingPos[i3] = spot.x;
    buildingPos[i3 + 1] = spot.y - 0.35;
    buildingPos[i3 + 2] = spot.z;
    const width = 8 + rng() * 9;
    const depth = 8 + rng() * 7;
    const height = 5 + rng() * (settlement > 0.62 ? 16 : 7);
    buildingScale[i3] = width;
    buildingScale[i3 + 1] = height;
    buildingScale[i3 + 2] = depth;
    // Buildings align to the road rather than to the world grid.
    const sample = network.samples[network.nearest(spot.x, spot.z).index];
    buildingRot[buildings] =
      Math.atan2(sample.tangent.x, sample.tangent.z) + (rng() - 0.5) * 0.55;
    color.set(FACADE_COLORS[Math.floor(rng() * FACADE_COLORS.length)]);
    buildingColor[i3] = color.r;
    buildingColor[i3 + 1] = color.g;
    buildingColor[i3 + 2] = color.b;
    buildings++;
  }

  const bytes =
    (trees * (3 + 1 + 1 + 3) +
      rocks * (3 + 1 + 1) +
      grass * (3 + 1 + 1) +
      buildings * (3 + 3 + 1 + 3)) *
    4;

  return {
    key: chunkKey(cx, cz),
    cx,
    cz,
    treeCount: trees,
    treePos: treePos.subarray(0, trees * 3),
    treeScale: treeScale.subarray(0, trees),
    treeRot: treeRot.subarray(0, trees),
    treeColor: treeColor.subarray(0, trees * 3),
    rockCount: rocks,
    rockPos: rockPos.subarray(0, rocks * 3),
    rockScale: rockScale.subarray(0, rocks),
    rockRot: rockRot.subarray(0, rocks),
    grassCount: grass,
    grassPos: grassPos.subarray(0, grass * 3),
    grassScale: grassScale.subarray(0, grass),
    grassRot: grassRot.subarray(0, grass),
    buildingCount: buildings,
    buildingPos: buildingPos.subarray(0, buildings * 3),
    buildingScale: buildingScale.subarray(0, buildings * 3),
    buildingRot: buildingRot.subarray(0, buildings),
    buildingColor: buildingColor.subarray(0, buildings * 3),
    bytes,
  };
}

/** Detach the buffers so they can be posted with a transfer list. */
export function toTransferable(data: ChunkData): { payload: ChunkResponse; transfer: ArrayBuffer[] } {
  const copy = (arr: Float32Array) => arr.slice().buffer as ArrayBuffer;
  const payload: ChunkResponse = {
    id: 0,
    key: data.key,
    cx: data.cx,
    cz: data.cz,
    chunkSize: CHUNK_SIZE,
    treeCount: data.treeCount,
    treePos: copy(data.treePos),
    treeScale: copy(data.treeScale),
    treeRot: copy(data.treeRot),
    treeColor: copy(data.treeColor),
    rockCount: data.rockCount,
    rockPos: copy(data.rockPos),
    rockScale: copy(data.rockScale),
    rockRot: copy(data.rockRot),
    grassCount: data.grassCount,
    grassPos: copy(data.grassPos),
    grassScale: copy(data.grassScale),
    grassRot: copy(data.grassRot),
    buildingCount: data.buildingCount,
    buildingPos: copy(data.buildingPos),
    buildingScale: copy(data.buildingScale),
    buildingRot: copy(data.buildingRot),
    buildingColor: copy(data.buildingColor),
    bytes: data.bytes,
  };
  return {
    payload,
    transfer: [
      payload.treePos,
      payload.treeScale,
      payload.treeRot,
      payload.treeColor,
      payload.rockPos,
      payload.rockScale,
      payload.rockRot,
      payload.grassPos,
      payload.grassScale,
      payload.grassRot,
      payload.buildingPos,
      payload.buildingScale,
      payload.buildingRot,
      payload.buildingColor,
    ],
  };
}

export function fromTransferable(payload: ChunkResponse): ChunkData {
  return {
    key: payload.key,
    cx: payload.cx,
    cz: payload.cz,
    treeCount: payload.treeCount,
    treePos: new Float32Array(payload.treePos),
    treeScale: new Float32Array(payload.treeScale),
    treeRot: new Float32Array(payload.treeRot),
    treeColor: new Float32Array(payload.treeColor),
    rockCount: payload.rockCount,
    rockPos: new Float32Array(payload.rockPos),
    rockScale: new Float32Array(payload.rockScale),
    rockRot: new Float32Array(payload.rockRot),
    grassCount: payload.grassCount,
    grassPos: new Float32Array(payload.grassPos),
    grassScale: new Float32Array(payload.grassScale),
    grassRot: new Float32Array(payload.grassRot),
    buildingCount: payload.buildingCount ?? 0,
    buildingPos: new Float32Array(payload.buildingPos ?? new ArrayBuffer(0)),
    buildingScale: new Float32Array(payload.buildingScale ?? new ArrayBuffer(0)),
    buildingRot: new Float32Array(payload.buildingRot ?? new ArrayBuffer(0)),
    buildingColor: new Float32Array(payload.buildingColor ?? new ArrayBuffer(0)),
    bytes: payload.bytes,
  };
}
