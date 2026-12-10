import type { SurfaceKind, WearState } from "@/lib/types";

export type { WearState };

/**
 * Mechanical wear — accrued per second of driving and expressed as a
 * 0 (fresh) → 1 (fully worn) scale per assembly. Wear is not cosmetic:
 * `wearEffects()` turns it into the multipliers the physics solver and the
 * audio engine actually consume, so a hard-driven car genuinely goes worse.
 */

export const FRESH_WEAR: WearState = {
  engine: 0,
  tyres: 0,
  brakes: 0,
  suspension: 0,
  body: 0,
};

export type DriveSample = {
  speedKmh: number;
  rpm: number;
  redline: number;
  throttle: number;
  brake: number;
  /** 0–1 tyre slip */
  slip: number;
  surface: SurfaceKind;
  offroad: boolean;
  /** combined lateral + longitudinal g */
  gForce: number;
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Wear accrued per second in the given drive state. */
export function wearRates(s: DriveSample): WearState {
  const speedN = clamp(s.speedKmh / 160, 0, 1.4);
  const rpmN = clamp((s.rpm - 900) / Math.max(600, s.redline - 900), 0, 1.2);
  const off = s.offroad ? 1 : 0;
  return {
    engine: (0.000022 + rpmN * rpmN * 0.00017 + s.throttle * 0.000042) * (1 + off * 0.35),
    tyres: 0.000018 + speedN * 0.000055 + s.slip * s.slip * 0.0016 + off * 0.00013,
    brakes: 0.000012 + s.brake * speedN * 0.00028,
    suspension: 0.000012 + Math.abs(s.gForce) * 0.00006 + off * speedN * 0.00014,
    body: off * speedN * 0.00011 + Math.max(0, s.slip - 0.4) * 0.00022,
  };
}

/** Accumulate wear over a span of seconds, never exceeding 1. */
export function applyWear(state: WearState, rates: WearState, seconds: number): WearState {
  return {
    engine: clamp01(state.engine + rates.engine * seconds),
    tyres: clamp01(state.tyres + rates.tyres * seconds),
    brakes: clamp01(state.brakes + rates.brakes * seconds),
    suspension: clamp01(state.suspension + rates.suspension * seconds),
    body: clamp01(state.body + rates.body * seconds),
  };
}

export function clampWear(input: Partial<WearState> | null | undefined): WearState {
  const source = { ...FRESH_WEAR, ...(input ?? {}) };
  return {
    engine: clamp01(Number(source.engine) || 0),
    tyres: clamp01(Number(source.tyres) || 0),
    brakes: clamp01(Number(source.brakes) || 0),
    suspension: clamp01(Number(source.suspension) || 0),
    body: clamp01(Number(source.body) || 0),
  };
}

export type WearEffects = {
  /** tyre grip multiplier */
  grip: number;
  /** braking power multiplier */
  brakePower: number;
  /** engine power multiplier */
  enginePower: number;
  /** damper consistency — lower means lazier, more roll */
  damping: number;
  /** 0–1 roughness added to the engine voice */
  noteRoughness: number;
  /** 0–1 brake squeal tendency */
  brakeSqueal: number;
  /** 0–1 overall condition, 1 = perfect */
  health: number;
  /** the worst assembly, for the workshop headline */
  worst: keyof WearState;
};

const ORDER: (keyof WearState)[] = ["engine", "tyres", "brakes", "suspension", "body"];

export function wearEffects(w: WearState): WearEffects {
  const engine = clamp01(w.engine);
  const tyres = clamp01(w.tyres);
  const brakes = clamp01(w.brakes);
  const suspension = clamp01(w.suspension);
  const body = clamp01(w.body);

  const worst = ORDER.reduce((a, b) => (w[b] > w[a] ? b : a));
  const average = (engine + tyres + brakes + suspension + body) / 5;

  return {
    grip: 1 - tyres * 0.17 - body * 0.03,
    brakePower: 1 - brakes * 0.22,
    enginePower: 1 - engine * 0.15,
    damping: 1 - suspension * 0.26,
    noteRoughness: engine * 0.55 + suspension * 0.08,
    brakeSqueal: brakes * 0.8 + tyres * 0.12,
    health: clamp01(1 - average),
    worst,
  };
}

/** Human-readable label + severity for the workshop and HUD. */
export function wearLabel(value: number): { label: string; severity: "ok" | "worn" | "critical" } {
  if (value >= 0.8) return { label: "critical", severity: "critical" };
  if (value >= 0.55) return { label: "worn", severity: "worn" };
  return { label: "good", severity: "ok" };
}

export const WEAR_ROWS: { key: keyof WearState; label: string; hint: string }[] = [
  { key: "engine", label: "Engine & drivetrain", hint: "redline running costs most" },
  { key: "tyres", label: "Tyres", hint: "slip and gravel shred them" },
  { key: "brakes", label: "Brakes", hint: "hard stops from speed" },
  { key: "suspension", label: "Suspension", hint: "kerbs, g-force, gravel" },
  { key: "body", label: "Body & trim", hint: "off-road debris strikes" },
];
