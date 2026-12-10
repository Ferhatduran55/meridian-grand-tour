import {
  canRefuel,
  fuelFlowLph,
  fuelState,
  fuelSummary,
  litresPer100Km,
  nearestStation,
  rangeKm,
  refuelStep,
  stationSpots,
  TANKS,
  tankFor,
  REFUEL_MAX_DISTANCE_M,
  STATION_SPACING_M,
} from "@/lib/fuel";
import { getRoadNetwork } from "@/lib/sim/world";
import type { RoadFrame } from "@/lib/sim/furniture";
import { queryNumber, queryString } from "@/lib/api";
import type { VehicleArchetype } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Fuel inspector — consumption, range honesty, refuelling and the
 * forecourts that actually sit along the road:
 *
 *   /api/fuel?vehicle=gt&litres=30&speed=90&throttle=0.5&rpm=3000
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);
  const requested = queryString(url, "vehicle", "gt") as VehicleArchetype;
  const archetype: VehicleArchetype = requested in TANKS ? requested : "gt";
  const tank = tankFor(archetype);

  const network = getRoadNetwork();
  const frames: RoadFrame[] = network.samples.map((sample) => ({
    x: sample.position.x,
    y: sample.position.y,
    z: sample.position.z,
    tangentX: sample.tangent.x,
    tangentZ: sample.tangent.z,
    curvature: sample.curvature,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));
  const stations = stationSpots(frames);
  const probe = nearestStation(stations, frames[40].x, frames[40].z);

  const base = {
    archetype: archetype as VehicleArchetype,
    litres: Math.min(tank.litres, Math.max(0, num("litres", tank.litres * 0.62))),
    throttle: num("throttle", 0.45),
    rpm: num("rpm", 3000),
    idleRpm: num("idle", 900),
    redline: num("redline", 7200),
    speedKmh: num("speed", 90),
    massKg: num("mass", 1460),
    extraMassKg: num("extraMass", 0),
    wetness: num("wetness", 0),
    offroad: url.searchParams.get("offroad") === "1",
    avgFlowLph: num("avgFlow", 9.5),
    avgSpeedKmh: num("avgSpeed", 82),
    distanceToStationM: num("station", probe?.distanceM ?? 999),
  };

  const summary = fuelSummary(base);
  const flowAt = (overrides: Partial<typeof base>) =>
    fuelFlowLph({ ...base, ...overrides }, tank);

  const sample = { litres: tank.litres * 0.5, flow: 10, speed: 90 };

  return Response.json(
    {
      ok: true,
      input: base,
      ...summary,
      stations: stations.slice(0, 6),
      stationCount: stations.length,
      nearest: probe
        ? { name: probe.station.name, distanceM: Math.round(probe.distanceM), alongRoad: probe.station.distance }
        : null,
      samples: {
        idleFlow: flowAt({ throttle: 0, rpm: base.idleRpm, speedKmh: 0 }),
        cruiseFlow: flowAt({ throttle: 0.35, rpm: 2600 }),
        fullLoadFlow: flowAt({ throttle: 1, rpm: base.redline }),
        coastFlow: flowAt({ throttle: 0, rpm: 4200 }),
        heavyMassFlow: flowAt({ extraMassKg: 420 }),
        wetFlow: flowAt({ wetness: 1 }),
        offroadFlow: flowAt({ offroad: true }),
        l100at20: RoundOrNull(litresPer100Km(10, 20)),
        l100at90: RoundOrNull(litresPer100Km(10, 90)),
        l100stopped: RoundOrNull(litresPer100Km(10, 2)),
        rangeFull: Math.round(rangeKm(tank.litres, 10, 90)),
        rangeHalf: Math.round(rangeKm(tank.litres / 2, 10, 90)),
        rangeEmpty: Math.round(rangeKm(0, 10, 90)),
        rangeThirsty: Math.round(rangeKm(tank.litres, 20, 90)),
        rangeStopped: Math.round(rangeKm(tank.litres, 3, 0)),
        reserveState: fuelState(tank.litres * 0.02, tank),
        emptyState: fuelState(0, tank),
        refuelFullStop: refuelStep(tank.litres - 0.2, tank, 10),
        refuelTwoSeconds: refuelStep(10, tank, 2),
      },
      rules: {
        idleBurnsFuel: flowAt({ throttle: 0, rpm: base.idleRpm, speedKmh: 0 }) > 0,
        loadCostsMoreThanIdle: flowAt({ throttle: 1, rpm: base.redline }) > flowAt({ throttle: 0, rpm: base.idleRpm }),
        coastingNearlyFree: flowAt({ throttle: 0, rpm: 4200 }) < flowAt({ throttle: 0.4, rpm: 4200 }),
        ballastCostsFuel: flowAt({ extraMassKg: 420 }) > flowAt({ extraMassKg: 0 }),
        wetCostsAFractionMore: flowAt({ wetness: 1 }) > flowAt({ wetness: 0 }),
        gravelCostsMore: flowAt({ offroad: true }) > flowAt({ offroad: false }),
        l100FallsWithSpeed: litresPer100Km(10, 90) < litresPer100Km(10, 20),
        l100UselessWhenStopped: !Number.isFinite(litresPer100Km(10, 2)),
        rangeFallsWithLessFuel: rangeKm(tank.litres / 2, 10, 90) < rangeKm(tank.litres, 10, 90),
        emptyMeansNoRange: rangeKm(0, 10, 90) === 0,
        thirstShortensRange: rangeKm(tank.litres, 20, 90) < rangeKm(tank.litres, 10, 90),
        reserveCutsDelivery: fuelState(tank.litres * 0.02, tank).delivery < 1,
        emptyCutsDelivery: fuelState(0, tank).delivery === 0,
        fullTankRefused: canRefuel({ distanceM: 2, speedKmh: 0, litres: tank.litres, tank }).allowed === false,
        farFromPumpRefused:
          canRefuel({ distanceM: REFUEL_MAX_DISTANCE_M + 5, speedKmh: 0, litres: 10, tank }).allowed === false,
        movingRefuelRefused: canRefuel({ distanceM: 2, speedKmh: 30, litres: 10, tank }).allowed === false,
        stoppedAtPumpAllowed: canRefuel({ distanceM: 4, speedKmh: 0, litres: 10, tank }).allowed === true,
        refuelNeverOverfills: refuelStep(tank.litres - 0.2, tank, 60) === tank.litres,
        refuelRateIsHonest: Math.abs(refuelStep(10, tank, 2) - 28) < 0.001,
        stationsExist: stations.length >= 2,
        stationsOffBridges: stations.every((station) => {
          const frame = frames.find((candidate) => candidate.distance === station.distance);
          return !frame || !frame.isBridge;
        }),
        stationsAreSpaced: stations.every(
          (station, index) => index === 0 || station.distance - stations[index - 1].distance >= STATION_SPACING_M * 0.6,
        ),
        stationsAreDeterministic:
          JSON.stringify(stationSpots(frames)) === JSON.stringify(stationSpots(frames)),
        stationAtAGivenSpot: probe !== null,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}

function RoundOrNull(value: number): number | null {
  return Number.isFinite(value) ? Number(value.toFixed(1)) : null;
}
