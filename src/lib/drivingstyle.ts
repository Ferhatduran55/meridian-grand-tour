/**
 * Mechanical sympathy — how a leg was actually driven. Inputs, revs,
 * braking and cornering, read from the same telemetry that drives the
 * ghost, so the score describes the drive that happened.
 *
 * Pure, so the scoring is testable and the advice follows from the data.
 */

export type StyleSample = {
  t: number;
  throttle?: number;
  brake?: number;
  rpm?: number;
  speedKmh: number;
  gLateral?: number;
  gLongitudinal?: number;
};

export type StyleBreakdown = {
  /** 0–1 steady hands and feet */
  smoothness: number;
  /** 0–1 stayed off the limiter */
  rpmDiscipline: number;
  /** 0–1 progressive stops */
  braking: number;
  /** 0–1 smooth g build */
  cornering: number;
};

export type StyleReport = {
  score: number;
  label: string;
  note: string;
  breakdown: StyleBreakdown;
  advice: string;
  samples: number;
  hardBrakes: number;
  limiterTimeS: number;
  avgRpm: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const round = (v: number, places = 3) => Number(v.toFixed(places));

function timed(samples: StyleSample[], predicate: (s: StyleSample, prev: StyleSample) => boolean): number {
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt > 0 && predicate(samples[i], samples[i - 1])) total += dt;
  }
  return total;
}

/** Steady inputs: how little the pedals are stabbed. */
export function inputSmoothness(samples: StyleSample[]): number {
  if (samples.length < 2) return 1;
  let jerk = 0;
  let steps = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = Math.max(0.05, samples[i].t - samples[i - 1].t);
    jerk += Math.abs((samples[i].throttle ?? 0) - (samples[i - 1].throttle ?? 0)) / dt;
    jerk += Math.abs((samples[i].brake ?? 0) - (samples[i - 1].brake ?? 0)) / dt;
    steps++;
  }
  return clamp01(1 - (jerk / Math.max(1, steps)) / 6);
}

/** Staying off the limiter — time near redline is time costing money. */
export function rpmDiscipline(samples: StyleSample[], redline: number): number {
  if (samples.length < 2 || redline <= 0) return 1;
  const duration = Math.max(0.001, samples[samples.length - 1].t - samples[0].t);
  const limiterTime = timed(samples, (s) => (s.rpm ?? 0) > redline * 0.94);
  const avgRpm = samples.reduce((sum, s) => sum + (s.rpm ?? 0), 0) / samples.length;
  const avgPenalty = clamp01((avgRpm / redline - 0.45) / 0.5);
  return clamp01(1 - (limiterTime / duration) * 1.6 - avgPenalty * 0.35);
}

/** Progressive stops: stamping the pedal costs more than easing on it. */
export function brakingStyle(samples: StyleSample[]): number {
  if (samples.length < 2) return 1;
  let hard = 0;
  let rate = 0;
  let steps = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = Math.max(0.05, samples[i].t - samples[i - 1].t);
    const brake = samples[i].brake ?? 0;
    const jump = brake - (samples[i - 1].brake ?? 0);
    const change = jump / dt;
    // a hard brake is a stamp: a large pedal jump, whatever the sample rate
    if (brake > 0.72 && (change > 1.4 || jump > 0.6)) hard++;
    rate += Math.abs(change);
    steps++;
  }
  return clamp01(1 - (rate / Math.max(1, steps)) / 5 - (hard / Math.max(1, steps)) * 2.2);
}

/** Smooth g: building cornering force progressively. */
export function corneringStyle(samples: StyleSample[]): number {
  if (samples.length < 2) return 1;
  let jerk = 0;
  let steps = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = Math.max(0.05, samples[i].t - samples[i - 1].t);
    jerk += Math.abs((samples[i].gLateral ?? 0) - (samples[i - 1].gLateral ?? 0)) / dt;
    steps++;
  }
  return clamp01(1 - (jerk / Math.max(1, steps)) / 4.5);
}

export function styleLabel(score: number): { label: string; note: string } {
  if (score >= 85) return { label: "Smooth operator", note: "the car will thank you" };
  if (score >= 65) return { label: "Spirited", note: "quick, but kind to the machinery" };
  if (score >= 40) return { label: "Hard-charging", note: "the car is working for it" };
  return { label: "Brutal", note: "something will give first" };
}

function adviceFor(breakdown: StyleBreakdown): string {
  const weakest = Object.entries(breakdown).sort((a, b) => a[1] - b[1])[0];
  switch (weakest[0]) {
    case "smoothness":
      return "Ease onto the pedals — inputs, not speed, are what wear a car.";
    case "rpmDiscipline":
      return "Short-shift a little; time near the limiter costs more than it gives.";
    case "braking":
      return "Brake earlier and lighter — stamping the pedal is what glazes pads.";
    case "cornering":
      return "Build g progressively; load the tyres before you ask for more.";
    default:
      return "Keep doing what you are doing.";
  }
}

export function mechanicalSympathy(samples: StyleSample[], redline = 6400): StyleReport {
  const ordered = [...samples].sort((a, b) => a.t - b.t);
  if (ordered.length < 2) {
    return {
      score: 100,
      ...styleLabel(100),
      breakdown: { smoothness: 1, rpmDiscipline: 1, braking: 1, cornering: 1 },
      advice: adviceFor({ smoothness: 1, rpmDiscipline: 1, braking: 1, cornering: 1 }),
      samples: ordered.length,
      hardBrakes: 0,
      limiterTimeS: 0,
      avgRpm: 0,
    };
  }

  const breakdown: StyleBreakdown = {
    smoothness: round(inputSmoothness(ordered)),
    rpmDiscipline: round(rpmDiscipline(ordered, redline)),
    braking: round(brakingStyle(ordered)),
    cornering: round(corneringStyle(ordered)),
  };

  const score = Math.round(
    (breakdown.smoothness * 0.34 + breakdown.rpmDiscipline * 0.26 + breakdown.braking * 0.24 + breakdown.cornering * 0.16) * 100,
  );
  const hardBrakes = ordered.reduce((count, sample, index) => {
    if (index === 0) return count;
    const dt = Math.max(0.05, sample.t - ordered[index - 1].t);
    const jump = (sample.brake ?? 0) - (ordered[index - 1].brake ?? 0);
    const stamp = (sample.brake ?? 0) > 0.72 && (jump / dt > 1.4 || jump > 0.6);
    return count + (stamp ? 1 : 0);
  }, 0);

  return {
    score,
    ...styleLabel(score),
    breakdown,
    advice: adviceFor(breakdown),
    samples: ordered.length,
    hardBrakes,
    limiterTimeS: round(timed(ordered, (s) => (s.rpm ?? 0) > redline * 0.94), 1),
    avgRpm: Math.round(ordered.reduce((sum, s) => sum + (s.rpm ?? 0), 0) / ordered.length),
  };
}

export function formatStyleReport(report: StyleReport): string {
  return [
    `MECHANICAL SYMPATHY · ${report.score}/100`,
    `${report.label} — ${report.note}`,
    `  smoothness     ${(report.breakdown.smoothness * 100).toFixed(0)}%`,
    `  rpm discipline ${(report.breakdown.rpmDiscipline * 100).toFixed(0)}%`,
    `  braking        ${(report.breakdown.braking * 100).toFixed(0)}%`,
    `  cornering      ${(report.breakdown.cornering * 100).toFixed(0)}%`,
    `  hard brakes    ${report.hardBrakes} · limiter ${report.limiterTimeS.toFixed(1)} s · avg ${report.avgRpm} rpm`,
    `  ${report.advice}`,
  ].join("\n");
}
