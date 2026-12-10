/**
 * Tyre and suspension model — how load, grip and the road surface decide
 * what the car can actually do. Pure, so the same numbers drive the solver,
 * the HUD meters and the test surface.
 */

export type VehicleTyreInput = {
  massKg: number;
  /** static front weight share, 0–1 */
  weightBiasFront: number;
  wheelbase: number;
  trackWidth: number;
  gLateral: number;
  gLongitudinal: number;
  speedMs: number;
  /** tyre compound × tuning × wear */
  grip: number;
  wetness: number;
};

export type TyreLoads = {
  frontLeft: number;
  frontRight: number;
  rearLeft: number;
  rearRight: number;
  /** N of load moved across the car in a corner */
  transferLateral: number;
  /** N moved forward under braking */
  transferLongitudinal: number;
  /** 0–1 how loaded the front axle is relative to static */
  frontBias: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

const G = 9.81;

/**
 * Per-wheel vertical load: static distribution plus lateral and
 * longitudinal transfer. This is what makes the inside front wheel go
 * light in a corner and the nose dive under brakes.
 */
export function tyreLoads(input: VehicleTyreInput): TyreLoads {
  const mass = Math.max(400, input.massKg);
  const frontStatic = mass * G * clamp01(input.weightBiasFront);
  const rearStatic = mass * G - frontStatic;

  // lateral transfer across the track, longitudinal across the wheelbase
  const transferLateral = (mass * input.gLateral * G * 0.62 * (input.wheelbase / 2.8)) / Math.max(1, input.trackWidth);
  const transferLongitudinal = mass * input.gLongitudinal * G * 0.55;

  const front = frontStatic - transferLongitudinal;
  const rear = rearStatic + transferLongitudinal;

  // A wheel can only push, never pull: the transfer across an axle is
  // bounded by that axle's own load, so an inside wheel may lift to exactly
  // zero while its twin carries the whole axle — and the four wheels always
  // sum to the car's weight.
  const frontTransfer = clamp(transferLateral, -front, front);
  const rearTransfer = clamp(transferLateral, -rear, rear);

  const frontLeft = Math.max(0, (front - frontTransfer) / 2);
  const frontRight = Math.max(0, (front + frontTransfer) / 2);
  const rearLeft = Math.max(0, (rear - rearTransfer) / 2);
  const rearRight = Math.max(0, (rear + rearTransfer) / 2);

  return {
    frontLeft,
    frontRight,
    rearLeft,
    rearRight,
    transferLateral,
    transferLongitudinal,
    frontBias: front / Math.max(1, frontStatic),
  };
}

export type FrictionCircle = {
  /** N of lateral force available at this load */
  lateral: number;
  /** N of longitudinal force available */
  longitudinal: number;
  /** 0–1 how much of the circle is already used */
  saturation: number;
};

/**
 * Available force at a wheel — the friction circle. Wet tarmac shrinks it,
 * a lighter wheel has less to give.
 */
export function frictionCircle(
  loadN: number,
  grip: number,
  surface: number,
  usedLateral = 0,
  usedLongitudinal = 0,
): FrictionCircle {
  const mu = Math.max(0.2, grip * surface);
  const lateral = loadN * mu;
  const longitudinal = loadN * mu * 0.92;
  const used = Math.hypot(usedLateral / Math.max(1, lateral), usedLongitudinal / Math.max(1, longitudinal));
  return { lateral, longitudinal, saturation: clamp01(used) };
}

export type KerbStrike = {
  /** vertical velocity kick in m/s */
  vertical: number;
  /** steering disturbance in radians */
  steeringKick: number;
  /** true when the strike is worth a sound */
  rattled: boolean;
};

/**
 * A wheel crossing a discontinuity — a kerb, a pothole or the edge of a
 * gravel patch. Faster and sharper means a harder strike.
 */
export function kerbImpulse(groundDeltaM: number, speedMs: number): KerbStrike {
  const sharp = clamp(Math.abs(groundDeltaM) / 0.18, 0, 1.6);
  const speed = clamp(Math.abs(speedMs) / 30, 0, 1.8);
  const strength = sharp * speed;
  return {
    vertical: clamp(groundDeltaM * 2.4 * speed, -3.2, 3.2),
    steeringKick: clamp(Math.sign(groundDeltaM) * strength * 0.026, -0.09, 0.09),
    rattled: strength > 0.22,
  };
}

/**
 * Body roll: lateral load plus sustained slip lean the car over, and the
 * damper setting decides how quickly it gets there and how far it goes.
 */
export function bodyRoll(gLateral: number, slip: number, damping: number): number {
  const lean = clamp(gLateral, -1.6, 1.6) * 0.052;
  const slipLean = clamp(slip, 0, 1) * 0.028 * Math.sign(gLateral || 1);
  return clamp((lean + slipLean) * (1.35 - clamp01(damping) * 0.55), -0.24, 0.24);
}

export function tyreSummary(input: VehicleTyreInput) {
  const loads = tyreLoads(input);
  const axle = (loads.frontLeft + loads.frontRight + loads.rearLeft + loads.rearRight) / 4;
  const wet = 1 - clamp01(input.wetness) * 0.24;
  return {
    loads,
    circle: frictionCircle(axle, input.grip, wet, Math.abs(input.gLateral), Math.abs(input.gLongitudinal)),
    roll: bodyRoll(input.gLateral, clamp01(Math.abs(input.gLateral) - 0.35), 0.5),
    wetGrip: wet,
  };
}
