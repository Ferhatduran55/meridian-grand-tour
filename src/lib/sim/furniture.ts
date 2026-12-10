/**
 * Roadside furniture placement — pure geometry over road frames.
 *
 * Placement rules are derived from the road itself: chevrons appear only on
 * genuinely tight bends, markers march at a fixed cadence, reflectors sit on
 * the outside of curves, and painted arrows warn before a change of
 * direction. Because this module is pure, the same list is produced on the
 * server (for verification) and in the client's chunk builder.
 *
 * Bridge rule: *standing* furniture (posts, chevrons, signs) needs a verge,
 * so it is never placed on a bridge deck. Painted arrows are road markings
 * lying on the tarmac and are allowed there.
 */

/** Kinds that stand on the ground and therefore never sit on a bridge deck. */
export const STANDING_KINDS: FurnitureKind[] = [
  "chevron",
  "speedLimit",
  "markerPost",
  "reflector",
  "directionSign",
];

export type RoadFrame = {
  x: number;
  y: number;
  z: number;
  tangentX: number;
  tangentZ: number;
  /** signed curve: + bends one way, − the other */
  curvature: number;
  distance: number;
  halfWidth: number;
  isBridge: boolean;
};

export type FurnitureKind =
  | "chevron"
  | "speedLimit"
  | "markerPost"
  | "reflector"
  | "directionSign"
  | "roadArrow";

export type Placement = {
  kind: FurnitureKind;
  x: number;
  y: number;
  z: number;
  /** yaw in radians, aligned to the road tangent */
  rotation: number;
  side: -1 | 1;
  /** speed limit for signs, arrow style, marker index */
  value: number;
  distance: number;
  label: string;
  /** true when the placement stands on a bridge deck */
  isBridge: boolean;
};

export type PlaceOptions = {
  markerSpacing?: number;
  reflectorSpacing?: number;
  chevronSpacing?: number;
  signSpacing?: number;
  directionSpacing?: number;
  chevronThreshold?: number;
};

const DEFAULTS: Required<PlaceOptions> = {
  markerSpacing: 92,
  reflectorSpacing: 46,
  chevronSpacing: 34,
  signSpacing: 640,
  directionSpacing: 1420,
  chevronThreshold: 0.34,
};

const DIRECTIONS = [
  "Kanmon Coast",
  "Ridge Pass",
  "Harbour Tunnel",
  "Windmill Flats",
  "Quarry Junction",
  "Sundown Ridge",
];

export function placeFurniture(frames: RoadFrame[], options: PlaceOptions = {}): Placement[] {
  const cfg = { ...DEFAULTS, ...options };
  const placements: Placement[] = [];
  if (frames.length < 8) return placements;

  let sinceMarker = 0;
  let sinceReflector = 0;
  let sinceChevron = 0;
  let sinceSign = 0;
  let sinceDirection = 0;
  let markerIndex = 0;

  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const frame = frames[i];
    const step = Math.abs(frame.distance - prev.distance);
    const yaw = Math.atan2(frame.tangentX, frame.tangentZ);
    const rightX = frame.tangentZ;
    const rightZ = -frame.tangentX;
    const curve = Math.abs(frame.curvature);
    const outside: -1 | 1 = frame.curvature >= 0 ? 1 : -1;

    sinceMarker += step;
    if (sinceMarker >= cfg.markerSpacing && !frame.isBridge) {
      sinceMarker = 0;
      markerIndex++;
      const side: -1 | 1 = markerIndex % 2 === 0 ? 1 : -1;
      placements.push({
        kind: "markerPost",
        x: frame.x + rightX * side * (frame.halfWidth + 1.35),
        y: frame.y,
        z: frame.z + rightZ * side * (frame.halfWidth + 1.35),
        rotation: yaw,
        side,
        value: Math.round(frame.distance),
        distance: frame.distance,
        isBridge: frame.isBridge,
        label: `${(frame.distance / 1000).toFixed(1)} km`,
      });
    }

    sinceReflector += step;
    if (sinceReflector >= cfg.reflectorSpacing && curve > 0.12 && !frame.isBridge) {
      sinceReflector = 0;
      placements.push({
        kind: "reflector",
        x: frame.x + rightX * outside * (frame.halfWidth + 1.05),
        y: frame.y,
        z: frame.z + rightZ * outside * (frame.halfWidth + 1.05),
        rotation: yaw,
        side: outside,
        value: curve,
        distance: frame.distance,
        isBridge: frame.isBridge,
        label: "",
      });
    }

    sinceChevron += step;
    if (sinceChevron >= cfg.chevronSpacing && curve >= cfg.chevronThreshold && !frame.isBridge) {
      sinceChevron = 0;
      placements.push({
        kind: "chevron",
        x: frame.x + rightX * outside * (frame.halfWidth + 3.1),
        y: frame.y,
        z: frame.z + rightZ * outside * (frame.halfWidth + 3.1),
        rotation: yaw,
        side: outside,
        value: curve,
        distance: frame.distance,
        isBridge: frame.isBridge,
        label: curve > 0.6 ? "tight" : "bend",
      });
    }

    sinceSign += step;
    if (sinceSign >= cfg.signSpacing && !frame.isBridge) {
      sinceSign = 0;
      const limit = curve > 0.3 ? 60 : curve > 0.14 ? 80 : 100;
      placements.push({
        kind: "speedLimit",
        x: frame.x + rightX * (frame.halfWidth + 2.5),
        y: frame.y,
        z: frame.z + rightZ * (frame.halfWidth + 2.5),
        rotation: yaw,
        side: 1,
        value: limit,
        distance: frame.distance,
        isBridge: frame.isBridge,
        label: `${limit}`,
      });
    }

    sinceDirection += step;
    if (sinceDirection >= cfg.directionSpacing && !frame.isBridge) {
      sinceDirection = 0;
      const label = DIRECTIONS[Math.floor(frame.distance / cfg.directionSpacing) % DIRECTIONS.length];
      placements.push({
        kind: "directionSign",
        x: frame.x - rightX * (frame.halfWidth + 3.4),
        y: frame.y,
        z: frame.z - rightZ * (frame.halfWidth + 3.4),
        rotation: yaw,
        side: -1,
        value: Math.round(frame.distance),
        distance: frame.distance,
        isBridge: frame.isBridge,
        label,
      });
    }

    // Painted arrow: warn on the approach to a tight bend, never in it.
    const ahead = frames[Math.min(frames.length - 1, i + 5)];
    if (ahead && curve < 0.16 && Math.abs(ahead.curvature) >= cfg.chevronThreshold && sinceChevron > 8) {
      placements.push({
        kind: "roadArrow",
        x: frame.x,
        y: frame.y + 0.085,
        z: frame.z,
        rotation: yaw,
        side: 1,
        value: ahead.curvature > 0 ? 1 : -1,
        distance: frame.distance,
        isBridge: frame.isBridge,
        label: "turn",
      });
    }
  }

  return placements;
}

export function furnitureSummary(placements: Placement[]): Record<FurnitureKind | "total", number> {
  const counts: Record<FurnitureKind | "total", number> = {
    chevron: 0,
    speedLimit: 0,
    markerPost: 0,
    reflector: 0,
    directionSign: 0,
    roadArrow: 0,
    total: placements.length,
  };
  for (const placement of placements) counts[placement.kind]++;
  return counts;
}
