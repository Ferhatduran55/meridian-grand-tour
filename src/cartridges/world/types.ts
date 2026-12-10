import type { GeoCoordinate } from "./contracts";

export type WorldTheme = "alpine" | "bosphorus" | "tokyo" | "francisco";
export type DataMode = "demo" | "live";
export type MaterialKind =
  | "terrain"
  | "backdrop"
  | "asphalt"
  | "marking"
  | "curb"
  | "skirt"
  | "concrete"
  | "building"
  | "roof"
  | "tunnel"
  | "water"
  | "rail";

export interface GeoNode extends GeoCoordinate {
  id: number;
}
export interface RoadFeature {
  id: string;
  nodes: GeoNode[];
  tags: Record<string, string>;
}
export interface LandFeature {
  id: string;
  kind:
    | "water"
    | "building"
    | "grass"
    | "forest"
    | "sand"
    | "rock"
    | "dirt"
    | "gravel";
  rings: number[][][];
  height?: number;
}
export interface DemGrid {
  x: number;
  y: number;
  z: number;
  size: number;
  heights: Float32Array;
}
export interface VectorTileInput {
  data: ArrayBuffer;
  x: number;
  y: number;
  z: number;
}
export interface SpatialData {
  roads: RoadFeature[];
  features: LandFeature[];
  dem: DemGrid[];
}
export interface MeshData {
  kind: MaterialKind;
  positions: Float32Array;
  indices: Uint32Array;
  colors?: Float32Array;
  normals?: Float32Array;
}
export interface InstanceData {
  kind: "pine" | "tree" | "rock" | "grass" | "lamp" | "sign" | "pier";
  transforms: Float32Array;
}
export interface BakedLane {
  id: string;
  points: Float32Array;
  speedLimitKmh: number;
  isBridge: boolean;
  isOneWay: boolean;
  laneIndex: number;
}

/** Axis-aligned footprint of a building, in chunk-local world coordinates. */
export interface BuildingFootprint {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}
export interface BuildInput {
  key: string;
  reference: GeoCoordinate;
  center: { x: number; z: number };
  cellSize: number;
  theme: WorldTheme;
  mode: DataMode;
  buildings: boolean;
  density: number;
  data: SpatialData;
}
export interface BakedChunk {
  key: string;
  center: { x: number; z: number };
  meshes: MeshData[];
  instances: InstanceData[];
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
  lanes: BakedLane[];
  buildings: BuildingFootprint[];
  source: DataMode;
}
export interface WorkerRequest {
  id: number;
  type: "build" | "dem" | "vector";
  input:
    | BuildInput
    | { blob: Blob; x: number; y: number; z: number }
    | VectorTileInput;
}
export interface WorkerResponse {
  id: number;
  data?: BakedChunk | DemGrid | LandFeature[];
  error?: string;
}
export interface EngineTelemetry {
  activeChunks: number;
  pendingChunks: number;
  cacheHits: number;
  activeMirror: string;
  latencyMs: number;
  originShifts: number;
  source: DataMode;
  lastError: string | null;
  physicsColliders: number;
}
