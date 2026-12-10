import type {
  AvatarConfig,
  CarSyncState,
  FloatingOriginDelta,
  HitchhikeRequest,
  OccupantIKState,
  RoomLobbyState,
  VehicleTelemetry,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";

export type NetworkConnectionMode = "solo" | "connecting" | "online";

export interface RemotePeerVehicle {
  peerId: string;
  position: { x: number; y: number; z: number };
  headingRad: number;
  speedKmh: number;
  updatedAtMs: number;
}

export interface MultiplayerClientOptions {
  wsUrl?: string;
  peerId: string;
  displayName: string;
  maxReconnectAttempts?: number;
}

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];

/**
 * Multiplayer & CarSync Room Client ("Vehicle-as-a-Room").
 * - Supports Local Solo / Offline Loopback Mode seamlessly when no WebSocket backend is reachable.
 * - Manages `RoomLobbyState` (Public/Private toggle, invite codes, seats, hitchhike requests)
 *   and `CarSyncState` (YouTube `videoId`, playback state, drift-free timestamp sync).
 * - Synchronizes remote player vehicle transforms & `OccupantIKState` with `world:originShifted`.
 */
export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private wsUrl?: string;
  private peerId: string;
  private displayName: string;
  private mode: NetworkConnectionMode = "solo";
  private reconnectAttempts = 0;
  private maxReconnectAttempts: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private roomState: RoomLobbyState;
  private carSyncState: CarSyncState;
  private remotePeers = new Map<string, RemotePeerVehicle>();
  private unsubscribers: (() => void)[] = [];

  constructor(options: MultiplayerClientOptions) {
    this.wsUrl = options.wsUrl;
    this.peerId = options.peerId;
    this.displayName = options.displayName;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 3;

    const roomId = `room-${options.peerId.slice(0, 6)}`;
    this.roomState = {
      roomId,
      isPublic: true,
      inviteCode: Math.random().toString(36).slice(2, 8).toUpperCase(),
      hostPeerId: this.peerId,
      maxSeats: 4,
      occupants: [
        {
          peerId: this.peerId,
          displayName: this.displayName,
          seatIndex: 0,
          isHost: true,
        },
      ],
      hitchhikeRequests: [],
    };

    this.carSyncState = {
      roomId,
      videoId: null,
      title: null,
      playing: false,
      playbackSeconds: 0,
      syncTimestampMs: Date.now(),
      playbackRate: 1.0,
      hostPeerId: this.peerId,
    };

    this.unsubscribers.push(
      EventBus.on("telemetry:update", (telemetry) => this.broadcastTelemetry(telemetry)),
      EventBus.on("avatar:ikUpdate", (ik) => {
        if (ik.occupantId === this.peerId || ik.occupantId === "local-driver") {
          this.sendFrame("avatar:ikUpdate", { ...ik, occupantId: this.peerId });
        }
      }),
      EventBus.on("world:originShifted", (delta) => this.applyOriginShift(delta)),
    );

    if (this.wsUrl && typeof WebSocket !== "undefined") {
      this.connect(this.wsUrl);
    } else {
      this.mode = "solo";
    }

    EventBus.emit("room:update", this.roomState);
    EventBus.emit("carsync:update", this.carSyncState);
  }

  getConnectionMode(): NetworkConnectionMode {
    return this.mode;
  }

  getRoomState(): RoomLobbyState {
    return this.roomState;
  }

  getRemotePeers(): RemotePeerVehicle[] {
    return Array.from(this.remotePeers.values());
  }

  private connect(wsUrl: string): void {
    if (this.disposed) return;
    this.mode = "connecting";
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.disposed) {
          ws.close();
          return;
        }
        this.mode = "online";
        this.reconnectAttempts = 0;
        this.sendFrame("room:join", {
          peerId: this.peerId,
          displayName: this.displayName,
          roomId: this.roomState.roomId,
        });
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; payload: unknown };
          if (msg.type === "carsync:update") {
            this.carSyncState = msg.payload as CarSyncState;
            EventBus.emit("carsync:update", this.carSyncState);
          } else if (msg.type === "room:update") {
            this.roomState = msg.payload as RoomLobbyState;
            EventBus.emit("room:update", this.roomState);
          } else if (msg.type === "telemetry:update") {
            const remote = msg.payload as RemotePeerVehicle;
            if (remote.peerId && remote.peerId !== this.peerId) {
              this.remotePeers.set(remote.peerId, { ...remote, updatedAtMs: Date.now() });
            }
          } else if (msg.type === "avatar:ikUpdate") {
            const ik = msg.payload as OccupantIKState;
            if (ik.occupantId !== this.peerId) {
              EventBus.emit("avatar:ikUpdate", ik);
            }
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onerror = () => {
        // Handled cleanly via onclose fallback to solo mode
      };

      ws.onclose = () => {
        this.ws = null;
        if (this.disposed) return;
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
          const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempts, RECONNECT_DELAYS_MS.length - 1)];
          this.reconnectAttempts++;
          this.mode = "connecting";
          this.reconnectTimer = setTimeout(() => this.connect(wsUrl), delay);
        } else {
          // Graceful Local Solo / Offline Loopback fallback
          this.mode = "solo";
        }
      };
    } catch {
      this.ws = null;
      this.mode = "solo";
    }
  }

  private applyOriginShift(delta: FloatingOriginDelta): void {
    for (const peer of this.remotePeers.values()) {
      peer.position.x -= delta.deltaX;
      peer.position.y -= delta.deltaY;
      peer.position.z -= delta.deltaZ;
    }
  }

  setRoomPrivacy(isPublic: boolean): void {
    this.roomState = { ...this.roomState, isPublic };
    EventBus.emit("room:update", this.roomState);
    this.sendFrame("room:update", this.roomState);
  }

  joinByInviteCode(code: string): boolean {
    const clean = code.trim().toUpperCase();
    if (!clean) return false;
    if (this.mode === "online") {
      this.sendFrame("room:joinByCode", { peerId: this.peerId, displayName: this.displayName, inviteCode: clean });
      return true;
    }
    // In Local Solo loopback mode, switch room invite code locally
    this.roomState = { ...this.roomState, inviteCode: clean };
    EventBus.emit("room:update", this.roomState);
    return true;
  }

  castCarSync(videoId: string | null, title: string | null, playing: boolean, playbackSeconds = 0): void {
    this.carSyncState = {
      ...this.carSyncState,
      videoId,
      title,
      playing,
      playbackSeconds,
      syncTimestampMs: Date.now(),
    };
    EventBus.emit("carsync:update", this.carSyncState);
    this.sendFrame("carsync:update", this.carSyncState);
  }

  /**
   * Computes drift-corrected playback timestamp in seconds for the YouTube iframe.
   */
  getDriftCorrectedSeconds(): number {
    if (!this.carSyncState.playing) return this.carSyncState.playbackSeconds;
    const elapsedSec = (Date.now() - this.carSyncState.syncTimestampMs) / 1000;
    return this.carSyncState.playbackSeconds + elapsedSec * this.carSyncState.playbackRate;
  }

  enqueueHitchhikeRequest(
    peerId: string,
    displayName: string,
    distanceMeters: number,
    avatar: AvatarConfig,
  ): void {
    const req: HitchhikeRequest = {
      requestId: `${peerId}-${Date.now()}`,
      peerId,
      displayName,
      distanceMeters,
      avatar,
      requestedAtMs: Date.now(),
    };
    this.roomState = {
      ...this.roomState,
      hitchhikeRequests: [...this.roomState.hitchhikeRequests, req],
    };
    EventBus.emit("room:update", this.roomState);
  }

  acceptHitchhike(requestId: string): void {
    const req = this.roomState.hitchhikeRequests.find((r) => r.requestId === requestId);
    if (!req || this.roomState.occupants.length >= this.roomState.maxSeats) return;

    const usedSeats = new Set(this.roomState.occupants.map((o) => o.seatIndex));
    let nextSeat = 1;
    while (usedSeats.has(nextSeat) && nextSeat < this.roomState.maxSeats) nextSeat++;

    this.roomState = {
      ...this.roomState,
      occupants: [
        ...this.roomState.occupants,
        {
          peerId: req.peerId,
          displayName: req.displayName,
          seatIndex: nextSeat,
          isHost: false,
        },
      ],
      hitchhikeRequests: this.roomState.hitchhikeRequests.filter((r) => r.requestId !== requestId),
    };
    EventBus.emit("room:update", this.roomState);
    this.sendFrame("room:acceptHitchhike", { requestId, roomId: this.roomState.roomId });
  }

  declineHitchhike(requestId: string): void {
    this.roomState = {
      ...this.roomState,
      hitchhikeRequests: this.roomState.hitchhikeRequests.filter((r) => r.requestId !== requestId),
    };
    EventBus.emit("room:update", this.roomState);
  }

  private broadcastTelemetry(telemetry: VehicleTelemetry): void {
    if (this.mode !== "online") return;
    this.sendFrame("telemetry:update", {
      peerId: this.peerId,
      speedKmh: telemetry.speedKmh,
      position: telemetry.position,
      headingRad: telemetry.headingRad,
    });
  }

  private sendFrame(type: string, payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type, payload }));
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.remotePeers.clear();
    this.ws?.close();
    this.ws = null;
  }
}
