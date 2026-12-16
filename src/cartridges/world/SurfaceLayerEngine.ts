/**
 * Surface layering engine — grades the natural ground around every road the
 * way a real roadbed is built: soil is excavated where the alignment cuts
 * into the hillside, raised into an embankment where it runs above the
 * ground, drained by a ditch at the toe of the cutting, and tied back into
 * the natural surface with a graded shoulder.
 *
 * On top of the earthworks it classifies every sampled point into surface
 * layers (carriageway, gravel shoulder, cut soil, rock, embankment grass)
 * so the terrain mesh can be coloured like the ground it represents, and it
 * supplies the road-surface relief itself: superelevation on curves, crown
 * camber across the carriageway, and potholes that vary with the OSM
 * `surface` tag.
 *
 * Everything here is pure and deterministic — the same coordinates always
 * produce the same ground, which is what lets neighbouring chunks agree on
 * the shared boundary and lets the physics collider match the visuals.
 */

export type SurfaceLayerKind =
  | "asphalt"
  | "gravel"
  | "soil"
  | "grass"
  | "rock"
  | "sand"
  | "concrete"
  | "water";

/** One graded sample of a road centreline, in world (stable ENU) metres. */
export interface SurfaceRoadSample {
  x: number;
  z: number;
  /** Centreline surface height, before banking/relief. */
  y: number;
  /** Half of the carriageway width. */
  halfWidth: number;
  /** Graded shoulder width beyond the carriageway edge. */
  shoulder: number;
  /** Superelevation in metres of rise per metre of lateral offset. */
  bank: number;
  /** Unit direction of travel at this sample. */
  dirX: number;
  dirZ: number;
  /** Distance to the next sample (segment length used for projection). */
  segLen: number;
  /** Bridge deck or tunnel — the ground underneath is left untouched. */
  elevated: boolean;
  /** OSM `surface` tag, lowercased; drives relief amplitude and shoulder look. */
  surface: string;
}

export interface SurfaceLayerOptions {
  /** Rise per metre going away from a cutting (0.6 ≈ 1:1.7 slope). */
  cutSlope: number;
  /** Fall per metre on an embankment (0.6 ≈ 1:1.7 slope). */
  fillSlope: number;
  /** Default graded shoulder width when the caller does not supply one. */
  shoulder: number;
  /** Width of the drainage ditch at the toe of a cutting. */
  ditchWidth: number;
  /** Depth of the drainage ditch. */
  ditchDepth: number;
  /** |natural - roadY| below this counts as "at grade". */
  atGradeTolerance: number;
  /** Spatial-hash cell size for the road index. */
  cellSize: number;
  /** Grading influence stops this far from the centreline. */
  maxDistance: number;
}

export const DEFAULT_SURFACE_OPTIONS: SurfaceLayerOptions = {
  cutSlope: 0.6,
  fillSlope: 0.6,
  shoulder: 1.8,
  ditchWidth: 2.2,
  ditchDepth: 0.42,
  atGradeTolerance: 0.4,
  cellSize: 64,
  maxDistance: 96,
};

export type GradeCorridor =
  | "none"
  | "carriageway"
  | "shoulder"
  | "ditch"
  | "cut"
  | "fill";

export interface GradeResult {
  /** Graded terrain height in metres. */
  y: number;
  /** The untouched natural ground. */
  natural: number;
  /** Metres of soil excavated below the natural ground. */
  cut: number;
  /** Metres of fill raised above the natural ground. */
  fill: number;
  /** Lateral distance to the road centreline (Infinity when no road). */
  distance: number;
  corridor: GradeCorridor;
  /**
   * Surface-layer weights for the point (sums to ≈ 1 inside the corridor,
   * empty outside it — the caller keeps its natural landcover colour there).
   */
  layers: Partial<Record<SurfaceLayerKind, number>>;
}

export interface NearestRoad {
  sample: SurfaceRoadSample;
  /** Perpendicular distance to the centreline (falls back to point distance at segment ends). */
  distance: number;
  /** Signed lateral offset: positive = right of travel direction. */
  lateral: number;
}

const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;
const clamp01 = (v: number) => clamp(v, 0, 1);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a || 1e-6));
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ */
/* Deterministic value noise for road relief                           */
/* ------------------------------------------------------------------ */

function hash2(x: number, z: number): number {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function valueNoise(x: number, z: number): number {
  const ax = Math.floor(x),
    az = Math.floor(z);
  const fx = x - ax,
    fz = z - az;
  const ux = fx * fx * (3 - 2 * fx),
    uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ax, az),
    b = hash2(ax + 1, az),
    c = hash2(ax, az + 1),
    d = hash2(ax + 1, az + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

/* ------------------------------------------------------------------ */
/* Road-surface geometry helpers                                       */
/* ------------------------------------------------------------------ */

/**
 * Cross-section height at a lateral offset: crown camber drains the
 * carriageway while it is flat, superseded by superelevation once the
 * curve is banked. `lateral` is metres from the centreline, positive to
 * the right of travel.
 */
export function crossFallY(bank: number, lateral: number): number {
  const crown = 0.02 * Math.abs(lateral) * clamp01(1 - Math.abs(bank) / 0.09);
  return bank * lateral - crown;
}

/**
 * Potholes and general surface roughness. Paved roads get a subtle undulation
 * and the odd shallow pothole; gravel and dirt roads are rougher, with
 * localised depressions a driver can feel through the suspension.
 */
export function surfaceRelief(surface: string, x: number, z: number): number {
  const paved = isPavedSurface(surface);
  const amp = paved ? 0.013 : 0.055;
  const broad = (valueNoise(x / 7.3, z / 7.3) - 0.5) * 2 * amp;
  const fine = (valueNoise(x / 1.7 + 41.3, z / 1.7 + 13.7) - 0.5) * amp;
  let dy = broad + fine;
  const pit = valueNoise(x / 3.1 + 7.7, z / 3.1 + 29.1);
  if (pit > 0.8) dy -= (pit - 0.8) * (paved ? 0.12 : 0.45);
  return dy;
}

const GRAVEL_SURFACE = /gravel|pebble|fine_gravel|compacted|grass_paver/;
const DIRT_SURFACE =
  /dirt|ground|earth|mud|sand|grass|woodchips|snow|trail|natural/;
const COBBLE_SURFACE = /cobblestone|sett|unhewn|stone/;
const CONCRETE_SURFACE = /concrete|paved|asphalt_concrete/;

export function isPavedSurface(surface: string): boolean {
  const s = (surface || "").toLowerCase();
  if (!s) return true;
  if (GRAVEL_SURFACE.test(s) || DIRT_SURFACE.test(s)) return false;
  return true;
}

/** OSM `surface` tag → the physics/render surface class of a lane. */
export function laneSurfaceFor(
  surface: string,
): "asphalt" | "gravel" | "dirt" {
  const s = (surface || "").toLowerCase();
  if (!s) return "asphalt";
  if (DIRT_SURFACE.test(s)) return "dirt";
  if (GRAVEL_SURFACE.test(s)) return "gravel";
  return "asphalt";
}

/**
 * Vertex tint for the carriageway mesh so gravel and dirt roads read as
 * their OSM `surface` tag instead of uniform tarmac.
 */
export function roadTintFor(surface: string): string {
  const s = (surface || "").toLowerCase();
  if (!s) return "#4a5456";
  if (DIRT_SURFACE.test(s)) return "#77684e";
  if (GRAVEL_SURFACE.test(s)) return "#8b8474";
  if (COBBLE_SURFACE.test(s)) return "#79736a";
  if (CONCRETE_SURFACE.test(s)) return "#72777a";
  return "#4a5456";
}

/** Graded shoulder width by road class — rural roads keep wider verges. */
export function shoulderWidthFor(
  highway: string,
  tags: Record<string, string> = {},
): number {
  const hw = highway || "";
  let width: number;
  if (hw === "motorway" || hw === "motorway_link" || hw === "trunk") width = 3.2;
  else if (hw === "primary" || hw === "primary_link" || hw === "secondary" || hw === "secondary_link")
    width = 2.6;
  else if (hw === "tertiary" || hw === "unclassified" || hw === "residential" || hw === "living_street")
    width = 1.5;
  else if (hw === "track") width = 1.0;
  else width = 1.8;
  if (tags.shoulder === "yes") width += 1.4;
  return width;
}

/**
 * Superelevation (banking) for a curve: the turn rate `dTheta` over the
 * segment length scaled by the design speed, capped at a road-like 8 %.
 * Positive `dTheta` turns left, which raises the right-hand (outer) edge —
 * matching `crossFallY`, where positive lateral offset is the right side.
 */
export function superelevationBank(
  dTheta: number,
  segLen: number,
  speedKmh: number,
): number {
  const v = Math.max(0, speedKmh) / 3.6;
  const curvature = dTheta / Math.max(segLen, 0.5);
  return clamp((curvature * v * v) / 9.81 * 0.35, -0.08, 0.08);
}

/* ------------------------------------------------------------------ */
/* The engine                                                          */
/* ------------------------------------------------------------------ */

export class SurfaceLayerEngine {
  private readonly options: SurfaceLayerOptions;
  private readonly grid = new Map<string, SurfaceRoadSample[]>();

  constructor(
    samples: SurfaceRoadSample[],
    options: Partial<SurfaceLayerOptions> = {},
  ) {
    this.options = { ...DEFAULT_SURFACE_OPTIONS, ...options };
    const cell = this.options.cellSize;
    for (const sample of samples) {
      const key = `${Math.floor(sample.x / cell)}:${Math.floor(sample.z / cell)}`;
      const bucket = this.grid.get(key);
      if (bucket) bucket.push(sample);
      else this.grid.set(key, [sample]);
    }
  }

  /** Nearest centreline sample within the grading influence radius. */
  nearest(x: number, z: number): NearestRoad | null {
    const { cellSize, maxDistance } = this.options;
    const cx = Math.floor(x / cellSize);
    const cz = Math.floor(z / cellSize);
    const reach = Math.ceil(maxDistance / cellSize);
    let best: NearestRoad | null = null;
    let bestDistance = maxDistance;
    for (let gz = cz - reach; gz <= cz + reach; gz++) {
      for (let gx = cx - reach; gx <= cx + reach; gx++) {
        const bucket = this.grid.get(`${gx}:${gz}`);
        if (!bucket) continue;
        for (const s of bucket) {
          const dx = x - s.x;
          const dz = z - s.z;
          const proj = dx * s.dirX + dz * s.dirZ;
          let distance: number;
          let lateral: number;
          if (proj >= -0.5 && proj <= s.segLen + 0.5) {
            lateral = dx * -s.dirZ + dz * s.dirX;
            distance = Math.abs(lateral);
          } else {
            distance = Math.hypot(dx, dz);
            lateral = dx * -s.dirZ + dz * s.dirX;
          }
          if (distance < bestDistance) {
            bestDistance = distance;
            best = { sample: s, distance, lateral };
          }
        }
      }
    }
    return best;
  }

  /**
   * Grade the natural ground at a point: cut, fill, ditch and shoulder,
   * returning the surface-layer weights for colouring the terrain mesh.
   */
  grade(x: number, z: number, naturalY: number): GradeResult {
    const hit = this.nearest(x, z);
    if (!hit) {
      return {
        y: naturalY,
        natural: naturalY,
        cut: 0,
        fill: 0,
        distance: Infinity,
        corridor: "none",
        layers: {},
      };
    }
    const { sample: s, distance: d } = hit;
    const o = this.options;
    if (s.elevated) {
      // Bridge deck or tunnel: the natural ground runs underneath untouched.
      return {
        y: naturalY,
        natural: naturalY,
        cut: 0,
        fill: 0,
        distance: d,
        corridor: "none",
        layers: {},
      };
    }

    const roadY = s.y;
    const outer = d - s.halfWidth; // metres beyond the carriageway edge

    if (outer <= 0) {
      const deck = roadY - 0.35;
      return {
        y: deck,
        natural: naturalY,
        cut: Math.max(0, naturalY - deck),
        fill: Math.max(0, deck - naturalY),
        distance: d,
        corridor: "carriageway",
        layers: { soil: 0.7, gravel: 0.3 },
      };
    }

    // Graded shoulder: 3 % crossfall away from the carriageway.
    const shoulder = s.shoulder > 0 ? s.shoulder : o.shoulder;
    const shoulderY = roadY - 0.05 - Math.min(outer, shoulder) * 0.03;
    const delta = naturalY - roadY;
    const isCut = delta > o.atGradeTolerance;
    const isFill = delta < -o.atGradeTolerance;

    let y: number;
    let regime: GradeCorridor;
    if (isCut) {
      // Excavate: the cutting rises at cutSlope until it meets natural ground.
      const cutSurface = shoulderY + Math.max(0, outer - shoulder) * o.cutSlope;
      y = Math.min(naturalY, cutSurface);
      regime = "cut";
      // Drainage ditch at the toe of the cutting.
      const ditchStart = shoulder + 0.3;
      if (outer > ditchStart && outer < ditchStart + o.ditchWidth) {
        const t = (outer - ditchStart) / o.ditchWidth;
        y = Math.max(roadY + 0.02, y - Math.sin(Math.PI * t) * o.ditchDepth);
      }
    } else if (isFill) {
      // Embankment: fill falls at fillSlope until it meets natural ground.
      const fillSurface = shoulderY - Math.max(0, outer - shoulder) * o.fillSlope;
      y = Math.max(naturalY, Math.min(shoulderY, fillSurface));
      regime = "fill";
    } else {
      // At grade: the shoulder ties back into the natural ground.
      const blend = smoothstep(shoulder, shoulder + 3.5, outer);
      y = shoulderY + (naturalY - shoulderY) * blend;
      regime = "none";
    }

    const corridor: GradeCorridor =
      outer <= shoulder ? "shoulder" : regime;
    const layers = this.layersFor(
      s,
      outer,
      shoulder,
      corridor,
      naturalY,
      y,
      isCut,
      isFill,
    );

    return {
      y,
      natural: naturalY,
      cut: Math.max(0, naturalY - y),
      fill: Math.max(0, y - naturalY),
      distance: d,
      corridor,
      layers,
    };
  }

  private layersFor(
    s: SurfaceRoadSample,
    outer: number,
    shoulder: number,
    corridor: GradeCorridor,
    naturalY: number,
    y: number,
    isCut: boolean,
    isFill: boolean,
  ): Partial<Record<SurfaceLayerKind, number>> {
    if (corridor === "carriageway") return { soil: 0.7, gravel: 0.3 };
    if (outer <= shoulder) {
      // Shoulder: gravel for paved roads, loose soil for unpaved ones.
      return isPavedSurface(s.surface)
        ? { gravel: 0.85, soil: 0.15 }
        : { soil: 0.7, gravel: 0.3 };
    }
    const cutDepth = naturalY - y;
    const fillHeight = y - naturalY;
    // Past the crest / toe of the earthworks the natural landcover wins —
    // and shallow edges fade in rather than painting a hard line.
    if (isCut && cutDepth >= 0.06) {
      const strength = clamp01(cutDepth / 0.6);
      const rockiness = clamp01(cutDepth / 6) * 0.5;
      return { rock: rockiness * strength, soil: (1 - rockiness) * strength };
    }
    if (isFill && fillHeight >= 0.06) {
      const strength = clamp01(fillHeight / 0.6);
      // Embankments are loose fill that grass re-colonises.
      return { soil: 0.6 * strength, grass: 0.4 * strength };
    }
    if (corridor === "ditch") return { soil: 0.9, gravel: 0.1 };
    return {};
  }
}
