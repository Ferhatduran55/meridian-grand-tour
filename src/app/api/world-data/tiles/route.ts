import { readLimitedResponse } from "@/lib/world-data-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TILE_ENDPOINT = "https://tile.openstreetmap.org";
const MAX_TILE_BYTES = 1024 * 1024;

function errorResponse(message: string, status: number) {
  return Response.json({ ok: false, error: message }, { status, headers: { "cache-control": "no-store" } });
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
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 19) {
    return errorResponse("z, x and y must be integer Web Mercator tile coordinates", 400);
  }
  const tileCount = 2 ** z;
  if (x < 0 || x >= tileCount || y < 0 || y >= tileCount) {
    return errorResponse("tile x and y are outside the selected zoom level", 400);
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${TILE_ENDPOINT}/${z}/${x}/${y}.png`, {
      headers: {
        accept: "image/png",
        "user-agent": "MERIDIAN-Grand-Tour/1.0 (OpenStreetMap map tiles)",
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("[world-data] map tile fetch failed", error);
    return errorResponse("OpenStreetMap map tiles are unavailable", 502);
  }
  if (!upstream.ok) {
    console.error(`[world-data] map tile source returned HTTP ${upstream.status}`);
    return errorResponse("OpenStreetMap did not return a map tile", upstream.status === 404 ? 404 : 502);
  }
  if (!(upstream.headers.get("content-type") ?? "").toLowerCase().includes("image/png")) {
    return errorResponse("OpenStreetMap returned an invalid map tile", 502);
  }

  let data: Uint8Array;
  try {
    data = await readLimitedResponse(upstream, MAX_TILE_BYTES);
  } catch (error) {
    console.error("[world-data] map tile body failed validation", error);
    return errorResponse("Map tile size is invalid", 502);
  }
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (data.byteLength < pngSignature.length || pngSignature.some((byte, index) => data[index] !== byte)) {
    return errorResponse("OpenStreetMap returned an invalid PNG tile", 502);
  }

  const body = new ArrayBuffer(data.byteLength);
  new Uint8Array(body).set(data);
  return new Response(body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=86400, s-maxage=86400, immutable",
      "x-world-data-source": "OpenStreetMap",
      "x-world-data-attribution": "© OpenStreetMap contributors",
    },
  });
}
