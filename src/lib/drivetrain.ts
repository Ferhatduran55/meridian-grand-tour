/**
 * Drivetrain model — how the gearbox and engine sound under load.
 *
 * Pure derivation from a drive sample to synthesis layers, shared by the
 * weather-style API (so the mapping is testable) and the Web Audio engine.
 * Nothing here mutates: the caller keeps the previous gear and rpm.
 */

export type EngineTone = "inline4" | "v6sport" | "diesel";

export type DrivetrainSample = {
  speedKmh: number;
  rpm: number;
  redline: number;
  idleRpm: number;
  gear: number;
  previousGear: number;
  previousRpm: number;
  throttle: number;
  brake: number;
  engineTone: EngineTone;
};

export type DrivetrainLayers = {
  /** combustion load 0–1 */
  load: number;
  /** lift-off at high rpm → exhaust crackle probability 0–1 */
  overrun: number;
  /** gearbox mesh whine level 0–1 */
  whine: number;
  /** whine pitch in Hz (0 = silent) */
  whineHz: number;
  /** engine braking growl 0–1 */
  engineBrake: number;
  /** 0–1 how abrupt the last shift was */
  shiftShock: number;
  /** +1 upshift, −1 downshift, 0 none */
  shiftDirection: -1 | 0 | 1;
  /** 0–1 rev-match quality (1 = the revs landed perfectly) */
  revMatch: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

export function drivetrainFor(s: DrivetrainSample): DrivetrainLayers {
  const redline = Math.max(1200, s.redline);
  const rpmN = clamp((s.rpm - s.idleRpm) / (redline - s.idleRpm), 0, 1.15);
  const speedN = clamp(s.speedKmh / 170, 0, 1.3);
  const throttle = clamp01(s.throttle);

  // A sport exhaust pops on the overrun; a diesel barely does.
  const popBias = s.engineTone === "v6sport" ? 1.25 : s.engineTone === "inline4" ? 0.85 : 0.35;
  const overrun =
    clamp01((rpmN - 0.42) * 1.85) * clamp01(1 - throttle * 5) * popBias * clamp01(speedN * 1.6);

  // Gear mesh whine rises with input shaft speed and light load; a diesel
  // gearbox is quieter than a sports box.
  const whineBias = s.engineTone === "v6sport" ? 1 : s.engineTone === "inline4" ? 0.78 : 0.52;
  const whine = clamp01((rpmN * 0.52 + speedN * 0.34) * (1 - throttle * 0.42)) * 0.6 * whineBias;

  const engineBrake = clamp01((1 - throttle) * rpmN * speedN * 1.35);

  const delta = s.gear - s.previousGear;
  const shiftDirection: -1 | 0 | 1 = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  const shiftShock =
    shiftDirection === 0 ? 0 : clamp01(Math.abs(delta) * 0.5 + (s.rpm - s.previousRpm) / redline);

  // Rev-match: after a shift the rpm should land at previousRpm × gear ratio.
  const expected = s.previousRpm * (s.previousGear > 0 ? s.previousGear / Math.max(1, s.gear) : 1);
  const revMatch =
    shiftDirection === 0
      ? 1
      : clamp01(1 - Math.abs(s.rpm - expected) / (redline * 0.32));

  return {
    load: clamp01(throttle * (0.32 + rpmN * 0.78)),
    overrun,
    whine,
    whineHz: 88 + rpmN * 320 * (1 + (7 - clamp(s.gear, 1, 7)) * 0.075),
    engineBrake,
    shiftShock,
    shiftDirection,
    revMatch,
  };
}

/** Human-readable shift quality, used by the HUD readout. */
export function shiftLabel(layers: DrivetrainLayers): string {
  if (layers.shiftDirection === 0) return "in gear";
  const quality = layers.revMatch > 0.82 ? "smooth" : layers.revMatch > 0.55 ? "settled" : "abrupt";
  return `${layers.shiftDirection > 0 ? "upshift" : "downshift"} · ${quality}`;
}
