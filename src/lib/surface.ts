/**
 * Surface interaction — what the road and the weather do to light, spray
 * and rubber. Pure, so the visuals a driver sees are the ones the numbers
 * describe, and the thresholds can be tested directly.
 */

export type SurfaceState = {
  /** 0–1 water on the road */
  wetness: number;
  speedKmh: number;
  offroad: boolean;
  /** 0–1 atmospheric obscuration */
  fog: number;
  /** 0–1.4 */
  precipitation: number;
  lightsOn: boolean;
};

export type SurfaceVisual = {
  /** how glossy the tarmac has become */
  roadGloss: number;
  /** light pooled and stretched on the wet surface */
  reflection: number;
  /** metres the headlamps throw */
  beamLengthM: number;
  beamOpacity: number;
  /** spray coming off the wheels */
  spray: number;
  sprayRate: number;
  /** rubber and water left on the road behind the car */
  tyreTracks: number;
  wipersNeeded: boolean;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Wet tarmac reflects — more so as you go faster and the film smooths. */
export function wetReflection(wetness: number, speedKmh: number): number {
  return clamp01(clamp01(wetness) * (0.58 + clamp01(speedKmh / 240) * 0.62));
}

/**
 * Headlight scatter: rain and fog make the beams visible but shorten how
 * far they reach. Lights off means no beam at all.
 */
export function headlightScatter(
  lightsOn: boolean,
  wetness: number,
  fog: number,
  precipitation: number,
): { lengthM: number; opacity: number } {
  if (!lightsOn) return { lengthM: 0, opacity: 0 };
  const lengthM = clamp(34 - clamp01(fog) * 17 + clamp01(wetness) * 9 - clamp01(precipitation / 1.4) * 6, 8, 42);
  const opacity = clamp01(0.17 + clamp01(fog) * 0.38 + clamp01(precipitation / 1.4) * 0.16 + clamp01(wetness) * 0.08);
  return { lengthM, opacity };
}

/** Wheels throw water and gravel — hardest off-road and at speed. */
export function gravelSpray(offroad: boolean, speedKmh: number, wetness: number): {
  intensity: number;
  rate: number;
} {
  const speed = clamp01(speedKmh / 90);
  const intensity = offroad
    ? clamp01(speed * (0.55 + clamp01(wetness) * 0.55))
    : clamp01(clamp01(wetness) * speed * 0.85);
  return { intensity, rate: Math.round(intensity * 64) };
}

/** Marks left behind: water on tarmac, dust and gravel off-road. */
export function tyreTrack(wetness: number, offroad: boolean): number {
  return clamp01(clamp01(wetness) * (offroad ? 0.82 : 0.36) + (offroad ? 0.18 : 0));
}

export function surfaceVisual(state: SurfaceState): SurfaceVisual {
  const scatter = headlightScatter(state.lightsOn, state.wetness, state.fog, state.precipitation);
  const spray = gravelSpray(state.offroad, state.speedKmh, state.wetness);
  return {
    roadGloss: wetReflection(state.wetness, state.speedKmh),
    reflection: wetReflection(state.wetness, state.speedKmh) * (state.lightsOn ? 1 : 0.42),
    beamLengthM: scatter.lengthM,
    beamOpacity: scatter.opacity,
    spray: spray.intensity,
    sprayRate: spray.rate,
    tyreTracks: tyreTrack(state.wetness, state.offroad),
    wipersNeeded: state.precipitation > 0.12 || state.wetness > 0.35,
  };
}

export function surfaceSummary(state: SurfaceState) {
  const visual = surfaceVisual(state);
  return {
    visual,
    wetness: clamp01(state.wetness),
    offroad: state.offroad,
    label: state.offroad
      ? "gravel"
      : state.wetness > 0.55
        ? "soaked tarmac"
        : state.wetness > 0.12
          ? "damp tarmac"
          : "dry tarmac",
  };
}
