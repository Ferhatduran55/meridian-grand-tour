/**
 * Fuel, range and refuelling.
 *
 * The cluster has always shown a fuel gauge and a range that never moved.
 * This module makes both honest: consumption follows engine load, speed,
 * mass and surface; the range estimate follows *recent* consumption, so it
 * shortens when you drive hard and while you sit still burning idle fuel;
 * and when the tank empties the engine stops delivering power.
 *
 * Pure, so the same numbers drive the solver, the cluster, the HUD and the
 * verification route.
 */

import type { VehicleArchetype } from "@/lib/types";
import type { RoadFrame } from "@/lib/sim/furniture";

export type FuelTank = {
  /** usable capacity, litres */
  litres: number;
  /** flow at sustained full load, litres per hour */
  fullLoadLph: number;
  label: string;
};

export const TANKS: Record<VehicleArchetype, FuelTank> = {
  hatchback: { litres: 42, fullLoadLph: 17, label: "42 L" },
  gt: { litres: 64, fullLoadLph: 33, label: "64 L" },
  offroad: { litres: 78, fullLoadLph: 24, label: "78 L" },
};

/** Fraction at which the gauge starts warning, and where power fades. */
export const LOW_FRACTION = 0.15;
export const RESERVE_FRACTION = 0.04;
/** Litres per second a forecourt pump delivers. */
export const REFUEL_RATE_LPS = 9;
export const REFUEL_MAX_DISTANCE_M = 24;
export const REFUEL_MAX_SPEED_KMH = 3;
export const STATION_SPACING_M = 2650;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

export function tankFor(archetype: VehicleArchetype): FuelTank {
  return TANKS[archetype] ?? TANKS.hatchback;
}

export type ConsumptionInput = {
  throttle: number;
  rpm: number;
  idleRpm: number;
  redline: number;
  massKg: number;
  extraMassKg: number;
  wetness: number;
  offroad: boolean;
};

/**
 * Instantaneous fuel flow in litres per hour.
 *
 * Engine braking is modelled: off the throttle above idle the flow drops to
 * a trickle rather than staying at the old "idle" figure, which is why a
 * long descent costs almost nothing.
 */
export function fuelFlowLph(input: ConsumptionInput, tank: FuelTank): number {
  const redline = Math.max(1200, input.redline);
  const idle = Math.max(400, input.idleRpm);
  const rpmFrac = clamp((input.rpm - idle) / (redline - idle), 0, 1.1);
  const load = input.throttle > 0.02 ? clamp01(input.throttle * (0.5 + 0.5 * rpmFrac)) : 0;
  const massFactor = 0.85 + ((Math.max(0, input.massKg) + Math.max(0, input.extraMassKg)) / 1500) * 0.3;
  const surfaceFactor = input.offroad ? 1.18 : 1 + clamp01(input.wetness) * 0.06;
  const idleFlow = tank.fullLoadLph * 0.11;
  const coastFlow = tank.fullLoadLph * 0.035;
  const flow =
    input.throttle > 0.02
      ? idleFlow + (tank.fullLoadLph - idleFlow) * load
      : input.rpm > idle * 1.2
        ? coastFlow
        : idleFlow;
  return clamp(flow * massFactor * surfaceFactor, 0, tank.fullLoadLph * 1.6);
}

/** Litres per 100 km at a steady state — infinite below walking pace. */
export function litresPer100Km(flowLph: number, speedKmh: number): number {
  if (speedKmh < 5) return Number.POSITIVE_INFINITY;
  return (flowLph / speedKmh) * 100;
}

/**
 * Range from remaining fuel and *recent* running. Sitting still burns range
 * (you are covering no ground), so the estimate is allowed to fall to zero.
 */
export function rangeKm(litres: number, avgFlowLph: number, avgSpeedKmh: number): number {
  const fuel = Math.max(0, litres);
  if (fuel <= 0) return 0;
  const flow = Math.max(0.25, avgFlowLph);
  const speed = Math.max(4, avgSpeedKmh);
  return Math.max(0, (fuel * speed) / flow);
}

export type FuelLevel = "full" | "normal" | "low" | "reserve" | "empty";

export type FuelState = {
  litres: number;
  fraction: number;
  level: FuelLevel;
  /** 0–1 share of engine power the tank can supply */
  delivery: number;
  warning: string | null;
};

export function fuelState(litres: number, tank: FuelTank): FuelState {
  const clamped = clamp(litres, 0, tank.litres);
  const fraction = tank.litres > 0 ? clamped / tank.litres : 0;
  if (fraction <= 0.0005) {
    return { litres: clamped, fraction: 0, level: "empty", delivery: 0, warning: "Out of fuel" };
  }
  if (fraction < RESERVE_FRACTION) {
    // the engine falters rather than switching off dead
    const delivery = clamp01(0.15 + (fraction / RESERVE_FRACTION) * 0.5);
    return { litres: clamped, fraction, level: "reserve", delivery, warning: "Reserve — find fuel" };
  }
  if (fraction < LOW_FRACTION) {
    return { litres: clamped, fraction, level: "low", delivery: 1, warning: "Low fuel" };
  }
  return {
    litres: clamped,
    fraction,
    level: fraction > 0.985 ? "full" : "normal",
    delivery: 1,
    warning: null,
  };
}

export type RefuelDecision = { allowed: boolean; reason: string };

/** You can only refuel stopped, at a pump. */
export function canRefuel(input: {
  distanceM: number;
  speedKmh: number;
  litres: number;
  tank: FuelTank;
}): RefuelDecision {
  if (input.litres >= input.tank.litres - 0.05) return { allowed: false, reason: "tank is full" };
  if (input.distanceM > REFUEL_MAX_DISTANCE_M) return { allowed: false, reason: "no pump nearby" };
  if (Math.abs(input.speedKmh) > REFUEL_MAX_SPEED_KMH) return { allowed: false, reason: "stop at the pump" };
  return { allowed: true, reason: "pump ready" };
}

/** Add fuel for a time step, never overfilling. */
export function refuelStep(litres: number, tank: FuelTank, dt: number, rateLps = REFUEL_RATE_LPS): number {
  const added = Math.max(0, rateLps) * Math.max(0, dt);
  return clamp(litres + added, 0, tank.litres);
}

export type FuelStation = {
  index: number;
  name: string;
  x: number;
  y: number;
  z: number;
  rotation: number;
  side: -1 | 1;
  /** distance along the road loop */
  distance: number;
};

const STATION_NAMES = [
  "Meridian Fuel · Ridge Road",
  "Hollow Bay Service",
  "Pass Stop 2",
  "Coastline Fuels",
  "Quarry Gate Services",
  "Windmill Flats Fuel",
  "Northgate Stop",
];

/**
 * Deterministic forecourt positions along the road. Like every other piece
 * of standing furniture they need a verge, so they never sit on a bridge.
 */
export function stationSpots(frames: RoadFrame[], spacing = STATION_SPACING_M): FuelStation[] {
  const stations: FuelStation[] = [];
  if (frames.length < 8) return stations;
  let since = spacing * 0.55;
  let index = 0;
  for (let i = 1; i < frames.length; i++) {
    const step = Math.abs(frames[i].distance - frames[i - 1].distance);
    since += step;
    if (since < spacing) continue;
    const frame = frames[i];
    if (frame.isBridge) continue;
    since = 0;
    const side: -1 | 1 = index % 2 === 0 ? 1 : -1;
    const rightX = frame.tangentZ;
    const rightZ = -frame.tangentX;
    const offset = frame.halfWidth + 9;
    stations.push({
      index,
      name: STATION_NAMES[index % STATION_NAMES.length],
      x: frame.x + rightX * side * offset,
      y: frame.y,
      z: frame.z + rightZ * side * offset,
      rotation: Math.atan2(frame.tangentX, frame.tangentZ),
      side,
      distance: Math.round(frame.distance),
    });
    index++;
  }
  return stations;
}

/** Nearest station to a point, in metres, with the station itself. */
export function nearestStation(
  stations: FuelStation[],
  x: number,
  z: number,
): { station: FuelStation; distanceM: number } | null {
  let best: { station: FuelStation; distanceM: number } | null = null;
  for (const station of stations) {
    const distanceM = Math.hypot(station.x - x, station.z - z);
    if (!best || distanceM < best.distanceM) best = { station, distanceM };
  }
  return best;
}

export function formatLitres(litres: number): string {
  return `${Math.max(0, litres).toFixed(1)} L`;
}

export function formatRange(km: number): string {
  if (!Number.isFinite(km)) return "—";
  if (km >= 100) return `${Math.round(km)} km`;
  return `${Math.round(km)} km`;
}

export function fuelSummary(input: {
  archetype: VehicleArchetype;
  litres: number;
  throttle: number;
  rpm: number;
  idleRpm: number;
  redline: number;
  speedKmh: number;
  massKg: number;
  extraMassKg: number;
  wetness: number;
  offroad: boolean;
  avgFlowLph: number;
  avgSpeedKmh: number;
  distanceToStationM: number;
}) {
  const tank = tankFor(input.archetype);
  const flow = fuelFlowLph(input, tank);
  const state = fuelState(input.litres, tank);
  const range = rangeKm(input.litres, input.avgFlowLph || flow, input.avgSpeedKmh || Math.max(20, input.speedKmh));
  return {
    tank,
    flow,
    state,
    rangeKm: Math.round(range),
    l100: Number.isFinite(litresPer100Km(flow, input.speedKmh))
      ? Number(litresPer100Km(flow, input.speedKmh).toFixed(1))
      : null,
    refuel: canRefuel({ distanceM: input.distanceToStationM, speedKmh: input.speedKmh, litres: input.litres, tank }),
    gallons: Number((input.litres / 4.546).toFixed(1)),
  };
}
