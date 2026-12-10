import type { LatLon } from "@/lib/sim/geo";
import {
  isValidLatLon,
  MAX_WORLD_DATA_RADIUS_M,
  type WorldDataRegion,
} from "@/lib/sim/world-data";

type WorldDataStatus = "idle" | "loading" | "ready" | "partial" | "error" | "unavailable";

type WorldDataStats = {
  status: WorldDataStatus;
  demTiles: number;
  satelliteTiles: number;
  roads: number;
  buildings: number;
  errors: string[];
  attribution: string[];
};

type WorkerResponse = {
  id: number;
  region?: WorldDataRegion;
  error?: string;
};

export class WorldDataStream {
  private worker: Worker | null = null;
  private nextId = 1;
  private activeId = 0;
  private requestKey = "";
  private status: WorldDataStatus = "idle";
  private currentRegion: WorldDataRegion | null = null;
  private errors: string[] = [];
  private integrationErrors: string[] = [];

  constructor() {
    try {
      this.worker = new Worker(new URL("./world-data.worker.ts", import.meta.url));
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const response = event.data;
        if (response.id !== this.activeId) return;
        if (!response.region) {
          this.status = "error";
          this.errors = [response.error ?? "World-data worker returned no region"];
          console.error("[meridian] world-data load failed", this.errors[0]);
          return;
        }
        this.currentRegion = response.region;
        this.errors = response.region.errors;
        this.integrationErrors = [];
        this.status = this.errors.length > 0 ? "partial" : "ready";
      };
      this.worker.onerror = (event) => {
        this.status = "error";
        this.errors = [event.message || "World-data worker failed"];
        console.error("[meridian] world-data worker error", event);
      };
    } catch (error) {
      this.status = "unavailable";
      this.errors = [error instanceof Error ? error.message : "World-data worker is unavailable"];
      console.warn("[meridian] world-data loading disabled; using procedural world", error);
    }
  }

  setOrigin(origin: LatLon, radiusM: number) {
    if (!isValidLatLon(origin)) {
      if (this.activeId > 0) this.worker?.postMessage({ type: "cancel", id: this.activeId });
      this.activeId = this.nextId++;
      this.requestKey = "";
      this.currentRegion = null;
      this.integrationErrors = [];
      this.status = "error";
      this.errors = ["Invalid geographic origin"];
      return;
    }
    if (!Number.isFinite(radiusM) || radiusM < 250 || radiusM > MAX_WORLD_DATA_RADIUS_M) {
      if (this.activeId > 0) this.worker?.postMessage({ type: "cancel", id: this.activeId });
      this.activeId = this.nextId++;
      this.requestKey = "";
      this.currentRegion = null;
      this.integrationErrors = [];
      this.status = "error";
      this.errors = [`Radius must be between 250 and ${MAX_WORLD_DATA_RADIUS_M} metres`];
      return;
    }

    const key = `${origin.latitude.toFixed(5)}:${origin.longitude.toFixed(5)}:${Math.round(radiusM)}`;
    if (key === this.requestKey && (this.status === "loading" || this.status === "ready")) return;
    this.requestKey = key;
    this.currentRegion = null;
    this.errors = [];
    this.integrationErrors = [];
    if (!this.worker) {
      this.status = "unavailable";
      return;
    }

    if (this.activeId > 0) this.worker.postMessage({ type: "cancel", id: this.activeId });
    const id = this.nextId++;
    this.activeId = id;
    this.status = "loading";
    this.worker.postMessage({ type: "load", id, origin, radiusM });
  }

  get region(): WorldDataRegion | null {
    return this.currentRegion;
  }

  get currentStatus(): WorldDataStatus {
    return this.status;
  }

  reportIntegrationError(message: string) {
    if (!message || this.integrationErrors.includes(message)) return;
    this.integrationErrors.push(message);
    this.status = "partial";
    console.error("[meridian] world-data integration failed", message);
  }

  stats(): WorldDataStats {
    return {
      status: this.status,
      demTiles: this.currentRegion?.demTiles.length ?? 0,
      satelliteTiles: this.currentRegion?.satelliteTiles.length ?? 0,
      roads: this.currentRegion?.osm?.roads.length ?? 0,
      buildings: this.currentRegion?.osm?.buildings.length ?? 0,
      errors: [...(this.currentRegion?.errors ?? this.errors), ...this.integrationErrors],
      attribution: [
        ...new Set([
          ...(this.currentRegion?.demTiles.map((tile) => tile.attribution) ?? []),
          ...(this.currentRegion?.satelliteTiles.map((tile) => tile.attribution) ?? []),
          ...(this.currentRegion?.osm ? [this.currentRegion.osm.attribution] : []),
        ]),
      ],
    };
  }

  dispose() {
    if (this.activeId > 0) this.worker?.postMessage({ type: "cancel", id: this.activeId });
    this.worker?.terminate();
    this.worker = null;
    this.currentRegion = null;
    this.status = "idle";
    this.errors = [];
    this.integrationErrors = [];
    this.requestKey = "";
  }
}
