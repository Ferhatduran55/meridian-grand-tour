/**
 * Roadside pickups — the loop between a traveller with their thumb out and
 * an empty seat in your car. Eligibility, seat assignment, the boarding
 * timeline and who they turn out to be are all pure and deterministic, so
 * the same person is waiting at the same spot for every driver, and the
 * rules can be tested without a browser.
 */

import type { AvatarSpec } from "@/lib/types";
import { claimSeat } from "@/lib/session";
import { poseFrame, type OccupantState, type Pose } from "@/lib/presence";

export const PICKUP_MAX_DISTANCE_M = 26;
export const PICKUP_MAX_SPEED_KMH = 12;
export const PICKUP_COOLDOWN_MS = 4000;
export const BOARDING_MS = 2900;
/** One passenger, with their kit, is worth this much on the scales. */
export const PASSENGER_MASS_KG = 78;
export const MAX_PASSENGERS = 3;

export type PickupRequest = {
  /** metres from the car to the traveller */
  distanceM: number;
  speedKmh: number;
  /** is this traveller actually hailing, rather than just standing there */
  hailing: boolean;
  /** seats already taken, including the driver */
  takenSeats: number[];
  /** ms since the last pickup attempt */
  sinceLastMs: number;
};

export type PickupDecision =
  | { allowed: true; seatIndex: number; reason: "seat free" }
  | { allowed: false; seatIndex: null; reason: string };

/**
 * Can this traveller be given a lift? Every refusal says why, in words a
 * driver would understand — the same policy that seats remote players.
 */
export function canPickUp(request: PickupRequest): PickupDecision {
  if (!request.hailing) {
    return { allowed: false, seatIndex: null, reason: "they are not asking for a lift" };
  }
  if (request.distanceM > PICKUP_MAX_DISTANCE_M) {
    return {
      allowed: false,
      seatIndex: null,
      reason: `too far — pull in within ${PICKUP_MAX_DISTANCE_M} m`,
    };
  }
  if (request.speedKmh > PICKUP_MAX_SPEED_KMH) {
    return {
      allowed: false,
      seatIndex: null,
      reason: `slow to under ${PICKUP_MAX_SPEED_KMH} km/h`,
    };
  }
  if (request.sinceLastMs < PICKUP_COOLDOWN_MS) {
    return { allowed: false, seatIndex: null, reason: "give the last one a moment" };
  }
  // The driver's seat is never handed to a hitchhiker.
  const claim = claimSeat({ taken: request.takenSeats, isHost: false });
  if (claim.granted === null || claim.granted === 0) {
    return { allowed: false, seatIndex: null, reason: "the car is full" };
  }
  return { allowed: true, seatIndex: claim.granted, reason: "seat free" };
}

const FIRST_NAMES = [
  "Nour", "Elias", "Sanne", "Tobias", "Amara", "Joon", "Petra", "Idris",
  "Lena", "Rafael", "Yuki", "Marek", "Aisha", "Cato", "Bram", "Ilse",
];
const SURNAMES = [
  "Vance", "Okafor", "Lindqvist", "Moreau", "Tanaka", "Brennan", "Haddad",
  "Sørensen", "Castillo", "Nakamura", "Whitlock", "Ferrão", "Bakker", "Novak",
];
const SKINS = ["#F3D3B8", "#E8B891", "#C98F63", "#A9714B", "#8D5A3B", "#603B28"];
const EYES = ["#4A3728", "#3D5A48", "#5C4A6B", "#2F3B44"];
const HAIRS = ["crop", "fade", "shaggy", "long-waves", "locs", "braided"];
const OUTFITS = ["canvas-parka", "wool-crew", "denim-trucker", "rally-gilet", "tech-anorak"];
const HATS = ["none", "cap", "beanie", "bucket"];
const PRONOUNS = ["they/them", "she/her", "he/him"];
/** Where they were heading — printed in the cabin and the toast. */
const DESTINATIONS = [
  "the harbour", "a pass over the ridge", "the next town", "a camp by the water",
  "a bus that never came", "the coast road", "a job at the quarry", "home",
];

function pick<T>(list: readonly T[], index: number, salt: number): T {
  return list[(index * 7 + salt * 13) % list.length];
}

/** Deterministic identity: the same traveller every time you drive past. */
export function travellerIdentity(spotIndex: number): { handle: string; avatar: AvatarSpec; destination: string } {
  const first = pick(FIRST_NAMES, spotIndex, 1);
  const last = pick(SURNAMES, spotIndex, 2);
  return {
    handle: `${first} ${last}`,
    destination: pick(DESTINATIONS, spotIndex, 5),
    avatar: {
      name: `${first} ${last}`,
      age: 19 + ((spotIndex * 11) % 44),
      pronouns: pick(PRONOUNS, spotIndex, 3),
      skin: pick(SKINS, spotIndex, 4),
      eyes: pick(EYES, spotIndex, 6),
      hair: pick(HAIRS, spotIndex, 7),
      facialHair: spotIndex % 3 === 0 ? "stubble" : "none",
      glasses: spotIndex % 4 === 1,
      hat: pick(HATS, spotIndex, 8),
      outfit: pick(OUTFITS, spotIndex, 9),
    },
  };
}

export type BoardingPhase = {
  /** 0–1 through the whole boarding sequence */
  progress: number;
  phase: "walking" | "door" | "entering" | "seated";
  pose: Pose;
  /** 0–1 how far the door is open */
  doorOpen: number;
  /** cabin-space offset for the occupant while they climb in */
  seatX: number;
  seatZ: number;
};

/**
 * The boarding sequence: they walk to the door, it swings, they climb in
 * and settle. Reuses the presence pose model so a picked-up passenger and
 * a player changing seat move the same way.
 */
export function boardingPhase(elapsedMs: number, seatIndex: number): BoardingPhase {
  const progress = Math.max(0, Math.min(1, elapsedMs / BOARDING_MS));
  const phase: BoardingPhase["phase"] =
    progress < 0.3 ? "walking" : progress < 0.55 ? "door" : progress < 1 ? "entering" : "seated";
  const pose: Pose = phase === "seated" ? "seated" : phase === "walking" ? "standing" : "entering";

  const outside: OccupantState = { seatIndex, pose, lookYaw: 0, lookPitch: 0, emote: 0, phone: false };
  const inside: OccupantState = { ...outside, pose: "seated" };
  const frame = poseFrame(inside, outside, progress, elapsedMs);

  return {
    progress,
    phase,
    pose,
    doorOpen: phase === "walking" ? 0 : frame.doorOpen,
    seatX: frame.seatX,
    seatZ: frame.seatZ,
  };
}

export function gratitudeLine(handle: string, destination: string): string {
  return `${handle} climbs in — heading for ${destination}`;
}

export function farewellLine(handle: string): string {
  return `${handle} thanks you and steps out`;
}

/** Ballast from the people you have picked up. */
export function passengerMassKg(count: number): number {
  return Math.max(0, Math.min(MAX_PASSENGERS, Math.round(count))) * PASSENGER_MASS_KG;
}

export function pickupSummary(input: {
  distanceM: number;
  speedKmh: number;
  hailing: boolean;
  takenSeats: number[];
  sinceLastMs: number;
  passengers: number;
  spotIndex: number;
}) {
  const decision = canPickUp(input);
  const identity = travellerIdentity(input.spotIndex);
  return {
    decision,
    traveller: identity,
    limits: {
      distanceM: PICKUP_MAX_DISTANCE_M,
      speedKmh: PICKUP_MAX_SPEED_KMH,
      cooldownMs: PICKUP_COOLDOWN_MS,
      boardingMs: BOARDING_MS,
    },
    ballastKg: passengerMassKg(input.passengers),
    timeline: [0, 700, 1400, 2200, BOARDING_MS, BOARDING_MS + 500].map((ms) => ({
      ms,
      ...boardingPhase(ms, decision.seatIndex ?? 1),
    })),
  };
}
