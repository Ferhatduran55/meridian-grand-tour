/**
 * Occupant presence — where people are and what their bodies are doing.
 *
 * Pure: pose blending, the hitchhike arm cycle, seat offsets and roadside
 * traveller placement are all deterministic functions of state + time, so
 * the same figures stand in the same places and move in the same rhythm on
 * every machine.
 */

export type Pose = "seated" | "entering" | "exiting" | "hitchhiking" | "standing";

export type OccupantState = {
  seatIndex: number;
  pose: Pose;
  lookYaw: number;
  lookPitch: number;
  emote: number;
  phone: boolean;
};

export type PoseFrame = {
  /** 0–1 blend between the previous and the target pose */
  blend: number;
  /** torso height offset in metres */
  height: number;
  /** 0–1 right arm raise (thumb-out for a lift) */
  armRaise: number;
  /** 0–1 door swing */
  doorOpen: number;
  /** cabin seat offset in metres */
  seatX: number;
  seatZ: number;
};

export const SEAT_POSITIONS: Record<number, { x: number; z: number }> = {
  0: { x: -0.36, z: 0 },
  1: { x: 0.36, z: 0 },
  2: { x: -0.36, z: -0.95 },
  3: { x: 0.36, z: -0.95 },
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function poseBase(pose: Pose, timeMs: number): { height: number; armRaise: number } {
  switch (pose) {
    case "standing":
      return { height: 0.22, armRaise: 0.18 };
    case "hitchhiking":
      // slow beckon — the arm lifts and settles
      return {
        height: 0.22,
        armRaise: 0.72 + Math.sin((timeMs / 900) * Math.PI * 2) * 0.12,
      };
    case "entering":
      return { height: 0.12, armRaise: 0.35 };
    case "exiting":
      return { height: 0.16, armRaise: 0.42 };
    default:
      return { height: 0, armRaise: 0 };
  }
}

/**
 * Pose frame at a moment in a transition. `progress` runs 0 → 1 across the
 * seat change; the door swings open mid-transition and closes at the end.
 */
export function poseFrame(
  state: OccupantState,
  previous: OccupantState | null,
  progress: number,
  timeMs: number,
): PoseFrame {
  const t = clamp01(progress);
  const from = previous ?? state;
  const fromBase = poseBase(from.pose, timeMs);
  const toBase = poseBase(state.pose, timeMs);

  const seatFrom = SEAT_POSITIONS[from.seatIndex] ?? SEAT_POSITIONS[0];
  const seatTo = SEAT_POSITIONS[state.seatIndex] ?? SEAT_POSITIONS[0];

  const changing = from.seatIndex !== state.seatIndex || from.pose !== state.pose;
  // exact endpoints: the door is closed at rest and at the end of a change
  const doorOpen = changing && t > 0 && t < 1 ? Math.sin(t * Math.PI) : 0;

  return {
    blend: t,
    height: lerp(fromBase.height, toBase.height, t),
    armRaise: lerp(fromBase.armRaise, toBase.armRaise, t),
    doorOpen,
    seatX: lerp(seatFrom.x, seatTo.x, t),
    seatZ: lerp(seatFrom.z, seatTo.z, t),
  };
}

/** Hitchhike pose for someone standing at the roadside. */
export function hitchhikePose(timeMs: number): PoseFrame {
  return poseFrame(
    { seatIndex: 0, pose: "hitchhiking", lookYaw: 0, lookPitch: 0, emote: 0, phone: false },
    null,
    1,
    timeMs,
  );
}

export type TravellerSpot = {
  x: number;
  y: number;
  z: number;
  rotation: number;
  distance: number;
  pose: Pose;
  facing: number;
};

export type RoadFrame = {
  x: number;
  y: number;
  z: number;
  tangentX: number;
  tangentZ: number;
  distance: number;
  halfWidth: number;
  isBridge: boolean;
};

/**
 * Roadside travellers — people waiting for a lift, set back from the verge
 * and facing the oncoming road. Deterministic cadence, never on a bridge.
 */
export function roadsideTravellers(frames: RoadFrame[], spacing = 1180): TravellerSpot[] {
  const spots: TravellerSpot[] = [];
  let since = 0;
  let index = 0;
  for (let i = 1; i < frames.length; i++) {
    const step = Math.abs(frames[i].distance - frames[i - 1].distance);
    since += step;
    if (since < spacing) continue;
    const frame = frames[i];
    if (frame.isBridge) continue;
    since = 0;
    index++;
    const side: -1 | 1 = index % 2 === 0 ? 1 : -1;
    const rightX = frame.tangentZ;
    const rightZ = -frame.tangentX;
    const offset = frame.halfWidth + 4.6;
    const yaw = Math.atan2(frame.tangentX, frame.tangentZ);
    spots.push({
      x: frame.x + rightX * side * offset,
      y: frame.y,
      z: frame.z + rightZ * side * offset,
      rotation: yaw,
      distance: frame.distance,
      // one in three waves instead of hailing
      pose: index % 3 === 0 ? "standing" : "hitchhiking",
      facing: yaw + (side > 0 ? -Math.PI / 2 : Math.PI / 2),
    });
  }
  return spots;
}

export function presenceSummary(spots: TravellerSpot[]): { total: number; hailing: number; standing: number } {
  return {
    total: spots.length,
    hailing: spots.filter((s) => s.pose === "hitchhiking").length,
    standing: spots.filter((s) => s.pose === "standing").length,
  };
}
