/**
 * Replay — a journey driven again by its own telemetry. The playback
 * cursor interpolates a logged trip so a ghost can drive it exactly as it
 * was driven: same corners, same speeds, same gears.
 *
 * Pure, so the interpolation is testable and identical everywhere.
 */

export type ReplaySample = {
  /** seconds since the start of the leg */
  t: number;
  latitude: number;
  longitude: number;
  altitude: number;
  heading: number;
  speedKmh: number;
  gear: number;
  /** optional drive inputs — carried when the recorder captured them */
  throttle?: number;
  brake?: number;
  rpm?: number;
  gLateral?: number;
  gLongitudinal?: number;
};

export type GhostPose = {
  t: number;
  latitude: number;
  longitude: number;
  altitude: number;
  heading: number;
  speedKmh: number;
  gear: number;
  /** 0–1 through the recorded trip */
  progress: number;
  finished: boolean;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpAngle(a: number, b: number, t: number): number {
  let delta = ((b - a + 540) % 360) - 180;
  return (a + delta * t + 360) % 360;
}

/** Sort and de-duplicate by time so playback is well-defined. */
export function normalise(samples: ReplaySample[]): ReplaySample[] {
  return [...samples]
    .filter((sample) => Number.isFinite(sample.t))
    .sort((a, b) => a.t - b.t)
    .filter((sample, index, all) => index === 0 || sample.t > all[index - 1].t);
}

export function replayDuration(samples: ReplaySample[]): number {
  const ordered = normalise(samples);
  if (ordered.length < 2) return 0;
  return ordered[ordered.length - 1].t - ordered[0].t;
}

/** The ghost's pose at a moment — interpolated, never extrapolated. */
export function ghostPose(samples: ReplaySample[], timeS: number): GhostPose | null {
  const ordered = normalise(samples);
  if (ordered.length === 0) return null;
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const duration = Math.max(1e-6, last.t - first.t);

  const pose = (sample: ReplaySample, progress: number, finished: boolean): GhostPose => ({
    t: sample.t,
    latitude: sample.latitude,
    longitude: sample.longitude,
    altitude: sample.altitude,
    heading: sample.heading,
    speedKmh: sample.speedKmh,
    gear: sample.gear,
    progress: clamp01(progress),
    finished,
  });

  if (timeS <= first.t) return pose(first, 0, ordered.length < 2);
  if (timeS >= last.t) return pose(last, 1, true);

  let older = first;
  let newer = last;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].t >= timeS) {
      newer = ordered[i];
      older = ordered[i - 1];
      break;
    }
  }
  const span = Math.max(1e-6, newer.t - older.t);
  const t = clamp01((timeS - older.t) / span);

  return pose(
    {
      t: timeS,
      latitude: lerp(older.latitude, newer.latitude, t),
      longitude: lerp(older.longitude, newer.longitude, t),
      altitude: lerp(older.altitude, newer.altitude, t),
      heading: lerpAngle(older.heading, newer.heading, t),
      speedKmh: lerp(older.speedKmh, newer.speedKmh, t),
      gear: t > 0.5 ? newer.gear : older.gear,
    },
    (timeS - first.t) / duration,
    false,
  );
}

/** Playback cursor: clamps at both ends and reports where it is. */
export function replayCursor(
  samples: ReplaySample[],
  timeS: number,
  playing: boolean,
  speedMultiplier = 1,
): { timeS: number; progress: number; finished: boolean; playing: boolean } {
  const duration = replayDuration(samples);
  const clamped = clamp(timeS, 0, duration);
  return {
    timeS: Number(clamped.toFixed(2)),
    progress: duration > 0 ? clamp01(clamped / duration) : 1,
    finished: clamped >= duration - 1e-6,
    playing: playing && clamped < duration - 1e-6 && speedMultiplier > 0,
  };
}

/** Keep the shape of a trip while capping what we store. */
export function downsample(samples: ReplaySample[], max = 240): ReplaySample[] {
  const ordered = normalise(samples);
  if (ordered.length <= max) return ordered;
  const step = (ordered.length - 1) / (max - 1);
  const out: ReplaySample[] = [];
  for (let i = 0; i < max; i++) out.push(ordered[Math.round(i * step)]);
  return out;
}

export function formatReplayClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function replaySummary(samples: ReplaySample[]) {
  const ordered = normalise(samples);
  if (ordered.length < 2) {
    return {
      samples: ordered.length,
      durationS: 0,
      distanceKm: 0,
      peakKmh: 0,
      start: null as ReplaySample | null,
      end: null as ReplaySample | null,
    };
  }
  let distanceKm = 0;
  let peakKmh = 0;
  for (let i = 1; i < ordered.length; i++) {
    distanceKm += (ordered[i].speedKmh * (ordered[i].t - ordered[i - 1].t)) / 3600;
    peakKmh = Math.max(peakKmh, ordered[i].speedKmh);
  }
  return {
    samples: ordered.length,
    durationS: Number((ordered[ordered.length - 1].t - ordered[0].t).toFixed(1)),
    distanceKm: Number(distanceKm.toFixed(2)),
    peakKmh: Number(peakKmh.toFixed(1)),
    start: ordered[0],
    end: ordered[ordered.length - 1],
  };
}
