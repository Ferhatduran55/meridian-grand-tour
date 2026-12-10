/**
 * Performance guardrails — what a frame is allowed to cost, what to do
 * when it costs more, and how to say so honestly. Pure, so the policy is
 * testable and the same numbers drive the engine and the readout.
 */

export const TARGET_FPS = 60;

/** Milliseconds a frame may take to hit a target. */
export function frameBudget(targetFps = TARGET_FPS): number {
  return 1000 / Math.max(1, targetFps);
}

export type FrameVerdict = "on-target" | "tight" | "over-budget";

export function frameVerdict(frameMs: number, budgetMs: number): FrameVerdict {
  if (frameMs <= budgetMs * 0.92) return "on-target";
  if (frameMs <= budgetMs * 1.15) return "tight";
  return "over-budget";
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = clamp((p / 100) * (sorted.length - 1), 0, sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

/* ------------------------------------------------------------------ */
/* Adaptive quality ladder                                              */
/* ------------------------------------------------------------------ */

export type QualityStep = {
  renderScale: number;
  shadows: 0 | 1 | 2 | 3;
  foliage: number;
  label: string;
};

export const QUALITY_LADDER: QualityStep[] = [
  { renderScale: 1.35, shadows: 3, foliage: 1, label: "ultra" },
  { renderScale: 1.15, shadows: 2, foliage: 0.85, label: "high" },
  { renderScale: 1.0, shadows: 1, foliage: 0.55, label: "medium" },
  { renderScale: 0.8, shadows: 0, foliage: 0.3, label: "low" },
  { renderScale: 0.6, shadows: 0, foliage: 0.15, label: "potato" },
];

/** How many consecutive bad frames before stepping down (aggressive). */
export const STEP_DOWN_STREAK = 3;
/** How many good frames before stepping back up (cautious) — the hysteresis. */
export const STEP_UP_STREAK = 12;

export type AdaptiveResult = {
  next: QualityStep;
  index: number;
  changed: boolean;
  action: "hold" | "step-down" | "step-up";
};

/**
 * Move along the quality ladder. Step down quickly when frames are over
 * budget, step back up only after a sustained stretch of headroom.
 */
export function adaptiveQuality(
  currentIndex: number,
  frameMs: number,
  budgetMs: number,
  overStreak: number,
  underStreak: number,
): AdaptiveResult {
  const index = clamp(Math.round(currentIndex), 0, QUALITY_LADDER.length - 1);
  const current = QUALITY_LADDER[index];

  if (frameMs > budgetMs * 1.15 && overStreak >= STEP_DOWN_STREAK && index < QUALITY_LADDER.length - 1) {
    return { next: QUALITY_LADDER[index + 1], index: index + 1, changed: true, action: "step-down" };
  }
  if (frameMs < budgetMs * 0.72 && underStreak >= STEP_UP_STREAK && index > 0) {
    return { next: QUALITY_LADDER[index - 1], index: index - 1, changed: true, action: "step-up" };
  }
  return { next: current, index, changed: false, action: "hold" };
}

export function latencyGrade(rttMs: number): { label: string; severity: "good" | "fair" | "poor" } {
  if (rttMs <= 60) return { label: "responsive", severity: "good" };
  if (rttMs <= 140) return { label: "playable", severity: "fair" };
  return { label: "sluggish", severity: "poor" };
}

export type PerfSummary = {
  samples: number;
  medianMs: number;
  p95Ms: number;
  worstMs: number;
  budgetMs: number;
  verdict: FrameVerdict;
  fps: number;
};

export function perfSummary(samples: number[], targetFps = TARGET_FPS): PerfSummary {
  const budgetMs = frameBudget(targetFps);
  const medianMs = percentile(samples, 50);
  return {
    samples: samples.length,
    medianMs: Number(medianMs.toFixed(2)),
    p95Ms: Number(percentile(samples, 95).toFixed(2)),
    worstMs: Number(percentile(samples, 100).toFixed(2)),
    budgetMs: Number(budgetMs.toFixed(2)),
    verdict: frameVerdict(medianMs, budgetMs),
    fps: medianMs > 0 ? Number((1000 / medianMs).toFixed(1)) : 0,
  };
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
