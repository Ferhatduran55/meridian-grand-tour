/// <reference lib="webworker" />
import {
  CHUNK_SIZE,
  generateChunk,
  toTransferable,
  type ChunkRequest,
  type ChunkResponse,
} from "@/lib/sim/chunkgen";

/**
 * Off-thread world generation worker.
 * Solves chunk scattering (biome foliage, roadside rocks, grass) away
 * from the render thread and hands back transferable typed arrays.
 */

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<ChunkRequest>) => {
  const request = event.data;
  const data = generateChunk(request.cx, request.cz, request.chunkSize || CHUNK_SIZE);
  const { payload, transfer } = toTransferable(data);
  const response: ChunkResponse = { ...payload, id: request.id };
  ctx.postMessage(response, transfer);
};

ctx.onerror = (event) => {
  // The streamer falls back to synchronous generation if this worker dies.
  console.warn("[meridian] chunk worker error", event);
};
