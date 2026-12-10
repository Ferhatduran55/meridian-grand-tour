import { batchTicks, BATCH_WINDOW_MS } from "@/lib/transport";
import type { TickPacket } from "@/lib/protocol";
import type { ReactionFeedItem } from "@/lib/reaction-feed";

/**
 * In-process event bus shared by the action dispatcher and the SSE stream.
 * Kept on `globalThis` so every route handler bundle sees the same instance
 * across hot reloads and worker boundaries in the Node server runtime.
 */

export type ServerNotice =
  | {
      kind: "ride-request";
      toPlayerId: string | null;
      roomId: string;
      fromHandle: string;
      message: string;
    }
  | {
      kind: "ride-response";
      toPlayerId: string | null;
      roomId: string;
      accepted: boolean;
      seatIndex: number;
    }
  | { kind: "seat-change"; roomId: string; seatIndex: number; handle: string | null }
  | { kind: "media"; roomId: string; title: string | null; playing: boolean }
  | { kind: "room-closed"; roomId: string }
  | { kind: "reaction"; item: ReactionFeedItem }
  | {
      kind: "honk";
      playerId: string;
      latitude: number;
      longitude: number;
      on: boolean;
      vehicle: string;
    };

export type BusEvent = { event: "notice" | "lobby" | "tick"; data: unknown; at: number };

type Listener = (message: BusEvent) => void;

class EventBus {
  private listeners = new Set<Listener>();
  private pendingTicks: TickPacket[] = [];
  private tickTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: BusEvent["event"], data: unknown) {
    // Ticks are coalesced: ten players updating in the same window leave in
    // one frame carrying one delta each, instead of ten separate frames.
    if (event === "tick") {
      this.pendingTicks.push(data as TickPacket);
      if (this.tickTimer === null) {
        this.tickTimer = setTimeout(() => {
          this.tickTimer = null;
          const merged = batchTicks(this.pendingTicks);
          this.pendingTicks = [];
          if (merged.players > 0) this.emit("tick", merged);
        }, BATCH_WINDOW_MS);
      }
      return;
    }
    this.emit(event, data);
  }

  private emit(event: BusEvent["event"], data: unknown) {
    const message: BusEvent = { event, data, at: Date.now() };
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch {
        /* a broken subscriber must never break the dispatcher */
      }
    }
  }

  publishNotice(notice: ServerNotice) {
    this.publish("notice", notice);
  }

  get subscriberCount() {
    return this.listeners.size;
  }
}

const globalForBus = globalThis as typeof globalThis & { __meridianBus?: EventBus };

export const bus = globalForBus.__meridianBus ?? new EventBus();
globalForBus.__meridianBus = bus;
