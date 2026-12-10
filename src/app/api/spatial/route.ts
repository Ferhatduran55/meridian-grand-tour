import { getLobbyState } from "@/lib/lobby";
import {
  cellKey,
  HITCHHIKE_RADIUS_KM,
  INTEREST_RADIUS_KM,
  neighbourKeys,
  nearbyRooms,
} from "@/lib/spatial";

export const dynamic = "force-dynamic";

/**
 * Spatial grid endpoint — interest management for remote clients.
 * Returns full telemetry for travellers inside the radius and coarse
 * lobby metadata for everyone else, plus the hash cells the caller owns.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const latitude = Number(url.searchParams.get("lat"));
  const longitude = Number(url.searchParams.get("lon"));
  const radiusKm = Number(url.searchParams.get("radius") ?? INTEREST_RADIUS_KM);

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return Response.json({ ok: false, error: "lat and lon are required" }, { status: 400 });
  }

  const origin = { latitude, longitude };
  const state = await getLobbyState(origin);

  const rooms = nearbyRooms(
    state.rooms.map((room) => ({
      ...room,
      latitude: room.latitude,
      longitude: room.longitude,
    })),
    origin,
    Number.isFinite(radiusKm) ? radiusKm : INTEREST_RADIUS_KM,
  );

  return Response.json(
    {
      ok: true,
      origin,
      cell: cellKey(latitude, longitude),
      neighbours: neighbourKeys(latitude, longitude),
      interestRadiusKm: INTEREST_RADIUS_KM,
      hitchhikeRadiusKm: HITCHHIKE_RADIUS_KM,
      nearby: state.players.filter((p) => (p.distanceKm ?? 0) <= INTEREST_RADIUS_KM),
      distant: state.players.filter((p) => (p.distanceKm ?? 0) > INTEREST_RADIUS_KM),
      rooms: rooms.map((entry) => ({
        ...entry.item,
        distanceKm: Math.round(entry.distanceKm * 10) / 10,
      })),
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
