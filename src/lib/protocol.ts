import type { SurfaceKind, Telemetry } from "@/lib/types";

/**
 * MERIDIAN wire protocol v2 — quantisation + delta coding.
 *
 * Telemetry is quantised to fixed-point integers, then diffed against the
 * last state the peer already has. A typical tick therefore carries a
 * 14-bit mask and 2–5 integers instead of fourteen floats, while the
 * slower full `state` frames keep every client on an exact baseline.
 */

export const PROTOCOL_VERSION = 2;

export type WireTelemetry = Telemetry & {
  steering: number;
  wheelSpin: number;
  throttle: number;
  brake: number;
};

export const FIELD_ORDER = [
  "latitude",
  "longitude",
  "altitude",
  "heading",
  "speed",
  "rpm",
  "gear",
  "steering",
  "wheelSpin",
  "throttle",
  "brake",
  "lights",
  "hazards",
  "surface",
  // occupant IK state
  "lookYaw",
  "lookPitch",
  "phoneRaised",
  "grip",
  "emote",
  "indicator",
] as const;

export type FieldName = (typeof FIELD_ORDER)[number];
export type QuantisedVector = number[];

/** Fixed-point scales — field value × scale is what travels on the wire. */
const SCALES: Record<FieldName, number> = {
  latitude: 1e5, // ~1.1 m
  longitude: 1e5,
  altitude: 10, // 0.1 m
  heading: 10, // 0.1°
  speed: 10, // 0.1 km/h
  rpm: 1,
  gear: 1,
  steering: 100, // 0.01 rad
  wheelSpin: 100,
  throttle: 100,
  brake: 100,
  lights: 1,
  hazards: 1,
  surface: 1,
  lookYaw: 100, // 0.01 rad
  lookPitch: 100,
  phoneRaised: 1,
  grip: 100,
  emote: 1,
  indicator: 1,
};

export const FIELD_COUNT = FIELD_ORDER.length;

function readField(input: WireTelemetry, key: FieldName): number {
  switch (key) {
    case "surface":
      return input.surface === "gravel" ? 1 : 0;
    case "lights":
      return input.lights ? 1 : 0;
    case "hazards":
      return input.hazards ? 1 : 0;
    case "phoneRaised":
      return input.phoneRaised ? 1 : 0;
    default:
      return Number((input as unknown as Record<string, number>)[key] ?? 0);
  }
}

function writeField(target: Record<string, number | string | boolean>, key: FieldName, value: number) {
  switch (key) {
    case "surface":
      target.surface = value > 0.5 ? "gravel" : ("asphalt" satisfies SurfaceKind);
      break;
    case "lights":
      target.lights = value > 0.5;
      break;
    case "hazards":
      target.hazards = value > 0.5;
      break;
    case "phoneRaised":
      target.phoneRaised = value > 0.5;
      break;
    case "indicator":
      // discrete lamp state — never interpolated, always snapped
      target.indicator = Math.round(value) as number;
      break;
    default:
      target[key] = value;
  }
}

export function encodeTelemetry(input: WireTelemetry): QuantisedVector {
  return FIELD_ORDER.map((key) => Math.round(readField(input, key) * SCALES[key]));
}

export function decodeTelemetry(vector: QuantisedVector): WireTelemetry {
  const out: Record<string, number | string | boolean> = {};
  FIELD_ORDER.forEach((key, index) => {
    const scale = SCALES[key];
    writeField(out, key, (vector[index] ?? 0) / scale);
  });
  return out as unknown as WireTelemetry;
}

export type DeltaFrame = {
  /** bit i set → FIELD_ORDER[i] is present in `values` */
  m: number;
  v: number[];
};

/** Diff two quantised vectors into a masked delta. */
export function deltaEncode(prev: QuantisedVector | null, next: QuantisedVector): DeltaFrame {
  if (!prev) {
    return { m: (1 << FIELD_COUNT) - 1, v: [...next] };
  }
  let mask = 0;
  const values: number[] = [];
  for (let i = 0; i < FIELD_COUNT; i++) {
    const a = prev[i] ?? 0;
    const b = next[i] ?? 0;
    if (a !== b) {
      mask |= 1 << i;
      values.push(b);
    }
  }
  return { m: mask, v: values };
}

/** Apply a masked delta on top of the vector the peer already holds. */
export function deltaApply(base: QuantisedVector, frame: DeltaFrame): QuantisedVector {
  const out = [...base];
  let cursor = 0;
  for (let i = 0; i < FIELD_COUNT; i++) {
    if (frame.m & (1 << i)) {
      out[i] = frame.v[cursor++] ?? out[i] ?? 0;
    }
  }
  return out;
}

/** Rebuild a full vector when the delta has no known base. */
export function deltaExpand(frame: DeltaFrame): QuantisedVector {
  return deltaApply(new Array(FIELD_COUNT).fill(0), frame);
}

/** Rough on-wire cost in bytes (JSON), used by the transport diagnostics. */
export function deltaBytes(frame: DeltaFrame): number {
  return JSON.stringify(frame).length;
}

export function snapshotBytes(vector: QuantisedVector): number {
  return JSON.stringify(vector).length;
}

export type TickPacket = {
  /** milliseconds on the server clock */
  t: number;
  /** playerId → delta frame */
  d: Record<string, DeltaFrame>;
};

export type PlayerSnapshot = WireTelemetry & { playerId: string; at: number };
