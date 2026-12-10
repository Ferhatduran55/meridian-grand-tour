import { deltaApply, FIELD_COUNT, type DeltaFrame, type TickPacket } from "@/lib/protocol";

/**
 * Transport efficiency — how much wire a living world costs and how to
 * spend a bandwidth budget. Pure, so the batching maths and the adaptive
 * rate are testable and the client and server agree on what "cheap" means.
 */

export const TICK_RATE_HZ = 4;
export const BATCH_WINDOW_MS = 120;
export const DEFAULT_BUDGET_BYTES = 24_000;

export type BatchedTick = {
  t: number;
  /** one delta per player, merged across the coalesced frames */
  d: Record<string, DeltaFrame>;
  /** how many source packets were merged */
  sources: number;
  players: number;
  bytes: number;
};

/** Merge two deltas for the same player — later fields win. */
export function mergeDeltas(a: DeltaFrame, b: DeltaFrame): DeltaFrame {
  const mask = a.m | b.m;
  const values: number[] = [];
  let ai = 0;
  let bi = 0;
  for (let i = 0; i < FIELD_COUNT; i++) {
    const inA = (a.m & (1 << i)) !== 0;
    const inB = (b.m & (1 << i)) !== 0;
    if (inA && inB) {
      values.push(b.v[bi++] ?? 0);
      ai++;
    } else if (inB) {
      values.push(b.v[bi++] ?? 0);
    } else if (inA) {
      values.push(a.v[ai++] ?? 0);
    }
  }
  return { m: mask, v: values };
}

/** Coalesce tick packets into one frame carrying a single delta per player. */
export function batchTicks(packets: TickPacket[]): BatchedTick {
  const merged: Record<string, DeltaFrame> = {};
  let latest = 0;
  for (const packet of packets) {
    latest = Math.max(latest, packet.t);
    for (const [playerId, frame] of Object.entries(packet.d)) {
      const existing = merged[playerId];
      merged[playerId] = existing ? mergeDeltas(existing, frame) : frame;
    }
  }
  const batch: BatchedTick = {
    t: latest || Date.now(),
    d: merged,
    sources: packets.length,
    players: Object.keys(merged).length,
    bytes: JSON.stringify({ t: latest, d: merged }).length,
  };
  return batch;
}

/** Bytes per second a number of entities costs at a tick rate. */
export function packetBudget(entityCount: number, rateHz: number, bytesPerTick = 96): number {
  return Math.max(0, Math.round(entityCount * rateHz * bytesPerTick));
}

export function bandwidthEstimate(frameBytes: number, frameRateHz: number): number {
  return Math.round(Math.max(0, frameBytes) * Math.max(0, frameRateHz));
}

/**
 * The tick rate that fits a budget for the given entity count — this is
 * what lets the client back off gracefully in a busy lobby.
 */
export function throttleFor(entityCount: number, budgetBytesPerSec: number, bytesPerTick = 96): number {
  const safe = Math.max(1, entityCount);
  const rate = budgetBytesPerSec / (safe * bytesPerTick);
  return Math.max(1, Math.min(TICK_RATE_HZ, Math.floor(rate * 10) / 10));
}

export function compressionRatio(fullBytes: number, deltaBytes: number): number {
  if (deltaBytes <= 0) return 1;
  return Math.max(1, Math.round((fullBytes / deltaBytes) * 100) / 100);
}

export function transportSummary(input: {
  players: number;
  rateHz: number;
  frameBytes: number;
  fullBytes: number;
  budget?: number;
  mergedPackets?: number;
}) {
  const budget = input.budget ?? DEFAULT_BUDGET_BYTES;
  const used = bandwidthEstimate(input.frameBytes, input.rateHz);
  return {
    players: input.players,
    rateHz: input.rateHz,
    frameBytes: input.frameBytes,
    bytesPerSecond: used,
    budgetBytesPerSecond: budget,
    budgetUsed: Math.round((used / Math.max(1, budget)) * 100) / 100,
    compression: compressionRatio(input.fullBytes, input.frameBytes),
    recommendedRate: throttleFor(input.players, budget),
    mergedPackets: input.mergedPackets ?? 1,
  };
}
