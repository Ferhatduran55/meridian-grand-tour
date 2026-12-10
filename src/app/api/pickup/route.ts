import {
  BOARDING_MS,
  MAX_PASSENGERS,
  PASSENGER_MASS_KG,
  PICKUP_COOLDOWN_MS,
  PICKUP_MAX_DISTANCE_M,
  PICKUP_MAX_SPEED_KMH,
  boardingPhase,
  canPickUp,
  farewellLine,
  gratitudeLine,
  passengerMassKg,
  pickupSummary,
  travellerIdentity,
} from "@/lib/pickup";
import { getRoadNetwork } from "@/lib/sim/world";
import { roadsideTravellers, type RoadFrame } from "@/lib/presence";
import { queryNumber } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Pickup inspector — eligibility, the boarding timeline and the travellers
 * actually waiting beside the road:
 *
 *   /api/pickup?distance=8&speed=6&taken=0&since=9000&spot=2
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);

  const taken = (url.searchParams.get("taken") ?? "0")
    .split(",")
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 3);

  const input = {
    distanceM: num("distance", 8),
    speedKmh: num("speed", 6),
    hailing: url.searchParams.get("hailing") !== "0",
    takenSeats: taken,
    sinceLastMs: num("since", 9000),
    passengers: Math.min(MAX_PASSENGERS, Math.max(0, Math.round(num("passengers", 0)))),
    spotIndex: Math.max(0, Math.round(num("spot", 2))),
  };

  const summary = pickupSummary(input);
  const network = getRoadNetwork();
  const frames: RoadFrame[] = network.samples.map((sample) => ({
    x: sample.position.x,
    y: sample.position.y,
    z: sample.position.z,
    tangentX: sample.tangent.x,
    tangentZ: sample.tangent.z,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));
  const spots = roadsideTravellers(frames);

  return Response.json(
    {
      ok: true,
      input,
      ...summary,
      lines: {
        thanks: gratitudeLine(summary.traveller.handle, summary.traveller.destination),
        bye: farewellLine(summary.traveller.handle),
      },
      identities: [0, 1, 2, 3].map((index) => travellerIdentity(index)),
      spots: spots.slice(0, 5).map((spot, index) => ({
        index,
        pose: spot.pose,
        distance: Math.round(spot.distance),
        hailing: spot.pose === "hitchhiking",
      })),
      rejections: {
        tooFar: canPickUp({ ...input, distanceM: PICKUP_MAX_DISTANCE_M + 4 }),
        tooFast: canPickUp({ ...input, speedKmh: PICKUP_MAX_SPEED_KMH + 8 }),
        notHailing: canPickUp({ ...input, hailing: false }),
        cooldown: canPickUp({ ...input, sinceLastMs: 400 }),
        full: canPickUp({ ...input, takenSeats: [0, 1, 2, 3] }),
      },
      rules: {
        slowAndCloseIsAllowed: summary.decision.allowed,
        driverSeatNeverOffered:
          canPickUp({ ...input, takenSeats: [] }).seatIndex !== 0,
        fullCarRefused: canPickUp({ ...input, takenSeats: [0, 1, 2, 3] }).allowed === false,
        distanceGateWorks: canPickUp({ ...input, distanceM: PICKUP_MAX_DISTANCE_M + 1 }).allowed === false,
        speedGateWorks: canPickUp({ ...input, speedKmh: PICKUP_MAX_SPEED_KMH + 1 }).allowed === false,
        hailingRequired: canPickUp({ ...input, hailing: false }).allowed === false,
        cooldownRespected: canPickUp({ ...input, sinceLastMs: PICKUP_COOLDOWN_MS - 1 }).allowed === false,
        identitiesAreDeterministic:
          JSON.stringify(travellerIdentity(3)) === JSON.stringify(travellerIdentity(3)),
        identitiesDiffer: travellerIdentity(1).handle !== travellerIdentity(2).handle,
        boardingStartsOutside: boardingPhase(0, 1).phase === "walking",
        boardingEndsSeated: boardingPhase(BOARDING_MS, 1).phase === "seated",
        doorOnlySwingsOnce: boardingPhase(0, 1).doorOpen === 0 && boardingPhase(BOARDING_MS, 1).doorOpen === 0,
        progressIsMonotonic:
          boardingPhase(400, 1).progress < boardingPhase(1600, 1).progress &&
          boardingPhase(1600, 1).progress < boardingPhase(BOARDING_MS, 1).progress,
        ballastIsBounded: passengerMassKg(99) === MAX_PASSENGERS * PASSENGER_MASS_KG,
        ballastScales: passengerMassKg(2) === 2 * PASSENGER_MASS_KG,
        everyHailingSpotIsReachable: spots.some((spot) => spot.pose === "hitchhiking"),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
