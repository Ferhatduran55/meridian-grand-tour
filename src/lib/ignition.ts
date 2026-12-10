/**
 * Ignition — the two and a half seconds between the key and the road.
 * Pure, so the phases, the cranking speed, the gauge sweep and the idle
 * settle are the same sequence everywhere, and every threshold is testable.
 */

export type IgnitionPhase = "off" | "key-on" | "cranking" | "firing" | "running";

export type PhaseDef = {
  phase: IgnitionPhase;
  atMs: number;
  durationMs: number;
  label: string;
};

export const PHASES: PhaseDef[] = [
  { phase: "off", atMs: 0, durationMs: 260, label: "key in" },
  { phase: "key-on", atMs: 260, durationMs: 520, label: "self test" },
  { phase: "cranking", atMs: 780, durationMs: 900, label: "starter motor" },
  { phase: "firing", atMs: 1680, durationMs: 620, label: "catching" },
  { phase: "running", atMs: 2300, durationMs: Number.POSITIVE_INFINITY, label: "idle" },
];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function ignitionPhase(elapsedMs: number): { phase: IgnitionPhase; label: string; progress: number } {
  let current = PHASES[0];
  for (const def of PHASES) {
    if (elapsedMs >= def.atMs) current = def;
  }
  const progress = Number.isFinite(current.durationMs)
    ? clamp01((elapsedMs - current.atMs) / current.durationMs)
    : 1;
  return { phase: current.phase, label: current.label, progress };
}

/** Starter motor engagement, 0–1 — off once the engine catches. */
export function starterLoad(elapsedMs: number): number {
  if (elapsedMs < 780) return 0;
  if (elapsedMs > 1680) return clamp01(1 - (elapsedMs - 1680) / 260);
  return 0.85 + Math.sin(elapsedMs / 42) * 0.12;
}

/**
 * Crank, catch, settle: the starter turns the engine slowly, it fires to
 * a fast idle, then settles down to idle.
 */
export function engineRpm(elapsedMs: number, idleRpm: number, redline: number): number {
  if (elapsedMs < 780) return 0;
  if (elapsedMs < 1680) {
    // chugging over on the starter
    return 180 + Math.sin(elapsedMs / 55) * 34 + Math.sin(elapsedMs / 17) * 9;
  }
  if (elapsedMs < 2300) {
    const t = clamp01((elapsedMs - 1680) / 620);
    const catchRpm = clamp(idleRpm * 1.72, 900, redline * 0.36);
    return lerp(catchRpm, idleRpm, t * t);
  }
  return idleRpm;
}

/**
 * Dashboard self-test: the needles sweep out and back, warnings light up.
 * The sweep is exactly zero at both ends — a needle parks on its stop.
 */
export function selfTestSweep(elapsedMs: number): { sweep: number; warnings: boolean } {
  if (elapsedMs < 260 || elapsedMs > 780) return { sweep: 0, warnings: elapsedMs < 1680 };
  const t = (elapsedMs - 260) / 520;
  const sweep = t <= 0 || t >= 1 ? 0 : Math.sin(t * Math.PI);
  return { sweep, warnings: true };
}

/** How far the idle has settled, 0–1. */
export function idleSettle(catchRpm: number, idleRpm: number, elapsedMs: number): number {
  if (elapsedMs < 1680) return 0;
  return clamp01((elapsedMs - 1680) / 620) ** 2 * (catchRpm > idleRpm ? 1 : 0);
}

export type IgnitionState = {
  phase: IgnitionPhase;
  label: string;
  progress: number;
  rpm: number;
  starter: number;
  sweep: number;
  warnings: boolean;
  settled: boolean;
};

export function ignitionState(
  elapsedMs: number,
  options: { idleRpm: number; redline: number },
): IgnitionState {
  const phase = ignitionPhase(elapsedMs);
  const sweep = selfTestSweep(elapsedMs);
  const catchRpm = clamp(options.idleRpm * 1.72, 900, options.redline * 0.36);
  return {
    phase: phase.phase,
    label: phase.label,
    progress: phase.progress,
    rpm: engineRpm(elapsedMs, options.idleRpm, options.redline),
    starter: starterLoad(elapsedMs),
    sweep: sweep.sweep,
    warnings: sweep.warnings,
    settled: elapsedMs >= 2300,
  };
}

export function ignitionSummary(options: { idleRpm: number; redline: number }) {
  return {
    totalMs: 2300,
    phases: PHASES.map((def) => ({
      phase: def.phase,
      label: def.label,
      atMs: def.atMs,
      rpm: Math.round(engineRpm(def.atMs + (Number.isFinite(def.durationMs) ? def.durationMs / 2 : 0), options.idleRpm, options.redline)),
    })),
    crankingRpm: Math.round(engineRpm(1200, options.idleRpm, options.redline)),
    catchRpm: Math.round(clamp(options.idleRpm * 1.72, 900, options.redline * 0.36)),
    idleRpm: options.idleRpm,
  };
}
