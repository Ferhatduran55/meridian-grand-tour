import type * as THREE from "three";

/**
 * ============================================================================
 * FROZEN MASTER CONTRACTS (v1.0)
 * ============================================================================
 * Coordinate Standard: Right-handed, Y-Up, 1 unit = 1 meter, forward = -Z.
 * Render Standard: THREE.ACESFilmicToneMapping (exposure 1.0),
 *                  THREE.SRGBColorSpace, THREE.PCFSoftShadowMap.
 *
 * All cross-system communication (Physics <-> Visuals <-> Audio <-> Phone OS
 * <-> World <-> Network) MUST flow through these interfaces and EventBus.ts.
 * ============================================================================
 */

/* -------------------------------------------------------------------------- */
/* 1. Player Vehicle Cartridge                                                */
/* -------------------------------------------------------------------------- */

export type VehicleArchetypeId = "sedan" | "suv" | "sports" | "offroad";

export interface VehicleWheelRefs {
  fl: THREE.Object3D;
  fr: THREE.Object3D;
  rl: THREE.Object3D;
  rr: THREE.Object3D;
}

export interface VehicleCameraAnchors {
  chase: THREE.Object3D;
  driverEye: THREE.Object3D;
  passengerEye: THREE.Object3D;
  infotainmentFocus: THREE.Object3D;
}

export interface BuiltVehicleAsset {
  archetype: VehicleArchetypeId;
  root: THREE.Group;
  wheels: VehicleWheelRefs;
  steeringWheel: THREE.Object3D;
  gearShifter: THREE.Object3D;
  phoneMountAnchor: THREE.Object3D;
  infotainmentAnchor: THREE.Object3D;
  cameraAnchors: VehicleCameraAnchors;
  setPaintColor: (hex: string) => void;
  updateVisuals: (state: VehicleTelemetry, elapsedTime: number) => void;
  dispose?: () => void;
}

/* -------------------------------------------------------------------------- */
/* 2. NPC Traffic Cartridge                                                   */
/* -------------------------------------------------------------------------- */

export type NpcArchetypeId = "compact" | "taxi" | "van" | "bus" | "truck";

export interface NpcVehicleState {
  speedKmh: number;
  wheelSpinDelta: number;
  brakeLights: boolean;
  headlights: boolean;
}

export interface BuiltNpcAsset {
  archetype: NpcArchetypeId;
  root: THREE.Group;
  boundingBox: THREE.Box3;
  /** Wheels rotate around X-axis for forward roll only; zero interior, opaque dark windows. */
  wheels: THREE.Object3D[];
  setPaintColor: (hex: string) => void;
  updateVisuals: (state: NpcVehicleState, elapsedTime: number) => void;
  dispose: () => void;
}

/* -------------------------------------------------------------------------- */
/* 3. Geospatial World Cartridge                                              */
/* -------------------------------------------------------------------------- */

export interface GeoCoordinate {
  lat: number;
  lon: number;
  altitudeM?: number;
}

export interface FloatingOriginDelta {
  /** Local ENU shift applied to world coordinates (meters). */
  deltaX: number;
  deltaY: number;
  deltaZ: number;
  /** Cumulative ENU offset from the initial anchor. */
  totalOffsetX: number;
  totalOffsetY: number;
  totalOffsetZ: number;
  /** Updated WGS84 reference origin after re-centering. */
  originCoord: GeoCoordinate;
}

export type SurfaceType = "asphalt" | "bridge" | "dirt" | "gravel";

export interface TrafficLaneSpline {
  id: string;
  points: THREE.Vector3[];
  speedLimitKmh: number;
  lanes: number;
  oneWay: boolean;
  surfaceType: SurfaceType;
}

export interface BuildingFootprint {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface WorldChunkPayload {
  chunkKey: string;
  group: THREE.Group;
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
  surfaceType: SurfaceType;
  trafficLanes: TrafficLaneSpline[];
  buildings: BuildingFootprint[];
}

export interface IWorldMapEngine {
  init: (scene: THREE.Scene, initialCoord: GeoCoordinate) => Promise<void>;
  update: (playerLocalPos: THREE.Vector3, dt: number) => void;
  teleportTo: (coord: GeoCoordinate) => Promise<void>;
  setStreamingRadius: (meters: number) => void;
  setFoliageDensity?: (density: number) => void;
  setAtmosphere?: (preset: "golden-hour" | "daylight" | "dusk" | "night" | "mist") => void;
  waitForCenterRoads?: (timeoutMs?: number) => Promise<void>;
  getNearestRoadSpawn?: (
    localPos: THREE.Vector3,
  ) => { position: THREE.Vector3; yawRad: number } | null;
  getLoadedRoadLanes?: () => TrafficLaneSpline[];
  getLoadedBuildings?: () => BuildingFootprint[];
  localToGeo: (localPos: THREE.Vector3) => GeoCoordinate;
  geoToLocal: (coord: GeoCoordinate) => THREE.Vector3;
  applyOriginShift: (delta: FloatingOriginDelta) => void;
  getGroundHeightAt: (x: number, z: number) => number;
  dispose: () => void;
}

/* -------------------------------------------------------------------------- */
/* 4. Live Telemetry                                                          */
/* -------------------------------------------------------------------------- */

export type TurnSignalState = "off" | "left" | "right" | "hazard";

export interface VehicleTelemetry {
  speedKmh: number;
  rpm: number;
  gear: number;
  steeringAngle: number;
  wheelSpinDelta: number;
  throttle: number;
  brake: number;
  slipRatio: number;
  surface: SurfaceType;
  headlights: boolean;
  turnSignal: TurnSignalState;
  cabinLedColor: string;
  /** Optional world-space ENU position & heading for map/audio/network consumers. */
  position?: { x: number; y: number; z: number };
  headingRad?: number;
  coordinate?: GeoCoordinate;
}

/* -------------------------------------------------------------------------- */
/* 5. Avatar & Cabin IK                                                       */
/* -------------------------------------------------------------------------- */

export type AvatarGender = "feminine" | "masculine" | "androgynous";

export interface AvatarConfig {
  id: string;
  gender: AvatarGender;
  skinTone: string;
  eyeColor: string;
  hairstyle: "short" | "long" | "buzz" | "curly" | "ponytail" | "none";
  hairColor: string;
  facialHair: "none" | "stubble" | "beard" | "mustache";
  glasses: "none" | "round" | "aviator" | "sport";
  hat: "none" | "cap" | "beanie" | "bucket";
  outfit: "casual" | "jacket" | "racing" | "formal";
  outfitColor: string;
}

export type OccupantIKPose = "driving" | "shifting" | "holding_phone" | "idle";

export interface OccupantIKState {
  occupantId: string;
  seatIndex: number; // 0 = driver, 1 = front passenger, 2..3 = rear
  headLookQuaternion: [number, number, number, number]; // [x, y, z, w]
  pose: OccupantIKPose;
  steeringWheelAngleRad?: number;
}

/* -------------------------------------------------------------------------- */
/* 6. Diegetic Smartphone OS, Media & Simulation Settings                     */
/* -------------------------------------------------------------------------- */

export type PhoneAppId =
  | "ridelink"
  | "carsync"
  | "navmap"
  | "snapcam"
  | "automate"
  | "settings";

export interface CarSyncState {
  roomId: string;
  videoId: string | null;
  title: string | null;
  playing: boolean;
  /** Playback position in seconds at `syncTimestampMs`. */
  playbackSeconds: number;
  /** UTC epoch ms when `playbackSeconds` was sampled for drift-free sync. */
  syncTimestampMs: number;
  playbackRate: number;
  hostPeerId: string;
}

export interface HitchhikeRequest {
  requestId: string;
  peerId: string;
  displayName: string;
  distanceMeters: number;
  avatar: AvatarConfig;
  requestedAtMs: number;
}

export interface RoomOccupantSummary {
  peerId: string;
  displayName: string;
  seatIndex: number;
  isHost: boolean;
}

export interface RoomLobbyState {
  roomId: string;
  isPublic: boolean;
  inviteCode: string;
  hostPeerId: string;
  maxSeats: number;
  occupants: RoomOccupantSummary[];
  hitchhikeRequests: HitchhikeRequest[];
}

export type ShadowQualityTier = "off" | "low" | "medium" | "high" | "ultra";

export interface GraphicsSettingsState {
  /** Streaming bubble radius in meters (1000m - 8000m). */
  streamingRadiusMeters: number;
  /** Device pixel ratio cap (0.5 - 2.0). */
  dpr: number;
  shadowQuality: ShadowQualityTier;
  /** Foliage density multiplier (0.0 - 1.0). */
  foliageDensity: number;
}

export interface AudioMixerSettings {
  master: number;
  engine: number;
  road: number;
  foley: number;
  environment: number;
  media: number;
  muted?: boolean;
}

export interface SimulationSettingsState {
  graphics: GraphicsSettingsState;
  audio: AudioMixerSettings;
}

export interface HornEventPayload {
  active: boolean;
  sourcePeerId?: string;
}

export interface PhoneTogglePayload {
  open: boolean;
  mounted: boolean;
  activeApp?: PhoneAppId;
}
