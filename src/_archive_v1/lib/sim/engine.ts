import * as THREE from "three";
import {
  applyAtmosphereState,
  applyShadowQuality,
  buildWorld,
  presetState,
  type WorldHandles,
} from "@/lib/sim/scenery";
import {
  conditionsAt,
  formatHour,
  lerpAtmosphere,
  soundscapeFor,
  WEATHERS,
  type AtmosphereState,
  type Soundscape,
  type WeatherKey,
} from "@/lib/atmosphere";
import { getRoadNetwork, type RoadNetwork } from "@/lib/sim/world";
import { createVehicle, type VehicleModel } from "@/lib/sim/vehicleFactory";
import { ChunkStreamer } from "@/lib/sim/ChunkStreamer";
import { WorldDataLayer } from "@/lib/sim/WorldDataLayer";
import type { WorldDataRegion } from "@/lib/sim/world-data";
import { EntityInterp } from "@/lib/net/EntityInterp";
import { applyWear, clampWear, FRESH_WEAR, wearEffects, wearRates } from "@/lib/wear";
import { drivetrainFor, type DrivetrainLayers } from "@/lib/drivetrain";
import { lightPattern, type LightState } from "@/lib/lights";
import { buildRoadsideTravellers } from "@/lib/sim/RoadsideTravellers3D";
import { SEAT_POSITIONS } from "@/lib/presence";
import {
  canRefuel,
  fuelFlowLph,
  fuelState,
  litresPer100Km,
  nearestStation,
  rangeKm,
  refuelStep,
  stationSpots,
  tankFor,
  type FuelStation,
  type FuelLevel,
} from "@/lib/fuel";
import { createSprayLayer } from "@/lib/sim/scenery";
import { backlightLevel } from "@/lib/cabin";
import { worldAudio, type WorldAudioLayers } from "@/lib/worldaudio";
import { surfaceVisual, type SurfaceVisual } from "@/lib/surface";
import { ignitionState, type IgnitionState } from "@/lib/ignition";
import { bodyCondition, damageFrom, impactEvent, type ImpactKind } from "@/lib/impact";
import { cabinAudio, type CabinOccupant } from "@/lib/spatialaudio";
import {
  boardingPhase,
  canPickUp,
  farewellLine,
  gratitudeLine,
  MAX_PASSENGERS,
  passengerMassKg,
  PICKUP_MAX_DISTANCE_M,
  travellerIdentity,
} from "@/lib/pickup";
import type { AvatarRig } from "@/lib/sim/vehicleFactory";
import { ghostPose, type ReplaySample } from "@/lib/replay";
import {
  adaptiveQuality,
  frameBudget,
  perfSummary,
  QUALITY_LADDER,
  type FrameVerdict,
} from "@/lib/perf";
import {
  bindingFor,
  DEFAULT_BINDINGS,
  type Bindings,
  type InputAction,
} from "@/lib/accessibility";
import { deltaBytes, type TickPacket } from "@/lib/protocol";
import { VehiclePhysics } from "@/lib/sim/physics";
import { CameraRig } from "@/lib/sim/cameraRig";
import { VehicleAudioEngine } from "@/lib/sim/audio";
import { enuToLatLon, roadNameFor, type LatLon } from "@/lib/sim/geo";
import { clamp } from "@/lib/sim/noise";
import {
  ATMOSPHERES,
  clampTuning,
  DEFAULT_AUDIO,
  DEFAULT_TUNING,
  GRAPHICS_PRESETS,
  PAINTS,
  VEHICLES,
  type AtmospherePreset,
  type AudioSettings,
  type AvatarSpec,
  type CameraMode,
  type GraphicsSettings,
  type PaintSpec,
  type PlayerRecord,
  type TuningSetup,
  type VehicleArchetype,
  type VehicleSpec,
  type WearState,
} from "@/lib/types";

export type SimTelemetry = {
  speedKmh: number;
  rpm: number;
  redline: number;
  gear: number;
  throttle: number;
  brake: number;
  steering: number;
  surface: "asphalt" | "gravel";
  heading: number;
  latitude: number;
  longitude: number;
  altitude: number;
  roadName: string;
  tripKm: number;
  gLateral: number;
  gLongitudinal: number;
  lights: boolean;
  hazards: boolean;
  indicator: number;
  cameraMode: CameraMode;
  fps: number;
  ik: {
    lookYaw: number;
    lookPitch: number;
    phoneRaised: boolean;
    grip: number;
    emote: number;
  };
  tyres: {
    frontLeft: number;
    frontRight: number;
    rearLeft: number;
    rearRight: number;
    frontBias: number;
  };
  streaming: {
    chunks: number;
    trees: number;
    buildings: number;
    grass: number;
    tickBytes: number;
    entities: number;
    snapshots: number;
    pressure: "comfortable" | "high" | "critical";
    budgetBytes: number;
    fadeMs: number;
    bytes: number;
    radius: number;
    worker: boolean;
    cacheHits: number;
    worldData: {
      status: "idle" | "loading" | "ready" | "partial" | "error" | "unavailable";
      demTiles: number;
      satelliteTiles: number;
      roads: number;
      buildings: number;
      errors: string[];
      attribution: string[];
    };
  };
  clock: string;
  weather: string;
  wetness: number;
  /** rolling tick bandwidth, bytes per second */
  bandwidth: number;
  world: WorldAudioLayers;
  visual: SurfaceVisual;
  ignition: { phase: string; label: string; sweep: number; settled: boolean; rpm: number };
  chassis: { damage: number; label: string; severity: string; lastEvent: string };
  fuel: {
    litres: number;
    tankLitres: number;
    fraction: number;
    rangeKm: number;
    l100: number | null;
    level: FuelLevel;
    warning: string | null;
    refuelling: boolean;
  };
  station: { name: string; distanceM: number; canRefuel: boolean; reason: string } | null;
  passengers: { seatIndex: number; handle: string; destination: string }[];
  hailing: {
    handle: string;
    destination: string;
    distanceM: number;
    eligible: boolean;
    reason: string;
  } | null;
  cabin: { voiceGain: number; voicePan: number; phoneGain: number; phonePan: number; speakers: number };
  perf: {
    medianMs: number;
    p95Ms: number;
    verdict: FrameVerdict;
    quality: string;
    action: "hold" | "step-down" | "step-up";
  };
  wet: {
    waterDepthMm: number;
    aquaplanRisk: number;
    gripMultiplier: number;
    brakeMultiplier: number;
    wiperIntervalMs: number;
    wiperIntensity: number;
    spray: number;
  };
  soundscape: Soundscape;
  drivetrain: DrivetrainLayers;
  wear: WearState;
  sunElevation: number;
  distanceToNext: number;
};

export type Hotkey =
  | "togglePhone"
  | "phoneMount"
  | "cycleCamera"
  | "toggleLights"
  | "toggleHazards"
  | "indicatorLeft"
  | "indicatorRight"
  | "horn"
  | "hornEnd"
  | "emote"
  | "pickup"
  | "dropoff"
  | "refuel"
  | "refuelEnd"
  | "reset";

export type EngineOptions = {
  onTelemetry: (t: SimTelemetry) => void;
  onHotkey: (key: Hotkey) => void;
};

type TrafficCar = {
  model: VehicleModel;
  distance: number;
  speed: number;
  lateral: number;
};

const FIXED_STEP = 1 / 120;

/** Studio presets map onto the continuous hour + weather cycle. */
const PRESET_CONDITIONS: Record<AtmospherePreset, [number, WeatherKey]> = {
  "golden-hour": [18.9, "clear"],
  daylight: [12.6, "clear"],
  dusk: [20.4, "clear"],
  night: [23, "clear"],
  mist: [7.2, "mist"],
};

export class SimulationEngine {
  private container: HTMLElement;
  private opts: EngineOptions;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera!: THREE.PerspectiveCamera;
  private network: RoadNetwork;
  private world!: WorldHandles;
  private streamer!: ChunkStreamer;
  private worldDataLayer!: WorldDataLayer;
  private appliedWorldDataRegion: WorldDataRegion | null = null;
  private worldDataRequestPending = false;
  private worldDataCenter: LatLon | null = null;
  private worldDataAnchor = new THREE.Vector3();
  private vehicle!: VehicleModel;
  private physics!: VehiclePhysics;
  private cameraRig = new CameraRig();
  audio: VehicleAudioEngine;

  private graphics: GraphicsSettings = { ...GRAPHICS_PRESETS.high };
  private audioSettings: AudioSettings = { ...DEFAULT_AUDIO };
  private atmosphere: AtmospherePreset = "golden-hour";
  private spec: VehicleSpec = VEHICLES.hatchback;
  private paint: PaintSpec = PAINTS[0];
  private avatar: AvatarSpec;

  private keys = new Set<string>();
  private bindings: Bindings = DEFAULT_BINDINGS;
  private touch = { steering: 0, throttle: 0, brake: 0, handbrake: 0 };
  private traffic: TrafficCar[] = [];
  private remote = new Map<string, VehicleModel>();
  private remoteSpec = new Map<string, VehicleSpec>();
  private remoteTuning = new Map<string, TuningSetup>();
  private tuning: TuningSetup = DEFAULT_TUNING;
  private entities = new EntityInterp();
  private origin: LatLon = { latitude: 36.2704, longitude: -121.8081 };
  private raf = 0;
  private stepErrors = 0;
  private ignitionAt = performance.now();
  private ignition: IgnitionState | null = null;
  private chassisDamage = 0;
  private cabinOccupants: CabinOccupant[] = [];
  private cabinLayer = { voicePan: 0, voiceGain: 0, phonePan: 0, phoneGain: 0, nearest: 0, speakers: 0 };
  private passengers: {
    rig: AvatarRig;
    seatIndex: number;
    handle: string;
    destination: string;
    spotIndex: number;
    boardedAt: number;
    lookPhase: number;
    phoneAt: number;
    /** seat position as built, so boarding offsets are relative to it */
    baseX: number;
    baseZ: number;
  }[] = [];
  /** wall-clock of the last pickup; far in the past so the first is never gated */
  private lastPickupAt = -1e9;
  private replaySamples: ReplaySample[] = [];
  private replayTime = 0;
  private replaySpeed = 1;
  private ghost: VehicleModel | null = null;
  private impactTimer = 0;
  private lastImpact: ImpactKind = "clear";
  private travellers: ReturnType<typeof buildRoadsideTravellers> | null = null;
  private spray: ReturnType<typeof createSprayLayer> | null = null;
  private surfaceVisual: SurfaceVisual = {
    roadGloss: 0,
    reflection: 0,
    beamLengthM: 34,
    beamOpacity: 0.17,
    spray: 0,
    sprayRate: 0,
    tyreTracks: 0,
    wipersNeeded: false,
  };
  private doorTimer = 0;
  private mirrorTarget: THREE.WebGLRenderTarget | null = null;
  private mirrorCamera: THREE.PerspectiveCamera | null = null;
  private mirrorFrame = 0;
  private accumulator = 0;
  private lastTime = 0;
  private fpsSamples: number[] = [];
  private frameTimes: number[] = [];
  private qualityIndex = 1;
  private overStreak = 0;
  private underStreak = 0;
  private perfTimer = 0;
  private perfAction: "hold" | "step-down" | "step-up" = "hold";
  private perfVerdict: FrameVerdict = "on-target";
  private perfMedian = 16.7;
  private perfP95 = 16.7;
  private fps = 60;
  private telemetryTimer = 0;
  private running = false;
  private reducedMotion = false;
  private lightsOn = true;
  private hazards = false;
  private indicator = 0;
  private indicatorTimer = 0;
  private fuelLitres = 0;
  private tankLitres = 0;
  private avgFlowLph = 0;
  private avgSpeedKmh = 0;
  private refuelling = false;
  private stations: FuelStation[] = [];
  private nearestFuelStation: { station: FuelStation; distanceM: number } | null = null;
  private fuelRangeKm = 0;
  private fuelLevel: FuelLevel = "normal";
  private fuelWarning: string | null = null;
  private fuelL100: number | null = null;
  private hornDown = false;
  private showroom = true;
  private resizeObserver?: ResizeObserver;

  constructor(container: HTMLElement, opts: EngineOptions, avatar: AvatarSpec) {
    this.container = container;
    this.opts = opts;
    this.avatar = avatar;
    this.network = getRoadNetwork();
    this.audio = new VehicleAudioEngine(this.audioSettings);
    this.reducedMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.setup();
  }

  /* ---------------------------------------------------------------- */
  /* Setup                                                             */
  /* ---------------------------------------------------------------- */

  private setup() {
    const width = Math.max(320, this.container.clientWidth || window.innerWidth);
    const height = Math.max(240, this.container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.graphics.antiAliasing !== "off",
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    this.renderer.setSize(width, height, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.graphics.renderScale));
    this.renderer.shadowMap.enabled = this.graphics.shadowQuality > 0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.14, 12000);
    this.camera.position.set(0, 5, -12);

    // Procedural environment map so clearcoat paint has something to reflect.
    const envCanvas = document.createElement("canvas");
    envCanvas.width = 256;
    envCanvas.height = 128;
    const ctx = envCanvas.getContext("2d")!;
    const gradient = ctx.createLinearGradient(0, 0, 0, 128);
    gradient.addColorStop(0, "#8FB6DE");
    gradient.addColorStop(0.5, "#F0C08C");
    gradient.addColorStop(1, "#3A2E22");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 128);
    const envTexture = new THREE.CanvasTexture(envCanvas);
    envTexture.mapping = THREE.EquirectangularReflectionMapping;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTarget = pmrem.fromEquirectangular(envTexture);
    this.scene.environment = envTarget.texture;
    envTexture.dispose();
    pmrem.dispose();

    this.world = buildWorld(this.network, this.graphics);
    this.scene.add(this.world.group);
    this.scene.add(this.world.sunLight, this.world.sunLight.target, this.world.hemi, this.world.ambient);
    this.scene.fog = this.world.fog;

    // The streaming bubble must exist before anything asks it for window
    // glow, radius or density — build it straight after the world.
    this.streamer = new ChunkStreamer(this.world.group, this.network);
    this.streamer.setRadius(this.graphics.streamingRadius * 1000);
    this.streamer.setDensity(this.graphics.foliageDensity);
    this.worldDataLayer = new WorldDataLayer(
      this.world.group,
      this.network,
      (enabled) => {
        this.world.setGeographicMode(enabled);
        this.streamer.setWorldDataActive(enabled);
      },
      (message) => this.streamer.reportWorldDataIntegrationError(message),
    );
    this.travellers = buildRoadsideTravellers(this.network);
    this.world.group.add(this.travellers.group);
    this.spray = createSprayLayer();
    this.scene.add(this.spray.points);

    // forecourts are placed from the same road frames the furniture uses
    this.stations = stationSpots(
      this.network.samples.map((sample) => ({
        x: sample.position.x,
        y: sample.position.y,
        z: sample.position.z,
        tangentX: sample.tangent.x,
        tangentZ: sample.tangent.z,
        curvature: sample.curvature,
        distance: sample.distance,
        halfWidth: sample.halfWidth,
        isBridge: sample.isBridge,
      })),
    );
    this.tankLitres = tankFor(this.spec.id).litres;
    this.fuelLitres = this.tankLitres * 0.78;

    this.applyAtmosphere();

    this.vehicle = createVehicle(this.spec, this.paint, this.avatar);
    this.scene.add(this.vehicle.group);
    this.physics = new VehiclePhysics(this.spec, this.network);
    this.vehicle.setLights(this.lightsOn);
    this.vehicle.setIndicators(0);

    this.buildTraffic();
    this.applyGraphics();

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("resize", this.onResize);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.onResize());
      this.resizeObserver.observe(this.container);
    }
    this.renderer.domElement.addEventListener("webglcontextlost", (e) => e.preventDefault());
  }

  private buildTraffic() {
    const paints = [PAINTS[2], PAINTS[3], PAINTS[4], PAINTS[5], PAINTS[1]];
    const archetypes: VehicleArchetype[] = ["hatchback", "gt", "offroad", "hatchback", "gt"];
    for (let i = 0; i < 5; i++) {
      const spec = VEHICLES[archetypes[i]];
      const model = createVehicle(spec, paints[i], {
        name: `Traffic ${i + 1}`,
        age: 30,
        pronouns: "they/them",
        skin: "#E8B891",
        eyes: "#4A3728",
        hair: "crop",
        facialHair: "none",
        glasses: false,
        hat: "none",
        outfit: "wool-crew",
      });
      model.setLights(false);
      model.group.visible = true;
      this.scene.add(model.group);
      this.traffic.push({
        model,
        distance: 600 + i * 1450,
        speed: 17 + i * 2.4,
        lateral: i % 2 === 0 ? 3.3 : -3.3,
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Configuration                                                     */
  /* ---------------------------------------------------------------- */

  setOrigin(origin: LatLon) {
    this.resetAtOrigin(origin);
  }

  private resetAtOrigin(origin: LatLon) {
    const roadDistance = 120;
    const start = this.network.pointAtDistance(roadDistance);
    this.worldDataLayer?.clear();
    this.appliedWorldDataRegion = null;
    this.origin = enuToLatLon(origin, -start.position.x, -start.position.z);
    this.worldDataCenter = { ...origin };
    this.worldDataAnchor.set(start.position.x, 0, start.position.z);
    this.streamer?.setOrigin({ ...origin });
    this.worldDataRequestPending = true;
    this.physics.worldOffset.set(0, 0, 0);
    this.physics.resetTo(roadDistance);
    this.world.group.position.set(0, 0, 0);
    this.vehicle.group.position.copy(this.physics.position);
    this.cameraRig.setMode("chase");
  }

  setGraphics(graphics: GraphicsSettings) {
    this.graphics = { ...graphics };
    // a manual change retunes the adaptive ladder to the nearest step
    let nearest = 0;
    let best = Number.POSITIVE_INFINITY;
    QUALITY_LADDER.forEach((step, index) => {
      const distance =
        Math.abs(step.renderScale - graphics.renderScale) +
        Math.abs(step.shadows - graphics.shadowQuality) * 0.4 +
        Math.abs(step.foliage - graphics.foliageDensity) * 0.5;
      if (distance < best) {
        best = distance;
        nearest = index;
      }
    });
    this.qualityIndex = nearest;
    this.overStreak = 0;
    this.underStreak = 0;
    this.applyGraphics();
  }

  private applyGraphics() {
    if (!this.renderer) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.graphics.renderScale * 1.25));
    this.renderer.shadowMap.enabled = this.graphics.shadowQuality > 0;
    applyShadowQuality(this.world, this.graphics.shadowQuality as 0 | 1 | 2 | 3);
    this.streamer?.setRadius(this.graphics.streamingRadius * 1000);
    this.streamer?.setDensity(this.graphics.foliageDensity);
    this.onResize();
  }

  setAudioSettings(settings: AudioSettings) {
    this.audioSettings = { ...settings };
    this.audio.setMix(settings);
    this.audio.setMuted(settings.muted);
  }

  /** Smooth transition to a named preset (studio presets map onto the cycle). */
  setAtmosphere(preset: AtmospherePreset, duration = 2.6) {
    this.atmosphere = preset;
    const [hour, weather] = PRESET_CONDITIONS[preset];
    this.setConditions(hour, weather, duration);
  }

  /** Smooth transition to any hour + weather on the continuous cycle. */
  setConditions(hour: number, weather: WeatherKey, duration = 6) {
    this.atmosFrom = { ...this.atmosState };
    this.atmosTo = conditionsAt(hour, weather);
    this.atmosT = 0;
    this.atmosDuration = Math.max(0.001, duration);
    this.weatherKey = weather;
  }

  private applyAtmosphere() {
    applyAtmosphereState(this.world, this.atmosState);
    this.streamer?.setWindowGlow(this.atmosState.windowGlow);
  }

  setVehicle(archetype: VehicleArchetype, paintId: string) {
    this.spec = VEHICLES[archetype];
    this.paint = PAINTS.find((p) => p.id === paintId) ?? PAINTS[0];
    const position = this.physics.position.clone();
    const yaw = this.physics.yaw;
    // the fuel you had stays with you; only the tank size changes
    const fuelFraction = this.tankLitres > 0 ? this.fuelLitres / this.tankLitres : 0.78;
    const nextTank = tankFor(archetype).litres;
    this.tankLitres = nextTank;
    this.fuelLitres = fuelFraction * nextTank;
    // the old model owns the passenger rigs — remember who is aboard and
    // re-seat them in the new one rather than silently ejecting them
    const aboard = this.passengers.map((passenger) => ({
      seatIndex: passenger.seatIndex,
      spotIndex: passenger.spotIndex,
      handle: passenger.handle,
      destination: passenger.destination,
    }));
    this.passengers.length = 0;
    this.vehicle.dispose();
    this.scene.remove(this.vehicle.group);
    this.vehicle = createVehicle(this.spec, this.paint, this.avatar);
    this.scene.add(this.vehicle.group);
    for (const person of aboard) {
      const identity = travellerIdentity(person.spotIndex);
      const rig = this.vehicle.addOccupant(identity.avatar, person.seatIndex);
      rig.setLook(0, 0);
      this.passengers.push({
        rig,
        seatIndex: person.seatIndex,
        handle: person.handle,
        destination: person.destination,
        spotIndex: person.spotIndex,
        boardedAt: performance.now() - 1e6,
        lookPhase: Math.random() * Math.PI * 2,
        phoneAt: performance.now() + 20000 + Math.random() * 40000,
        baseX: rig.group.position.x,
        baseZ: rig.group.position.z,
      });
    }
    this.physics.setSpec(this.spec);
    this.physics.position.copy(position);
    this.physics.yaw = yaw;
    this.vehicle.setLights(this.lightsOn);
    this.vehicle.setIndicators(this.indicator);
  }

  setAvatar(avatar: AvatarSpec) {
    this.avatar = avatar;
  }

  setPaint(paintId: string) {
    this.paint = PAINTS.find((p) => p.id === paintId) ?? PAINTS[0];
    this.vehicle.setPaint(this.paint.hex);
  }

  /** Remapped keys — a key belongs to exactly one action. */
  setBindings(bindings: Bindings) {
    this.bindings = bindings;
    this.keys.clear();
  }

  setCameraMode(mode: CameraMode) {
    this.cameraRig.setMode(mode);
  }

  /** Studio mode: the camera slowly orbits the car while the player configures. */
  setShowroom(showroom: boolean) {
    this.showroom = showroom;
  }

  /** Reduced motion — parks camera drift and shake when asked. */
  setReducedMotion(reduced: boolean) {
    this.reducedMotion = reduced;
  }

  cycleCamera(): CameraMode {
    return this.cameraRig.cycle();
  }

  setPhoneRaised(raised: boolean) {
    this.phoneRaisedLocal = raised;
    this.vehicle.avatar.setPhoneRaised(raised);
  }

  /** Live tuning — applied to physics immediately and replicated. */
  setTuning(tuning: Partial<TuningSetup> | null) {
    this.tuning = clampTuning(tuning);
    this.physics.setTuning(this.tuning);
    this.vehicle.avatar.setPhoneRaised(this.phoneRaisedLocal);
  }

  get currentTuning(): TuningSetup {
    return this.tuning;
  }

  /** Drive someone's logged trip again as a ghost on the road. */
  setReplay(samples: ReplaySample[], speed = 1) {
    this.replaySamples = samples ?? [];
    this.replayTime = 0;
    this.replaySpeed = speed;
    if (!this.ghost && this.replaySamples.length > 1) {
      const ghostAvatar: AvatarSpec = {
        name: "Ghost",
        age: 30,
        pronouns: "they/them",
        skin: "#E8B891",
        eyes: "#4A3728",
        hair: "crop",
        facialHair: "none",
        glasses: false,
        hat: "none",
        outfit: "wool-crew",
      };
      this.ghost = createVehicle(VEHICLES.hatchback, PAINTS[4], ghostAvatar);
      this.ghost.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) {
          if (!material) continue;
          const mat = material as THREE.Material;
          mat.transparent = true;
          mat.opacity = 0.42;
          mat.depthWrite = false;
        }
      });
      this.scene.add(this.ghost.group);
    }
  }

  /** Who is in the car — drives the spatial cabin audio. */
  setCabinOccupancy(occupants: CabinOccupant[]) {
    this.cabinOccupants = occupants;
  }

  /** Distance to the nearest person waiting at the verge, in metres. */
  nearestTraveller(): number {
    let nearest = Number.POSITIVE_INFINITY;
    if (!this.travellers) return nearest;
    for (const spot of this.travellers.spots) {
      const distance = Math.hypot(
        spot.x - this.physics.position.x - this.physics.worldOffset.x,
        spot.z - this.physics.position.z - this.physics.worldOffset.z,
      );
      if (distance < nearest) nearest = distance;
    }
    return nearest;
  }

  /** The nearest traveller with their thumb out, and whether they can be picked up. */
  nearestHailingTraveller(): {
    spotIndex: number;
    distanceM: number;
    handle: string;
    destination: string;
    eligible: boolean;
    reason: string;
    seatIndex: number | null;
  } | null {
    if (!this.travellers) return null;
    let best: { index: number; distance: number } | null = null;
    this.travellers.spots.forEach((spot, index) => {
      if (spot.pose !== "hitchhiking") return;
      if (this.passengers.some((passenger) => passenger.spotIndex === index)) return;
      const distance = Math.hypot(
        spot.x - this.physics.position.x - this.physics.worldOffset.x,
        spot.z - this.physics.position.z - this.physics.worldOffset.z,
      );
      if (distance > 220) return;
      if (!best || distance < best.distance) best = { index, distance };
    });
    if (!best) return null;
    const chosen = best as { index: number; distance: number };
    const identity = travellerIdentity(chosen.index);
    const decision = canPickUp({
      distanceM: chosen.distance,
      speedKmh: this.physics.speedKmh,
      hailing: true,
      takenSeats: [0, ...this.passengers.map((passenger) => passenger.seatIndex)],
      sinceLastMs: performance.now() - this.lastPickupAt,
    });
    return {
      spotIndex: chosen.index,
      distanceM: chosen.distance,
      handle: identity.handle,
      destination: identity.destination,
      eligible: decision.allowed,
      reason: decision.reason,
      seatIndex: decision.seatIndex,
    };
  }

  /** Offer the nearest hailing traveller a seat. */
  pickUpTraveller(): { ok: boolean; message: string } {
    const target = this.nearestHailingTraveller();
    if (!target) return { ok: false, message: "Nobody is hailing within reach" };
    if (!target.eligible || target.seatIndex === null) {
      return { ok: false, message: `${target.handle} — ${target.reason}` };
    }
    if (this.passengers.length >= MAX_PASSENGERS) {
      return { ok: false, message: "Every seat is taken" };
    }
    const identity = travellerIdentity(target.spotIndex);
    const rig = this.vehicle.addOccupant(identity.avatar, target.seatIndex);
    this.lastPickupAt = performance.now();
    this.passengers.push({
      rig,
      seatIndex: target.seatIndex,
      handle: identity.handle,
      destination: identity.destination,
      spotIndex: target.spotIndex,
      boardedAt: performance.now(),
      lookPhase: Math.random() * Math.PI * 2,
      phoneAt: performance.now() + 14000 + Math.random() * 40000,
      baseX: rig.group.position.x,
      baseZ: rig.group.position.z,
    });
    this.physics.setExtraMass(passengerMassKg(this.passengers.length));
    this.audio.click(520, 0.09, 0.16, "triangle");
    return { ok: true, message: gratitudeLine(identity.handle, identity.destination) };
  }

  /** Let the most recent passenger out — only when you are nearly stopped. */
  dropOffPassenger(): { ok: boolean; message: string } {
    if (this.passengers.length === 0) return { ok: false, message: "Nobody is riding along" };
    if (this.physics.speedKmh > 8) return { ok: false, message: "Stop before letting anyone out" };
    const passenger = this.passengers[this.passengers.length - 1];
    this.vehicle.removeOccupant(passenger.rig);
    this.passengers.pop();
    this.physics.setExtraMass(passengerMassKg(this.passengers.length));
    this.vehicle.setDoorOpen(0);
    this.doorTimer = 0;
    this.audio.click(420, 0.09, 0.14, "triangle");
    return { ok: true, message: farewellLine(passenger.handle) };
  }

  /** Start or stop filling the tank. Only possible stopped at a pump. */
  setRefuelling(on: boolean): { ok: boolean; message: string } {
    if (!on) {
      const was = this.refuelling;
      this.refuelling = false;
      return { ok: was, message: was ? "Refuelling stopped" : "Not refuelling" };
    }
    const tank = tankFor(this.spec.id);
    const gate = canRefuel({
      distanceM: this.nearestFuelStation?.distanceM ?? Number.POSITIVE_INFINITY,
      speedKmh: this.physics.speedKmh,
      litres: this.fuelLitres,
      tank,
    });
    if (!gate.allowed) {
      this.refuelling = false;
      return { ok: false, message: gate.reason };
    }
    this.refuelling = true;
    this.audio.click(680, 0.06, 0.12, "square");
    return {
      ok: true,
      message: `Filling at ${this.nearestFuelStation?.station.name ?? "the pump"}`,
    };
  }

  get isRefuelling() {
    return this.refuelling;
  }

  /** Someone at the verge waves back — their arm lifts for a moment. */
  pulseTraveller() {
    this.travellers?.pulse();
  }

  /** An occupant changing seat: slide them across and swing the doors. */
  setOccupantSeat(seatIndex: number) {
    this.vehicle.avatar.setSeat(seatIndex);
    this.doorTimer = 1.2;
  }

  /** Mechanical wear state — restored from the server, applied to the solver. */
  setWear(wear: Partial<WearState> | null) {
    this.wear = clampWear(wear);
    this.physics.setWearEffects(wearEffects(this.wear));
  }

  get currentWear(): WearState {
    return this.wear;
  }

  /** Quick-emote gesture (see EMOTES) — played locally and replicated. */
  setEmote(id: number) {
    this.localEmote = id;
    this.vehicle.avatar.setEmote(id);
    // The gesture is a one-shot: return to 0 once it has played so peers see
    // a fresh change (and therefore replay) the next time the same emote fires.
    if (this.emoteReset) window.clearTimeout(this.emoteReset);
    if (id > 0) {
      this.emoteReset = window.setTimeout(() => {
        this.localEmote = 0;
      }, id === 1 ? 2150 : 1550);
    }
  }

  setRideHeight(scale: number) {
    this.physics.rideHeightScale = clamp(scale, 0.82, 1.28);
  }

  setCabinLight(hex: string) {
    this.vehicle.setCabinColor(hex);
  }

  private lastTickBytes = 0;
  private bandwidthWindow: { at: number; bytes: number }[] = [];
  private weatherKey: WeatherKey = "clear";
  private atmosState: AtmosphereState = presetState("golden-hour");
  private atmosFrom: AtmosphereState = this.atmosState;
  private atmosTo: AtmosphereState = this.atmosState;
  private atmosT = 1;
  private atmosDuration = 1;
  private phoneRaisedLocal = false;
  private localEmote = 0;
  private lastGear = 0;
  private lastRpm = 0;
  private drivetrainLayers: DrivetrainLayers | null = null;
  private worldLayers: WorldAudioLayers = {
    traffic: 0,
    trafficPan: 0,
    glassDrops: 0,
    glassIntensity: 0,
    birdsong: 0,
    presence: 0,
  };
  private wear: WearState = FRESH_WEAR;
  private emoteReset: number | null = null;

  /** Compact tick deltas from the transport layer. */
  applyTick(packet: TickPacket) {
    let bytes = 0;
    for (const frame of Object.values(packet.d)) bytes += deltaBytes(frame);
    this.lastTickBytes = bytes;
    const now = Date.now();
    this.bandwidthWindow.push({ at: now, bytes });
    while (this.bandwidthWindow.length > 64 || (this.bandwidthWindow[0] && now - this.bandwidthWindow[0].at > 3000)) {
      this.bandwidthWindow.shift();
    }
    this.entities.applyTick(packet);
  }

  /** Rolling tick bandwidth over the last few seconds, in bytes/second. */
  get bandwidth(): number {
    const now = Date.now();
    const window = this.bandwidthWindow.filter((entry) => now - entry.at < 3000);
    if (window.length === 0) return 0;
    const bytes = window.reduce((sum, entry) => sum + entry.bytes, 0);
    const span = Math.max(1000, now - window[0].at);
    return Math.round((bytes * 1000) / span);
  }

  /** Remote horn broadcast — positional with Doppler. */
  remoteHonk(playerId: string, latitude: number, longitude: number, vehicle: VehicleArchetype) {
    const east =
      (longitude - this.origin.longitude) * 111320 * Math.cos((this.origin.latitude * Math.PI) / 180);
    const north = (latitude - this.origin.latitude) * 110540;
    const x = east - this.physics.position.x;
    const z = north - this.physics.position.z;
    const sample = this.entities.sample(playerId);
    const closing = sample ? (sample.speed / 3.6) * Math.cos(sample.heading) : 0;
    this.audio.honkAt({ x, y: 1.2, z }, closing, VEHICLES[vehicle]);
  }

  /** CarSync → dashboard screen (CSS3D-style diegetic display). */
  setMedia(title: string | null, playing: boolean) {
    this.vehicle.setMedia(title, playing);
    // media ducks the world and engine beds while it plays
    this.audio.setMediaPlaying(playing);
  }

  toggleLights() {
    this.lightsOn = !this.lightsOn;
    this.vehicle.setLights(this.lightsOn);
    return this.lightsOn;
  }

  toggleHazards() {
    this.hazards = !this.hazards;
    this.indicator = this.hazards ? 2 : 0;
    this.vehicle.setIndicators(this.indicator);
    return this.hazards;
  }

  setIndicator(mode: number) {
    const nextMode = mode === this.indicator ? 0 : mode;
    this.indicator = nextMode;
    this.hazards = nextMode === 2;
    this.vehicle.setIndicators(nextMode);
    this.indicatorTimer = 0;
  }

  honk(down: boolean) {
    if (down === this.hornDown) return;
    this.hornDown = down;
    this.audio.horn(down, this.spec);
  }

  /** Teleport in geodetic space: reset the local world around a new spot. */
  teleportTo(origin: LatLon) {
    this.resetAtOrigin(origin);
  }

  syncRemote(players: PlayerRecord[]) {
    const seen = new Set<string>();
    for (const player of players) {
      if (player.isLocal) continue;
      seen.add(player.id);
      let model = this.remote.get(player.id);
      if (!model) {
        model = createVehicle(VEHICLES[player.vehicle], PAINTS.find((p) => p.id === player.paint) ?? PAINTS[0], player.avatar);
        model.setLights(player.telemetry.lights);
        this.scene.add(model.group);
        this.remote.set(player.id, model);
      }
      this.remoteSpec.set(player.id, VEHICLES[player.vehicle]);
      this.remoteTuning.set(player.id, clampTuning(player.tuning));
    }

    // Full-state baseline for the interpolation buffer; movement itself is
    // applied every frame in updateRemote() from the buffered snapshots.
    this.entities.applyBaseline(
      players
        .filter((player) => !player.isLocal)
        .map((player) => ({
          playerId: player.id,
          telemetry: {
            ...player.telemetry,
            steering: player.telemetry.steering ?? 0,
            wheelSpin: player.telemetry.wheelSpin ?? 0,
            throttle: player.telemetry.throttle ?? 0,
            brake: player.telemetry.brake ?? 0,
          },
        })),
    );
    for (const [id, model] of this.remote) {
      if (!seen.has(id)) {
        this.scene.remove(model.group);
        model.dispose();
        this.remote.delete(id);
      }
    }
  }

  /**
   * Per-frame entity interpolation: remote vehicles are drawn from the
   * snapshot buffer ~180 ms behind the newest tick, with heading and wheel
   * state interpolated so 4 Hz telemetry still reads as continuous motion.
   */
  private updateRemote(dt: number) {
    const clock = formatHour(this.atmosState.hour);
    const samples = this.entities.sampleAll();
    for (const [id, sample] of samples) {
      const model = this.remote.get(id);
      if (!model) continue;
      const spec = this.remoteSpec.get(id) ?? VEHICLES.hatchback;

      const east =
        (sample.longitude - this.origin.longitude) *
        111320 *
        Math.cos((this.origin.latitude * Math.PI) / 180);
      const north = (sample.latitude - this.origin.latitude) * 110540;
      const x = east - this.physics.worldOffset.x;
      const z = north - this.physics.worldOffset.z;
      const dist = Math.hypot(x - this.physics.position.x, z - this.physics.position.z);
      model.group.visible = dist < 3200;
      if (!model.group.visible) continue;

      const y = this.network.groundHeight(east, north);
      const remoteTuning = this.remoteTuning.get(id);
      const rideOffset = remoteTuning ? (remoteTuning.rideHeight - 1) * 0.34 : 0;
      model.group.position.set(x, y + 0.12 + rideOffset, z);
      model.group.rotation.y = (sample.heading * Math.PI) / 180;
      model.setLights(sample.lights);
      model.setIndicators(sample.hazards ? 2 : 0);
      // remote lamps flash on the same shared clock as ours
      model.applyLights(
        lightPattern(
          {
            headlights: sample.lights,
            brake: sample.brake ?? 0,
            indicator: ((sample.hazards ? 2 : sample.indicator ?? 0) as LightState["indicator"]),
            reverse: sample.speed < -0.2,
            fogLamps: sample.surface === "gravel",
          },
          performance.now(),
        ),
      );
      // occupant IK replicated over the wire
      model.avatar.setLook(sample.lookYaw ?? 0, sample.lookPitch ?? 0);
      model.avatar.setPhoneRaised(Boolean(sample.phoneRaised));
      model.avatar.setEmote(sample.emote ?? 0);
      model.update(dt, {
        speedKmh: sample.speed,
        rpm: sample.rpm,
        redline: spec.redline,
        gear: sample.gear,
        steering: (sample.steering ?? 0) * 1.35,
        clock,
        fuel: 0.6,
        range: 240,
      });
    }
  }

  captureFrame(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL("image/jpeg", 0.84);
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    const code = e.code;
    if (["Tab", "Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(code)) {
      e.preventDefault();
    }
    this.keys.add(code);
    switch (bindingFor(this.bindings, code)) {
      case "phone":
        this.opts.onHotkey("togglePhone");
        break;
      case "mount":
        this.opts.onHotkey("phoneMount");
        break;
      case "camera":
        this.opts.onHotkey("cycleCamera");
        break;
      case "lights":
        this.opts.onHotkey("toggleLights");
        break;
      case "hazards":
        this.opts.onHotkey("toggleHazards");
        break;
      case "indicatorLeft":
        this.opts.onHotkey("indicatorLeft");
        break;
      case "indicatorRight":
        this.opts.onHotkey("indicatorRight");
        break;
      case "horn":
        this.honk(true);
        this.opts.onHotkey("horn");
        break;
      case "pickup":
        this.opts.onHotkey("pickup");
        break;
      case "dropoff":
        this.opts.onHotkey("dropoff");
        break;
      case "refuel":
        this.opts.onHotkey("refuel");
        break;
      case "reset":
        this.opts.onHotkey("reset");
        break;
      case "emote":
        this.setEmote(Number(code.replace("Digit", "")) || 1);
        this.opts.onHotkey("emote");
        break;
      default:
        break;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
    if (bindingFor(this.bindings, e.code) === "horn") {
      this.honk(false);
      this.opts.onHotkey("hornEnd");
    }
    if (bindingFor(this.bindings, e.code) === "refuel") this.setRefuelling(false);
  };

  private onResize = () => {
    if (!this.renderer) return;
    const width = Math.max(320, this.container.clientWidth || window.innerWidth);
    const height = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  };

  private readInput(): { throttle: number; brake: number; steering: number; handbrake: number } {
    const down = (action: InputAction) => this.bindings[action].some((code) => this.keys.has(code));
    let throttle = down("throttle") ? 1 : 0;
    let brake = down("brake") ? 1 : 0;
    let steering = 0;
    if (down("steerLeft")) steering += 1;
    if (down("steerRight")) steering -= 1;
    const handbrake = down("handbrake") ? 1 : 0;

    // on-screen driving controls (touch / coarse pointers)
    if (this.touch.throttle > throttle) throttle = this.touch.throttle;
    if (this.touch.brake > brake) brake = this.touch.brake;
    if (this.touch.steering !== 0) steering = this.touch.steering;
    const touchHandbrake = this.touch.handbrake;

    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && pads.length > 0 ? pads[0] : null;
    if (pad) {
      const axis = Math.abs(pad.axes[0]) > 0.12 ? pad.axes[0] : 0;
      steering -= axis;
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.05) throttle = rt;
      if (lt > 0.05) brake = lt;
    }
    return {
      throttle: clamp(throttle, 0, 1),
      brake: clamp(brake, 0, 1),
      steering: clamp(steering, -1, 1),
      handbrake: clamp(Math.max(handbrake, touchHandbrake), 0, 1),
    };
  }

  /** Touch / on-screen driving controls, merged with keyboard and gamepad. */
  setTouchInput(partial: Partial<{ steering: number; throttle: number; brake: number; handbrake: number }>) {
    this.touch = { ...this.touch, ...partial };
  }

  /* ---------------------------------------------------------------- */
  /* Loop                                                              */
  /* ---------------------------------------------------------------- */

  start(options: { audio?: boolean } = {}) {
    if (options.audio) {
      void this.audio.start().catch((error) => {
        console.error("[meridian] audio startup failed", error);
      });
    }
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.ignitionAt = performance.now();
    const frame = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(frame);
      const dt = Math.min(0.08, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.step(dt);
    };
    this.raf = requestAnimationFrame(frame);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /**
   * Frame wrapper: a single subsystem failure must never take the whole
   * simulation down. Errors are logged (first few only) and the loop keeps
   * running; sustained failure stops it cleanly instead of spamming.
   */
  private step(dt: number) {
    try {
      this.stepFrame(dt);
      this.stepErrors = 0;
    } catch (error) {
      this.stepErrors += 1;
      if (this.stepErrors <= 3) console.error("[meridian] frame error", error);
      if (this.stepErrors > 60) {
        console.error("[meridian] stopping simulation: repeated frame errors");
        this.stop();
      }
    }
  }

  private stepFrame(dt: number) {
    this.frameTimes.push(dt * 1000);
    if (this.frameTimes.length > 120) this.frameTimes.shift();
    this.fpsSamples.push(1 / Math.max(0.001, dt));
    if (this.fpsSamples.length > 30) this.fpsSamples.shift();
    this.fps = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;

    // Atmosphere transition — everything tweens, nothing snaps.
    if (this.atmosT < 1) {
      this.atmosT = Math.min(1, this.atmosT + dt / this.atmosDuration);
      const eased = this.atmosT * this.atmosT * (3 - 2 * this.atmosT);
      this.atmosState = lerpAtmosphere(this.atmosFrom, this.atmosTo, eased);
    }
    this.applyAtmosphere();
    this.physics.setWetness(this.atmosState.wetness);
    const clock = formatHour(this.atmosState.hour);

    // fixed-step physics
    this.accumulator = Math.min(this.accumulator + dt, FIXED_STEP * 6);
    const input = this.readInput();
    while (this.accumulator >= FIXED_STEP) {
      this.physics.update(FIXED_STEP, input);
      this.accumulator -= FIXED_STEP;
    }

    // floating origin — keep the vehicle within 1.2 km of the scene origin
    if (this.physics.position.length() > 1200) {
      const shift = new THREE.Vector3(this.physics.position.x, 0, this.physics.position.z);
      this.physics.worldOffset.add(shift);
      this.physics.position.x = 0;
      this.physics.position.z = 0;
      this.world.group.position.set(-this.physics.worldOffset.x, 0, -this.physics.worldOffset.z);
    }

    const worldX = this.physics.position.x + this.physics.worldOffset.x;
    const worldZ = this.physics.position.z + this.physics.worldOffset.z;
    this.streamer.update(worldX, worldZ);
    this.worldDataLayer.updateTerrain(worldX, worldZ, this.graphics.streamingRadius * 1000);
    this.updateWorldData(worldX, worldZ);

    if (this.showroom && !this.reducedMotion) {
      this.cameraRig.state.orbitYaw += dt * 0.075;
    }

    // vehicle mesh
    const renderPos = this.physics.position.clone().sub(this.physics.worldOffset);
    this.vehicle.group.position.copy(renderPos);
    this.vehicle.group.quaternion.copy(this.physics.quaternion);
    const wheelTravel = this.physics.suspensionTravel;
    this.vehicle.wheels.forEach((wheel, i) => {
      wheel.suspensionOffset = clamp(wheelTravel[i] * 0.55, -0.14, 0.14);
    });

    const speedKmh = this.physics.speedKmh;

    // exterior lamps — one pattern shared by gauges, HUD and mirrors
    const lightState: LightState = {
      headlights: this.lightsOn,
      brake: this.physics.brake,
      indicator: this.indicator as LightState["indicator"],
      reverse: this.physics.speed < -0.2,
      fogLamps: this.atmosState.wetness > 0.4 || this.atmosState.fogDensity > 0.0004,
    };
    this.vehicle.applyLights(lightPattern(lightState, performance.now()));

    // mechanical wear accrues from exactly how the car is being driven
    const wearRatesNow = wearRates({
      speedKmh,
      rpm: this.physics.rpm,
      redline: this.spec.redline,
      throttle: this.physics.throttle,
      brake: this.physics.brake,
      slip: this.physics.slip,
      surface: this.physics.surface,
      offroad: this.physics.surface === "gravel",
      gForce: Math.abs(this.physics.gLateral) + Math.abs(this.physics.gLongitudinal),
    });
    this.wear = applyWear(this.wear, wearRatesNow, dt);
    const wear = wearEffects(this.wear);
    this.physics.setWearEffects(wear);

    // ignition sequence: key-on, gauge sweep, cranking, catch, idle
    const ignition = ignitionState(performance.now() - this.ignitionAt, {
      idleRpm: this.spec.idleRpm,
      redline: this.spec.redline,
    });
    this.ignition = ignition;

    // Fuel: the tank burns from the same load model the drivetrain uses,
    // and what is left decides how much power the engine may deliver.
    const tank = tankFor(this.spec.id);
    this.tankLitres = tank.litres;
    const flow = fuelFlowLph(
      {
        throttle: this.physics.throttle,
        rpm: this.physics.rpm,
        idleRpm: this.spec.idleRpm,
        redline: this.spec.redline,
        massKg: this.spec.massKg,
        extraMassKg: this.physics.extraMass,
        wetness: this.atmosState.wetness,
        offroad: this.physics.surface === "gravel",
      },
      tank,
    );
    const wasDry = this.fuelLitres <= 0.001;
    this.fuelLitres = Math.max(0, this.fuelLitres - (flow / 3600) * dt);
    const fuelNow = fuelState(this.fuelLitres, tank);
    this.physics.setFuelDelivery(fuelNow.delivery);

    const fuelBlend = 1 - Math.exp(-dt * 0.55);
    this.avgFlowLph = this.avgFlowLph === 0 ? flow : this.avgFlowLph + (flow - this.avgFlowLph) * fuelBlend;
    this.avgSpeedKmh =
      this.avgSpeedKmh === 0 ? speedKmh : this.avgSpeedKmh + (speedKmh - this.avgSpeedKmh) * fuelBlend;

    this.nearestFuelStation = nearestStation(this.stations, worldX, worldZ);

    if (this.refuelling) {
      const gate = canRefuel({
        distanceM: this.nearestFuelStation?.distanceM ?? Number.POSITIVE_INFINITY,
        speedKmh,
        litres: this.fuelLitres,
        tank,
      });
      if (gate.allowed) {
        this.fuelLitres = refuelStep(this.fuelLitres, tank, dt);
      } else {
        this.refuelling = false;
      }
      if (this.fuelLitres >= tank.litres - 0.02) this.refuelling = false;
    }
    if (!wasDry && this.fuelLitres <= 0.001) this.opts.onHotkey("refuelEnd");

    this.fuelRangeKm = rangeKm(
      this.fuelLitres,
      this.avgFlowLph || flow,
      Math.max(8, this.avgSpeedKmh),
    );
    this.fuelLevel = fuelNow.level;
    this.fuelWarning = fuelNow.warning;
    this.fuelL100 = Number.isFinite(litresPer100Km(flow, speedKmh))
      ? Number(litresPer100Km(flow, speedKmh).toFixed(1))
      : null;

    this.vehicle.update(dt, {
      speedKmh,
      rpm: this.physics.rpm,
      redline: this.spec.redline,
      gear: this.physics.gear,
      steering: clamp(this.physics.steeringAngle, -1, 1),
      clock,
      fuel: tank.litres > 0 ? this.fuelLitres / tank.litres : 0,
      range: this.fuelRangeKm,
      brake: this.physics.brake,
      backlight: backlightLevel(this.lightsOn, this.atmosState.ambient, this.atmosState.wetness),
      selfTest: ignition.sweep,
    });

    // camera
    this.cameraRig.update(dt, this.physics, this.spec, this.camera, this.physics.worldOffset, this.reducedMotion);
    this.vehicle.avatar.head.visible = this.cameraRig.state.mode !== "cockpit";
    const inCabin =
      this.cameraRig.state.mode === "cockpit" ||
      this.cameraRig.state.mode === "passenger" ||
      this.cameraRig.state.mode === "phone" ||
      this.cameraRig.state.mode === "infotainment";
    this.audio.setInCabin(inCabin);
    this.audio.update(dt, this.spec, {
      rpm: this.physics.rpm,
      throttle: this.physics.throttle,
      brake: this.physics.brake,
      speedKmh,
      slip: this.physics.slip,
      surface: this.physics.surface,
      indicator: this.indicator,
      exhaust: this.tuning.exhaust,
      wetness: this.atmosState.wetness,
      wearRoughness: wear.noteRoughness,
      wearSqueal: wear.brakeSqueal,
    });

    // kerb strikes knock the bodywork — a short thump through the cabin
    if (this.physics.kerbRattle > 0.55) {
      this.audio.click(140 + this.physics.kerbRattle * 110, 0.07, 0.13, "triangle");
      this.physics.kerbRattle = 0.25;
    }

    // near-misses: traffic that fills the window gets a jolt and a mark
    this.impactTimer = Math.max(0, this.impactTimer - dt);
    if (this.impactTimer <= 0) {
      for (const car of this.traffic) {
        const distance = car.model.group.position.distanceTo(renderPos);
        if (distance > 3.4 || distance < 0.15) continue;
        const closing = Math.abs(this.physics.speed - car.speed);
        const event = impactEvent({
          relativeSpeedMs: closing,
          massKg: this.spec.massKg,
          angleRad: 0.32,
          distanceM: distance,
        });
        if (event.kind === "clear") continue;
        this.impactTimer = 1.4;
        this.lastImpact = event.kind;
        this.chassisDamage = damageFrom(event.severity, this.chassisDamage);
        this.cameraRig.impulse(event.shake * 0.6);
        this.audio.impact(event.severity);
        break;
      }
    }

    // cabin voices and the phone speaker, placed by seat
    const listenerInCabin =
      this.cameraRig.state.mode === "cockpit" ||
      this.cameraRig.state.mode === "passenger" ||
      this.cameraRig.state.mode === "phone" ||
      this.cameraRig.state.mode === "infotainment";
    const cabinLayer = cabinAudio({
      // room-mates plus whoever is riding along from the verge
      occupants: [
        ...this.cabinOccupants,
        ...this.passengers.map((passenger) => ({
          seatIndex: passenger.seatIndex,
          speaking: !(performance.now() > passenger.phoneAt),
          phone: performance.now() > passenger.phoneAt,
          volume: 0.62,
        })),
      ],
      listenerSeat: this.cameraRig.state.mode === "passenger" ? 1 : 0,
      cabinWidthM: 1.8,
      inCabin: listenerInCabin,
    });
    this.cabinLayer = cabinLayer;
    this.audio.updateCabin(dt, cabinLayer);

    // drivetrain layers — load, overrun crackles, gearbox whine, shifts
    const drivetrain = drivetrainFor({
      speedKmh,
      rpm: this.physics.rpm,
      redline: this.spec.redline,
      idleRpm: this.spec.idleRpm,
      gear: this.physics.gear,
      previousGear: this.lastGear || this.physics.gear,
      previousRpm: this.lastRpm || this.physics.rpm,
      throttle: this.physics.throttle,
      brake: this.physics.brake,
      engineTone: this.spec.engineTone,
    });
    this.lastGear = this.physics.gear;
    this.lastRpm = this.physics.rpm;
    this.drivetrainLayers = drivetrain;
    this.audio.updateDrivetrain(dt, drivetrain);

    // environmental beds — wind, rain, insects, birds, storm rumble
    this.audio.updateSoundscape(dt, soundscapeFor(this.atmosState), speedKmh);

    // surface interaction — wet reflections, beam scatter and wheel spray
    const visual = surfaceVisual({
      wetness: this.atmosState.wetness,
      speedKmh,
      offroad: this.physics.surface === "gravel",
      fog: Math.min(1, this.atmosState.fogDensity / 0.0009),
      precipitation: this.atmosState.precipitation,
      lightsOn: this.lightsOn,
    });
    this.surfaceVisual = visual;
    this.vehicle.setBeamScatter(visual.beamLengthM, visual.beamOpacity);
    this.spray?.points.position.copy(renderPos);
    this.spray?.update(dt, visual.spray, speedKmh);

    // world audio — traffic, glass, birds and whoever is at the verge
    let nearestCarM = 9999;
    let nearestCarSpeed = 0;
    let audibleCars = 0;
    for (const car of this.traffic) {
      const distance = car.model.group.position.distanceTo(renderPos);
      if (distance < 900) audibleCars++;
      if (distance < nearestCarM) {
        nearestCarM = distance;
        nearestCarSpeed = car.speed * 3.6;
      }
    }
    let nearestTravellerM = 9999;
    if (this.travellers) {
      for (const spot of this.travellers.spots) {
        const distance = Math.hypot(spot.x - renderPos.x - this.physics.worldOffset.x, spot.z - renderPos.z - this.physics.worldOffset.z);
        if (distance < nearestTravellerM) nearestTravellerM = distance;
      }
    }
    const stream = this.streamer?.stats();
    const worldLayers = worldAudio({
      nearestCarM,
      carCount: audibleCars,
      relativeSpeedKmh: Math.abs(speedKmh - nearestCarSpeed),
      wetness: this.atmosState.wetness,
      speedKmh,
      treeDensity: Math.min(1, (stream?.trees ?? 0) / 2400),
      daylight: Math.max(0, Math.sin(this.atmosState.elevation)),
      precipitation: this.atmosState.precipitation,
      nearestTravellerM,
    });
    this.worldLayers = worldLayers;
    this.audio.updateWorld(dt, worldLayers);

    // wet-road bed — spray behind the car and the wipers on their cadence
    this.physics.setTread(1 - this.wear.tyres);
    this.audio.updateWeather(dt, {
      wetness: this.atmosState.wetness,
      speedKmh,
      spray: this.physics.wetState.spray,
      wiperIntervalMs: this.physics.wetState.wiperIntervalMs,
      wiperIntensity: this.physics.wetState.wiperIntensity,
    });

    // roadside travellers run their hailing cycle on the shared clock
    this.travellers?.update(performance.now());

    // doors swing while an occupant changes seat
    if (this.doorTimer > 0) {
      this.doorTimer = Math.max(0, this.doorTimer - dt);
      const phase = 1 - this.doorTimer / 1.2;
      this.vehicle.setDoorOpen(Math.sin(Math.min(1, phase) * Math.PI));
    }

    // boarded travellers climb in, settle, look around and sometimes
    // take out their phone — exactly like the people you share a room with
    const now = performance.now();
    let boarding = false;
    for (const passenger of this.passengers) {
      const elapsed = now - passenger.boardedAt;
      const phase = boardingPhase(elapsed, passenger.seatIndex);
      if (phase.progress < 1) boarding = true;

      const seat = SEAT_POSITIONS[passenger.seatIndex] ?? SEAT_POSITIONS[1];
      const outside = phase.phase === "walking" ? 1 : phase.phase === "door" ? 0.6 : phase.phase === "entering" ? 0.2 : 0;
      const side = seat.x >= 0 ? 1 : -1;
      passenger.rig.group.position.x = passenger.baseX + side * outside * 0.82;
      passenger.rig.group.position.z = passenger.baseZ - outside * 0.34;
      passenger.rig.group.rotation.y = outside > 0 ? -side * outside * 0.7 : 0;

      if (phase.progress >= 1) {
        // settled: glance around the cabin, and eventually their phone
        passenger.lookPhase += dt * 0.35;
        const look = Math.sin(passenger.lookPhase) * 0.5;
        passenger.rig.setLook(look, Math.sin(passenger.lookPhase * 0.6) * 0.08);
        const onPhone = now > passenger.phoneAt;
        passenger.rig.setPhoneRaised(onPhone);
        if (onPhone && now - passenger.phoneAt > 22000) passenger.phoneAt = now + 25000 + Math.random() * 45000;
      }
    }
    if (boarding) this.vehicle.setDoorOpen(boardingPhase(now - (this.passengers.at(-1)?.boardedAt ?? now), 1).doorOpen);
    else if (this.doorTimer === 0 && this.passengers.length > 0) this.vehicle.setDoorOpen(0);

    // the ghost drives its logged trip again
    if (this.ghost && this.replaySamples.length > 1) {
      this.replayTime += dt * this.replaySpeed;
      const pose = ghostPose(this.replaySamples, this.replayTime);
      if (pose) {
        const east =
          (pose.longitude - this.origin.longitude) *
          111320 *
          Math.cos((this.origin.latitude * Math.PI) / 180);
        const north = (pose.latitude - this.origin.latitude) * 110540;
        const gx = east - this.physics.worldOffset.x;
        const gz = north - this.physics.worldOffset.z;
        const gap = Math.hypot(gx - renderPos.x, gz - renderPos.z);
        this.ghost.group.visible = gap < 2600;
        this.ghost.group.position.set(gx, this.network.groundHeight(east, north) + 0.12, gz);
        this.ghost.group.rotation.y = (pose.heading * Math.PI) / 180;
        this.ghost.update(dt, {
          speedKmh: pose.speedKmh,
          rpm: 2600,
          redline: 6000,
          gear: pose.gear,
          steering: 0,
          clock,
          fuel: 0.6,
          range: 240,
        });
      }
    }

    // remote vehicles — interpolated every frame from the tick buffer
    this.updateRemote(dt);

    // hydrosphere: drift the shared water normal so lakes are never still
    this.world.waterNormal.offset.x = (this.world.waterNormal.offset.x + dt * 0.014) % 1;
    this.world.waterNormal.offset.y = (this.world.waterNormal.offset.y + dt * 0.008) % 1;

    // precipitation follows the camera
    this.world.rain.points.position.copy(renderPos);
    this.world.rain.update(dt, this.atmosState.wind, this.atmosState.precipitation);

    // performance guardrails — step quality down under pressure, back up
    // only after a sustained stretch of headroom
    this.perfTimer += dt;
    if (this.perfTimer >= 2) {
      this.perfTimer = 0;
      const summary = perfSummary(this.frameTimes);
      const budgetMs = frameBudget();
      const median = summary.medianMs;
      this.perfMedian = median;
      this.perfP95 = summary.p95Ms;
      this.perfVerdict = summary.verdict;
      if (median > budgetMs * 1.15) {
        this.overStreak++;
        this.underStreak = 0;
      } else if (median < budgetMs * 0.72) {
        this.underStreak++;
        this.overStreak = 0;
      } else {
        this.overStreak = 0;
        this.underStreak = 0;
      }
      const result = adaptiveQuality(this.qualityIndex, median, budgetMs, this.overStreak, this.underStreak);
      this.perfAction = result.action;
      if (result.changed) {
        this.qualityIndex = result.index;
        this.overStreak = 0;
        this.underStreak = 0;
        const step = result.next;
        this.graphics = {
          ...this.graphics,
          renderScale: step.renderScale,
          shadowQuality: step.shadows,
          foliageDensity: step.foliage,
        };
        this.applyGraphics();
      }
    }

    // streaming bubble follows the vehicle in world coordinates
    this.streamer?.update(
      this.physics.position.x + this.physics.worldOffset.x,
      this.physics.position.z + this.physics.worldOffset.z,
    );

    // shadow frustum follows the car
    const sunDir = this.world.sunLight.position.clone().normalize();
    this.world.sunLight.position.copy(renderPos).addScaledVector(sunDir, 420);
    this.world.sunLight.target.position.copy(renderPos);
    this.world.sunLight.target.updateMatrixWorld();

    // traffic
    for (const car of this.traffic) {
      car.distance += car.speed * dt;
      const s = this.network.pointAtDistance(car.distance);
      const x = s.position.x + s.normal.x * car.lateral - this.physics.worldOffset.x;
      const z = s.position.z + s.normal.z * car.lateral - this.physics.worldOffset.z;
      car.model.group.position.set(x, s.position.y + 0.06, z);
      car.model.group.rotation.y = Math.atan2(s.tangent.x, s.tangent.z) + Math.PI;
      const dist = Math.hypot(x - renderPos.x, z - renderPos.z);
      car.model.group.visible = dist < 1400;
      if (car.model.group.visible) {
        car.model.update(dt, {
          speedKmh: car.speed * 3.6,
          rpm: 2200,
          redline: 6000,
          gear: 3,
          steering: s.curvature * 0.4,
          clock,
          fuel: 0.5,
          range: 200,
        });
      }
    }

    // telemetry to the UI / network layer (12 Hz)
    this.telemetryTimer += dt;
    if (this.telemetryTimer > 1 / 12) {
      this.telemetryTimer = 0;
      const worldX = this.physics.position.x + this.physics.worldOffset.x;
      const worldZ = this.physics.position.z + this.physics.worldOffset.z;
      const geo = enuToLatLon(this.origin, worldX, worldZ);
      const heading = (((this.physics.yaw * 180) / Math.PI) % 360 + 360) % 360;
      this.opts.onTelemetry({
        speedKmh,
        rpm: this.physics.rpm,
        redline: this.spec.redline,
        gear: this.physics.gear,
        throttle: this.physics.throttle,
        brake: this.physics.brake,
        steering: this.physics.steeringAngle,
        surface: this.physics.surface,
        heading,
        latitude: geo.latitude,
        longitude: geo.longitude,
        altitude: this.physics.position.y,
        roadName: roadNameFor(this.physics.distanceTravelled / 1000),
        tripKm: this.physics.distanceTravelled / 1000,
        gLateral: this.physics.gLateral,
        gLongitudinal: this.physics.gLongitudinal,
        lights: this.lightsOn,
        hazards: this.hazards,
        indicator: this.indicator,
        cameraMode: this.cameraRig.state.mode,
        fps: this.fps,
        ik: (() => {
          const inverse = this.physics.quaternion.clone().invert();
          const direction = new THREE.Vector3();
          this.camera.getWorldDirection(direction);
          const local = direction.applyQuaternion(inverse);
          return {
            lookYaw: clamp(Math.atan2(local.x, local.z), -1.15, 1.15),
            lookPitch: clamp(Math.asin(clamp(local.y, -1, 1)), -0.5, 0.45),
            phoneRaised: this.phoneRaisedLocal,
            grip: this.physics.steeringAngle * 2.35,
            emote: this.localEmote,
          };
        })(),
        streaming: (() => {
          const s = this.streamer?.stats() ?? {
            chunks: 0,
            pending: 0,
            trees: 0,
            buildings: 0,
            grass: 0,
            radius: this.graphics.streamingRadius * 1000,
            bytes: 0,
            cacheHits: 0,
            workerActive: false,
            budgetBytes: 0,
            pressure: "comfortable" as const,
            fadeMs: 0,
            worldData: {
              status: "idle" as const,
              demTiles: 0,
              satelliteTiles: 0,
              roads: 0,
              buildings: 0,
              errors: [],
              attribution: [],
            },
          };
          const e = this.entities.stats();
          return {
            chunks: s.chunks,
            trees: s.trees,
            buildings: s.buildings,
            grass: s.grass,
            tickBytes: this.lastTickBytes,
            entities: e.entities,
            snapshots: e.snapshots,
            pressure: s.pressure,
            budgetBytes: s.budgetBytes,
            fadeMs: s.fadeMs,
            bytes: s.bytes,
            radius: s.radius,
            worker: s.workerActive,
            cacheHits: s.cacheHits,
            worldData: s.worldData,
          };
        })(),
        clock,
        weather: WEATHERS[this.weatherKey].label,
        wetness: this.atmosState.wetness,
        bandwidth: this.bandwidth,
        world: this.worldLayers,
        visual: this.surfaceVisual,
        cabin: {
          voiceGain: this.cabinLayer.voiceGain,
          voicePan: this.cabinLayer.voicePan,
          phoneGain: this.cabinLayer.phoneGain,
          phonePan: this.cabinLayer.phonePan,
          speakers: this.cabinLayer.speakers,
        },
        passengers: this.passengers.map((passenger) => ({
          seatIndex: passenger.seatIndex,
          handle: passenger.handle,
          destination: passenger.destination,
        })),
        hailing: (() => {
          const target = this.nearestHailingTraveller();
          if (!target || target.distanceM > 90) return null;
          return {
            handle: target.handle,
            destination: target.destination,
            distanceM: Math.round(target.distanceM),
            eligible: target.eligible,
            reason: target.reason,
          };
        })(),
        fuel: {
          litres: Number(this.fuelLitres.toFixed(2)),
          tankLitres: this.tankLitres,
          fraction: this.tankLitres > 0 ? this.fuelLitres / this.tankLitres : 0,
          rangeKm: Math.round(this.fuelRangeKm),
          l100: this.fuelL100,
          level: this.fuelLevel,
          warning: this.fuelWarning,
          refuelling: this.refuelling,
        },
        station:
          this.nearestFuelStation && this.nearestFuelStation.distanceM < 160
            ? (() => {
                const gate = canRefuel({
                  distanceM: this.nearestFuelStation!.distanceM,
                  speedKmh,
                  litres: this.fuelLitres,
                  tank: tankFor(this.spec.id),
                });
                return {
                  name: this.nearestFuelStation!.station.name,
                  distanceM: Math.round(this.nearestFuelStation!.distanceM),
                  canRefuel: gate.allowed,
                  reason: gate.reason,
                };
              })()
            : null,
        chassis: {
          damage: this.chassisDamage,
          label: bodyCondition(this.chassisDamage).label,
          severity: bodyCondition(this.chassisDamage).severity,
          lastEvent: this.lastImpact,
        },
        ignition: {
          phase: this.ignition?.phase ?? "running",
          label: this.ignition?.label ?? "idle",
          sweep: this.ignition?.sweep ?? 0,
          settled: this.ignition?.settled ?? true,
          rpm: Math.round(this.ignition?.rpm ?? this.spec.idleRpm),
        },
        perf: {
          medianMs: this.perfMedian,
          p95Ms: this.perfP95,
          verdict: this.perfVerdict,
          quality: QUALITY_LADDER[this.qualityIndex].label,
          action: this.perfAction,
        },
        wet: {
          waterDepthMm: this.physics.wetState.waterDepthMm,
          aquaplanRisk: this.physics.wetState.aquaplanRisk,
          gripMultiplier: this.physics.wetState.gripMultiplier,
          brakeMultiplier: this.physics.wetState.brakeMultiplier,
          wiperIntervalMs: this.physics.wetState.wiperIntervalMs,
          wiperIntensity: this.physics.wetState.wiperIntensity,
          spray: this.physics.wetState.spray,
        },
        tyres: {
          frontLeft: this.physics.axleLoad.frontLeft,
          frontRight: this.physics.axleLoad.frontRight,
          rearLeft: this.physics.axleLoad.rearLeft,
          rearRight: this.physics.axleLoad.rearRight,
          frontBias: this.physics.axleLoad.frontBias,
        },
        soundscape: soundscapeFor(this.atmosState),
        drivetrain: this.drivetrainLayers ?? drivetrainFor({
          speedKmh: 0,
          rpm: this.spec.idleRpm,
          redline: this.spec.redline,
          idleRpm: this.spec.idleRpm,
          gear: 1,
          previousGear: 1,
          previousRpm: this.spec.idleRpm,
          throttle: 0,
          brake: 0,
          engineTone: this.spec.engineTone,
        }),
        wear: this.wear,
        sunElevation: this.atmosState.elevation,
        distanceToNext: 0,
      });
    }

    // rear-view mirror pass — every other frame, low resolution
    this.mirrorFrame++;
    if (this.mirrorFrame % 2 === 0 && this.mirrorTarget && this.mirrorCamera) {
      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.physics.quaternion);
      const up = new THREE.Vector3(0, 1, 0);
      const anchor = renderPos.clone().addScaledVector(forward, -0.28).addScaledVector(up, 1.16);
      this.mirrorCamera.position.copy(anchor);
      this.mirrorCamera.lookAt(anchor.clone().addScaledVector(forward, -26).addScaledVector(up, -0.6));
      this.mirrorCamera.updateMatrixWorld();
      const previousTarget = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(this.mirrorTarget);
      this.renderer.clear();
      this.renderer.render(this.scene, this.mirrorCamera);
      this.renderer.setRenderTarget(previousTarget);
    }

    this.renderer.render(this.scene, this.camera);
  }

  private updateWorldData(worldX: number, worldZ: number) {
    if (
      this.worldDataRequestPending &&
      ["error", "unavailable"].includes(this.streamer.getWorldDataStatus())
    ) {
      this.worldDataLayer.clear();
      this.appliedWorldDataRegion = null;
      this.worldDataRequestPending = false;
    }

    const region = this.streamer.getWorldDataRegion();
    if (region && region !== this.appliedWorldDataRegion) {
      this.worldDataRequestPending = false;
      this.appliedWorldDataRegion = region;
      const anchor = { x: this.worldDataAnchor.x, z: this.worldDataAnchor.z };
      void this.worldDataLayer.setRegion(region, anchor).then(() => {
        if (this.streamer.getWorldDataRegion() !== region) return;
        const road = this.network.nearestWorldDataRoad(anchor.x, anchor.z);
        if (!road || Math.hypot(road.position.x - anchor.x, road.position.z - anchor.z) > 300) return;
        this.physics.placeAtRoad(
          road.position.x - this.physics.worldOffset.x,
          road.position.z - this.physics.worldOffset.z,
          Math.atan2(road.tangent.x, road.tangent.z),
        );
        this.vehicle.group.position.copy(this.physics.position).sub(this.physics.worldOffset);
        this.vehicle.group.quaternion.copy(this.physics.quaternion);
      });
    }

    const refreshDistance = this.graphics.streamingRadius * 500;
    if (
      this.worldDataCenter &&
      Math.hypot(worldX - this.worldDataAnchor.x, worldZ - this.worldDataAnchor.z) > refreshDistance
    ) {
      this.worldDataCenter = enuToLatLon(this.origin, worldX, worldZ);
      this.worldDataAnchor.set(worldX, 0, worldZ);
      this.appliedWorldDataRegion = null;
      this.worldDataRequestPending = true;
      this.streamer.setOrigin(this.worldDataCenter);
    }
  }

  dispose() {
    this.stop();
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("resize", this.onResize);
    this.resizeObserver?.disconnect();
    if (this.emoteReset) window.clearTimeout(this.emoteReset);
    this.mirrorTarget?.dispose();
    this.audio.dispose();
    this.streamer?.dispose();
    this.worldDataLayer?.dispose();
    this.vehicle.dispose();
    for (const car of this.traffic) car.model.dispose();
    for (const model of this.remote.values()) model.dispose();
    this.world.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
