import { getLobbyState } from "@/lib/lobby";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const view =
    Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : null;
  const state = await getLobbyState(view);
  return Response.json(state, {
    headers: { "cache-control": "no-store, max-age=0" },
  });
}
