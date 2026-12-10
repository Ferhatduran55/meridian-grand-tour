/**
 * The tick socket — a real duplex channel for world state.
 *
 * Framing is newline-delimited JSON both ways, each frame carrying a monotonically
 * increasing sequence number so a dropped frame can be detected rather than
 * silently interpolated over. The wire contract is the *existing* one:
 * downstream frames are `TickPacket`, `ServerNotice` and lobby snapshots;
 * upstream frames are client commands. `EntityInterp` consumes ticks unchanged.
 *
 * Pure functions here are shared by the server (to frame and sequence) and
 * the client (to validate and detect gaps), and are testable without a socket.
 */

import type { TickPacket } from "@/lib/protocol";
import type { ServerNotice } from "@/lib/bus";
import { interestView, type GeoPoint } from "@/lib/spatial";
import type { LobbyState, PlayerRecord } from "@/lib/types";

/** Maximum age of an upstream client frame, to reject replayed/stale writes. */
export const MAX_FRAME_AGE_MS = 30_000;
/** Heartbeat cadence — a quiet channel still proves it is alive. */
export const HEARTBEAT_MS = 12_000;
/** How long a client may stay silent before the server closes the socket. */
export const CLIENT_TIMEOUT_MS = 45_000;

/* ------------------------------------------------------------------ */
/* Wire frame types                                                    */
/* ------------------------------------------------------------------ */

export type DownstreamFrame =
  | { t: "hello"; seq: number; serverTime: number; heartbeatMs: number; interestRadiusKm: number }
  | { t: "baseline"; seq: number; state: LobbyState }
  | { t: "tick"; seq: number; packet: TickPacket }
  | { t: "notice"; seq: number; notice: ServerNotice }
  | { t: "helloack"; seq: number; echo: number }
  | { t: "pong"; seq: number; echo: number }
  | { t: "ping"; seq: number; serverTime: number }
  | { t: "bye"; seq: number; reason: string };

export type UpstreamFrame =
  | { t: "hello"; v: number; at: number; origin: GeoPoint | null }
  | { t: "origin"; at: number; origin: GeoPoint }
  | { t: "ping"; at: number; echo: number }
  | { t: "pong"; at: number; echo: number }
  | { t: "telemetry"; at: number; playerId: string; packet: TickPacket };

export type ParsedUpstream =
  | { ok: true; frame: UpstreamFrame }
  | { ok: false; error: string };

export const SOCKET_PROTOCOL_VERSION = 1;

/* ------------------------------------------------------------------ */
/* Framing                                                             */
/* ------------------------------------------------------------------ */

/**
 * Incremental line framer: feed it chunks, get whole frames out. Keeps a
 * partial tail so a frame split across TCP packets is not lost.
 */
export class LineFramer {
  private buffer = "";
  private decoder = new TextDecoder();

  push(chunk: Uint8Array | string): string[] {
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    const lines: string[] = [];
    let index = this.buffer.indexOf("\n");
    while (index !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) lines.push(line);
      index = this.buffer.indexOf("\n");
    }
    return lines;
  }

  /** Anything left unterminated when the stream closes. */
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest || null;
  }
}

export function encodeFrame(frame: DownstreamFrame | UpstreamFrame): string {
  return `${JSON.stringify(frame)}\n`;
}

/* ------------------------------------------------------------------ */
/* Sequence integrity                                                  */
/* ------------------------------------------------------------------ */

/**
 * Detect a gap. Sequence numbers are per-connection and strictly
 * increasing; a skip means frames were dropped and the client must ask for
 * a fresh baseline rather than interpolate across the hole.
 */
export function detectGap(lastSeq: number, seq: number): { gap: boolean; missing: number } {
  if (seq <= lastSeq) return { gap: false, missing: 0 };
  const missing = seq - lastSeq - 1;
  return { gap: missing > 0, missing };
}

/* ------------------------------------------------------------------ */
/* Upstream validation                                                 */
/* ------------------------------------------------------------------ */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseUpstream(raw: string, now = Date.now()): ParsedUpstream {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: "malformed json" };
  }
  if (typeof value !== "object" || value === null) return { ok: false, error: "not an object" };
  const frame = value as Record<string, unknown>;
  if (typeof frame.t !== "string") return { ok: false, error: "missing frame type" };

  switch (frame.t) {
    case "hello": {
      if (frame.v !== SOCKET_PROTOCOL_VERSION) {
        return { ok: false, error: `unsupported protocol version ${String(frame.v)}` };
      }
      return {
        ok: true,
        frame: {
          t: "hello",
          v: SOCKET_PROTOCOL_VERSION,
          at: finite(frame.at, now),
          origin: isGeoPoint(frame.origin) ? (frame.origin as GeoPoint) : null,
        },
      };
    }
    case "origin": {
      if (!isGeoPoint(frame.origin)) return { ok: false, error: "origin needs lat and lon" };
      const origin = frame.origin as GeoPoint;
      if (Math.abs(origin.latitude) > 90 || Math.abs(origin.longitude) > 180) {
        return { ok: false, error: "origin out of range" };
      }
      return { ok: true, frame: { t: "origin", at: finite(frame.at, now), origin } };
    }
    case "ping":
    case "pong":
      return { ok: true, frame: { t: frame.t, at: finite(frame.at, now), echo: finite(frame.echo, 0) } };
    case "telemetry": {
      if (typeof frame.playerId !== "string" || !UUID.test(frame.playerId)) {
        return { ok: false, error: "telemetry needs a valid playerId" };
      }
      const packet = frame.packet as Partial<TickPacket> | undefined;
      if (!packet || typeof packet !== "object" || typeof packet.d !== "object" || packet.d === null) {
        return { ok: false, error: "telemetry needs a tick packet" };
      }
      // the socket is scoped to one player: a client may only speak for itself
      const ids = Object.keys(packet.d);
      if (ids.length !== 1 || ids[0] !== frame.playerId) {
        return { ok: false, error: "telemetry packet must contain exactly the sender's own delta" };
      }
      const delta = packet.d[ids[0]];
      if (!delta || typeof delta.m !== "number" || !Array.isArray(delta.v)) {
        return { ok: false, error: "malformed delta frame" };
      }
      return {
        ok: true,
        frame: {
          t: "telemetry",
          at: finite(frame.at, now),
          playerId: frame.playerId,
          packet: { t: finite(packet.t, now), d: { [ids[0]]: { m: delta.m, v: delta.v.map((n) => Number(n) || 0) } } },
        },
      };
    }
    default:
      return { ok: false, error: `unknown frame type ${frame.t}` };
  }
}

function finite(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function isGeoPoint(value: unknown): value is GeoPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude));
}

/** Reject frames stamped too far in the past or future (replay / clock abuse). */
export function isStale(at: number, now = Date.now(), tolerance = MAX_FRAME_AGE_MS): boolean {
  return Math.abs(now - at) > tolerance;
}

/* ------------------------------------------------------------------ */
/* Interest management on the socket                                   */
/* ------------------------------------------------------------------ */

export type InterestPlan = {
  /** player ids whose deltas should reach this client */
  interested: Set<string>;
  /** count of players trimmed to lightweight metadata */
  coarse: number;
};

/**
 * Which players this connection cares about, given its origin. Reuses the
 * spatial interest view so a socket client and an SSE client see the same
 * world. A null origin means "interested in everything nearby" and defers
 * to the default radius.
 */
export function planInterest(players: PlayerRecord[], origin: GeoPoint | null): InterestPlan {
  const view = interestView(players, origin);
  return {
    interested: new Set(view.nearby.map((entry) => entry.player.id)),
    coarse: view.distant.length,
  };
}

/**
 * Should this tick frame be delivered to this connection?
 *
 * A client's own delta is deliberately included: the sender's authoritative
 * server copy is the reference its interpolation buffer reconciles against,
 * and suppressing it would leave the client unable to confirm its writes.
 */
export function tickIsRelevant(
  packet: TickPacket,
  interested: Set<string>,
  selfId: string | null,
): boolean {
  for (const playerId of Object.keys(packet.d)) {
    if (playerId === selfId) return true;
    if (interested.has(playerId)) return true;
  }
  return false;
}
