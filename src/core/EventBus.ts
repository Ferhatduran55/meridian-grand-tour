import type {
  CarSyncState,
  FloatingOriginDelta,
  HornEventPayload,
  OccupantIKState,
  PhoneTogglePayload,
  RoomLobbyState,
  SimulationSettingsState,
  VehicleTelemetry,
  WorldChunkPayload,
} from "@/contracts";

export interface SimulationEventMap {
  "telemetry:update": VehicleTelemetry;
  "world:chunkReady": WorldChunkPayload;
  "world:chunkUnloaded": { chunkKey: string };
  "world:originShifted": FloatingOriginDelta;
  "vehicle:horn": HornEventPayload;
  "phone:toggle": PhoneTogglePayload;
  "carsync:update": CarSyncState;
  "settings:changed": SimulationSettingsState;
  "room:update": RoomLobbyState;
  "avatar:ikUpdate": OccupantIKState;
}

export type SimulationEventKey = keyof SimulationEventMap;
export type EventHandler<K extends SimulationEventKey> = (payload: SimulationEventMap[K]) => void;

/**
 * Lightweight, strongly-typed publish/subscribe event bus.
 * Enables all cartridges (Vehicle, Traffic, World, Avatar, Phone, Audio, Network)
 * to communicate strictly via contracts without direct cross-module imports.
 */
export class TypedEventBus {
  private listeners = new Map<SimulationEventKey, Set<(payload: never) => void>>();

  on<K extends SimulationEventKey>(event: K, handler: EventHandler<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as (payload: never) => void);
    return () => this.off(event, handler);
  }

  once<K extends SimulationEventKey>(event: K, handler: EventHandler<K>): () => void {
    const unsub = this.on(event, (payload) => {
      unsub();
      handler(payload);
    });
    return unsub;
  }

  off<K extends SimulationEventKey>(event: K, handler: EventHandler<K>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler as (payload: never) => void);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  emit<K extends SimulationEventKey>(event: K, payload: SimulationEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const handler of Array.from(set)) {
      (handler as EventHandler<K>)(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export const EventBus = new TypedEventBus();
