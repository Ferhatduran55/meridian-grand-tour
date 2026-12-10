/**
 * Atmosphere model — a continuous 24-hour solar cycle blended with weather.
 *
 * Nothing in the simulation snaps between "golden hour" and "night": every
 * parameter (sky colours, fog, sun, lamps, wetness, wind, precipitation) is
 * a value on a curve, so the engine can tween between any two conditions and
 * the server can hand every player the same interpolated state.
 */

export type WeatherKey = "clear" | "overcast" | "rain" | "mist" | "storm" | "snow";

export type AtmosphereState = {
  skyTop: string;
  skyHorizon: string;
  ground: string;
  fog: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  ambient: number;
  hemi: number;
  /** radians above horizon */
  elevation: number;
  /** radians, world azimuth */
  azimuth: number;
  lamps: number;
  windowGlow: number;
  /** 0–1 road/terrain wetness */
  wetness: number;
  /** 0–1.4 precipitation intensity */
  precipitation: number;
  /** 0–1 wind strength */
  wind: number;
  /** hours since midnight, fractional */
  hour: number;
};

type TimeKey = {
  hour: number;
  skyTop: string;
  skyHorizon: string;
  fog: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  ambient: number;
  lamps: number;
};

/** Solar keys — the shape of the day. Interpolated, never stepped. */
const TIME_KEYS: TimeKey[] = [
  { hour: 0, skyTop: "#070C18", skyHorizon: "#1B2A44", fog: "#111C2C", fogDensity: 0.00034, sunColor: "#8FB4E8", sunIntensity: 0.45, ambient: 0.28, lamps: 1 },
  { hour: 4.6, skyTop: "#0B1426", skyHorizon: "#2C3B57", fog: "#1A2537", fogDensity: 0.00038, sunColor: "#9DBBEA", sunIntensity: 0.55, ambient: 0.34, lamps: 1 },
  { hour: 6.4, skyTop: "#28405F", skyHorizon: "#B9788F", fog: "#7C6A78", fogDensity: 0.00052, sunColor: "#FFB98A", sunIntensity: 1.25, ambient: 0.5, lamps: 0.75 },
  { hour: 8.2, skyTop: "#2E6FB7", skyHorizon: "#C6DCEC", fog: "#B7CCDC", fogDensity: 0.00026, sunColor: "#FFE9CC", sunIntensity: 2.5, ambient: 0.92, lamps: 0.16 },
  { hour: 12.6, skyTop: "#2E6FB7", skyHorizon: "#CDE3F3", fog: "#C6DCEA", fogDensity: 0.00013, sunColor: "#FFF4E2", sunIntensity: 3.1, ambient: 1.05, lamps: 0 },
  { hour: 16.4, skyTop: "#33628F", skyHorizon: "#D2D9D8", fog: "#BDC7C8", fogDensity: 0.00019, sunColor: "#FFEBCF", sunIntensity: 2.55, ambient: 0.92, lamps: 0.1 },
  { hour: 18.9, skyTop: "#2A4A6B", skyHorizon: "#F0A15C", fog: "#D9945C", fogDensity: 0.00019, sunColor: "#FFC489", sunIntensity: 2.2, ambient: 0.75, lamps: 0.35 },
  { hour: 20.4, skyTop: "#22314F", skyHorizon: "#C9724B", fog: "#8E5F52", fogDensity: 0.00026, sunColor: "#FFA66B", sunIntensity: 1.5, ambient: 0.55, lamps: 0.72 },
  { hour: 22.2, skyTop: "#0C1526", skyHorizon: "#2A3A55", fog: "#182233", fogDensity: 0.00032, sunColor: "#A8C4EC", sunIntensity: 0.6, ambient: 0.32, lamps: 1 },
  { hour: 24, skyTop: "#070C18", skyHorizon: "#1B2A44", fog: "#111C2C", fogDensity: 0.00034, sunColor: "#8FB4E8", sunIntensity: 0.45, ambient: 0.28, lamps: 1 },
];

export type WeatherProfile = {
  label: string;
  fogMul: number;
  sunMul: number;
  wetness: number;
  precipitation: number;
  wind: number;
  desaturate: number;
};

export const WEATHERS: Record<WeatherKey, WeatherProfile> = {
  clear: { label: "Clear", fogMul: 0.92, sunMul: 1.06, wetness: 0, precipitation: 0, wind: 0.16, desaturate: 0 },
  overcast: { label: "Overcast", fogMul: 1.45, sunMul: 0.62, wetness: 0.14, precipitation: 0, wind: 0.38, desaturate: 0.34 },
  rain: { label: "Rain", fogMul: 2.1, sunMul: 0.42, wetness: 0.88, precipitation: 1, wind: 0.62, desaturate: 0.48 },
  mist: { label: "Mist", fogMul: 3.4, sunMul: 0.52, wetness: 0.3, precipitation: 0, wind: 0.1, desaturate: 0.3 },
  storm: { label: "Storm", fogMul: 2.6, sunMul: 0.3, wetness: 1, precipitation: 1.35, wind: 1, desaturate: 0.55 },
  snow: { label: "Snow", fogMul: 2.3, sunMul: 0.58, wetness: 0.42, precipitation: 0.85, wind: 0.42, desaturate: 0.42 },
};

/* ------------------------------------------------------------------ */
/* Colour helpers                                                      */
/* ------------------------------------------------------------------ */

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexLerp(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function desaturate(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const luma = r * 0.299 + g * 0.587 + b * 0.114;
  return rgbToHex(r + (luma - r) * amount, g + (luma - g) * amount, b + (luma - b) * amount);
}

/* ------------------------------------------------------------------ */
/* Solar model                                                         */
/* ------------------------------------------------------------------ */

/** Sun elevation and azimuth for a fractional hour. */
export function solar(hour: number): { elevation: number; azimuth: number } {
  const h = ((hour % 24) + 24) % 24;
  const dayAngle = ((h - 6) / 12) * Math.PI;
  const elevation = Math.sin(dayAngle) * (62 * Math.PI) / 180;
  const azimuth = ((h / 24) * Math.PI * 2 - Math.PI * 0.62) % (Math.PI * 2);
  return { elevation, azimuth };
}

export function formatHour(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Soundscape — how conditions translate into sound                     */
/* ------------------------------------------------------------------ */

export type Soundscape = {
  /** broadband wind bed 0–1 */
  wind: number;
  /** slow gust modulation depth 0–1 */
  gust: number;
  /** rain bed 0–1 */
  rain: number;
  /** thunder probability 0–1 */
  thunder: number;
  /** daytime birdsong activity 0–1 */
  birds: number;
  /** night insect bed 0–1 */
  crickets: number;
};

/**
 * Pure derivation from the atmosphere state to audio layer levels.
 * Shared by the weather API (so the mapping is testable) and the Web Audio
 * engine, which means what you see in the sky is exactly what you hear.
 */
export function soundscapeFor(state: AtmosphereState): Soundscape {
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const daylight = clamp01(Math.sin(Math.max(-0.2, state.elevation)));
  const precip = clamp01(state.precipitation);
  return {
    wind: clamp01(state.wind * 0.82 + precip * 0.2),
    gust: clamp01(state.wind),
    rain: clamp01(state.precipitation / 1.4),
    thunder: clamp01((state.precipitation - 0.85) * 1.6) * clamp01(state.wind),
    birds: daylight * (1 - precip) * (1 - state.wind * 0.55) * clamp01(state.ambient),
    crickets: (1 - daylight) * (1 - precip) * 0.85,
  };
}

/* ------------------------------------------------------------------ */
/* Conditions                                                          */
/* ------------------------------------------------------------------ */

function sampleTime(hour: number): Omit<AtmosphereState, "elevation" | "azimuth" | "wetness" | "precipitation" | "wind" | "hour" | "windowGlow" | "hemi"> {
  const h = ((hour % 24) + 24) % 24;
  let lower = TIME_KEYS[0];
  let upper = TIME_KEYS[TIME_KEYS.length - 1];
  for (let i = 1; i < TIME_KEYS.length; i++) {
    if (TIME_KEYS[i].hour >= h) {
      upper = TIME_KEYS[i];
      lower = TIME_KEYS[i - 1];
      break;
    }
  }
  const span = Math.max(0.0001, upper.hour - lower.hour);
  const t = Math.max(0, Math.min(1, (h - lower.hour) / span));
  return {
    skyTop: hexLerp(lower.skyTop, upper.skyTop, t),
    skyHorizon: hexLerp(lower.skyHorizon, upper.skyHorizon, t),
    ground: "#2B2118",
    fog: hexLerp(lower.fog, upper.fog, t),
    fogDensity: lower.fogDensity + (upper.fogDensity - lower.fogDensity) * t,
    sunColor: hexLerp(lower.sunColor, upper.sunColor, t),
    sunIntensity: lower.sunIntensity + (upper.sunIntensity - lower.sunIntensity) * t,
    ambient: lower.ambient + (upper.ambient - lower.ambient) * t,
    lamps: lower.lamps + (upper.lamps - lower.lamps) * t,
  };
}

/** Full continuous conditions for an hour + weather. */
export function conditionsAt(hour: number, weather: WeatherKey): AtmosphereState {
  const base = sampleTime(hour);
  const profile = WEATHERS[weather] ?? WEATHERS.clear;
  const sun = solar(hour);
  return {
    skyTop: desaturate(base.skyTop, profile.desaturate),
    skyHorizon: desaturate(base.skyHorizon, profile.desaturate * 1.15),
    ground: base.ground,
    fog: desaturate(base.fog, profile.desaturate),
    fogDensity: Math.min(0.0022, base.fogDensity * profile.fogMul),
    sunColor: desaturate(base.sunColor, profile.desaturate * 0.6),
    sunIntensity: base.sunIntensity * profile.sunMul,
    ambient: base.ambient * (0.82 + profile.sunMul * 0.22),
    hemi: 0.35 + base.ambient * 0.55,
    elevation: sun.elevation,
    azimuth: sun.azimuth,
    lamps: base.lamps + profile.precipitation * 0.22,
    windowGlow: base.lamps,
    wetness: profile.wetness,
    precipitation: profile.precipitation,
    wind: profile.wind,
    hour: ((hour % 24) + 24) % 24,
  };
}

/** Interpolate two states — the transition layer's whole job. */
export function lerpAtmosphere(a: AtmosphereState, b: AtmosphereState, t: number): AtmosphereState {
  const k = Math.max(0, Math.min(1, t));
  const num = (x: number, y: number) => x + (y - x) * k;
  // azimuth takes the short way round the compass
  let dAz = b.azimuth - a.azimuth;
  if (dAz > Math.PI) dAz -= Math.PI * 2;
  if (dAz < -Math.PI) dAz += Math.PI * 2;

  return {
    skyTop: hexLerp(a.skyTop, b.skyTop, k),
    skyHorizon: hexLerp(a.skyHorizon, b.skyHorizon, k),
    ground: hexLerp(a.ground, b.ground, k),
    fog: hexLerp(a.fog, b.fog, k),
    fogDensity: num(a.fogDensity, b.fogDensity),
    sunColor: hexLerp(a.sunColor, b.sunColor, k),
    sunIntensity: num(a.sunIntensity, b.sunIntensity),
    ambient: num(a.ambient, b.ambient),
    hemi: num(a.hemi, b.hemi),
    elevation: num(a.elevation, b.elevation),
    azimuth: a.azimuth + dAz * k,
    lamps: num(a.lamps, b.lamps),
    windowGlow: num(a.windowGlow, b.windowGlow),
    wetness: num(a.wetness, b.wetness),
    precipitation: num(a.precipitation, b.precipitation),
    wind: num(a.wind, b.wind),
    hour: num(a.hour, b.hour),
  };
}

/**
 * Server-side condition clock: the world's weather advances on its own so
 * every player shares the same sky, with a slow deterministic cycle.
 */
export function serverConditions(now = Date.now()): {
  hour: number;
  weather: WeatherKey;
  state: AtmosphereState;
  nextChangeSeconds: number;
} {
  const date = new Date(now);
  const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  const slot = Math.floor(now / 1000 / 900) % 6; // changes every 15 minutes
  const weather = (Object.keys(WEATHERS) as WeatherKey[])[slot];
  return {
    hour,
    weather,
    state: conditionsAt(hour, weather),
    nextChangeSeconds: 900 - (Math.floor(now / 1000) % 900),
  };
}
