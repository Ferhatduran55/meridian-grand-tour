import * as THREE from "three";
import { CSS3DRenderer } from "three/examples/jsm/renderers/CSS3DRenderer.js";
import RAPIER from "@dimforge/rapier3d-compat";
import type {
  AvatarConfig,
  BuiltVehicleAsset,
  GeoCoordinate,
  IWorldMapEngine,
  SimulationSettingsState,
  TrafficLaneSpline,
  VehicleArchetypeId,
  VehicleTelemetry,
  WorldChunkPayload,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";
import { FloatingOriginManager } from "@/core/FloatingOrigin";
import { globalSettingsStore } from "@/core/SettingsStore";
import {
  createPlayerVehicle,
  loadPlayerVehicleGLB,
} from "@/cartridges/vehicle/VehicleAssetFactory";
import { TrafficSpawner } from "@/cartridges/traffic/NpcVehicleFactory";
import { WorldMapEngine } from "@/cartridges/world/WorldMapEngine";
import { AvatarAndIKCartridge, type BuiltAvatarRig } from "@/cartridges/avatar/AvatarAndIKCartridge";
import { DiegeticPhone3D } from "@/cartridges/phone/DiegeticPhone3D";
import { VehicleAudioEngine } from "@/cartridges/audio/VehicleAudioEngine";
import { ATMOSPHERES, type AtmospherePreset } from "@/lib/types";

export type HostCameraMode = "chase" | "driverEye" | "passengerEye" | "infotainmentFocus";

export interface HostPerformanceSnapshot {
  fps: number;
  frameMs: number;
  activeChunks: number;
  activeMirror: string;
  latencyMs: number;
  tripKm: number;
  fuelFraction: number;
}

export interface SimulationHostOptions {
  container: HTMLElement;
  phoneElement: HTMLElement;
  infotainmentElement: HTMLElement;
  initialCoord?: GeoCoordinate;
  archetype?: VehicleArchetypeId;
  paintHex?: string;
  avatarConfig?: AvatarConfig;
  atmosphere?: AtmospherePreset;
  worldEngine?: IWorldMapEngine;
  onToggleStudio?: () => void;
  onToggleSettings?: () => void;
  onCameraModeChange?: (mode: HostCameraMode) => void;
}

const DEFAULT_AVATAR: AvatarConfig = {
  id: "local-driver",
  gender: "androgynous",
  skinTone: "#D9A47E",
  eyeColor: "#2B3A4A",
  hairstyle: "short",
  hairColor: "#231B16",
  facialHair: "none",
  glasses: "none",
  hat: "none",
  outfit: "jacket",
  outfitColor: "#6E6A50",
};

const DEG_TO_RAD = Math.PI / 180;
const MIN_PITCH_RAD = -15 * DEG_TO_RAD;
const MAX_PITCH_RAD = 65 * DEG_TO_RAD;
const FIXED_DT = 1 / 60;

/**
 * Unified Simulation Host.
 * Coordinates Three.js WebGLRenderer + CSS3DRenderer + Rapier3D 4-Wheel Raycast Suspension +
 * 360° Free-Look Camera + FloatingOrigin + Pluggable Cartridges via `contracts.ts` & `EventBus.ts`.
 */
export class SimulationHost {
  private container: HTMLElement;
  private scene = new THREE.Scene();
  private cssScene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private webglRenderer: THREE.WebGLRenderer;
  private cssRenderer: CSS3DRenderer;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.Fog;
  private bgColor = new THREE.Color(0x94b8d7);

  private rapierWorld: RAPIER.World | null = null;
  private chunkColliders = new Map<string, RAPIER.Collider>();
  private chassisBody: RAPIER.RigidBody | null = null;
  private chassisCollider: RAPIER.Collider | null = null;

  private floatingOrigin: FloatingOriginManager;
  private worldEngine: IWorldMapEngine;
  private trafficSpawner: TrafficSpawner;
  private avatarCartridge: AvatarAndIKCartridge;
  private driverAvatar: BuiltAvatarRig | null = null;
  private diegeticPhone: DiegeticPhone3D;
  private audioEngine: VehicleAudioEngine;
  private vehicle: BuiltVehicleAsset;

  private currentArchetype: VehicleArchetypeId;
  private currentPaintHex: string;
  private currentAvatarConfig: AvatarConfig;
  private onToggleStudio?: () => void;
  private onToggleSettings?: () => void;
  private onCameraModeChange?: (mode: HostCameraMode) => void;
  private bodyLeanTargets: THREE.Object3D[] = [];

  private cameraMode: HostCameraMode = "chase";
  private camPos = new THREE.Vector3(0, 3, 8);
  private camTarget = new THREE.Vector3(0, 1, 0);

  // 360° Free-Look Camera State
  private orbitYaw = 0;
  private orbitPitch = 0.12;
  private isUserDraggingCamera = false;
  private lastCameraInputTime = -10;
  private dragStartX = 0;
  private dragStartY = 0;

  // 4-Wheel Suspension & Bicycle/Lateral Grip Physics State
  private keys = new Set<string>();
  private studioOpen = true;
  private hasSnappedInitialRoad = false;
  private headlightsOn = true;
  private hazardsOn = false;
  private phoneOpen = false;
  private phoneMounted = true;
  private velX = 0;
  private velY = 0;
  private velZ = 0;
  private forwardSpeedMs = 0;
  private prevForwardSpeedMs = 0;
  private yawRad = 0;
  private roadPitch = 0;
  private roadRoll = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;
  private physicsAccumulator = 0;
  private lastTelemetry: VehicleTelemetry | null = null;
  private steering = 0;
  private prevWheelComp: [number, number, number, number] = [0, 0, 0, 0];
  private tripKm = 0;
  private fuelFraction = 0.84;

  private fps = 60;
  private frameMs = 16.7;
  private rafId = 0;
  private lastTimeMs = performance.now();
  private elapsedSec = 0;
  private disposed = false;
  private unsubscribers: (() => void)[] = [];

  // Pre-allocated scratch math objects (zero per-frame heap allocations)
  private tmpDesiredCamPos = new THREE.Vector3();
  private tmpLookTarget = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpOrbitQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private tmpGeoCoord: GeoCoordinate = { lat: 36.2704, lon: -121.8081, altitudeM: 42 };
  private tmpCornerRayOrigin = { x: 0, y: 0, z: 0 };
  private readonly rayDownDir = { x: 0, y: -1, z: 0 };
  private tmpCornerHeights: [number, number, number, number] = [0, 0, 0, 0];

  constructor(options: SimulationHostOptions) {
    this.container = options.container;
    this.currentArchetype = options.archetype ?? "sedan";
    this.currentPaintHex = options.paintHex ?? "#E8873A";
    this.currentAvatarConfig = options.avatarConfig ?? DEFAULT_AVATAR;
    this.onToggleStudio = options.onToggleStudio;
    this.onToggleSettings = options.onToggleSettings;
    this.onCameraModeChange = options.onCameraModeChange;

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.1, 12000);
    this.camera.position.set(0, 3, 8);

    // Unified WebGLRenderer Standard
    this.webglRenderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    this.webglRenderer.setSize(width, height);
    this.webglRenderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, globalSettingsStore.getState().graphics.dpr),
    );
    this.webglRenderer.outputColorSpace = THREE.SRGBColorSpace;
    this.webglRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.webglRenderer.toneMappingExposure = 1.0;
    this.webglRenderer.shadowMap.enabled = true;
    this.webglRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.webglRenderer.domElement.style.position = "absolute";
    this.webglRenderer.domElement.style.inset = "0";
    this.webglRenderer.domElement.style.touchAction = "none";
    this.container.appendChild(this.webglRenderer.domElement);

    // Synchronized CSS3DRenderer for 3D Phone & Infotainment
    this.cssRenderer = new CSS3DRenderer();
    this.cssRenderer.setSize(width, height);
    this.cssRenderer.domElement.style.position = "absolute";
    this.cssRenderer.domElement.style.inset = "0";
    this.cssRenderer.domElement.style.pointerEvents = "none";
    this.container.appendChild(this.cssRenderer.domElement);

    // Sky, Fog & Localized Shadow Frustum (±55m)
    // Linear aerial perspective rather than exponential: the old FogExp2
    // wall was already ~70 % opaque at the tier-1 edge and fully buried the
    // macro horizon shell beyond ~4 km, flattening the whole far field into
    // one fog colour. Near/far are re-derived from each preset below.
    this.scene.background = this.bgColor;
    this.fog = new THREE.Fog(0x94b8d7, 1500, 11000);
    this.scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.75);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
    this.sunLight.position.set(80, 120, 60);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 320;
    const shadowHalf = 55;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Core Managers & Cartridges
    const initialCoord = options.initialCoord ?? { lat: 36.2704, lon: -121.8081, altitudeM: 42 };
    this.floatingOrigin = new FloatingOriginManager(initialCoord, 1000);
    this.worldEngine = options.worldEngine ?? new WorldMapEngine();
    this.trafficSpawner = new TrafficSpawner(this.scene, 5);
    this.avatarCartridge = new AvatarAndIKCartridge();
    this.audioEngine = new VehicleAudioEngine(this.currentArchetype);

    this.vehicle = createPlayerVehicle(
      this.currentArchetype,
      this.currentPaintHex,
      this.currentAvatarConfig,
    );
    this.scene.add(this.vehicle.root);

    this.driverAvatar = this.avatarCartridge.createAvatar(this.currentAvatarConfig);
    this.attachDriverAvatar();

    this.diegeticPhone = new DiegeticPhone3D(options.phoneElement, options.infotainmentElement);
    this.diegeticPhone.attachToVehicle(this.vehicle, this.cssScene);
    this.cacheBodyLeanTargets();

    this.setAtmosphere(options.atmosphere ?? "golden-hour");
    this.bindEvents();
  }

  private cacheBodyLeanTargets(): void {
    this.bodyLeanTargets = [];
    const names = ["exteriorBody", "exterior_body", "cockpit", "cockpit_interior", "lights"];
    for (const name of names) {
      const obj = this.vehicle.root.getObjectByName(name);
      if (obj) this.bodyLeanTargets.push(obj);
    }
  }

  private attachDriverAvatar(): void {
    if (!this.driverAvatar) return;
    this.driverAvatar.root.position.copy(this.vehicle.cameraAnchors.driverEye.position);
    this.driverAvatar.root.position.y -= 0.56;
    this.driverAvatar.root.position.z += 0.04;
    this.driverAvatar.root.visible = this.cameraMode !== "driverEye";
    this.vehicle.root.add(this.driverAvatar.root);
  }

  async start(): Promise<void> {
    await RAPIER.init();
    if (this.disposed) return;

    this.rapierWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const chassisDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1.5, 0);
    this.chassisBody = this.rapierWorld.createRigidBody(chassisDesc);
    const boxCollider = RAPIER.ColliderDesc.cuboid(0.95, 0.65, 2.2);
    this.chassisCollider = this.rapierWorld.createCollider(boxCollider, this.chassisBody);

    await Promise.all([
      this.setVehicleArchetype(this.currentArchetype, this.currentPaintHex),
      this.worldEngine.init(this.scene, this.floatingOrigin.getOrigin()),
    ]);
    if (this.disposed) return;

    await this.worldEngine.waitForCenterRoads?.(2500);
    if (this.disposed) return;

    this.snapToNearestRoad();
    this.applySettings(globalSettingsStore.getState());

    this.lastTimeMs = performance.now();
    const loop = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(loop);
      const rawMs = now - this.lastTimeMs;
      const dt = Math.min(0.05, Math.max(0.001, rawMs / 1000));
      this.lastTimeMs = now;
      this.frameMs = this.frameMs * 0.9 + rawMs * 0.1;
      this.fps = Math.round(1000 / Math.max(1, this.frameMs));
      this.step(dt);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private snapToNearestRoad(): void {
    const pos = this.vehicle.root.position;
    const spawn = this.worldEngine.getNearestRoadSpawn?.(pos);
    if (spawn) {
      pos.set(spawn.position.x, spawn.position.y + 0.04, spawn.position.z);
      this.yawRad = spawn.yawRad;
      this.hasSnappedInitialRoad = true;
    } else {
      pos.y = this.worldEngine.getGroundHeightAt(pos.x, pos.z);
    }
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.forwardSpeedMs = 0;
    this.prevWheelComp.fill(0);
    this.vehicle.root.rotation.set(0, this.yawRad, 0);
  }

  getLoadedRoadLanes(): TrafficLaneSpline[] {
    return this.worldEngine.getLoadedRoadLanes?.() ?? [];
  }

  getLoadedBuildings(): Array<{
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
  }> {
    return this.worldEngine.getLoadedBuildings?.() ?? [];
  }

  async setVehicleArchetype(archetype: VehicleArchetypeId, paintHex?: string): Promise<void> {
    this.currentArchetype = archetype;
    if (paintHex) this.currentPaintHex = paintHex;

    const nextVehicle = await loadPlayerVehicleGLB(
      archetype,
      this.currentPaintHex,
      this.currentAvatarConfig,
    );
    if (this.disposed) {
      nextVehicle.dispose?.();
      return;
    }

    nextVehicle.root.position.copy(this.vehicle.root.position);
    nextVehicle.root.rotation.copy(this.vehicle.root.rotation);

    if (this.driverAvatar) {
      this.driverAvatar.root.removeFromParent();
    }
    this.diegeticPhone.phoneGroup.removeFromParent();
    this.scene.remove(this.vehicle.root);
    this.vehicle.dispose?.();

    this.vehicle = nextVehicle;
    this.scene.add(this.vehicle.root);
    this.attachDriverAvatar();
    this.diegeticPhone.attachToVehicle(this.vehicle, this.cssScene);
    this.cacheBodyLeanTargets();
    this.audioEngine.setArchetype(archetype);
  }

  setPaintColor(hex: string): void {
    this.currentPaintHex = hex;
    this.vehicle.setPaintColor(hex);
  }

  setDriverAvatar(config: AvatarConfig): void {
    this.currentAvatarConfig = config;
    if (this.driverAvatar) {
      this.driverAvatar.root.removeFromParent();
      this.avatarCartridge.removeAvatar(this.driverAvatar.config.id);
    }
    this.driverAvatar = this.avatarCartridge.createAvatar(config);
    this.attachDriverAvatar();
  }

  setAtmosphere(preset: AtmospherePreset): void {
    const spec = ATMOSPHERES[preset];
    this.bgColor.set(spec.skyHorizon);
    this.scene.background = this.bgColor;
    // Map the preset's fog density onto a linear range: clear air stays
    // transparent well past the streamed terrain and only dissolves into
    // the horizon colour near the macro shell's aerial shading.
    const fogFar = THREE.MathUtils.clamp(
      1.35 / Math.max(spec.fogDensity, 1e-6),
      2800,
      16000,
    );
    this.fog.color.set(spec.fog);
    this.fog.near = fogFar * 0.16;
    this.fog.far = fogFar;
    this.sunLight.color.set(spec.sun);
    this.sunLight.intensity = spec.sunIntensity;
    this.hemiLight.intensity = spec.ambient;
    this.headlightsOn = spec.lampsOn > 0.5;
    this.worldEngine.setAtmosphere?.(preset);
  }

  setStudioOpen(open: boolean): void {
    this.studioOpen = open;
    if (open) {
      this.keys.clear();
    } else {
      this.audioEngine.start().catch(() => undefined);
    }
  }

  async teleportTo(coord: GeoCoordinate): Promise<void> {
    this.floatingOrigin.reset(coord);
    this.vehicle.root.position.set(0, 0.5, 0);
    this.hasSnappedInitialRoad = false;
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.forwardSpeedMs = 0;
    await this.worldEngine.teleportTo(coord);
    await this.worldEngine.waitForCenterRoads?.(2500);
    this.snapToNearestRoad();
  }

  setCameraMode(mode: HostCameraMode): void {
    this.cameraMode = mode;
    this.orbitYaw = 0;
    this.orbitPitch = mode === "chase" ? 0.12 : 0;
    this.audioEngine.setInsideCabin(mode !== "chase");
    this.diegeticPhone.setCameraMode(mode);
    if (this.driverAvatar) {
      this.driverAvatar.root.visible = mode !== "driverEye";
    }
    this.onCameraModeChange?.(mode);
  }

  cycleCameraMode(): HostCameraMode {
    const order: HostCameraMode[] = ["chase", "driverEye", "passengerEye", "infotainmentFocus"];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.setCameraMode(next);
    return next;
  }

  togglePhone(): boolean {
    this.phoneOpen = !this.phoneOpen;
    this.phoneMounted = !this.phoneOpen;
    EventBus.emit("phone:toggle", { open: this.phoneOpen, mounted: this.phoneMounted });
    return this.phoneOpen;
  }

  togglePhoneMount(): boolean {
    if (!this.phoneOpen) {
      this.phoneOpen = true;
      this.phoneMounted = true;
    } else {
      this.phoneMounted = !this.phoneMounted;
    }
    EventBus.emit("phone:toggle", { open: this.phoneOpen, mounted: this.phoneMounted });
    return this.phoneMounted;
  }

  toggleHeadlights(): boolean {
    this.headlightsOn = !this.headlightsOn;
    return this.headlightsOn;
  }

  toggleHazards(): boolean {
    this.hazardsOn = !this.hazardsOn;
    return this.hazardsOn;
  }

  triggerHorn(active: boolean): void {
    if (active) {
      this.audioEngine.start().catch(() => undefined);
    }
    EventBus.emit("vehicle:horn", { active });
  }

  getPerformanceSnapshot(): HostPerformanceSnapshot {
    const we = this.worldEngine as WorldMapEngine & {
      telemetry?: { activeChunks: number; activeMirror: string; latencyMs: number };
    };
    return {
      fps: this.fps,
      frameMs: Number(this.frameMs.toFixed(1)),
      activeChunks: we.telemetry?.activeChunks ?? this.chunkColliders.size,
      activeMirror: we.telemetry?.activeMirror ?? "Procedural Fallback",
      latencyMs: we.telemetry?.latencyMs ?? 0,
      tripKm: this.tripKm,
      fuelFraction: this.fuelFraction,
    };
  }

  captureSnapshot(): string {
    this.webglRenderer.render(this.scene, this.camera);
    return this.webglRenderer.domElement.toDataURL("image/png");
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      EventBus.on("world:chunkReady", (payload) => {
        this.attachChunkCollider(payload);
        if (!this.hasSnappedInitialRoad && payload.trafficLanes.length > 0 && Math.abs(this.forwardSpeedMs) < 0.2) {
          this.snapToNearestRoad();
        }
      }),
      EventBus.on("world:chunkUnloaded", ({ chunkKey }) => this.detachChunkCollider(chunkKey)),
      EventBus.on("world:originShifted", (delta) => {
        this.floatingOrigin.reset(delta.originCoord);
        this.worldEngine.applyOriginShift(delta);
        this.vehicle.root.position.x -= delta.deltaX;
        this.vehicle.root.position.y -= delta.deltaY;
        this.vehicle.root.position.z -= delta.deltaZ;
        if (this.chassisBody) {
          const t = this.chassisBody.translation();
          this.chassisBody.setNextKinematicTranslation({
            x: t.x - delta.deltaX,
            y: t.y - delta.deltaY,
            z: t.z - delta.deltaZ,
          });
        }
        for (const collider of this.chunkColliders.values()) {
          const t = collider.translation();
          collider.setTranslation({
            x: t.x - delta.deltaX,
            y: t.y - delta.deltaY,
            z: t.z - delta.deltaZ,
          });
        }
      }),
      EventBus.on("settings:changed", (s) => this.applySettings(s)),
      EventBus.on("phone:toggle", ({ open, mounted }) => {
        this.phoneOpen = open;
        this.phoneMounted = mounted;
      }),
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      const code = e.code;
      if (code === "Tab") {
        e.preventDefault();
        if (!e.repeat) this.togglePhone();
        return;
      }
      if (code === "Escape" && !e.repeat) {
        this.onToggleStudio?.();
        return;
      }
      if (code === "KeyO" && !e.repeat) {
        this.onToggleSettings?.();
        return;
      }
      if (this.studioOpen) return;

      this.keys.add(code);
      if (code === "KeyH" && !e.repeat) {
        this.triggerHorn(true);
      } else if (code === "KeyM" && !e.repeat) {
        this.togglePhoneMount();
      } else if (code === "KeyC" && !e.repeat) {
        this.cycleCameraMode();
      } else if (code === "KeyL" && !e.repeat) {
        this.toggleHeadlights();
      } else if (code === "KeyB" && !e.repeat) {
        this.toggleHazards();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
      if (e.code === "KeyH") {
        this.triggerHorn(false);
      }
    };

    // 360° Free-Look Mouse Drag Listeners
    const canvasEl = this.webglRenderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      this.audioEngine.start().catch(() => undefined);
      if (e.button !== 0) return;
      this.isUserDraggingCamera = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.lastCameraInputTime = this.elapsedSec;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!this.isUserDraggingCamera) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.orbitYaw -= dx * 0.0065;
      this.orbitPitch = THREE.MathUtils.clamp(
        this.orbitPitch + dy * 0.005,
        MIN_PITCH_RAD,
        MAX_PITCH_RAD,
      );
      this.lastCameraInputTime = this.elapsedSec;
    };
    const onPointerUp = () => {
      if (!this.isUserDraggingCamera) return;
      this.isUserDraggingCamera = false;
      this.lastCameraInputTime = this.elapsedSec;
    };

    const onResize = () => {
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.webglRenderer.setSize(w, h);
      this.cssRenderer.setSize(w, h);
    };

    canvasEl.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("resize", onResize);

    this.unsubscribers.push(() => {
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
    });
  }

  private attachChunkCollider(payload: WorldChunkPayload): void {
    if (!this.rapierWorld || payload.colliderVertices.length === 0 || payload.colliderIndices.length === 0) {
      return;
    }
    this.detachChunkCollider(payload.chunkKey);
    const desc = RAPIER.ColliderDesc.trimesh(payload.colliderVertices, payload.colliderIndices);
    const collider = this.rapierWorld.createCollider(desc);
    this.chunkColliders.set(payload.chunkKey, collider);
  }

  private detachChunkCollider(chunkKey: string): void {
    const collider = this.chunkColliders.get(chunkKey);
    if (!collider || !this.rapierWorld) return;
    this.rapierWorld.removeCollider(collider, true);
    this.chunkColliders.delete(chunkKey);
  }

  private applySettings(settings: SimulationSettingsState): void {
    this.worldEngine.setStreamingRadius(settings.graphics.streamingRadiusMeters);
    this.worldEngine.setFoliageDensity?.(settings.graphics.foliageDensity);
    this.webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, settings.graphics.dpr));

    const shadowsOn = settings.graphics.shadowQuality !== "off";
    this.webglRenderer.shadowMap.enabled = shadowsOn;
    this.sunLight.castShadow = shadowsOn;

    const targetMapSize =
      settings.graphics.shadowQuality === "low" || settings.graphics.shadowQuality === "medium"
        ? 1024
        : 2048;
    if (this.sunLight.shadow.mapSize.x !== targetMapSize) {
      this.sunLight.shadow.mapSize.set(targetMapSize, targetMapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
  }

  private sampleGroundAt(x: number, refY: number, z: number): number {
    if (this.rapierWorld) {
      this.tmpCornerRayOrigin.x = x;
      this.tmpCornerRayOrigin.y = refY + 2.5;
      this.tmpCornerRayOrigin.z = z;
      const ray = new RAPIER.Ray(this.tmpCornerRayOrigin, this.rayDownDir);
      const hit = this.rapierWorld.castRay(
        ray,
        16,
        true,
        undefined,
        undefined,
        this.chassisCollider ?? undefined,
      );
      if (hit) {
        return this.tmpCornerRayOrigin.y - hit.timeOfImpact;
      }
    }
    return this.worldEngine.getGroundHeightAt(x, z);
  }

  private step(frameDt: number): void {
    this.elapsedSec += frameDt;
    this.physicsAccumulator += Math.min(0.05, frameDt);

    while (this.physicsAccumulator >= FIXED_DT) {
      this.stepPhysics(FIXED_DT);
      this.physicsAccumulator -= FIXED_DT;
    }

    const pos = this.vehicle.root.position;
    const speedKmh = Math.abs(this.forwardSpeedMs) * 3.6;

    // Update World & NPC Traffic
    this.worldEngine.update(pos, frameDt);
    this.trafficSpawner.update(frameDt, this.elapsedSec, this.headlightsOn);

    if (this.lastTelemetry) {
      this.lastTelemetry.wheelSpinDelta = -(this.forwardSpeedMs * frameDt) / 0.34;
      this.vehicle.updateVisuals(this.lastTelemetry, this.elapsedSec);
      EventBus.emit("telemetry:update", this.lastTelemetry);
    }

    // Update Camera BEFORE DiegeticPhone3D so handheld camera-local pose tracks zero-latency
    this.updateCamera(frameDt, speedKmh);
    this.diegeticPhone.update(frameDt, this.camera);

    if (this.driverAvatar) {
      this.driverAvatar.updateIK(
        {
          occupantId: "local-driver",
          seatIndex: 0,
          headLookQuaternion: [0, 0, 0, 1],
          pose: this.phoneOpen && !this.phoneMounted ? "holding_phone" : "driving",
          steeringWheelAngleRad: -this.steering * 2.1,
        },
        frameDt,
      );
    }

    // Snap localized sun shadow camera frustum (±55m) to player XZ
    this.sunLight.position.set(pos.x + 80, pos.y + 120, pos.z + 60);
    this.sunLight.target.position.copy(pos);

    this.webglRenderer.render(this.scene, this.camera);
    this.cssRenderer.render(this.cssScene, this.camera);
  }

  private stepPhysics(dt: number): void {
    const throttle = this.studioOpen ? 0 : this.keys.has("KeyW") || this.keys.has("ArrowUp") ? 1 : 0;
    const brake = this.studioOpen ? 0 : this.keys.has("KeyS") || this.keys.has("ArrowDown") ? 1 : 0;
    const steerInput = this.studioOpen
      ? 0
      : (this.keys.has("KeyA") || this.keys.has("ArrowLeft") ? 1 : 0) -
        (this.keys.has("KeyD") || this.keys.has("ArrowRight") ? 1 : 0);
    const handbrake = this.studioOpen ? 0 : this.keys.has("Space") ? 1 : 0;

    // 1. Decompose horizontal velocity into vehicle-local forward & lateral components
    const sinY = Math.sin(this.yawRad);
    const cosY = Math.cos(this.yawRad);
    const forwardX = -sinY;
    const forwardZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    let vForward = this.velX * forwardX + this.velZ * forwardZ;
    let vLateral = this.velX * rightX + this.velZ * rightZ;
    this.prevForwardSpeedMs = vForward;

    const pos = this.vehicle.root.position;

    // Determine airborne state from the ground directly beneath the car. When
    // airborne the car is a free body: it keeps its launch velocity and
    // orientation, gravity is the only force, and throttle / brake / steering
    // have no effect (no air control, no braking in the air). It continues from
    // wherever it left the ground, at whatever angle, with whatever momentum.
    const groundCenterY = this.sampleGroundAt(pos.x, pos.y, pos.z);
    const airborne = pos.y > groundCenterY + 0.06;

    // 2. Longitudinal drive / brake / rolling resistance (no effect while airborne)
    const accel = throttle * 13.5 - brake * 20.0 - handbrake * 26.0 * Math.sign(vForward || 1);
    const aeroDrag = vForward * Math.abs(vForward) * 0.0028 + vForward * 0.11;
    vForward = airborne
      ? vForward
      : THREE.MathUtils.clamp(vForward + (accel - aeroDrag) * dt, -14, 58);
    if (!airborne && Math.abs(vForward) < 0.08 && throttle === 0 && brake === 0) {
      vForward = 0;
    }

    // 3. Speed-sensitive steering & strong exponential lateral tire grip (no effect while airborne)
    const speedRatio = Math.min(1, Math.abs(vForward) / 40);
    const steerRate = THREE.MathUtils.lerp(9.5, 4.4, speedRatio);
    this.steering += airborne
      ? 0
      : (steerInput - this.steering) * Math.min(1, dt * steerRate);
    const maxSteerAngle = THREE.MathUtils.lerp(0.56, 0.22, speedRatio);
    const turnRate = airborne
      ? 0
      : (vForward / 2.68) * Math.sin(this.steering * maxSteerAngle) * 0.85;
    this.yawRad += turnRate * dt;

    const lateralGrip = handbrake > 0 ? 4.0 : 10.5;
    vLateral *= Math.exp(-lateralGrip * dt);

    const nextSinY = Math.sin(this.yawRad);
    const nextCosY = Math.cos(this.yawRad);
    const nextForwardX = -nextSinY;
    const nextForwardZ = -nextCosY;
    const nextRightX = nextCosY;
    const nextRightZ = -nextSinY;

    this.velX = nextForwardX * vForward + nextRightX * vLateral;
    this.velZ = nextForwardZ * vForward + nextRightZ * vLateral;
    this.forwardSpeedMs = vForward;

    pos.x += this.velX * dt;
    pos.z += this.velZ * dt;

    const stepDist = Math.hypot(this.velX * dt, this.velZ * dt);
    this.tripKm += stepDist / 1000;
    this.fuelFraction = Math.max(0.05, this.fuelFraction - stepDist * 0.000012);

    // 4. 4-Wheel Raycast Suspension (restLength = 0.42m)
    const hw = 0.82;
    const hl = 1.35;
    const restLength = 0.42;
    const springK = 38.0;
    const damperC = 6.5;

    this.tmpCornerHeights[0] = this.sampleGroundAt(pos.x - nextRightX * hw + nextForwardX * hl, pos.y, pos.z - nextRightZ * hw + nextForwardZ * hl);
    this.tmpCornerHeights[1] = this.sampleGroundAt(pos.x + nextRightX * hw + nextForwardX * hl, pos.y, pos.z + nextRightZ * hw + nextForwardZ * hl);
    this.tmpCornerHeights[2] = this.sampleGroundAt(pos.x - nextRightX * hw - nextForwardX * hl, pos.y, pos.z - nextRightZ * hw - nextForwardZ * hl);
    this.tmpCornerHeights[3] = this.sampleGroundAt(pos.x + nextRightX * hw - nextForwardX * hl, pos.y, pos.z + nextRightZ * hw - nextForwardZ * hl);

    let totalLift = 0;
    for (let i = 0; i < 4; i++) {
      const groundY = this.tmpCornerHeights[i];
      // Compression reduces to groundY - pos.y: root.position.y is the contact
      // plane (wheel radius sits above it), so positive compression means ground
      // is above the body and pushes it up.
      const compression = THREE.MathUtils.clamp(groundY - pos.y, 0, restLength);
      // Clamp the compression rate before it feeds the damper. An unclamped
      // compVel spikes on impact and the damper term launches velY upward, which
      // is what made the car bounce like a ball: the launch outruns the ground
      // snap on the next step.
      const rawCompVel = (compression - this.prevWheelComp[i]) / dt;
      const compVelLimit = restLength * 6 / Math.max(dt, 1e-4);
      const compVel = THREE.MathUtils.clamp(rawCompVel, -compVelLimit, compVelLimit);
      this.prevWheelComp[i] = compression;
      const force = Math.max(0, springK * compression + damperC * compVel);
      totalLift += force * 0.25;
    }

    const avgGroundY =
      (this.tmpCornerHeights[0] + this.tmpCornerHeights[1] + this.tmpCornerHeights[2] + this.tmpCornerHeights[3]) * 0.25;

    if (airborne) {
      // Free flight: gravity is the only force. The car keeps its launch
      // orientation (roadPitch / roadRoll / yawRad are left untouched) and its
      // horizontal velocity; there is no ground snap, no suspension lift, and no
      // air control. A landing snaps back to the ground and resumes driving.
      this.velY = THREE.MathUtils.clamp(this.velY + (-9.81) * dt, -16.0, 6.0);
      pos.y += this.velY * dt;
      if (pos.y <= avgGroundY + 0.02) {
        // Touch down: pin to the ground, kill the impact velocity, and reset the
        // suspension state so the next grounded frame starts clean.
        pos.y = avgGroundY;
        if (this.velY < 0) this.velY = 0;
        this.prevWheelComp.fill(0);
      }
    } else {
      // Integrate vertical velocity with hard upward/downward clamps so an
      // impact transient can never launch the body into the air and rebound.
      this.velY = THREE.MathUtils.clamp(
        this.velY + (-9.81 + totalLift) * dt,
        -14.0,
        2.4,
      );
      pos.y += this.velY * dt;

      if (pos.y <= avgGroundY + 0.02) {
        // Pin to the contact plane and kill any upward velocity that would cause a
        // rebound; strongly damp residual downward motion so the body settles.
        pos.y = avgGroundY;
        if (this.velY > 0) this.velY = 0;
        else this.velY *= Math.exp(-30 * dt);
      } else if (this.velY > 0) {
        // Airborne and rising: gentle damping so a bump can lift slightly but the
        // body still descends under gravity instead of oscillating.
        this.velY *= Math.exp(-4 * dt);
      }
    }

    const frontY = (this.tmpCornerHeights[0] + this.tmpCornerHeights[1]) * 0.5;
    const rearY = (this.tmpCornerHeights[2] + this.tmpCornerHeights[3]) * 0.5;
    const leftY = (this.tmpCornerHeights[0] + this.tmpCornerHeights[2]) * 0.5;
    const rightY = (this.tmpCornerHeights[1] + this.tmpCornerHeights[3]) * 0.5;

    // The vehicle's local frame is forward = -Z, right = +X (nose at front = -l/2).
    // A positive YXZ roll rotates the +X (right) side DOWN, so ground higher on the
    // LEFT (leftY > rightY) must feed a NEGATIVE roll to raise the left side. The raw
    // atan2(leftY-rightY) is therefore negated. Pitch already matches (frontY>rearY
    // -> nose up -> positive pitch in YXZ).
    // While airborne the orientation is frozen at the launch angle, so the road
    // pitch/roll only track the ground when the wheels are on it.
    if (!airborne) {
      const targetRoadPitch = Math.atan2(frontY - rearY, hl * 2);
      const targetRoadRoll = -Math.atan2(leftY - rightY, hw * 2);
      this.roadPitch += (targetRoadPitch - this.roadPitch) * Math.min(1, dt * 14);
      this.roadRoll += (targetRoadRoll - this.roadRoll) * Math.min(1, dt * 14);
    }

    // Keep vehicle.root aligned to the (launch or road) orientation
    this.tmpEuler.set(this.roadPitch, this.yawRad, this.roadRoll, "YXZ");
    this.vehicle.root.quaternion.setFromEuler(this.tmpEuler);

    // Apply damped visual body squat/dive & cornering roll exclusively to visual
    // body sub-groups. The roll is proportional to lateral acceleration
    // (vForward * turnRate): a left turn (turnRate > 0) pushes the car outward
    // to the right, which is a POSITIVE YXZ roll (right side down). The previous
    // sign was inverted and the magnitude (~3°) was imperceptible, so the car
    // looked like it never banked. A free-flying car shouldn't squat, so the
    // body lean relaxes toward zero while airborne.
    if (!airborne) {
      const longAccel = (vForward - this.prevForwardSpeedMs) / dt;
      const targetBodyPitch = THREE.MathUtils.clamp(longAccel * 0.004, -0.05, 0.05);
      const targetBodyRoll = THREE.MathUtils.clamp(
        turnRate * vForward * 0.012,
        -0.22,
        0.22,
      );
      this.bodyPitch += (targetBodyPitch - this.bodyPitch) * Math.min(1, dt * 10);
      this.bodyRoll += (targetBodyRoll - this.bodyRoll) * Math.min(1, dt * 10);
    } else {
      this.bodyPitch += (0 - this.bodyPitch) * Math.min(1, dt * 8);
      this.bodyRoll += (0 - this.bodyRoll) * Math.min(1, dt * 8);
    }
    for (const part of this.bodyLeanTargets) {
      part.rotation.x = this.bodyPitch;
      part.rotation.z = this.bodyRoll;
    }

    // Sync kinematic chassis & step Rapier3D
    if (this.rapierWorld && this.chassisBody) {
      this.chassisBody.setNextKinematicTranslation({ x: pos.x, y: pos.y + 0.65, z: pos.z });
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.chassisBody.setNextKinematicRotation({
        x: this.tmpQuat.x,
        y: this.tmpQuat.y,
        z: this.tmpQuat.z,
        w: this.tmpQuat.w,
      });
      this.rapierWorld.step();
    }

    const speedKmh = Math.abs(vForward) * 3.6;
    const gear =
      vForward < -0.5
        ? -1
        : speedKmh < 1
          ? 0
          : Math.min(6, Math.max(1, Math.floor(speedKmh / 28) + 1));
    const rpm = Math.min(6800, 820 + (speedKmh % 32) * 165 + throttle * 950);
    const geo = this.worldEngine.localToGeo(pos);
    this.tmpGeoCoord.lat = geo.lat;
    this.tmpGeoCoord.lon = geo.lon;
    this.tmpGeoCoord.altitudeM = geo.altitudeM;

    const slipRatio =
      handbrake > 0 && speedKmh > 10
        ? 0.7
        : Math.min(1, Math.abs(vLateral) / Math.max(4, Math.abs(vForward)));

    this.lastTelemetry = {
      speedKmh,
      rpm,
      gear,
      steeringAngle: this.steering,
      wheelSpinDelta: -(vForward * dt) / 0.34,
      throttle,
      brake,
      slipRatio,
      surface: "asphalt",
      headlights: this.headlightsOn,
      turnSignal: this.hazardsOn ? "hazard" : "off",
      cabinLedColor: "#FFB25C",
      position: { x: pos.x, y: pos.y, z: pos.z },
      headingRad: this.yawRad,
      coordinate: this.tmpGeoCoord,
    };
  }

  private updateCamera(dt: number, speedKmh: number): void {
    this.vehicle.root.updateWorldMatrix(true, true);

    // Auto-return 360° orbit camera when driving (> 2 km/h) and not dragging after 0.6s grace delay
    if (
      speedKmh > 2.0 &&
      !this.isUserDraggingCamera &&
      this.elapsedSec - this.lastCameraInputTime > 0.6
    ) {
      const returnFactor = 1 - Math.exp(-4.5 * dt);
      // Shortest angular wrap to 0
      const wrappedYaw = Math.atan2(Math.sin(this.orbitYaw), Math.cos(this.orbitYaw));
      this.orbitYaw = wrappedYaw * (1 - returnFactor);
      const targetPitch = this.cameraMode === "chase" ? 0.12 : 0;
      this.orbitPitch += (targetPitch - this.orbitPitch) * returnFactor;
    }

    if (this.cameraMode === "chase") {
      const dist = 6.8 + speedKmh * 0.032;
      const totalYaw = this.yawRad + this.orbitYaw;
      const horizDist = dist * Math.cos(this.orbitPitch);
      const vertHeight = 1.65 + dist * Math.sin(this.orbitPitch);

      const pos = this.vehicle.root.position;
      this.tmpDesiredCamPos.set(
        pos.x + Math.sin(totalYaw) * horizDist,
        pos.y + vertHeight,
        pos.z + Math.cos(totalYaw) * horizDist,
      );
      this.tmpLookTarget.set(pos.x, pos.y + 1.1, pos.z);

      const lerpRate = 1 - Math.exp(-10 * dt);
      this.camPos.lerp(this.tmpDesiredCamPos, lerpRate);
      this.camTarget.lerp(this.tmpLookTarget, lerpRate);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camTarget);
      return;
    }

    if (this.cameraMode === "driverEye") {
      const anchor = this.vehicle.cameraAnchors.driverEye;
      anchor.getWorldPosition(this.tmpDesiredCamPos);
      this.camera.position.copy(this.tmpDesiredCamPos);

      // Apply 360° head-look inside the cabin
      this.tmpEuler.set(-this.orbitPitch, this.orbitYaw, 0, "YXZ");
      this.tmpOrbitQuat.setFromEuler(this.tmpEuler);
      this.vehicle.root.getWorldQuaternion(this.tmpQuat).multiply(this.tmpOrbitQuat);
      this.camera.quaternion.copy(this.tmpQuat);
      return;
    }

    const anchor = this.vehicle.cameraAnchors[this.cameraMode];
    anchor.getWorldPosition(this.tmpDesiredCamPos);
    if (this.cameraMode === "infotainmentFocus") {
      this.vehicle.infotainmentAnchor.getWorldPosition(this.tmpLookTarget);
    } else {
      this.tmpLookTarget.set(0, 1.2, -12).applyMatrix4(this.vehicle.root.matrixWorld);
    }
    this.camera.position.copy(this.tmpDesiredCamPos);
    this.camera.lookAt(this.tmpLookTarget);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.diegeticPhone.dispose();
    this.avatarCartridge.dispose();
    this.trafficSpawner.dispose();
    this.worldEngine.dispose();
    this.audioEngine.dispose();
    this.vehicle.dispose?.();
    this.rapierWorld?.free();
    this.webglRenderer.dispose();
    this.webglRenderer.domElement.remove();
    this.cssRenderer.domElement.remove();
  }
}
