/**
 * Session policy — who gets which seat, who is still here, and how fast a
 * driver may change identity. Pure and deterministic so the rules can be
 * tested exhaustively and the server and client never disagree.
 */

export type SeatClaimInput = {
  /** the seat the traveller asked for, if any */
  requested?: number;
  /** seat indexes already occupied */
  taken: number[];
  /** claiming as the room host */
  isHost?: boolean;
};

export type SeatClaimResult = {
  granted: number | null;
  reason: "requested" | "fallback" | "host-priority" | "full";
  occupants: number;
};

/** Seat order used when falling back: driver first, then the front seat. */
export const SEAT_PRIORITY = [0, 1, 2, 3];

export function claimSeat(input: SeatClaimInput): SeatClaimResult {
  const taken = new Set(input.taken.filter((seat) => seat >= 0 && seat <= 3));
  const occupants = taken.size;

  if (input.requested !== undefined && !taken.has(input.requested)) {
    // the driver's seat is only handed out when it is asked for or claimed
    // as the host — never silently awarded to a passenger
    if (input.requested !== 0 || input.isHost) {
      return { granted: input.requested, reason: "requested", occupants };
    }
    return { granted: input.requested, reason: "host-priority", occupants };
  }

  for (const seat of SEAT_PRIORITY) {
    if (!taken.has(seat)) {
      if (seat === 0 && !input.isHost) continue;
      return { granted: seat, reason: "fallback", occupants };
    }
  }

  // last resort: an unhosted driver's seat goes to whoever is left
  if (!taken.has(0)) return { granted: 0, reason: "host-priority", occupants };
  return { granted: null, reason: "full", occupants };
}

/* ------------------------------------------------------------------ */
/* Stale presence                                                      */
/* ------------------------------------------------------------------ */

export const STALE_TTL_MS = 3 * 60 * 1000;
export const EMPTY_ROOM_TTL_MS = 90 * 1000;

export type ReapCandidate = {
  kind: "player" | "room" | "request";
  id: string;
  reason: "idle-player" | "empty-room" | "orphaned-request";
};

export function isStale(updatedAt: number, now = Date.now(), ttlMs = STALE_TTL_MS): boolean {
  return now - updatedAt > ttlMs;
}

export function reapPlan(
  input: {
    players: { id: string; updatedAt: number; isLocal: boolean; isNpc: boolean }[];
    rooms: { id: string; seatCount: number; updatedAt: number }[];
    requests: { id: string; roomId: string }[];
  },
  now = Date.now(),
): ReapCandidate[] {
  const plan: ReapCandidate[] = [];
  const aliveRooms = new Set(input.rooms.filter((room) => room.seatCount > 0).map((room) => room.id));

  for (const player of input.players) {
    // The local driver and the seeded world travellers are fixtures, not
    // sessions — reaping applies to people who came and went.
    if (player.isLocal || player.isNpc) continue;
    if (isStale(player.updatedAt, now)) {
      plan.push({ kind: "player", id: player.id, reason: "idle-player" });
    }
  }

  for (const room of input.rooms) {
    const empty = room.seatCount === 0;
    const expired = now - room.updatedAt > EMPTY_ROOM_TTL_MS;
    if (empty && expired) {
      plan.push({ kind: "room", id: room.id, reason: "empty-room" });
    }
  }

  for (const request of input.requests) {
    if (!aliveRooms.has(request.roomId)) {
      plan.push({ kind: "request", id: request.id, reason: "orphaned-request" });
    }
  }

  return plan;
}

/* ------------------------------------------------------------------ */
/* Profile switching budget                                            */
/* ------------------------------------------------------------------ */

export const SWITCH_WINDOW_MS = 60 * 1000;
export const SWITCH_BUDGET = 4;

export function profileSwitchAllowed(
  recentSwitches: number[],
  now = Date.now(),
): { allowed: boolean; retryInSeconds: number; used: number } {
  const recent = recentSwitches.filter((at) => now - at < SWITCH_WINDOW_MS);
  if (recent.length < SWITCH_BUDGET) {
    return { allowed: true, retryInSeconds: 0, used: recent.length };
  }
  const oldest = Math.min(...recent);
  return {
    allowed: false,
    retryInSeconds: Math.max(1, Math.ceil((SWITCH_WINDOW_MS - (now - oldest)) / 1000)),
    used: recent.length,
  };
}

export function sessionSummary(input: {
  players: { id: string; updatedAt: number; isLocal: boolean; isNpc: boolean }[];
  rooms: { id: string; seatCount: number; updatedAt: number }[];
  requests: { id: string; roomId: string }[];
}, now = Date.now()) {
  const plan = reapPlan(input, now);
  return {
    players: input.players.length,
    stale: plan.filter((entry) => entry.kind === "player").length,
    rooms: input.rooms.length,
    emptyRooms: plan.filter((entry) => entry.kind === "room").length,
    openRequests: input.requests.length,
    orphanedRequests: plan.filter((entry) => entry.kind === "request").length,
    reapCandidates: plan.length,
  };
}
