import { CatmullRomCurve3, Color, Vector3 } from "three";
import earcut from "earcut";
import { TangentFrame } from "./coordinates";
import {
  SurfaceLayerEngine,
  crossFallY,
  laneSurfaceFor,
  roadTintFor,
  shoulderWidthFor,
  superelevationBank,
  surfaceRelief,
  type SurfaceRoadSample,
} from "./SurfaceLayerEngine";
import type {
  BakedChunk,
  BakedLane,
  BuildingFootprint,
  BuildInput,
  ChunkLod,
  DemGrid,
  InstanceData,
  LandFeature,
  MaterialKind,
  MeshData,
} from "./types";

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const hash = (x: number, z: number) => {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return n - Math.floor(n);
};
function noise(x: number, z: number): number {
  const a = Math.floor(x),
    b = Math.floor(z),
    u = smooth(0, 1, x - a),
    v = smooth(0, 1, z - b);
  return (
    (hash(a, b) * (1 - u) + hash(a + 1, b) * u) * (1 - v) +
    (hash(a, b + 1) * (1 - u) + hash(a + 1, b + 1) * u) * v
  );
}
function ridge(x: number, z: number): number {
  return (
    noise(x / 240, z / 240) * 23 +
    noise(x / 85, z / 85) * 8 +
    noise(x / 31, z / 31) * 2.5
  );
}
function gaussian(
  x: number,
  z: number,
  cx: number,
  cz: number,
  width: number,
  height: number,
): number {
  return height * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (width * width));
}

export function demoHeight(
  x: number,
  z: number,
  theme: BuildInput["theme"],
): number {
  if (theme === "alpine") {
    let h = 14 + Math.sin(x / 420) * 18 + Math.cos(z / 480) * 16 + ridge(x, z);
    h +=
      gaussian(x, z, -610, -430, 470, 230) +
      gaussian(x, z, -920, 650, 680, 300);
    h +=
      gaussian(x, z, -1000, -1700, 610, 570) +
      gaussian(x, z, 700, -2100, 720, 720);
    h +=
      gaussian(x, z, -2350, -2400, 1050, 850) +
      gaussian(x, z, 2300, -2700, 1100, 980);
    h +=
      gaussian(x, z, -2900, 300, 900, 650) +
      gaussian(x, z, 3700, -4200, 1900, 1250);
    h +=
      gaussian(x, z, -3700, -4600, 1700, 1450) +
      gaussian(x, z, 100, -5100, 1300, 1400);
    h -= 105 * Math.exp(-(((x - 1150) / 650) ** 2) - ((z + 80) / 1500) ** 2);
    return h + (h > 260 ? ridge(x * 1.7, z * 1.7) * (h / 190) : 0);
  }
  if (theme === "bosphorus")
    return -22 + 100 * smooth(330, 1100, Math.abs(z + 100)) + ridge(x, z) * 0.6;
  if (theme === "tokyo")
    return Math.abs(z + 100) < 460 ? -18 : 8 + noise(x / 200, z / 200) * 5;
  return (
    6 +
    gaussian(x, z, -160, -250, 430, 145) +
    gaussian(x, z, 650, -1200, 580, 160) +
    ridge(x, z) * 0.22
  );
}

export function sampleDem(
  grids: DemGrid[],
  lat: number,
  lon: number,
): number | undefined {
  if (!grids.length) return undefined;
  const z = grids[0].z,
    n = 2 ** z,
    size = grids[0].size;
  const wx = ((lon + 180) / 360) * n * size - 0.5;
  const p = (clamp(lat, -85.05112878, 85.05112878) * Math.PI) / 180;
  const wy = ((1 - Math.asinh(Math.tan(p)) / Math.PI) / 2) * n * size - 0.5;
  const x0 = Math.floor(wx),
    y0 = Math.floor(wy),
    fx = wx - x0,
    fy = wy - y0;
  const at = (x: number, y: number): number => {
    const tx = Math.floor(x / size),
      ty = Math.floor(y / size);
    let grid = grids.find((g) => g.x === tx && g.y === ty);
    if (!grid)
      grid = grids.reduce((best, g) =>
        Math.hypot(g.x - tx, g.y - ty) < Math.hypot(best.x - tx, best.y - ty)
          ? g
          : best,
      );
    return grid.heights[
      Math.round(clamp(y - grid.y * size, 0, size - 1)) * size +
        Math.round(clamp(x - grid.x * size, 0, size - 1))
    ];
  };
  return (
    (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) +
    (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
  );
}

class MeshBuilder {
  positions: number[] = [];
  indices: number[] = [];
  colors: number[] = [];
  constructor(
    readonly kind: MaterialKind,
    private cx: number,
    private cz: number,
  ) {}

  vertex(p: Vector3, color?: Color): number {
    const i = this.positions.length / 3;
    this.positions.push(p.x - this.cx, p.y, p.z - this.cz);
    if (color) this.colors.push(color.r, color.g, color.b);
    return i;
  }
  quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, color?: Color): void {
    const i = this.vertex(a, color);
    this.vertex(b, color);
    this.vertex(c, color);
    this.vertex(d, color);
    this.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  finish(): MeshData {
    const p = new Float32Array(this.positions),
      indices = new Uint32Array(this.indices),
      normals = new Float32Array(p.length);
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3(),
      n = new Vector3();
    for (let i = 0; i < indices.length; i += 3) {
      a.fromArray(p, indices[i] * 3);
      b.fromArray(p, indices[i + 1] * 3);
      c.fromArray(p, indices[i + 2] * 3);
      n.subVectors(b, a).cross(c.sub(a));
      for (let k = 0; k < 3; k++) {
        const j = indices[i + k] * 3;
        normals[j] += n.x;
        normals[j + 1] += n.y;
        normals[j + 2] += n.z;
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      n.fromArray(normals, i).normalize().toArray(normals, i);
    }
    return {
      kind: this.kind,
      positions: p,
      indices,
      normals,
      colors: this.colors.length ? new Float32Array(this.colors) : undefined,
    };
  }
}

interface RoadPath {
  id: string;
  points: Vector3[];
  width: number;
  lanes: number;
  speed: number;
  bridge: boolean;
  tunnel: boolean;
  oneWay: boolean;
  /** OSM `surface` tag (lowercased) — drives tint, relief and lane class. */
  surface: string;
  /** Graded shoulder width beyond the carriageway edge. */
  shoulder: number;
  /** Street-level pavement beside the road, when the OSM data has one. */
  sidewalk: "" | "both" | "left" | "right";
  sidewalkWidth: number;
  /** Per-point superelevation in metres of rise per metre of lateral offset. */
  banks: number[];
}

function smoothHeights(points: Vector3[], passes = 5): void {
  for (let pass = 0; pass < passes; pass++) {
    const values = points.map((p) => p.y);
    for (let i = 1; i < points.length - 1; i++)
      points[i].y =
        values[i - 1] * 0.25 + values[i] * 0.5 + values[i + 1] * 0.25;
  }
}

/**
 * Superelevation along a finished centreline: banks into the curve at the
 * road's design speed so the outer edge rides up, eased with two passes so
 * the transition in and out of a curve is gradual.
 */
function computeBanks(points: Vector3[], speedKmh: number): number[] {
  const banks = new Array<number>(points.length).fill(0);
  for (let i = 1; i < points.length - 1; i++) {
    const d1x = points[i].x - points[i - 1].x;
    const d1z = points[i].z - points[i - 1].z;
    const d2x = points[i + 1].x - points[i].x;
    const d2z = points[i + 1].z - points[i].z;
    const seg = Math.hypot(d2x, d2z);
    if (seg < 1e-4) continue;
    const dot = d1x * d2x + d1z * d2z;
    const crossY = d1z * d2x - d1x * d2z;
    banks[i] = superelevationBank(Math.atan2(crossY, dot), seg, speedKmh);
  }
  if (points.length > 1) {
    banks[0] = banks[1] ?? 0;
    banks[points.length - 1] = banks[points.length - 2] ?? 0;
  }
  for (let pass = 0; pass < 2; pass++) {
    const src = banks.slice();
    for (let i = 1; i < banks.length - 1; i++)
      banks[i] = src[i - 1] * 0.25 + src[i] * 0.5 + src[i + 1] * 0.25;
  }
  return banks;
}

function demoRoads(
  input: BuildInput,
  height: (x: number, z: number) => number,
): RoadPath[] {
  const cx = input.center.x,
    cz = input.center.z;
  const half = input.cellSize / 2;
  // A tiling network of winding roads. Each road is a pure function of world Z
  // (x = baseX + winding(z)), so adjacent chunks share a continuous road and
  // EVERY chunk — including chunks loaded after a teleport — gets roads. The
  // old scenic route was hardcoded to pass through the world origin only, which
  // left teleported locations with no roads at all.
  const spacing = 560;
  const amplitude = 180;
  const results: RoadPath[] = [];
  const lod = input.lod === 1 ? 1 : input.lod === 2 ? 2 : 0;
  const step = 9 << lod;

  const nStart = Math.floor((cx - half - amplitude - spacing) / spacing);
  const nEnd = Math.ceil((cx + half + amplitude + spacing) / spacing);
  for (let n = nStart; n <= nEnd; n++) {
    const baseX = n * spacing;
    const points: Vector3[] = [];
    for (let z = cz - half - 90; z <= cz + half + 90; z += step) {
      const x =
        baseX + Math.sin(z * 0.0017) * amplitude + Math.sin(z * 0.00043) * 70;
      points.push(new Vector3(x, 0, z));
    }
    for (const p of points) {
      p.y = height(p.x, p.z) + 0.65;
      if (
        (input.theme === "bosphorus" || input.theme === "tokyo") &&
        p.z < 650 &&
        p.z > -850
      ) {
        p.y = Math.max(
          p.y,
          25 + 18 * Math.sin(clamp((650 - p.z) / 1500) * Math.PI),
        );
      }
    }
    smoothHeights(points, 12);
    // Only keep roads that actually cross this chunk's cell.
    if (
      !points.some(
        (p) =>
          Math.abs(p.x - cx) <= half + 70 && Math.abs(p.z - cz) <= half + 70,
      )
    )
      continue;
    const speed = input.theme === "alpine" ? 60 : 70;
    const city = input.theme !== "alpine";
    results.push({
      id: `demo-route-${n}`,
      points,
      width: input.theme === "alpine" ? 11 : 15,
      lanes: 2,
      speed,
      bridge: input.theme === "bosphorus" || input.theme === "tokyo",
      tunnel: false,
      oneWay: false,
      surface: "asphalt",
      shoulder: input.theme === "alpine" ? 2.6 : 1.6,
      sidewalk: city ? "both" : "",
      sidewalkWidth: 1.8,
      banks: computeBanks(points, speed),
    });
  }

  // Francisco keeps a dense straight city grid (world-based so it tiles).
  if (input.theme === "francisco") {
    const gridSpacing = 420;
    for (let n = Math.floor((cx - half - gridSpacing) / gridSpacing); n <= Math.ceil((cx + half + gridSpacing) / gridSpacing); n++) {
      const line: Vector3[] = [];
      for (let z = cz - half - 90; z <= cz + half + 90; z += step)
        line.push(new Vector3(n * gridSpacing, height(n * gridSpacing, z) + 0.65, z));
      if (line.some((p) => Math.abs(p.x - cx) <= half + 70))
        results.push({ id: `demo-grid-x-${n}`, points: line, width: 12, lanes: 2, speed: 40, bridge: false, tunnel: false, oneWay: false, surface: "asphalt", shoulder: 1.4, sidewalk: "both", sidewalkWidth: 2.0, banks: computeBanks(line, 40) });
    }
    for (let m = Math.floor((cz - half - gridSpacing) / gridSpacing); m <= Math.ceil((cz + half + gridSpacing) / gridSpacing); m++) {
      const line: Vector3[] = [];
      for (let x = cx - half - 90; x <= cx + half + 90; x += step)
        line.push(new Vector3(x, height(x, m * gridSpacing) + 0.65, m * gridSpacing));
      if (line.some((p) => Math.abs(p.z - cz) <= half + 70))
        results.push({ id: `demo-grid-z-${m}`, points: line, width: 12, lanes: 2, speed: 40, bridge: false, tunnel: false, oneWay: false, surface: "asphalt", shoulder: 1.4, sidewalk: "both", sidewalkWidth: 2.0, banks: computeBanks(line, 40) });
    }
  }
  return results;
}

function realRoads(
  input: BuildInput,
  frame: TangentFrame,
  height: (x: number, z: number) => number,
): RoadPath[] {
  const incidence = new Map<number, number>();
  const nodeLevel = new Map<number, number>();
  for (const road of input.data.roads)
    for (const node of road.nodes) {
      incidence.set(node.id, (incidence.get(node.id) ?? 0) + 1);
      const p = frame.geoToLocal(node);
      const bridge = road.tags.bridge === "yes" || Number(road.tags.layer) > 0;
      nodeLevel.set(
        node.id,
        Math.max(
          nodeLevel.get(node.id) ?? -Infinity,
          height(p.x, p.z) +
            0.35 +
            (bridge ? Math.max(5, Number(road.tags.layer || 1) * 5) : 0),
        ),
      );
    }
  const result: RoadPath[] = [];
  for (const road of input.data.roads) {
    const splits = [0];
    for (let i = 1; i < road.nodes.length - 1; i++)
      if ((incidence.get(road.nodes[i].id) ?? 0) > 1) splits.push(i);
    splits.push(road.nodes.length - 1);
    for (let part = 0; part < splits.length - 1; part++) {
      const nodes = road.nodes.slice(splits[part], splits[part + 1] + 1);
      const controls = nodes
        .map((n) => {
          const p = frame.geoToLocal(n);
          p.y = nodeLevel.get(n.id)!;
          return p;
        })
        .filter((p, i, all) => !i || p.distanceTo(all[i - 1]) > 0.05);
      if (controls.length < 2) continue;
      if (road.tags.oneway === "-1") controls.reverse();
      const curve = new CatmullRomCurve3(controls, false, "centripetal");
      const length = curve.getLength();
      if (!Number.isFinite(length) || length > 80000) continue;
      // Road geometry detail scales with the chunk LOD: 4 m spacing up close,
      // 8 m mid-range, 16 m far — fewer segments, same alignment.
      const sampleStep = 4 << (input.lod === 1 ? 1 : input.lod === 2 ? 2 : 0);
      const points = curve.getSpacedPoints(
        Math.max(2, Math.min(16000, Math.ceil(length / sampleStep))),
      );
      const bridge = road.tags.bridge === "yes" || Number(road.tags.layer) > 0;
      const tunnel =
        road.tags.tunnel === "yes" || road.tags.tunnel === "building_passage";
      const startLift =
        controls[0].y - height(controls[0].x, controls[0].z) - 0.35;
      const last = controls[controls.length - 1];
      const endLift = last.y - height(last.x, last.z) - 0.35;
      const approachLength = Math.min(90, length / 2);
      for (let i = 1; i < points.length - 1; i++) {
        const t = i / (points.length - 1),
          p = points[i];
        p.y =
          bridge || tunnel
            ? controls[0].y * (1 - t) +
              controls[controls.length - 1].y * t +
              Math.sin(Math.PI * t) * (bridge ? Math.min(7, length / 80) : -1.5)
            : height(p.x, p.z) + 0.35;
        if (!bridge && !tunnel)
          p.y +=
            startLift * (1 - smooth(0, approachLength, t * length)) +
            endLift * (1 - smooth(0, approachLength, (1 - t) * length));
      }
      smoothHeights(points, 10);
      const laneCount = clamp(
        Number(road.tags.lanes) || (road.tags.oneway === "yes" ? 1 : 2),
        1,
        8,
      );
      const speedRaw = parseFloat(road.tags.maxspeed || "50");
      const speed = Number.isFinite(speedRaw)
        ? speedRaw * (road.tags.maxspeed?.includes("mph") ? 1.60934 : 1)
        : 50;
      // Street-level fidelity: honour OSM sidewalk/surface/shoulder tags so
      // the settlement reproduces the mapped environment.
      const highwayClass = road.tags.highway ?? "";
      const sidewalkTag = (road.tags.sidewalk ?? "").toLowerCase();
      let sidewalk: RoadPath["sidewalk"] = "";
      if (sidewalkTag === "yes" || sidewalkTag === "both") sidewalk = "both";
      else if (sidewalkTag === "left") sidewalk = "left";
      else if (sidewalkTag === "right") sidewalk = "right";
      else if (
        !["no", "none"].includes(sidewalkTag) &&
        [
          "residential",
          "living_street",
          "tertiary",
          "secondary",
          "primary",
          "unclassified",
        ].includes(highwayClass) &&
        (Number(road.tags.lanes) || 2) <= 4
      )
        sidewalk = "both";
      result.push({
        id: `${road.id}:${part}`,
        points,
        width: Number(road.tags.width) || laneCount * 3.4 + 1.4,
        lanes: laneCount,
        speed,
        bridge,
        tunnel,
        oneWay: ["yes", "1", "-1"].includes(road.tags.oneway),
        surface: (road.tags.surface ?? "asphalt").toLowerCase(),
        shoulder: shoulderWidthFor(highwayClass, road.tags),
        sidewalk,
        sidewalkWidth: parseFloat(road.tags["sidewalk:width"] ?? "") || 1.8,
        banks: computeBanks(points, speed),
      });
    }
  }
  return result;
}

function inPolygon(x: number, z: number, ring: Vector3[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    if (
      a.z > z !== b.z > z &&
      x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x
    )
      inside = !inside;
  }
  return inside;
}

export function buildWorldChunk(input: BuildInput): BakedChunk {
  const { center, cellSize } = input,
    half = cellSize / 2;
  const frame = new TangentFrame(input.reference);
  const builders = new Map<MaterialKind, MeshBuilder>();
  const builder = (kind: MaterialKind) => {
    if (!builders.has(kind))
      builders.set(kind, new MeshBuilder(kind, center.x, center.z));
    return builders.get(kind)!;
  };
  const inside = (x: number, z: number, margin = 0) =>
    Math.abs(x - center.x) <= half + margin &&
    Math.abs(z - center.z) <= half + margin;
  const height = (x: number, z: number): number => {
    if (input.mode === "demo") return demoHeight(x, z, input.theme);
    const geo = frame.localToGeo(new Vector3(x, 0, z));
    const elevation = sampleDem(input.data.dem, geo.lat, geo.lon);
    return elevation === undefined
      ? 0
      : frame.geoToLocal({ ...geo, alt: elevation }).y;
  };
  const lod: ChunkLod = input.lod === 1 ? 1 : input.lod === 2 ? 2 : 0;
  // The grading influence reaches up to ~96 m from a centreline, so roads
  // must be kept (and sampled) inside a matching margin for neighbouring
  // chunks to grade the shared boundary identically.
  const roads = (
    input.mode === "demo"
      ? demoRoads(input, height)
      : realRoads(input, frame, height)
  ).filter((road) => road.points.some((p) => inside(p.x, p.z, 100)));

  // Guarantee a scenic two-lane highway passing through (0, 0) if OSM/Overpass had no roads near origin
  if (roads.length === 0 && Math.hypot(center.x, center.z) <= cellSize) {
    const pts: Vector3[] = [];
    for (let z = center.z - half - 60; z <= center.z + half + 60; z += 8) {
      const x = Math.sin(z * 0.0028) * 32;
      pts.push(new Vector3(x, height(x, z) + 0.35, z));
    }
    smoothHeights(pts, 10);
    roads.push({
      id: `scenic-fallback-${input.key}`,
      points: pts,
      width: 11.0,
      lanes: 2,
      speed: 70,
      bridge: false,
      tunnel: false,
      oneWay: false,
      surface: "asphalt",
      shoulder: 2.2,
      sidewalk: "",
      sidewalkWidth: 1.8,
      banks: computeBanks(pts, 70),
    });
  }

  // Surface layering engine: one graded road-corridor field that every
  // consumer (terrain, buildings, scatter, colliders) samples identically.
  const roadSamples: SurfaceRoadSample[] = [];
  for (const road of roads) {
    const halfWidth = road.width / 2;
    const count = road.points.length;
    for (let i = 0; i < count; i++) {
      const p = road.points[i];
      if (!inside(p.x, p.z, 100)) continue;
      const prev = road.points[Math.max(0, i - 1)];
      const next = road.points[Math.min(count - 1, i + 1)];
      let dirX = next.x - prev.x;
      let dirZ = next.z - prev.z;
      const dirLen = Math.hypot(dirX, dirZ) || 1;
      dirX /= dirLen;
      dirZ /= dirLen;
      const segLen =
        i < count - 1
          ? Math.max(0.5, Math.hypot(next.x - p.x, next.z - p.z))
          : 0.5;
      roadSamples.push({
        x: p.x,
        z: p.z,
        y: p.y,
        halfWidth,
        shoulder: road.shoulder,
        bank: road.banks[i] ?? 0,
        dirX,
        dirZ,
        segLen,
        elevated:
          (road.bridge && p.y - height(p.x, p.z) > 4) || road.tunnel,
        surface: road.surface,
      });
    }
  }
  const surfaceEngine = new SurfaceLayerEngine(roadSamples);
  const nearestRoad = (x: number, z: number) => {
    const hit = surfaceEngine.nearest(x, z);
    if (!hit)
      return { distance: Infinity, roadY: 0, width: 0, elevated: false };
    return {
      distance: hit.distance,
      roadY: hit.sample.y,
      width: hit.sample.halfWidth * 2,
      elevated: hit.sample.elevated,
    };
  };
  const terrainHeight = (x: number, z: number) =>
    surfaceEngine.grade(x, z, height(x, z)).y;
  const projectedFeatures = input.data.features.map((feature) => ({
    ...feature,
    projected: feature.rings.map((r) =>
      r.map((p) => frame.geoToLocal({ lat: p[1], lon: p[0] })),
    ),
  }));
  const terrain = builder("terrain");
  const divisions = lod === 1 ? 40 : lod === 2 ? 24 : 64;
  const dirt = new Color("#b2a083"),
    gravel = new Color("#b4b4a5");
  const greens = [
    new Color("#91a377"),
    new Color("#a4b486"),
    new Color("#7d9468"),
    new Color("#b7b695"),
  ];
  const rock = new Color("#a4a69a"),
    snow = new Color("#f1f1e8"),
    sand = new Color("#d5c4a0");
  // Corridor vertices (carriageway + shoulder) are pinned during the
  // smoothing pass below so the graded surface stays tied to the road edge.
  const holdMask = new Uint8Array((divisions + 1) * (divisions + 1));
  for (let z = 0; z <= divisions; z++)
    for (let x = 0; x <= divisions; x++) {
      const wx = center.x - half + (x / divisions) * cellSize,
        wz = center.z - half + (z / divisions) * cellSize;
      const natural = height(wx, wz);
      const graded = surfaceEngine.grade(wx, wz, natural);
      const y = graded.y,
        rough = noise(wx / 150, wz / 150),
        color = greens[Math.floor(rough * 3.99)].clone();
      if (
        graded.corridor === "carriageway" ||
        graded.corridor === "shoulder"
      )
        holdMask[z * (divisions + 1) + x] = 1;
      const steepness =
        Math.abs(height(wx + 10, wz) - height(wx - 10, wz)) +
        Math.abs(height(wx, wz + 10) - height(wx, wz - 10));
      color.lerp(rock, smooth(20, 55, steepness) * 0.8);
      if (input.mode === "demo" && input.theme === "alpine") {
        color.lerp(rock, smooth(300, 490, y));
        color.lerp(snow, smooth(490 + rough * 120, 640 + rough * 120, y));
      }
      if (input.theme === "francisco" || input.theme === "tokyo")
        color.lerp(sand, 0.32);
      for (const f of projectedFeatures) {
        if (
          !["sand", "rock", "forest", "grass", "dirt", "gravel"].includes(
            f.kind,
          ) ||
          !f.projected[0] ||
          !inPolygon(wx, wz, f.projected[0])
        )
          continue;
        color.lerp(
          f.kind === "dirt"
            ? dirt
            : f.kind === "gravel"
              ? gravel
              : f.kind === "sand"
                ? sand
                : f.kind === "rock"
                  ? rock
                  : greens[f.kind === "forest" ? 2 : 1],
          0.8,
        );
        break;
      }
      // Surface layers from the grading engine: excavated soil, rock cut
      // faces, gravel shoulders and re-grassed embankments.
      const layers = graded.layers;
      if (layers.soil) color.lerp(dirt, layers.soil * 0.9);
      if (layers.gravel) color.lerp(gravel, layers.gravel * 0.8);
      if (layers.rock) color.lerp(rock, layers.rock * 0.85);
      if (layers.grass) color.lerp(greens[1], layers.grass * 0.45);
      color.multiplyScalar(
        0.94 + hash(Math.round(wx * 0.1), Math.round(wz * 0.1)) * 0.12,
      );
      terrain.vertex(new Vector3(wx, y, wz), color);
    }
  // Ease the graded earthworks so cut-and-fill slopes read as smooth
  // ground instead of blocky grid steps. Interior vertices only — boundary
  // vertices stay raw so neighbouring chunks agree exactly on the seam.
  {
    const row = divisions + 1;
    for (let pass = 0; pass < 2; pass++) {
      const source = terrain.positions.slice();
      for (let z = 1; z < divisions; z++)
        for (let x = 1; x < divisions; x++) {
          const i = z * row + x;
          if (holdMask[i]) continue;
          const y =
            source[i * 3 + 1] * 0.4 +
            (source[(i - 1) * 3 + 1] +
              source[(i + 1) * 3 + 1] +
              source[(i - row) * 3 + 1] +
              source[(i + row) * 3 + 1]) *
              0.15;
          terrain.positions[i * 3 + 1] = y;
        }
    }
  }
  for (let z = 0; z < divisions; z++)
    for (let x = 0; x < divisions; x++) {
      const i = z * (divisions + 1) + x;
      // CCW as seen from above -> computeVertexNormals() yields +Y normals.
      terrain.indices.push(
        i,
        i + divisions + 1,
        i + 1,
        i + 1,
        i + divisions + 1,
        i + divisions + 2,
      );
    }
  // Edge skirts: a curtain of vertices dropped below the chunk border that
  // hides height mismatches against neighbouring chunks at a coarser LOD.
  {
    const SKIRT_DROP = 6;
    const row = divisions + 1;
    const skirtOf = new Map<number, number>();
    const skirtVertex = (i: number): number => {
      let s = skirtOf.get(i);
      if (s === undefined) {
        const lx = terrain.positions[i * 3],
          ly = terrain.positions[i * 3 + 1],
          lz = terrain.positions[i * 3 + 2];
        const c = terrain.colors;
        const shade = new Color(c[i * 3], c[i * 3 + 1], c[i * 3 + 2])
          .multiplyScalar(0.84);
        s = terrain.vertex(
          new Vector3(lx + center.x, ly - SKIRT_DROP, lz + center.z),
          shade,
        );
        skirtOf.set(i, s);
      }
      return s;
    };
    const skirtEdge = (a: number, b: number) => {
      const sa = skirtVertex(a),
        sb = skirtVertex(b);
      const dx = terrain.positions[b * 3] - terrain.positions[a * 3];
      const dz = terrain.positions[b * 3 + 2] - terrain.positions[a * 3 + 2];
      const midX =
        (terrain.positions[a * 3] + terrain.positions[b * 3]) / 2;
      const midZ =
        (terrain.positions[a * 3 + 2] + terrain.positions[b * 3 + 2]) / 2;
      // Winding so the curtain faces away from the chunk centre.
      if (dz * midX - dx * midZ >= 0)
        terrain.indices.push(a, b, sb, a, sb, sa);
      else terrain.indices.push(b, a, sa, b, sa, sb);
    };
    for (let x = 0; x < divisions; x++) {
      skirtEdge(x, x + 1);
      skirtEdge(divisions * row + x, divisions * row + x + 1);
    }
    for (let z = 0; z < divisions; z++) {
      skirtEdge(z * row, (z + 1) * row);
      skirtEdge(z * row + divisions, (z + 1) * row + divisions);
    }
  }

  // A visual-only distant ring keeps the illustrative demo's horizon continuous.
  // It is never used as live map data or as a driving collider.
  if (input.mode === "demo" && center.x === 0 && center.z === 0) {
    const background = builder("backdrop"),
      count = 90,
      span = 16000;
    for (let z = 0; z <= count; z++)
      for (let x = 0; x <= count; x++) {
        const px = (x / count - 0.5) * span,
          pz = (z / count - 0.5) * span;
        const y = height(px, pz) - 30;
        const color = new Color("#97aa8e").lerp(rock, smooth(350, 650, y));
        if (input.theme === "alpine") color.lerp(snow, smooth(700, 1100, y));
        background.vertex(new Vector3(px, y, pz), color);
      }
    for (let z = 0; z < count; z++)
      for (let x = 0; x < count; x++) {
        const px = ((x + 0.5) / count - 0.5) * span,
          pz = ((z + 0.5) / count - 0.5) * span;
        if (Math.hypot(px, pz) < 1650) continue;
        const i = z * (count + 1) + x;
        // Same upward (CCW from above) winding as the terrain grid.
        background.indices.push(
          i,
          i + count + 1,
          i + 1,
          i + 1,
          i + count + 1,
          i + count + 2,
        );
      }
  }

  const instanceMap = new Map<InstanceData["kind"], number[]>();
  const instance = (
    kind: InstanceData["kind"],
    x: number,
    y: number,
    z: number,
    scale: number,
    rotation = 0,
    sy = scale,
  ) => {
    if (!instanceMap.has(kind)) instanceMap.set(kind, []);
    instanceMap
      .get(kind)!
      .push(x - center.x, y, z - center.z, scale, sy, scale, rotation);
  };
  const lanes: BakedLane[] = [];
  const asphalt = builder("asphalt"),
    markings = builder("marking"),
    curb = builder("curb"),
    skirt = builder("skirt"),
    rail = builder("rail");
  for (const road of roads) {
    const { points, width } = road;
    const banks = road.banks;
    const normalAt = (i: number) => {
      const t = points[Math.min(i + 1, points.length - 1)]
        .clone()
        .sub(points[Math.max(0, i - 1)])
        .normalize();
      return new Vector3(-t.z, 0, t.x).normalize();
    };
    // Road-surface profile: banking on curves, crown camber across the
    // carriageway, and OSM-surface-dependent pothole relief. Bridge decks
    // and tunnels stay smooth.
    const smoothSurface = road.bridge || road.tunnel;
    const offsetAt = (i: number, offset: number, dy = 0) => {
      const n = normalAt(i);
      const p = points[i];
      const v = new Vector3(p.x + n.x * offset, 0, p.z + n.z * offset);
      let y = p.y + dy + crossFallY(banks[i] ?? 0, offset);
      if (!smoothSurface) {
        const scale = Math.abs(offset) <= width / 2 + 0.7 ? 1 : 0.25;
        y += surfaceRelief(road.surface, v.x, v.z) * scale;
      }
      v.y = y;
      return v;
    };
    const roadTint = new Color(roadTintFor(road.surface));
    let laneRun: number[] = [],
      runIndex = 0;
    const finishRun = () => {
      if (laneRun.length < 2) {
        laneRun = [];
        return;
      }
      for (let lane = 0; lane < road.lanes; lane++) {
        const laneWidth = width / road.lanes,
          offset = -width / 2 + laneWidth * (lane + 0.5),
          lanePoints: number[] = [];
        const order =
          !road.oneWay && lane >= Math.ceil(road.lanes / 2)
            ? [...laneRun].reverse()
            : laneRun;
        for (const i of order) {
          const p = offsetAt(i, offset, 0.15);
          lanePoints.push(p.x - center.x, p.y, p.z - center.z);
        }
        lanes.push({
          id: `${input.key}:${road.id}:${runIndex}:${lane}`,
          points: new Float32Array(lanePoints),
          speedLimitKmh: road.speed,
          isBridge: road.bridge,
          isOneWay: road.oneWay,
          laneIndex: lane,
          surface: laneSurfaceFor(road.surface),
        });
      }
      laneRun = [];
      runIndex++;
    };
    for (let i = 0; i < points.length - 1; i++) {
      const p = points[i],
        q = points[i + 1];
      if (!inside((p.x + q.x) / 2, (p.z + q.z) / 2)) {
        finishRun();
        continue;
      }
      if (!laneRun.length) laneRun.push(i);
      laneRun.push(i + 1);
      const l0 = offsetAt(i, width / 2),
        l1 = offsetAt(i + 1, width / 2),
        r0 = offsetAt(i, -width / 2),
        r1 = offsetAt(i + 1, -width / 2);
      asphalt.quad(l0, l1, r1, r0, roadTint);
      for (const side of [-1, 1]) {
        const edge = (side * width) / 2;
        curb.quad(
          offsetAt(i, edge + side * 0.55, 0.025),
          offsetAt(i + 1, edge + side * 0.55, 0.025),
          offsetAt(i + 1, edge, 0.025),
          offsetAt(i, edge, 0.025),
        );
        markings.quad(
          offsetAt(i, edge - side * 0.4, 0.055),
          offsetAt(i + 1, edge - side * 0.4, 0.055),
          offsetAt(i + 1, edge - side * 0.57, 0.055),
          offsetAt(i, edge - side * 0.57, 0.055),
        );
        const outer0 = offsetAt(i, edge + side * 2.0),
          outer1 = offsetAt(i + 1, edge + side * 2.0);
        outer0.y = Math.min(p.y - 2, height(outer0.x, outer0.z));
        outer1.y = Math.min(q.y - 2, height(outer1.x, outer1.z));
        const elevated = road.bridge && p.y - height(p.x, p.z) > 4;
        const hasSidewalk =
          !elevated &&
          !road.tunnel &&
          (road.sidewalk === "both" ||
            (road.sidewalk === "left" && side === -1) ||
            (road.sidewalk === "right" && side === 1));
        if (elevated) {
          builder("concrete").quad(
            offsetAt(i, edge + side * 0.55),
            offsetAt(i + 1, edge + side * 0.55),
            offsetAt(i + 1, edge + side * 0.55, -1.4),
            offsetAt(i, edge + side * 0.55, -1.4),
          );
        } else if (hasSidewalk) {
          // Street-level pavement: kerb riser, paved walk with a gentle
          // crossfall, then a short verge tie-in down to the graded ground.
          const inOff = edge + side * 0.55;
          const outOff = inOff + side * road.sidewalkWidth;
          builder("concrete").quad(
            offsetAt(i, inOff, 0.025),
            offsetAt(i + 1, inOff, 0.025),
            offsetAt(i + 1, inOff, 0.16),
            offsetAt(i, inOff, 0.16),
          );
          builder("concrete").quad(
            offsetAt(i, inOff, 0.16),
            offsetAt(i + 1, inOff, 0.16),
            offsetAt(i + 1, outOff, 0.14),
            offsetAt(i, outOff, 0.14),
          );
          const verge0 = offsetAt(i, outOff, 0.14),
            verge1 = offsetAt(i + 1, outOff, 0.14);
          verge0.y = Math.min(verge0.y - 0.4, height(verge0.x, verge0.z));
          verge1.y = Math.min(verge1.y - 0.4, height(verge1.x, verge1.z));
          skirt.quad(
            offsetAt(i, outOff, 0.14),
            offsetAt(i + 1, outOff, 0.14),
            verge1,
            verge0,
          );
        } else if (!road.tunnel)
          skirt.quad(
            offsetAt(i, edge + side * 0.55),
            offsetAt(i + 1, edge + side * 0.55),
            outer1,
            outer0,
          );
        const guard =
          road.bridge ||
          (input.mode === "demo" && input.theme === "alpine" && side === -1) ||
          height(p.x, p.z) - height(p.x + side * 12, p.z) > 4;
        if (guard) {
          rail.quad(
            offsetAt(i, edge + side * 0.4, 0.72),
            offsetAt(i + 1, edge + side * 0.4, 0.72),
            offsetAt(i + 1, edge + side * 0.4, 1.03),
            offsetAt(i, edge + side * 0.4, 1.03),
          );
          if (i % 4 === 0) {
            const pole = offsetAt(i, edge + side * 0.45);
            instance("pier", pole.x, pole.y, pole.z, 0.15, 0, 1.08);
          }
        }
      }
      for (let line = 1; line < road.lanes; line++) {
        const offset = -width / 2 + (width / road.lanes) * line;
        if (i % 6 < 3)
          markings.quad(
            offsetAt(i, offset - 0.11, 0.06),
            offsetAt(i + 1, offset - 0.11, 0.06),
            offsetAt(i + 1, offset + 0.11, 0.06),
            offsetAt(i, offset + 0.11, 0.06),
          );
      }
      if (road.bridge && i % 15 === 0 && p.y - height(p.x, p.z) > 4) {
        const ground = height(p.x, p.z);
        for (const side of [-1, 1]) {
          const base = offsetAt(i, side * width * 0.3);
          instance("pier", base.x, ground, base.z, 1.65, 0, p.y - ground);
        }
      }
      if (road.tunnel) {
        const tunnel = builder("tunnel"),
          radius = width / 2 + 1.2;
        for (let arc = 0; arc < 10; arc++) {
          const a = (arc / 10) * Math.PI,
            b = ((arc + 1) / 10) * Math.PI;
          tunnel.quad(
            offsetAt(i, Math.cos(a) * radius, 2.5 + Math.sin(a) * 5.5),
            offsetAt(i + 1, Math.cos(a) * radius, 2.5 + Math.sin(a) * 5.5),
            offsetAt(i + 1, Math.cos(b) * radius, 2.5 + Math.sin(b) * 5.5),
            offsetAt(i, Math.cos(b) * radius, 2.5 + Math.sin(b) * 5.5),
          );
          if (i === 0 || i === points.length - 2) {
            const end = i === 0 ? i : i + 1;
            builder("concrete").quad(
              offsetAt(end, Math.cos(a) * radius, 2.5 + Math.sin(a) * 5.5),
              offsetAt(end, Math.cos(b) * radius, 2.5 + Math.sin(b) * 5.5),
              offsetAt(
                end,
                Math.cos(b) * (radius + 0.9),
                2.5 + Math.sin(b) * 6.4,
              ),
              offsetAt(
                end,
                Math.cos(a) * (radius + 0.9),
                2.5 + Math.sin(a) * 6.4,
              ),
            );
          }
        }
        if (i % 8 === 0) instance("lamp", p.x, p.y, p.z, 0.85, 0, 0.85);
      }
      if (i % 115 === 20 && !road.tunnel) {
        const s = offsetAt(i, width / 2 + 2.3);
        instance("sign", s.x, s.y, s.z, 1, Math.atan2(q.x - p.x, q.z - p.z));
      }
      if (input.theme !== "alpine" && i % 22 === 0 && !road.tunnel) {
        const s = offsetAt(i, width / 2 + 1);
        instance("lamp", s.x, s.y, s.z, 1);
      }
    }
    finishRun();
  }

  function extrudeBuilding(
    rings: Vector3[][],
    buildingHeight: number,
    seed: number,
  ): void {
    if (!rings[0]?.length) return;
    const centroid = rings[0]
      .reduce((s, p) => s.add(p), new Vector3())
      .divideScalar(rings[0].length);
    if (!inside(centroid.x, centroid.z)) return;
    // Record the footprint (axis-aligned bounds of the outer ring) for the
    // minimap. Coordinates are chunk-local world space.
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity;
    for (const p of rings[0]) {
      if (p.x < minX) minX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.x > maxX) maxX = p.x;
      if (p.z > maxZ) maxZ = p.z;
    }
    buildingFootprints.push({ minX, minZ, maxX, maxZ });
    const ground = terrainHeight(centroid.x, centroid.z),
      top = ground + buildingHeight;
    const flattened: number[] = [],
      holes: number[] = [],
      vertices: Vector3[] = [];
    rings.forEach((ring, index) => {
      if (index) holes.push(vertices.length);
      for (const p of ring) {
        flattened.push(p.x, p.z);
        vertices.push(p);
      }
    });
    const color = new Color(
      ["#d9d2bd", "#e6ded0", "#b8c0b8", "#ccbdad", "#c1ccc4"][
        Math.floor(hash(seed, 7) * 5)
      ],
    );
    const walls = builder("building"),
      roof = builder("roof");
    // Ground every wall vertex on the graded surface (clamped so a steep
    // plot cannot grow a giant skirt), so buildings sit ON the earthworks
    // instead of floating or sinking into a cut/fill slope.
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length];
        const groundA = clamp(terrainHeight(a.x, a.z), ground - 3, ground + 3);
        const groundB = clamp(terrainHeight(b.x, b.z), ground - 3, ground + 3);
        walls.quad(
          new Vector3(a.x, groundA, a.z),
          new Vector3(b.x, groundB, b.z),
          new Vector3(b.x, top, b.z),
          new Vector3(a.x, top, a.z),
          color,
        );
      }
    const base = roof.positions.length / 3;
    for (const p of vertices)
      roof.vertex(
        new Vector3(p.x, top, p.z),
        new Color(input.theme === "alpine" ? "#7c7165" : "#a5a69c"),
      );
    const indices = earcut(flattened, holes, 2);
    for (let i = 0; i < indices.length; i += 3)
      roof.indices.push(
        base + indices[i + 2],
        base + indices[i + 1],
        base + indices[i],
      );
  }

  const buildingFootprints: BuildingFootprint[] = [];

  if (input.buildings) {
    if (input.mode === "live")
      for (const feature of projectedFeatures)
        if (feature.kind === "building")
          extrudeBuilding(
            feature.projected,
            feature.height ?? 9,
            Number(feature.id.replace(/\D/g, "").slice(-6)) || 1,
          );
    if (input.mode === "demo") {
      const count = input.theme === "alpine" ? 9 : 100;
      for (let i = 0; i < count; i++) {
        const x =
          center.x +
          (hash(i + center.x, center.z + 53) - 0.5) * cellSize * 0.94;
        const z =
          center.z +
          (hash(i + center.z, center.x + 91) - 0.5) * cellSize * 0.94;
        const y = height(x, z),
          near = nearestRoad(x, z);
        if (
          y < 3 ||
          y > (input.theme === "alpine" ? 250 : 200) ||
          near.distance < 30
        )
          continue;
        const w = input.theme === "alpine" ? 12 : 18 + hash(i, x) * 22,
          d = w * 0.8;
        const h =
          input.theme === "tokyo"
            ? 15 + hash(x, z) ** 3 * 130
            : input.theme === "alpine"
              ? 8
              : 8 + hash(x, z) * 24;
        extrudeBuilding(
          [
            [
              new Vector3(x - w / 2, 0, z - d / 2),
              new Vector3(x + w / 2, 0, z - d / 2),
              new Vector3(x + w / 2, 0, z + d / 2),
              new Vector3(x - w / 2, 0, z + d / 2),
            ],
          ],
          h,
          i,
        );
      }
    }
  }

  // Scatter budgets scale with the chunk LOD: far chunks carry fewer
  // instances because their detail dissolves at range anyway.
  const lodDensity = lod === 0 ? 1 : lod === 1 ? 0.62 : 0.34;
  const treeCount = Math.round(460 * input.density * lodDensity);
  for (let i = 0; i < treeCount; i++) {
    const x =
      center.x + (hash(i + 37, center.x + center.z * 3) - 0.5) * cellSize;
    const z =
      center.z + (hash(i + 129, center.z + center.x * 2) - 0.5) * cellSize;
    const y = terrainHeight(x, z),
      near = nearestRoad(x, z);
    if (
      near.distance < near.width / 2 + 7 ||
      y < 1 ||
      y > 600 ||
      noise(x / 170, z / 170) < 0.23
    )
      continue;
    if (
      input.mode === "live" &&
      projectedFeatures.some(
        (f) =>
          (f.kind === "water" || f.kind === "building") &&
          f.projected[0] &&
          inPolygon(x, z, f.projected[0]),
      )
    )
      continue;
    instance(
      input.theme === "alpine" ? "pine" : "tree",
      x,
      y,
      z,
      0.8 + hash(x, z) * 1.15,
      hash(i, x) * Math.PI * 2,
    );
  }
  for (let i = 0; i < Math.round(55 * lodDensity); i++) {
    const x = center.x + (hash(i + 904, center.z) - 0.5) * cellSize,
      z = center.z + (hash(i + 202, center.x) - 0.5) * cellSize;
    const y = terrainHeight(x, z),
      near = nearestRoad(x, z);
    if (y > 0 && near.distance > near.width / 2 + 3)
      instance("rock", x, y, z, 1.3 + hash(x, z) * 4, hash(x, z) * 6);
  }
  const grassCount = Math.round(900 * input.density * lodDensity);
  for (let i = 0; i < grassCount; i++) {
    const x = center.x + (hash(i + 511, center.x * 2 + center.z) - 0.5) * cellSize;
    const z = center.z + (hash(i + 733, center.z * 2 + center.x) - 0.5) * cellSize;
    const y = terrainHeight(x, z);
    const near = nearestRoad(x, z);
    if (
      near.distance < near.width / 2 + 2.5 ||
      y < 0.8 ||
      y > 320 ||
      noise(x / 95, z / 95) < 0.25
    ) {
      continue;
    }
    instance(
      "grass",
      x,
      y,
      z,
      0.8 + hash(x, z + 11) * 0.75,
      hash(i + 17, x) * Math.PI * 2,
    );
  }

  function waterPolygon(rings: Vector3[][], waterY: number): void {
    const flat: number[] = [],
      holes: number[] = [],
      vertices: Vector3[] = [];
    rings.forEach((ring, i) => {
      if (i) holes.push(vertices.length);
      for (const p of ring) {
        flat.push(p.x, p.z);
        vertices.push(p);
      }
    });
    if (vertices.length < 3) return;
    const water = builder("water"),
      base = water.positions.length / 3;
    for (const p of vertices) water.vertex(new Vector3(p.x, waterY, p.z));
    const indices = earcut(flat, holes, 2);
    for (let i = 0; i < indices.length; i += 3)
      water.indices.push(
        base + indices[i + 2],
        base + indices[i + 1],
        base + indices[i],
      );
  }
  if (input.mode === "live") {
    for (const f of projectedFeatures)
      if (f.kind === "water" && f.projected[0]?.some((p) => inside(p.x, p.z))) {
        const ring = f.projected[0],
          avg = ring.reduce((s, p) => s + height(p.x, p.z), 0) / ring.length;
        waterPolygon(f.projected, avg + 0.12);
      }
  } else {
    const y = input.theme === "alpine" ? -11 : 0;
    const water = builder("water");
    water.quad(
      new Vector3(center.x - half, y, center.z - half),
      new Vector3(center.x - half, y, center.z + half),
      new Vector3(center.x + half, y, center.z + half),
      new Vector3(center.x + half, y, center.z - half),
    );
  }

  const meshes = [...builders.values()]
    .filter((b) => b.indices.length)
    .map((b) => b.finish());
  const collidable = meshes.filter((m) =>
    [
      "terrain",
      "asphalt",
      "building",
      "roof",
      "curb",
      "tunnel",
      "concrete",
    ].includes(m.kind),
  );
  const colliderVertices = new Float32Array(
    collidable.reduce((sum, m) => sum + m.positions.length, 0),
  );
  const colliderIndices = new Uint32Array(
    collidable.reduce((sum, m) => sum + m.indices.length, 0),
  );
  let vertexOffset = 0,
    indexOffset = 0;
  for (const mesh of collidable) {
    colliderVertices.set(mesh.positions, vertexOffset);
    for (let i = 0; i < mesh.indices.length; i++)
      colliderIndices[indexOffset + i] = mesh.indices[i] + vertexOffset / 3;
    vertexOffset += mesh.positions.length;
    indexOffset += mesh.indices.length;
  }
  return {
    key: input.key,
    center,
    meshes,
    instances: [...instanceMap.entries()].map(([kind, transforms]) => ({
      kind,
      transforms: new Float32Array(transforms),
    })),
    colliderVertices,
    colliderIndices,
    lanes,
    buildings: buildingFootprints,
    source: input.mode,
    lod,
  };
}

export function classifyLand(
  properties: Record<string, unknown>,
  layer: string,
): LandFeature["kind"] | null {
  if (layer === "building") return "building";
  if (layer === "water") return "water";
  if (layer === "park") return "grass";
  const type = String(properties.class ?? properties.subclass ?? "");
  if (/quarry|gravel/.test(type)) return "gravel";
  if (/dirt|brownfield|construction|barren/.test(type)) return "dirt";
  if (/wood|forest/.test(type)) return "forest";
  if (/sand|beach/.test(type)) return "sand";
  if (/rock|bare/.test(type)) return "rock";
  if (/grass|park|meadow|farmland|recreation|garden/.test(type)) return "grass";
  return null;
}
