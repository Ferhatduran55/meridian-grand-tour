/**
 * Social presence — what everyone is doing, and how a journey is felt by
 * the people who shared it. Pure, so the status lines, the reaction
 * vocabulary and the roadside wave rules read the same everywhere.
 */

export type OccupantStatus = {
  seatIndex: number;
  pose: "seated" | "entering" | "exiting" | "hitchhiking" | "standing";
  phone: boolean;
  emote: number;
  speedKmh: number;
};

export const REACTIONS = [
  { id: "loved", label: "Loved it", note: "the good kind of tired" },
  { id: "scenic", label: "Scenic", note: "worth the detour" },
  { id: "quick", label: "Quick", note: "they made good time" },
  { id: "wild", label: "Wild", note: "ask them about that corner" },
  { id: "cosy", label: "Cosy", note: "slow roads, good company" },
] as const;

export type ReactionId = (typeof REACTIONS)[number]["id"];

export function isReaction(id: string): id is ReactionId {
  return REACTIONS.some((reaction) => reaction.id === id);
}

export function reactionLabel(id: string): string {
  return REACTIONS.find((reaction) => reaction.id === id)?.label ?? "Noted";
}

export function reactionNote(id: string): string {
  return REACTIONS.find((reaction) => reaction.id === id)?.note ?? "";
}

/** Natural-language status for someone in the cabin. */
export function statusMessage(status: OccupantStatus): string {
  if (status.pose === "hitchhiking") return "waiting for a lift";
  if (status.pose === "entering") return "climbing in";
  if (status.pose === "exiting") return "stepping out";
  if (status.emote === 1) return "waving";
  if (status.emote === 2) return "nodding";
  if (status.emote === 5) return "giving a thumbs up";
  if (status.phone) return "on their phone";
  if (status.speedKmh > 4) return status.seatIndex === 0 ? "driving" : "riding along";
  return status.seatIndex === 0 ? "at the wheel, stopped" : "along for the ride";
}

export type WaveReply = {
  reply: boolean;
  gesture: string;
  reason: string;
  /** how long before they will wave again, ms */
  cooldownMs: number;
};

/**
 * A traveller at the verge waves back when you wave at them — once they
 * are close enough to see, and not more often than every few seconds.
 */
export function waveReply(distanceM: number, waved: boolean, sinceLastWaveMs: number): WaveReply {
  const cooldownMs = 2600;
  if (!waved) return { reply: false, gesture: "idle", reason: "no wave", cooldownMs };
  if (distanceM > 70) return { reply: false, gesture: "idle", reason: "too far to notice", cooldownMs };
  if (sinceLastWaveMs < cooldownMs) {
    return { reply: false, gesture: "idle", reason: "still waving back", cooldownMs: cooldownMs - sinceLastWaveMs };
  }
  return { reply: true, gesture: "wave", reason: "they saw you", cooldownMs };
}

export type PresenceLine = {
  label: string;
  detail: string;
};

/** One line describing where someone is and what they are up to. */
export function presenceLine(input: {
  handle: string;
  distanceKm: number;
  speedKmh: number;
  phone: boolean;
  seatIndex: number | null;
}): PresenceLine {
  const where = input.distanceKm < 0.2 ? "nearby" : `${input.distanceKm.toFixed(1)} km away`;
  const what = input.phone
    ? "on their phone"
    : input.seatIndex === 0
      ? "driving"
      : input.seatIndex !== null
        ? "riding along"
        : "on foot";
  return {
    label: `${input.handle} · ${where}`,
    detail: `${what} · ${Math.round(input.speedKmh)} km/h`,
  };
}

export function reactionTally(kinds: string[]): Record<string, number> {
  const tally: Record<string, number> = {};
  for (const kind of kinds) {
    if (!isReaction(kind)) continue;
    tally[kind] = (tally[kind] ?? 0) + 1;
  }
  return tally;
}

export function socialSummary(input: {
  reactions: string[];
  occupants: number;
  travellers: number;
  waves: number;
}) {
  const tally = reactionTally(input.reactions);
  const favourite = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
  return {
    occupants: input.occupants,
    travellers: input.travellers,
    waves: input.waves,
    reactions: tally,
    reactionCount: input.reactions.filter((kind) => isReaction(kind)).length,
    favourite: favourite ? { id: favourite[0], label: reactionLabel(favourite[0]), count: favourite[1] } : null,
  };
}
