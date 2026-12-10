import { readLimitedResponse } from "@/lib/world-data-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TERRARIUM_ENDPOINT = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const MAX_TILE_BYTES = 1024 * 1024;

function errorResponse(message: string, status: number) {
  return Response.json(
    { ok: false, error: message },
    { status, headers: { "cache-control": "no-store" } },
  );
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

  let upstream: Response;
  try {
    upstream = await fetch(`${TERRARIUM_ENDPOINT}/${z}/${x}/${y}.png`, {
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    console.error("[world-data] DEM tile fetch failed", error);
    return errorResponse("Elevation tile source is unavailable", 502);
  }
  if (!upstream.ok) {
    console.error(`[world-data] DEM tile source returned HTTP ${upstream.status}`);
    return errorResponse("Elevation tile source did not return a tile", 502);
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("image/png")) {
    console.error(`[world-data] DEM tile source returned unexpected content type: ${contentType}`);
    return errorResponse("Elevation tile source returned an invalid image", 502);
  }

  let data: Uint8Array;
  try {
    data = await readLimitedResponse(upstream, MAX_TILE_BYTES);
  } catch (error) {
    console.error("[world-data] DEM tile body failed validation", error);
    return errorResponse("Elevation tile size is invalid", 502);
  }
  if (data.byteLength < 8) {
    return errorResponse("Elevation tile size is invalid", 502);
  }
  const signature = data.subarray(0, 8);
  if (signature.some((byte, index) => byte !== [137, 80, 78, 71, 13, 10, 26, 10][index])) {
    return errorResponse("Elevation tile is not a PNG image", 502);
  }

  const body = new ArrayBuffer(data.byteLength);
  new Uint8Array(body).set(data);
  return new Response(body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=86400, s-maxage=86400, immutable",
      "x-world-data-source": "AWS Terrarium DEM",
      "x-world-data-attribution": "Elevation data: Mapzen terrain",
    },
  });
}
