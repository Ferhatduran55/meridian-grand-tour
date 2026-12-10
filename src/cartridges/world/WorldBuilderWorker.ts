import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { buildWorldChunk, classifyLand } from "./worldBuilder";
import type {
  BakedChunk,
  BuildInput,
  DemGrid,
  LandFeature,
  VectorTileInput,
  WorkerRequest,
  WorkerResponse,
} from "./types";

function sanitizeDemHeights(heights: Float32Array, size: number): Float32Array {
  const count = size * size;
  const filled = new Float32Array(count);

  // Pass 1: fill NaN / out-of-range samples from valid 8-neighbors
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const v = heights[idx];
      if (Number.isFinite(v)) {
        filled[idx] = v;
        continue;
      }
      let sum = 0;
      let validCount = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
          const nv = heights[ny * size + nx];
          if (Number.isFinite(nv)) {
            sum += nv;
            validCount++;
          }
        }
      }
      filled[idx] = validCount > 0 ? sum / validCount : 0;
    }
  }

  // Pass 2: max-slope neighbor delta clamp (±20m against 4-neighbor average)
  const clamped = new Float32Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      let nSum = 0;
      let nCount = 0;
      if (x > 0) { nSum += filled[idx - 1]; nCount++; }
      if (x + 1 < size) { nSum += filled[idx + 1]; nCount++; }
      if (y > 0) { nSum += filled[idx - size]; nCount++; }
      if (y + 1 < size) { nSum += filled[idx + size]; nCount++; }
      const avg = nCount > 0 ? nSum / nCount : filled[idx];
      const delta = filled[idx] - avg;
      clamped[idx] = Math.abs(delta) > 20 ? avg + Math.sign(delta) * 20 : filled[idx];
    }
  }

  // Pass 3: 3x3 Gaussian-weighted smoothing kernel
  const smoothed = new Float32Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc = 0;
      let wSum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.min(size - 1, Math.max(0, x + dx));
          const ny = Math.min(size - 1, Math.max(0, y + dy));
          const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          acc += clamped[ny * size + nx] * w;
          wSum += w;
        }
      }
      smoothed[y * size + x] = acc / wSum;
    }
  }

  return smoothed;
}

async function decodeDem(input: {
  blob: Blob;
  x: number;
  y: number;
  z: number;
}): Promise<DemGrid> {
  const bitmap = await createImageBitmap(input.blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error("DEM decoding requires an OffscreenCanvas 2D context.");
  }
  ctx.drawImage(bitmap, 0, 0);
  const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
  const rawHeights = new Float32Array(bitmap.width * bitmap.height);
  for (let i = 0; i < rawHeights.length; i++) {
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const b = pixels[i * 4 + 2];
    const a = pixels[i * 4 + 3];
    if ((r === 0 && g === 0 && b === 0) || a < 255) {
      rawHeights[i] = Number.NaN;
      continue;
    }
    const h = r * 256 + g + b / 256 - 32768;
    rawHeights[i] = h < -500 || h > 9000 ? Number.NaN : h;
  }
  const size = bitmap.width;
  bitmap.close();
  const heights = sanitizeDemHeights(rawHeights, size);
  return { x: input.x, y: input.y, z: input.z, size, heights };
}

function decodeVector(input: VectorTileInput): LandFeature[] {
  const tile = new VectorTile(new PbfReader(new Uint8Array(input.data)));
  const result: LandFeature[] = [];
  for (const name of ["water", "landuse", "landcover", "park", "building"]) {
    const layer = tile.layers[name];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 3) continue;
      const kind = classifyLand(feature.properties, name);
      if (!kind) continue;
      const json = feature.toGeoJSON(input.x, input.y, input.z);
      const polygons =
        json.geometry.type === "Polygon"
          ? [json.geometry.coordinates]
          : json.geometry.type === "MultiPolygon"
            ? json.geometry.coordinates
            : [];
      polygons.forEach((rings: number[][][], index: number) =>
        result.push({
          id: `${input.z}/${input.x}/${input.y}:${name}:${feature.id ?? i}:${index}`,
          kind,
          rings,
          height:
            Number(
              feature.properties.render_height ?? feature.properties.height,
            ) ||
            Number(feature.properties["building:levels"]) * 3 ||
            undefined,
        }),
      );
    }
  }
  return result;
}

function transferables(
  data: BakedChunk | DemGrid | LandFeature[],
): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  function visit(value: unknown): void {
    if (ArrayBuffer.isView(value)) {
      if (value.buffer instanceof ArrayBuffer) buffers.add(value.buffer);
    } else if (value && typeof value === "object")
      for (const item of Object.values(value)) visit(item);
  }
  visit(data);
  return [...buffers];
}

self.onmessage = async ({ data: request }: MessageEvent<WorkerRequest>) => {
  try {
    const data =
      request.type === "build"
        ? buildWorldChunk(request.input as BuildInput)
        : request.type === "dem"
          ? await decodeDem(
              request.input as { blob: Blob; x: number; y: number; z: number },
            )
          : decodeVector(request.input as VectorTileInput);
    self.postMessage({ id: request.id, data } satisfies WorkerResponse, {
      transfer: transferables(data),
    });
  } catch (error) {
    self.postMessage({
      id: request.id,
      error:
        error instanceof Error ? error.message : "World generation failed.",
    } satisfies WorkerResponse);
  }
};
