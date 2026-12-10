/**
 * Cabin interior model — light, backlighting and stitching inside the car.
 *
 * Pure: the ambient strip colour, the instrument backlight curve and the
 * stitch pattern are deterministic functions of state, so the same cabin
 * reads the same way on every machine and the maths can be tested directly.
 */

export type Rgb = { r: number; g: number; b: number };

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function hexToRgb(hex: string): Rgb {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}

export type AmbientStrip = Rgb & {
  /** the unmodulated colour, before the breathing pulse */
  base: Rgb;
  /** 0–1 perceived brightness after the breathing pulse */
  brightness: number;
  /** css colour ready for a material */
  color: string;
};

/**
 * Ambient light strip: the chosen colour with a very slow breathing pulse,
 * so the cabin never looks like a static decal.
 */
export function ambientStripLevels(color: string, intensity: number, timeMs: number): AmbientStrip {
  const rgb = hexToRgb(color);
  const pulse = 0.93 + Math.sin((timeMs / 5200) * Math.PI * 2) * 0.07;
  const brightness = clamp01(intensity) * pulse;
  return {
    r: Math.round(rgb.r * brightness),
    g: Math.round(rgb.g * brightness),
    b: Math.round(rgb.b * brightness),
    base: rgb,
    brightness,
    color: `rgb(${Math.round(rgb.r * brightness)}, ${Math.round(rgb.g * brightness)}, ${Math.round(rgb.b * brightness)})`,
  };
}

/**
 * Instrument backlight: legible in daylight, properly glowing at night and
 * when the headlamps are lit.
 */
export function backlightLevel(headlights: boolean, ambient: number, wetness = 0): number {
  return clamp01(0.4 + (headlights ? 0.42 : 0) + (1 - clamp01(ambient)) * 0.28 + clamp01(wetness) * 0.12);
}

export type Stitch = { offset: number; length: number };

/**
 * Stitch pattern for a seam — dashes at a fixed cadence with a running
 * offset so two adjacent panels never line up identically.
 */
export function stitchDashes(totalMm: number, spacingMm = 26, dashMm = 12, phase = 0): Stitch[] {
  const dashes: Stitch[] = [];
  const step = Math.max(4, spacingMm);
  const length = Math.max(2, Math.min(dashMm, step - 2));
  let offset = phase % step;
  while (offset + length <= totalMm) {
    dashes.push({ offset, length });
    offset += step;
  }
  return dashes;
}

export function cabinSummary(input: {
  color: string;
  intensity: number;
  headlights: boolean;
  ambient: number;
  wetness: number;
  timeMs: number;
  seamMm: number;
}) {
  return {
    ambient: ambientStripLevels(input.color, input.intensity, input.timeMs),
    backlight: backlightLevel(input.headlights, input.ambient, input.wetness),
    stitches: stitchDashes(input.seamMm).length,
    seamMm: input.seamMm,
  };
}
