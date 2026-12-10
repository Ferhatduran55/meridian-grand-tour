/**
 * Exterior light model — what every lamp is doing at any instant.
 *
 * Pure: given a light state and a timestamp, the pattern is identical on
 * every machine, so a remote car's indicators flash in step with yours and
 * the same function drives the gauges, the HUD and the mirror.
 */

export type LightState = {
  headlights: boolean;
  /** 0–1 brake pedal pressure */
  brake: number;
  /** −1 left indicator · 0 off · 1 right · 2 hazards */
  indicator: -1 | 0 | 1 | 2;
  reverse: boolean;
  fogLamps: boolean;
};

export type LightLevels = {
  leftIndicator: number;
  rightIndicator: number;
  brake: number;
  reverse: number;
  headlights: number;
  fog: number;
  /** true while the flash is lit this instant */
  flashOn: boolean;
};

export const FLASH_PERIOD_MS = 860;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function lightPattern(state: LightState, timeMs: number): LightLevels {
  const flashing = state.indicator !== 0;
  const phase = ((timeMs % FLASH_PERIOD_MS) + FLASH_PERIOD_MS) % FLASH_PERIOD_MS;
  const flashOn = flashing && phase < FLASH_PERIOD_MS * 0.52;

  const left =
    (state.indicator === -1 || state.indicator === 2) && flashOn ? 1 : 0;
  const right =
    (state.indicator === 1 || state.indicator === 2) && flashOn ? 1 : 0;

  return {
    leftIndicator: left,
    rightIndicator: right,
    brake: clamp01(state.brake),
    reverse: state.reverse ? 1 : 0,
    headlights: state.headlights ? 1 : 0,
    fog: state.headlights && state.fogLamps ? 1 : 0,
    flashOn,
  };
}

/** Brake energy — what heats the discs. 0–1. */
export function brakeEnergy(brake: number, speedKmh: number): number {
  return clamp01(brake * clamp01(speedKmh / 140) * 1.25);
}

/**
 * Disc temperature model: heats under load, cools with airflow.
 * Tuned so a hard stop glows within a couple of seconds while a gentle
 * slow-down only warms the discs, and coasting cools them back down.
 */
export function discTemperature(current: number, energy: number, speedKmh: number, dt: number): number {
  const heating = energy * 3.2;
  const cooling = 0.12 + clamp01(speedKmh / 180) * 0.85 + current * 0.5;
  return clamp01(current + (heating - cooling) * dt);
}

/** Human-readable lamp status for the HUD. */
export function lightLabel(levels: LightLevels, indicator: LightState["indicator"]): string {
  if (indicator === 2) return "hazards";
  if (indicator === -1) return "indicator left";
  if (indicator === 1) return "indicator right";
  if (levels.reverse) return "reverse";
  if (levels.headlights) return levels.fog ? "headlights + fog" : "headlights";
  return "lights off";
}
