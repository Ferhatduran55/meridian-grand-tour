import { Vector3 } from "three";
import type { GeoCoordinate } from "./contracts";

const A = 6378137;
const E2 = 6.6943799901413165e-3;
const RAD = Math.PI / 180;
export const CELL_SIZE = 1200;

export function validateCoordinate(coord: GeoCoordinate): void {
  if (
    !Number.isFinite(coord.lat) ||
    !Number.isFinite(coord.lon) ||
    coord.lat < -90 ||
    coord.lat > 90 ||
    coord.lon < -180 ||
    coord.lon > 180 ||
    (coord.alt !== undefined && !Number.isFinite(coord.alt))
  ) {
    throw new Error(
      "Enter a latitude from -90 to 90 and a longitude from -180 to 180.",
    );
  }
}

export function geoToECEF({ lat, lon, alt = 0 }: GeoCoordinate): Vector3 {
  const p = lat * RAD;
  const l = lon * RAD;
  const n = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2);
  return new Vector3(
    (n + alt) * Math.cos(p) * Math.cos(l),
    (n + alt) * Math.cos(p) * Math.sin(l),
    (n * (1 - E2) + alt) * Math.sin(p),
  );
}

export function ecefToGeo(p: Vector3): GeoCoordinate {
  const horizontal = Math.hypot(p.x, p.y);
  let lat = Math.atan2(p.z, horizontal * (1 - E2));
  let alt = 0;
  for (let i = 0; i < 8; i++) {
    const n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    alt =
      Math.abs(Math.cos(lat)) > 1e-9
        ? horizontal / Math.cos(lat) - n
        : Math.abs(p.z) - n * (1 - E2);
    lat = Math.atan2(p.z, horizontal * (1 - (E2 * n) / (n + alt)));
  }
  return { lat: lat / RAD, lon: Math.atan2(p.y, p.x) / RAD, alt };
}

// The frozen callback carries a translation, not a rotation. Preserve the ENU
// basis between teleports, and accumulate origin translations in float64.
export class TangentFrame {
  readonly offset = new Vector3();
  readonly reference: GeoCoordinate;
  private origin: Vector3;
  private east: Vector3;
  private up: Vector3;
  private south: Vector3;

  constructor(reference: GeoCoordinate) {
    validateCoordinate(reference);
    this.reference = { ...reference };
    this.origin = geoToECEF(reference);
    const p = reference.lat * RAD;
    const l = reference.lon * RAD;
    this.east = new Vector3(-Math.sin(l), Math.cos(l), 0);
    this.up = new Vector3(
      Math.cos(p) * Math.cos(l),
      Math.cos(p) * Math.sin(l),
      Math.sin(p),
    );
    this.south = new Vector3(
      Math.sin(p) * Math.cos(l),
      Math.sin(p) * Math.sin(l),
      -Math.cos(p),
    );
  }

  geoToLocal(coord: GeoCoordinate): Vector3 {
    const p = geoToECEF(coord).sub(this.origin);
    return new Vector3(p.dot(this.east), p.dot(this.up), p.dot(this.south)).sub(
      this.offset,
    );
  }

  localToGeo(local: Vector3): GeoCoordinate {
    const p = local.clone().add(this.offset);
    const ecef = this.origin
      .clone()
      .addScaledVector(this.east, p.x)
      .addScaledVector(this.up, p.y)
      .addScaledVector(this.south, p.z);
    return ecefToGeo(ecef);
  }

  shift(delta: Vector3): void {
    this.offset.add(delta);
  }
}

export function tileAt(
  coord: GeoCoordinate,
  z: number,
): { x: number; y: number; z: number } {
  const n = 2 ** z;
  const lat = Math.max(-85.05112878, Math.min(85.05112878, coord.lat)) * RAD;
  return {
    x: Math.min(n - 1, Math.max(0, Math.floor(((coord.lon + 180) / 360) * n))),
    y: Math.min(
      n - 1,
      Math.max(
        0,
        Math.floor(((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n),
      ),
    ),
    z,
  };
}

export function tileBounds(
  x: number,
  y: number,
  z: number,
): [number, number, number, number] {
  const n = 2 ** z;
  const lat = (t: number) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * t) / n))) / RAD;
  return [lat(y + 1), (x / n) * 360 - 180, lat(y), ((x + 1) / n) * 360 - 180];
}

export function quantizedCell(coord: GeoCoordinate): {
  key: string;
  bbox: [number, number, number, number];
} {
  const latStep = CELL_SIZE / 111320;
  const row = Math.floor((coord.lat + 90) / latStep);
  const south = row * latStep - 90;
  const lonStep = Math.min(
    360,
    latStep / Math.max(0.02, Math.cos((south + latStep / 2) * RAD)),
  );
  const col = Math.floor((coord.lon + 180) / lonStep);
  const west = col * lonStep - 180;
  return {
    key: `${row}:${col}`,
    bbox: [
      Math.max(-90, south),
      Math.max(-180, west),
      Math.min(90, south + latStep),
      Math.min(180, west + lonStep),
    ],
  };
}
