import type * as THREE from "three";

export interface GeoCoordinate {
  lat: number;
  lon: number;
  alt?: number;
}

export interface TrafficLaneSpline {
  id: string;
  points: Float32Array; // [x, y, z, ...] in current local ENU space
  speedLimitKmh: number;
  isBridge: boolean;
}

export interface WorldChunkPayload {
  chunkKey: string;
  group: THREE.Group;
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
  surfaceType: "asphalt" | "dirt" | "mixed";
  trafficLanes: TrafficLaneSpline[];
  buildings: Array<{ minX: number; minZ: number; maxX: number; maxZ: number }>;
}

export interface WorldEngineConfig {
  initialLocation: GeoCoordinate;
  streamingRadiusMeters: number; // e.g., 1500 to 6000
  enableBuildings: boolean;
  foliageDensity: number; // 0.0 to 1.0
  onChunkReady: (chunk: WorldChunkPayload) => void;
  onChunkUnloaded: (chunkKey: string) => void;
  onOriginShifted: (deltaENU: THREE.Vector3) => void;
  onMirrorStatusChange?: (status: {
    activeMirror: string;
    latencyMs: number;
    cacheHits: number;
  }) => void;
}

export interface IWorldMapEngine {
  init(): Promise<void>;
  update(playerLocalPosition: THREE.Vector3, elapsedTime: number): void;
  teleportTo(coord: GeoCoordinate): Promise<void>;
  setStreamingRadius(meters: number): void;
  localToGeo(localPos: THREE.Vector3): GeoCoordinate;
  geoToLocal(coord: GeoCoordinate): THREE.Vector3;
  dispose(): void;
}
