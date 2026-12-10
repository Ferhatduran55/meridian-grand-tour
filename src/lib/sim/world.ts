import { CatmullRomCurve3, Vector3 } from "three";
import { clamp, fbm2, lerp, mulberry32, smoothstep } from "@/lib/sim/noise";

/**
 * The world model — pure geometry/math shared by the renderer and the
 * physics solver. A single closed road loop carved through procedural
 * high-country terrain, with a bridge deck over the eastern valley.
 */

export const ROAD_HALF_WIDTH = 6.2;
export const LANE_WIDTH = 3.4;
export const BRIDGE_START = 0.415;
export const BRIDGE_END = 0.505;

export type RoadSample = {
  position: Vector3;
  tangent: Vector3;
  normal: Vector3; // horizontal right-hand normal
  halfWidth: number;
  bank: number;
  curvature: number;
  u: number;
  distance: number;
  isBridge: boolean;
};

export type WorldDataBuilding = {
  points: Array<{ x: number; z: number }>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

/** Base high-country terrain, before the road corridor is carved. */
export function terrainHeight(x: number, z: number): number {
  const broad = fbm2(x * 0.00042, z * 0.00042, 4) - 0.5;
  const ridges = Math.abs(fbm2(x * 0.00019 + 40, z * 0.00019 - 17, 3) - 0.5) * 2;
  const detail = fbm2(x * 0.0026, z * 0.0026, 3) - 0.5;
  const basin = smoothstep(2600, 6200, Math.hypot(x, z));
  return broad * 108 + ridges * 62 * basin + detail * 7.5 + basin * 120;
}

export function terrainNormal(x: number, z: number, out = new Vector3()): Vector3 {
  const e = 4;
  const hL = terrainHeight(x - e, z);
  const hR = terrainHeight(x + e, z);
  const hD = terrainHeight(x, z - e);
  const hU = terrainHeight(x, z + e);
  return out.set(hL - hR, 2 * e, hD - hU).normalize();
}

export class RoadNetwork {
  samples: RoadSample[] = [];
  totalLength = 0;
  private cellSize = 120;
  private grid = new Map<string, number[]>();
  private worldDataSamples: RoadSample[] = [];
  private worldDataGrid = new Map<string, number[]>();
  private worldDataBuildings: WorldDataBuilding[] = [];
  private worldDataBuildingGrid = new Map<string, number[]>();
  private worldDataHeight: ((x: number, z: number) => number | null) | null = null;

  constructor() {
    this.build();
    this.index();
  }

  private build() {
    const rng = mulberry32(20260214);
    const control: Vector3[] = [];
    const count = 14;
    for (let i = 0; i < count; i++) {
      const t = (i / count) * Math.PI * 2;
      const radius = 900 + rng() * 1250 + Math.sin(t * 2.0) * 260;
      control.push(new Vector3(Math.cos(t) * radius, 0, Math.sin(t) * radius * 0.82));
    }
    const curve = new CatmullRomCurve3(control, true, "catmullrom", 0.5);
    const sampleCount = 760;
    const raw: { pos: Vector3; tan: Vector3 }[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const u = i / sampleCount;
      raw.push({ pos: curve.getPointAt(u), tan: curve.getTangentAt(u).setY(0).normalize() });
    }

    // Elevation profile: gentle rolling grade, smoothed twice so the road
    // never jags or tilts unnaturally.
    const grade: number[] = raw.map((_, i) => {
      const u = i / sampleCount;
      return 26 * Math.sin(u * Math.PI * 2 * 2.0) + 13 * Math.sin(u * Math.PI * 2 * 5.0 + 1.2);
    });
    const smooth = (arr: number[]) => {
      const out = arr.slice();
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < out.length; i++) {
          const a = out[(i - 1 + out.length) % out.length];
          const b = out[(i + 1) % out.length];
          out[i] = out[i] * 0.5 + (a + b) * 0.25;
        }
      }
      return out;
    };
    const profile = smooth(smooth(grade));

    let distance = 0;
    for (let i = 0; i < raw.length; i++) {
      const u = i / raw.length;
      const pos = raw[i].pos;
      const ground = terrainHeight(pos.x, pos.z);
      let y = ground + 22 + profile[i] * 0.55;

      // Bridge deck: carry the road across the eastern valley.
      const inBridge = u > BRIDGE_START && u < BRIDGE_END;
      if (inBridge) {
        const edge = Math.min(smoothstep(BRIDGE_START, BRIDGE_START + 0.035, u), smoothstep(BRIDGE_END, BRIDGE_END - 0.035, u));
        const deckY = ground + 26;
        y = lerp(y, Math.max(y, deckY), edge);
      }

      const prev = this.samples[i - 1];
      if (prev) distance += pos.clone().setY(0).distanceTo(prev.position.clone().setY(0));

      const tan = raw[i].tan.clone();
      const normal = new Vector3(tan.z, 0, -tan.x).normalize();

      // Curvature & banking from neighbouring tangents.
      const next = raw[(i + 1) % raw.length].tan;
      const prevTan = raw[(i - 1 + raw.length) % raw.length].tan;
      const cross = prevTan.x * next.z - prevTan.z * next.x;
      const curvature = clamp(cross * 24, -1, 1);
      const bank = clamp(curvature * 0.11, -0.115, 0.115);

      this.samples.push({
        position: new Vector3(pos.x, y, pos.z),
        tangent: tan,
        normal,
        halfWidth: ROAD_HALF_WIDTH + (inBridge ? 0.6 : 0),
        bank,
        curvature,
        u,
        distance,
        isBridge: inBridge,
      });
    }
    this.totalLength = distance;
  }

  private index() {
    this.grid.clear();
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const key = this.key(s.position.x, s.position.z);
      const bucket = this.grid.get(key);
      if (bucket) bucket.push(i);
      else this.grid.set(key, [i]);
    }
  }

  private key(x: number, z: number) {
    return `${Math.floor(x / this.cellSize)}:${Math.floor(z / this.cellSize)}`;
  }

  setWorldData(
    roads: RoadSample[],
    buildings: WorldDataBuilding[],
    heightAt: ((x: number, z: number) => number | null) | null,
  ) {
    this.worldDataSamples = roads;
    this.worldDataBuildings = buildings;
    this.worldDataHeight = heightAt;
    this.worldDataGrid.clear();
    this.worldDataBuildingGrid.clear();

    roads.forEach((sample, index) => {
      const key = this.key(sample.position.x, sample.position.z);
      const bucket = this.worldDataGrid.get(key);
      if (bucket) bucket.push(index);
      else this.worldDataGrid.set(key, [index]);
    });

    buildings.forEach((building, index) => {
      const minCellX = Math.floor(building.minX / this.cellSize);
      const maxCellX = Math.floor(building.maxX / this.cellSize);
      const minCellZ = Math.floor(building.minZ / this.cellSize);
      const maxCellZ = Math.floor(building.maxZ / this.cellSize);
      for (let x = minCellX; x <= maxCellX; x++) {
        for (let z = minCellZ; z <= maxCellZ; z++) {
          const key = `${x}:${z}`;
          const bucket = this.worldDataBuildingGrid.get(key);
          if (bucket) bucket.push(index);
          else this.worldDataBuildingGrid.set(key, [index]);
        }
      }
    });
  }

  clearWorldData() {
    this.setWorldData([], [], null);
  }

  get hasWorldData(): boolean {
    return this.worldDataHeight !== null;
  }

  worldDataTerrainHeight(x: number, z: number): number {
    return this.worldDataHeight?.(x, z) ?? terrainHeight(x, z);
  }

  nearestWorldDataRoad(x: number, z: number): RoadSample | null {
    if (this.worldDataSamples.length === 0) return null;
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    let best: RoadSample | null = null;
    let bestD2 = Infinity;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const bucket = this.worldDataGrid.get(`${cx + dx}:${cz + dz}`);
        if (!bucket) continue;
        for (const index of bucket) {
          const sample = this.worldDataSamples[index];
          const ddx = sample.position.x - x;
          const ddz = sample.position.z - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < bestD2) {
            best = sample;
            bestD2 = d2;
          }
        }
      }
    }
    return best;
  }

  collidesWithBuilding(x: number, z: number, radius: number): boolean {
    if (this.worldDataBuildings.length === 0) return false;
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const checked = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = this.worldDataBuildingGrid.get(`${cx + dx}:${cz + dz}`);
        if (!bucket) continue;
        for (const index of bucket) {
          if (checked.has(index)) continue;
          checked.add(index);
          const building = this.worldDataBuildings[index];
          if (
            x < building.minX - radius ||
            x > building.maxX + radius ||
            z < building.minZ - radius ||
            z > building.maxZ + radius
          ) {
            continue;
          }
          let inside = false;
          for (let i = 0, j = building.points.length - 1; i < building.points.length; j = i++) {
            const a = building.points[i];
            const b = building.points[j];
            const intersects = (a.z > z) !== (b.z > z) &&
              x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x;
            if (intersects) inside = !inside;
            const vx = b.x - a.x;
            const vz = b.z - a.z;
            const length2 = vx * vx + vz * vz;
            const t = length2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / length2)) : 0;
            if (Math.hypot(x - (a.x + t * vx), z - (a.z + t * vz)) <= radius) return true;
          }
          if (inside) return true;
        }
      }
    }
    return false;
  }

  /** Nearest point on the corridor: distance, road height and road frame. */
  nearest(x: number, z: number): {
    distance: number;
    height: number;
    halfWidth: number;
    bank: number;
    index: number;
    isBridge: boolean;
  } {
    const activeSamples = this.worldDataSamples.length > 0 ? this.worldDataSamples : this.samples;
    const activeGrid = this.worldDataSamples.length > 0 ? this.worldDataGrid : this.grid;
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    let best = -1;
    let bestD2 = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = activeGrid.get(`${cx + dx}:${cz + dz}`);
        if (!bucket) continue;
        for (const i of bucket) {
          const s = activeSamples[i];
          const ddx = s.position.x - x;
          const ddz = s.position.z - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = i;
          }
        }
      }
    }
    if (best < 0) {
      return {
        distance: 400,
        height: this.worldDataHeight?.(x, z) ?? terrainHeight(x, z),
        halfWidth: ROAD_HALF_WIDTH,
        bank: 0,
        index: -1,
        isBridge: false,
      };
    }
    const s = activeSamples[best];
    return {
      distance: Math.sqrt(bestD2),
      height: s.position.y,
      halfWidth: s.halfWidth,
      bank: s.bank,
      index: best,
      isBridge: s.isBridge,
    };
  }

  /** Ground height including the carved road corridor (used by physics). */
  groundHeight(x: number, z: number): number {
    const near = this.nearest(x, z);
    const base = this.worldDataHeight?.(x, z) ?? terrainHeight(x, z);
    const t = smoothstep(near.halfWidth + 1.5, near.halfWidth + 34, near.distance);
    return lerp(near.height, base, t);
  }

  /** Signed lateral offset relative to the road centre, approximated. */
  lateralOffset(x: number, z: number): number {
    const near = this.nearest(x, z);
    const activeSamples = this.worldDataSamples.length > 0 ? this.worldDataSamples : this.samples;
    const s = activeSamples[near.index];
    if (!s) return 0;
    const dx = x - s.position.x;
    const dz = z - s.position.z;
    return dx * s.normal.x + dz * s.normal.z;
  }

  /** Advance along the loop by metres, returns world position. */
  pointAtDistance(distance: number): RoadSample {
    const d = ((distance % this.totalLength) + this.totalLength) % this.totalLength;
    let lo = 0;
    let hi = this.samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid].distance < d) lo = mid + 1;
      else hi = mid;
    }
    return this.samples[lo];
  }
}

let sharedNetwork: RoadNetwork | null = null;

export function getRoadNetwork(): RoadNetwork {
  if (!sharedNetwork) sharedNetwork = new RoadNetwork();
  return sharedNetwork;
}

/** Deterministic scatter helper used for foliage, rocks and lamps. */
export function scatterNearRoad(
  network: RoadNetwork,
  minLateral: number,
  maxLateral: number,
  count: number,
  seed: number,
  filterHeight?: [number, number],
): { x: number; y: number; z: number; scale: number; rotation: number }[] {
  const rng = mulberry32(seed);
  const out: { x: number; y: number; z: number; scale: number; rotation: number }[] = [];
  let guard = 0;
  while (out.length < count && guard < count * 12) {
    guard++;
    const s = network.samples[Math.floor(rng() * network.samples.length)];
    const side = rng() > 0.5 ? 1 : -1;
    const lateral = side * lerp(minLateral, maxLateral, rng());
    const x = s.position.x + s.normal.x * lateral + (rng() - 0.5) * 14;
    const z = s.position.z + s.normal.z * lateral + (rng() - 0.5) * 14;
    const y = terrainHeight(x, z);
    if (filterHeight && (y < filterHeight[0] || y > filterHeight[1])) continue;
    out.push({ x, y, z, scale: lerp(0.62, 1.55, rng()), rotation: rng() * Math.PI * 2 });
  }
  return out;
}
