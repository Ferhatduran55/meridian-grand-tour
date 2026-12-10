/**
 * Wet-road model — water standing on the tarmac, what it does to grip and
 * braking, and the two things a driver hears and sees because of it.
 *
 * Pure, so the same conditions give the same handling on every machine and
 * the thresholds can be tested directly.
 */

export type WetInput = {
  /** 0–1 surface wetness from the weather layer */
  wetness: number;
  speedKmh: number;
  /** 0–1 tread depth remaining — 1 is a new tyre */
  tread: number;
  /** road crossfall in metres of drop per metre across (positive sheds water) */
  camber: number;
  brake: number;
};

export type WetState = {
  waterDepthMm: number;
  aquaplanRisk: number;
  gripMultiplier: number;
  brakeMultiplier: number;
  wiperIntervalMs: number;
  wiperIntensity: number;
  spray: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

/**
 * Standing water: more rain holds more, a crowned road sheds it, and speed
 * throws it off — but only up to a point.
 */
export function standingWater(wetness: number, camber: number, speedKmh: number): number {
  const shed = clamp01(1 - Math.abs(camber) * 2.2);
  const displacement = clamp01(speedKmh / 220);
  return clamp(wetness * 9.5 * shed * (1 - displacement * 0.22), 0, 12);
}

/**
 * Aquaplaning risk — the tyre floats when the tread cannot clear the water.
 * Depth and speed push it up, tread depth pushes it down.
 */
export function aquaplanRisk(depthMm: number, speedKmh: number, tread: number): number {
  const speedTerm = Math.pow(clamp(speedKmh / 130, 0, 1.6), 1.35);
  const clearance = 0.45 + clamp01(tread) * 0.85;
  return clamp01((depthMm / 6.2) * speedTerm * (1.28 / clearance) * 0.9);
}

/** Grip multiplier — gentle in the wet, severe once the tyre floats. */
export function wetGrip(depthMm: number, speedKmh: number, tread: number, wetness: number): number {
  const risk = aquaplanRisk(depthMm, speedKmh, tread);
  return clamp(1 - wetness * 0.22 - risk * 0.42, 0.32, 1);
}

/** Stopping distance multiplier — water always costs metres. */
export function brakePenalty(depthMm: number, wetness: number, speedKmh = 80): number {
  const risk = aquaplanRisk(depthMm, speedKmh, 1);
  return clamp(1 + wetness * 0.18 + risk * 0.62, 1, 2.6);
}

export function wiperCadence(wetness: number, speedKmh: number): { intervalMs: number; intensity: number } {
  const load = clamp01(wetness * (0.72 + clamp01(speedKmh / 140) * 0.5));
  return {
    intervalMs: Math.round(clamp(2600 - load * 2000, 520, 2600)),
    intensity: load,
  };
}

/** Spray thrown up behind the car — the visual and a hiss in the cabin. */
export function sprayAmount(wetness: number, speedKmh: number): number {
  return clamp01(wetness * clamp01(speedKmh / 95) * 1.25);
}

export function wetSummary(input: WetInput): WetState {
  const wetness = clamp01(input.wetness);
  const tread = clamp01(input.tread);
  const depth = standingWater(wetness, input.camber, input.speedKmh);
  const wipers = wiperCadence(wetness, input.speedKmh);
  return {
    waterDepthMm: depth,
    aquaplanRisk: aquaplanRisk(depth, input.speedKmh, tread),
    gripMultiplier: wetGrip(depth, input.speedKmh, tread, wetness),
    brakeMultiplier: brakePenalty(depth, wetness, input.speedKmh),
    wiperIntervalMs: wipers.intervalMs,
    wiperIntensity: wipers.intensity,
    spray: sprayAmount(wetness, input.speedKmh),
  };
}

/** Human-readable state for the HUD. */
export function wetLabel(state: WetState): { label: string; severity: "dry" | "wet" | "hazard" } {
  if (state.aquaplanRisk > 0.55) return { label: "aquaplaning", severity: "hazard" };
  if (state.waterDepthMm > 1.2) return { label: "standing water", severity: "wet" };
  if (state.waterDepthMm > 0.15) return { label: "wet tarmac", severity: "wet" };
  return { label: "dry", severity: "dry" };
}
