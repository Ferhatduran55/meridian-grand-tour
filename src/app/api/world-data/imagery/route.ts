import { readLimitedResponse } from "@/lib/world-data-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TILE_TEMPLATE =
  process.env.MERIDIAN_IMAGERY_TILE_TEMPLATE ??
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const TILE_ATTRIBUTION =
  process.env.MERIDIAN_IMAGERY_ATTRIBUTION ??
  "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community";
const MAX_TILE_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function errorResponse(message: string, status: number) {
  return Response.json({ ok: false, error: message }, { status, headers: { "cache-control": "no-store" } });
}

function hasImageSignature(data: Uint8Array, contentType: string): boolean {
  if (contentType === "image/png") {
    return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => data[index] === byte);
  }
  if (contentType === "image/jpeg") {
    return data[0] === 0xff && data[1] === 0xd8 && data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9;
  }
  if (contentType === "image/webp") {
    return (
      String.fromCharCode(...data.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...data.subarray(8, 12)) === "WEBP"
    );
  }
  return false;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawZ = url.searchParams.get("z");
  const rawX = url.searchParams.get("x");
  const rawY = url.searchParams.get("y");
  if (rawZ === null || rawX === null || rawY === null || !rawZ.trim() || !rawX.trim() || !rawY.trim()) {
    return errorResponse("z, x and y are required", 400);
  }

  const z = Number(rawZ);
  const x = Number(rawX);
  const y = Number(rawY);
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 16) {
    return errorResponse("z, x and y must be integer Web Mercator tile coordinates", 400);
  }
  const tileCount = 2 ** z;
  if (x < 0 || x >= tileCount || y < 0 || y >= tileCount) {
    return errorResponse("tile x and y are outside the selected zoom level", 400);
  }

  const tileUrl = TILE_TEMPLATE.replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{y}", String(y));
  let upstream: Response;
  try {
    upstream = await fetch(tileUrl, {
      headers: { accept: "image/jpeg,image/png,image/webp", "user-agent": "MERIDIAN-Grand-Tour/1.0" },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    console.error("[world-data] satellite tile fetch failed", error);
    return errorResponse("Satellite imagery source is unavailable", 502);
  }
  if (!upstream.ok) {
    console.error(`[world-data] satellite tile source returned HTTP ${upstream.status}`);
    return errorResponse("Satellite imagery source did not return a tile", upstream.status === 404 ? 404 : 502);
  }

  const contentType = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(contentType)) {
    console.error(`[world-data] satellite tile source returned unexpected content type: ${contentType}`);
    return errorResponse("Satellite imagery source returned an invalid image", 502);
  }
  let data: Uint8Array;
  try {
    data = await readLimitedResponse(upstream, MAX_TILE_BYTES);
  } catch (error) {
    console.error("[world-data] satellite tile body failed validation", error);
    return errorResponse("Satellite imagery tile size is invalid", 502);
  }
  if (data.length < 16 || !hasImageSignature(data, contentType)) {
    return errorResponse("Satellite imagery source returned an invalid image", 502);
  }

  const body = new ArrayBuffer(data.byteLength);
  new Uint8Array(body).set(data);
  return new Response(body, {
    headers: {
      "content-type": contentType,
      "cache-control": "public, max-age=86400, s-maxage=86400, immutable",
      "x-world-data-source": "Esri World Imagery",
      "x-world-data-attribution": TILE_ATTRIBUTION,
    },
  });
}
