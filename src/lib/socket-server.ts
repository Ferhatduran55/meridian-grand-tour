import { bus, type ServerNotice } from "@/lib/bus";
import { getLobbyState, type ViewOrigin } from "@/lib/lobby";
import type { TickPacket } from "@/lib/protocol";
import {
  CLIENT_TIMEOUT_MS,
  detectGap,
  encodeFrame,
  HEARTBEAT_MS,
  isStale,
  planInterest,
  SOCKET_PROTOCOL_VERSION,
  tickIsRelevant,
  type DownstreamFrame,
  type InterestPlan,
  type UpstreamFrame,
} from "@/lib/socket";
import type { GeoPoint } from "@/lib/spatial";

/**
 * Authoritative tick socket server.
 *
 * One connection per client. The server owns the sequence numbers, decides
 * which deltas a client is interested in (so a socket client receives only
 * nearby high-frequency state, exactly like an SSE client), scopes the
 * socket to a single player id, and tears everything down on disconnect.
 *
 * Kept on `globalThis` for the same reason as the event bus: route handler
 * bundles are separate instances, and the registry must be shared.
 */

export type SocketConnection = {
  id: string;
  /** the only player this connection may speak for */
  playerId: string | null;
  origin: GeoPoint | null;
  seq: number;
  lastClientFrameAt: number;
  send: (frame: DownstreamFrame) => void;
  close: (reason: string) => void;
};

type ConnectionRegistry = Map<string, SocketConnection>;

const globalForSockets = globalThis as typeof globalThis & {
  __meridianSockets?: ConnectionRegistry;
  __meridianSocketUnsub?: () => void;
};
const connections: ConnectionRegistry = globalForSockets.__meridianSockets ?? new Map();
globalForSockets.__meridianSockets = connections;

export function connectionCount(): number {
  return connections.size;
}

/** Server-side sequencing: every frame a client sees has the next number. */
function nextSeq(connection: SocketConnection): number {
  connection.seq += 1;
  return connection.seq;
}

function safeSend(connection: SocketConnection, frame: DownstreamFrame) {
  try {
    connection.send(frame);
  } catch {
    /* a dead socket is cleaned up by its own abort handler */
  }
}

/**
 * Fan bus events out to every connection, filtered by interest. Ticks are
 * batched by the bus before they reach here, so this is one frame per
 * ~120 ms window per client at most.
 */
function ensureBusBridge(): void {
  if (globalForSockets.__meridianSocketUnsub) return;
  globalForSockets.__meridianSocketUnsub = bus.subscribe((message) => {
    if (connections.size === 0) return;
    const now = Date.now();
    for (const connection of connections.values()) {
      // a client that has gone quiet is closed rather than kept half-alive
      if (now - connection.lastClientFrameAt > CLIENT_TIMEOUT_MS) {
        safeSend(connection, { t: "bye", seq: nextSeq(connection), reason: "client timeout" });
        connection.close("client timeout");
        continue;
      }
      switch (message.event) {
        case "tick": {
          const packet = message.data as TickPacket;
          if (!tickIsRelevant(packet, interestCache.get(connection.id)?.interested ?? new Set(), connection.playerId)) {
            continue;
          }
          safeSend(connection, { t: "tick", seq: nextSeq(connection), packet });
          break;
        }
        case "notice": {
          const notice = message.data as ServerNotice;
          if (notice.kind === "honk" && notice.playerId === connection.playerId) continue;
          safeSend(connection, { t: "notice", seq: nextSeq(connection), notice });
          break;
        }
        case "lobby":
          // lobby snapshots go out on the slower cadence below; a full state
          // push per event would defeat the point of the delta channel
          break;
      }
    }
  });
}

const interestCache = new Map<string, InterestPlan>();

async function refreshInterest(connection: SocketConnection): Promise<void> {
  try {
    const state = await getLobbyState(connection.origin as ViewOrigin);
    const plan = planInterest(state.players, connection.origin);
    interestCache.set(connection.id, plan);
  } catch {
    /* keep the previous plan if the read fails — better than dropping state */
  }
}

/** Recompute every live connection's interest plan (one lobby read). */
async function refreshAllInterest(): Promise<void> {
  if (connections.size === 0) return;
  try {
    const state = await getLobbyState(null);
    for (const connection of connections.values()) {
      interestCache.set(connection.id, planInterest(state.players, connection.origin));
    }
  } catch {
    /* keep previous plans if the read fails */
  }
}

/** Periodic housekeeping: heartbeat, interest refresh, timeout sweep. */
function ensureHousekeeping(): void {
  if ((globalForSockets as { __meridianSocketTimer?: ReturnType<typeof setInterval> }).__meridianSocketTimer) return;
  const timer = setInterval(() => {
    const now = Date.now();
    for (const connection of connections.values()) {
      if (now - connection.lastClientFrameAt > CLIENT_TIMEOUT_MS) {
        safeSend(connection, { t: "bye", seq: nextSeq(connection), reason: "client timeout" });
        connection.close("client timeout");
        continue;
      }
      // a quiet channel still proves liveness in both directions
      safeSend(connection, { t: "ping", seq: nextSeq(connection), serverTime: now });
      void refreshInterest(connection);
    }
  }, HEARTBEAT_MS);
  (globalForSockets as { __meridianSocketTimer?: ReturnType<typeof setInterval> }).__meridianSocketTimer = timer;
}

export type OpenSocketOptions = {
  id: string;
  send: (frame: DownstreamFrame) => void;
  close: (reason: string) => void;
};

export function openSocket(options: OpenSocketOptions): SocketConnection {
  ensureBusBridge();
  ensureHousekeeping();
  const connection: SocketConnection = {
    id: options.id,
    playerId: null,
    origin: null,
    seq: 0,
    lastClientFrameAt: Date.now(),
    send: options.send,
    close: options.close,
  };
  connections.set(connection.id, connection);
  return connection;
}

export function closeSocket(id: string, reason = "closed"): void {
  const connection = connections.get(id);
  if (!connection) return;
  connections.delete(id);
  interestCache.delete(id);
}

/**
 * Handle one validated upstream frame. Returns the frames to send back, so
 * the route handler owns the actual write (and therefore back-pressure).
 */
export async function handleUpstream(
  connection: SocketConnection,
  frame: UpstreamFrame,
): Promise<DownstreamFrame[]> {
  const now = Date.now();
  if (isStale(frame.at, now)) {
    return [{ t: "bye", seq: nextSeq(connection), reason: "frame rejected: stale timestamp" }];
  }
  connection.lastClientFrameAt = now;

  switch (frame.t) {
    case "hello": {
      connection.origin = frame.origin;
      const state = await getLobbyState(connection.origin as ViewOrigin);
      interestCache.set(connection.id, planInterest(state.players, connection.origin));
      return [
        {
          t: "hello",
          seq: nextSeq(connection),
          serverTime: now,
          heartbeatMs: HEARTBEAT_MS,
          interestRadiusKm: 45,
        },
        { t: "baseline", seq: nextSeq(connection), state },
      ];
    }
    case "origin": {
      connection.origin = frame.origin;
      await refreshInterest(connection);
      return [{ t: "helloack", seq: nextSeq(connection), echo: frame.at }];
    }
    case "ping":
      return [{ t: "pong", seq: nextSeq(connection), echo: frame.echo }];
    case "pong":
      return [];
    case "telemetry": {
      // scope check: a connection may only ever publish its own delta
      if (connection.playerId && connection.playerId !== frame.playerId) {
        return [{ t: "bye", seq: nextSeq(connection), reason: "telemetry for another player rejected" }];
      }
      const firstBind = connection.playerId === null;
      connection.playerId = frame.playerId;
      // A newly bound publisher changes who is "nearby" for everyone else, so
      // every connection's interest plan is recomputed before the delta is
      // fanned out — otherwise peers keep a stale view of the world.
      if (firstBind) await refreshAllInterest();
      bus.publish("tick", frame.packet);
      return [];
    }
  }
}

export function interestFor(id: string): InterestPlan | undefined {
  return interestCache.get(id);
}

export { detectGap, encodeFrame, SOCKET_PROTOCOL_VERSION };
