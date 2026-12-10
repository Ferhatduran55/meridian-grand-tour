/**
 * World audio — the sounds of everything that is not you. Traffic passing
 * on the road, rain landing on the glass, birds in the trees you are
 * driving past, and the faint presence of someone waiting at the verge.
 *
 * Pure, so the same world sounds the same on every machine and the layer
 * levels can be tested directly.
 */

export type WorldAudioInput = {
  /** metres to the nearest other vehicle */
  nearestCarM: number;
  /** how many vehicles are out there */
  carCount: number;
  /** closing speed, km/h — how fast they are passing */
  relativeSpeedKmh: number;
  wetness: number;
  speedKmh: number;
  /** 0–1 vegetation density around the road */
  treeDensity: number;
  /** 0–1 sun above the horizon */
  daylight: number;
  /** 0–1.4 */
  precipitation: number;
  /** metres to the nearest person at the roadside */
  nearestTravellerM: number;
};

export type WorldAudioLayers = {
  /** passing traffic bed, 0–1 */
  traffic: number;
  /** −1 left … 1 right */
  trafficPan: number;
  /** droplets per second on the glass */
  glassDrops: number;
  /** 0–1 how hard the rain hits the screen */
  glassIntensity: number;
  /** chirps per second */
  birdsong: number;
  /** faint human presence at the verge, 0–1 */
  presence: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Traffic you can hear: closer and busier is louder. */
export function trafficBed(nearestCarM: number, carCount: number, relativeSpeedKmh: number): number {
  const proximity = clamp01(1 - nearestCarM / 260);
  const density = clamp01(carCount / 8);
  const motion = clamp01(Math.abs(relativeSpeedKmh) / 120);
  return clamp01(proximity * (0.3 + density * 0.7) * (0.35 + motion * 0.85));
}

/** Rain landing on the windscreen — separate from the general rain bed. */
export function rainOnGlass(wetness: number, speedKmh: number): { rate: number; intensity: number } {
  const wet = clamp01(wetness);
  return {
    rate: clamp(wet * (2 + speedKmh / 34), 0, 26),
    intensity: clamp01(wet * (0.42 + clamp01(speedKmh / 210) * 0.72)),
  };
}

/** Birdsong: trees, daylight and no rain. */
export function birdActivity(treeDensity: number, daylight: number, precipitation: number): number {
  return clamp(
    clamp01(treeDensity) * clamp01(daylight) * clamp01(1 - precipitation / 1.4) * 2.4,
    0,
    3,
  );
}

/** Someone waiting at the verge — you only hear them when you are close. */
export function travellerPresence(nearestTravellerM: number): number {
  return clamp01(1 - nearestTravellerM / 26) * 0.55;
}

export function worldAudio(input: WorldAudioInput): WorldAudioLayers {
  const side = input.nearestCarM >= 0 ? 1 : -1;
  return {
    traffic: trafficBed(input.nearestCarM, input.carCount, input.relativeSpeedKmh),
    trafficPan: side * clamp01(1 - Math.abs(input.nearestCarM) / 200) * 0.7,
    glassDrops: rainOnGlass(input.wetness, input.speedKmh).rate,
    glassIntensity: rainOnGlass(input.wetness, input.speedKmh).intensity,
    birdsong: birdActivity(input.treeDensity, input.daylight, input.precipitation),
    presence: travellerPresence(input.nearestTravellerM),
  };
}

export function worldAudioSummary(input: WorldAudioInput) {
  return {
    layers: worldAudio(input),
    notes: {
      traffic: input.carCount > 0 ? "passing vehicles on the road" : "the road is empty",
      glass: input.wetness > 0.05 ? "rain on the windscreen" : "dry glass",
      birds: input.precipitation > 0.6 ? "rain keeps the birds quiet" : "birds in the roadside trees",
      presence: input.nearestTravellerM < 26 ? "someone at the verge" : "nobody near",
    },
  };
}
