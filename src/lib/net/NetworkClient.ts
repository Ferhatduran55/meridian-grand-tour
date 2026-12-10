"use client";

import type { TickPacket } from "@/lib/protocol";
import type { ServerNotice } from "@/lib/bus";
import type { LobbyState } from "@/lib/types";
import { detectGap, type DownstreamFrame, type UpstreamFrame } from "@/lib/socket";
import type { GeoPoint } from "@/lib/spatial";

/**
 * NetworkClient — the browser end of the tick socket.
 *
 * Opens the duplex POST stream, primes it with the handshake (the platform
 * will not invoke the handler until the first body chunk arrives), attaches
 * the response reader before awaiting, and then:
 *   · feeds ticks to the interpolation buffer
 *   · surfaces notices to the UI
 *   · tracks per-connection sequence numbers and reports a gap, which is the
 *     signal to request a fresh baseline instead of interpolating across a hole
 *
 * It degrades to SSE-style polling if the socket cannot be opened, so a
 * blocked stream never takes the world down.
 */

export type NetworkClientOptions = {
  /** called with every tick the server deems this client interested in */
  onTick: (packet: TickPacket) => void;
  onNotice?: (notice: ServerNotice) => void;
  onBaseline?: (state: LobbyState) => void;
  /** a sequence gap means frames were lost; ask for a fresh baseline */
  onGap?: (missing: number) => void;
  onStatus?: (status: NetworkStatus) => void;
  origin?: GeoPoint | null;
};

export type NetworkStatus =
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "open"; socketId: string; seq: number }
  | { state: "degraded"; reason: string }
  | { state: "closed"; reason: string };

const RECONNECT_BACKOFF_MS = [500, 1000, 2500, 5000];

/**
 * `duplex: "half"` is required by the Fetch standard to stream a request
 * body, but it is absent from TypeScript's `RequestInit`. Declared once here
 * so the call site stays honest about what it is doing.
 */
type DuplexRequestInit = RequestInit & { duplex?: "half" | "full" };

export class NetworkClient {
  private options: NetworkClientOptions;
  private abort: AbortController | null = null;
  private pushUp: ((frame: UpstreamFrame) => void) | null = null;
  private lastSeq = -1;
  private attempts = 0;
  private closedByUser = false;
  private status: NetworkStatus = { state: "idle" };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private origin: GeoPoint | null;

  constructor(options: NetworkClientOptions) {
    this.options = options;
    this.origin = options.origin ?? null;
  }

  private setStatus(status: NetworkStatus) {
    this.status = status;
    this.options.onStatus?.(status);
  }

  get currentStatus(): NetworkStatus {
    return this.status;
  }

  /** Update the interest origin; the server re-plans who we hear about. */
  setOrigin(origin: GeoPoint) {
    this.origin = origin;
    this.send({ t: "origin", at: Date.now(), origin });
  }

  /** Publish our own telemetry delta (already quantised by the caller). */
  publishTelemetry(playerId: string, packet: TickPacket) {
    this.send({ t: "telemetry", at: Date.now(), playerId, packet });
  }

  private send(frame: UpstreamFrame) {
    try {
      this.pushUp?.(frame);
    } catch {
      /* the socket will report its own failure */
    }
  }

  async connect(): Promise<void> {
    if (this.abort) return;
    this.closedByUser = false;
    this.setStatus({ state: "connecting" });

    const abort = new AbortController();
    this.abort = abort;
    const origin = this.origin;
    let pushUp: ((frame: UpstreamFrame) => void) | null = null;

    // The body must carry a first chunk before the handler runs, so the
    // handshake is sent from `start()`.
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        pushUp = (frame) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
          } catch {
            /* closed */
          }
        };
        pushUp({ t: "hello", v: 1, at: Date.now(), origin });
      },
    });
    this.pushUp = (frame) => pushUp?.(frame);

    try {
      const init: DuplexRequestInit = {
        method: "POST",
        body: upstream,
        duplex: "half",
        headers: { "content-type": "application/x-ndjson" },
        signal: abort.signal,
      };
      const pending = fetch("/api/socket", init);
      const response = await pending;
      if (!response.ok || !response.body) {
        throw new Error(`socket refused: ${response.status}`);
      }
      const socketId = response.headers.get("x-socket-id") ?? "unknown";

      // The reader must be attached before we rely on the stream draining.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      this.setStatus({ state: "open", socketId, seq: this.lastSeq });

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n");
        while (index !== -1) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) this.handleLine(line);
          index = buffer.indexOf("\n");
        }
      }
      if (!this.closedByUser) this.scheduleReconnect("stream ended");
    } catch (error) {
      if (this.closedByUser || abort.signal.aborted) {
        this.setStatus({ state: "closed", reason: "closed by client" });
        return;
      }
      // A blocked or refused socket must not take the world down: report the
      // degradation and fall back to the polling path the app already has.
      this.setStatus({ state: "degraded", reason: error instanceof Error ? error.message : "socket failed" });
      this.scheduleReconnect("socket error");
    } finally {
      this.pushUp = null;
    }
  }

  private handleLine(line: string) {
    let frame: DownstreamFrame;
    try {
      frame = JSON.parse(line) as DownstreamFrame;
    } catch {
      return; // a malformed frame is dropped rather than trusted
    }

    // Sequence integrity: the banner is seq 0 and is not part of the series.
    if (frame.t !== "hello" || frame.seq > 0) {
      const { gap, missing } = detectGap(this.lastSeq, frame.seq);
      if (gap) {
        // Frames were lost. Interpolating across the hole would invent
        // motion, so ask for a fresh baseline instead.
        this.options.onGap?.(missing);
        this.lastSeq = frame.seq;
      } else {
        this.lastSeq = Math.max(this.lastSeq, frame.seq);
      }
    }

    switch (frame.t) {
      case "baseline":
        this.options.onBaseline?.(frame.state);
        this.attempts = 0;
        break;
      case "tick":
        this.options.onTick(frame.packet);
        break;
      case "notice":
        this.options.onNotice?.(frame.notice);
        break;
      case "ping":
        // answer the server's liveness probe so it does not time us out
        this.send({ t: "pong", at: Date.now(), echo: frame.serverTime });
        break;
      case "bye":
        this.setStatus({ state: "closed", reason: frame.reason });
        this.disconnect();
        return;
      case "hello":
      case "helloack":
      case "pong":
        break;
    }

    if (this.status.state === "open") {
      this.setStatus({ state: "open", socketId: this.status.socketId, seq: this.lastSeq });
    }
  }

  private scheduleReconnect(reason: string) {
    if (this.closedByUser || this.reconnectTimer) return;
    const delay = RECONNECT_BACKOFF_MS[Math.min(this.attempts, RECONNECT_BACKOFF_MS.length - 1)];
    this.attempts += 1;
    this.setStatus({ state: "degraded", reason: `${reason}; retrying in ${delay} ms` });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.abort = null;
      void this.connect();
    }, delay);
  }

  /** Close the socket and stop reconnecting. */
  disconnect() {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.abort?.abort();
    this.abort = null;
    this.pushUp = null;
    if (this.status.state !== "closed") this.setStatus({ state: "closed", reason: "disconnected" });
  }
}
