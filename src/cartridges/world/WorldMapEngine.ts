import * as THREE from "three";
import type {
  FloatingOriginDelta,
  GeoCoordinate as MasterGeoCoordinate,
  IWorldMapEngine as MasterIWorldMapEngine,
  TrafficLaneSpline as MasterTrafficLaneSpline,
  WorldChunkPayload as MasterWorldChunkPayload,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";
import type { GeoCoordinate, WorldEngineConfig } from "./contracts";
import type {
  BakedChunk,
  DataMode,
  EngineTelemetry,
  SpatialData,
  WorldTheme,
} from "./types";
import { CELL_SIZE, TangentFrame, validateCoordinate } from "./coordinates";
import { GeoDataProvider } from "./GeoDataProvider";
import { WorkerClient } from "./WorkerClient";
import { WorldMaterials } from "./WorldMaterials";
import type { BiomeScatterKit } from "./TerrainAndBiomeFactory";
import { MacroHorizonShell } from "./MacroHorizonShell";
import { demoHeight, sampleDem } from "./worldBuilder";
import type { DemGrid } from "./types";
import { instanceLodScale, lodForDistance } from "@/lib/streaming";
import { ATMOSPHERES, type AtmospherePreset } from "@/lib/types";

export interface WorldMapOptions {
  dataMode?: DataMode;
  theme?: WorldTheme;
  overpassEndpoints?: string[];
}

function toLocalCoord(coord: MasterGeoCoordinate): GeoCoordinate {
  return {
    lat: coord.lat,
    lon: coord.lon,
    alt: coord.altitudeM ?? 0,
  };
}

function toMasterCoord(coord: GeoCoordinate): MasterGeoCoordinate {
  return {
    lat: coord.lat,
    lon: coord.lon,
    altitudeM: coord.alt,
  };
}

/**
 * Geospatial World Engine Cartridge Adapter.
 * Strictly implements `IWorldMapEngine` from `src/contracts.ts` while wrapping
 * the OpenFreeMap / Overpass / DEM WebWorker builder and `TerrainAndBiomeFactory`.
 */
export class WorldMapEngine implements MasterIWorldMapEngine {
  readonly chunks = new Map<string, MasterWorldChunkPayload>();
  readonly telemetry: EngineTelemetry = {
    activeChunks: 0,
    pendingChunks: 0,
    cacheHits: 0,
    activeMirror: "Offline demo",
    latencyMs: 0,
    originShifts: 0,
    source: "demo",
    lastError: null,
    physicsColliders: 0,
  };

  private scene: THREE.Scene | null = null;
  private worldRoot = new THREE.Group();
  private frame: TangentFrame;
  private worker = new WorkerClient();
  private materials = new WorldMaterials();
  private macroShell: MacroHorizonShell;
  private provider: GeoDataProvider;
  private biomeKits = new Map<string, BiomeScatterKit>();
  /** Resident DEM grids from loaded chunks — lets ground queries and the
   *  macro-shell weld sample real elevations synchronously in live mode. */
  private liveDem: DemGrid[] = [];
  private liveDemKeys = new Set<string>();
  private detailClock = 0;
  private centerReadyResolvers: (() => void)[] = [];
  private desired = new Map<string, { x: number; z: number }>();
  private pending = new Set<string>();
  private rebuilding = new Set<string>();
  private failed = new Map<string, number>();
  private epoch = 0;
  private disposed = false;
  private ready = false;
  private elapsedTime = 0;
  private lastPosition = new THREE.Vector3();
  private lastCell = "";
  private config: WorldEngineConfig;
  private options: Required<Pick<WorldMapOptions, "dataMode" | "theme">> &
    WorldMapOptions;

  constructor(
    config?: Partial<WorldEngineConfig>,
    options: WorldMapOptions = {},
  ) {
    const initialLocation = config?.initialLocation ?? {
      lat: 46.5197,
      lon: 6.6323,
      alt: 372,
    };

    this.config = {
      initialLocation,
      streamingRadiusMeters: THREE.MathUtils.clamp(
        Number.isFinite(config?.streamingRadiusMeters)
          ? Number(config?.streamingRadiusMeters)
          : 2400,
        1000,
        8000,
      ),
      enableBuildings: config?.enableBuildings ?? true,
      foliageDensity: THREE.MathUtils.clamp(
        Number.isFinite(config?.foliageDensity)
          ? Number(config?.foliageDensity)
          : 0.65,
        0,
        1,
      ),
      onChunkReady: config?.onChunkReady ?? (() => undefined),
      onChunkUnloaded: config?.onChunkUnloaded ?? (() => undefined),
      onOriginShifted: config?.onOriginShifted ?? (() => undefined),
      onMirrorStatusChange: config?.onMirrorStatusChange,
    };

    this.worldRoot.name = "WorldMapEngine_Root";
    // The macro shell is anchored to the streamed radius so its inner rim
    // always meets the tier-1 terrain edge, and the horizon-dissolve band
    // sits at that same edge instead of a fixed 800–950 m.
    this.macroShell = new MacroHorizonShell(this.config.streamingRadiusMeters);
    this.worldRoot.add(this.macroShell.mesh);
    this.applyDetailBands();
    this.frame = new TangentFrame(this.config.initialLocation);
    this.options = {
      ...options,
      dataMode: options.dataMode ?? "live",
      theme: options.theme ?? "alpine",
    };
    this.telemetry.source = this.options.dataMode;
    this.provider = this.createProvider();
  }

  private createProvider(): GeoDataProvider {
    return new GeoDataProvider(
      this.worker,
      (status) => {
        if (this.disposed) return;
        Object.assign(this.telemetry, status);
        this.config.onMirrorStatusChange?.(status);
      },
      this.options.overpassEndpoints,
    );
  }

  /** Keeps the reveal band and the macro shell pinned to the streaming radius. */
  private applyDetailBands(): void {
    const radius = this.config.streamingRadiusMeters;
    this.materials.setRevealBand(radius - 650, radius - 60);
  }

  private rememberDem(grids: DemGrid[]): void {
    for (const grid of grids) {
      const key = `${grid.z}/${grid.x}/${grid.y}`;
      if (this.liveDemKeys.has(key)) continue;
      if (this.liveDem.length >= 48) return;
      this.liveDemKeys.add(key);
      this.liveDem.push(grid);
    }
  }

  async init(
    scene?: THREE.Scene,
    initialCoord?: MasterGeoCoordinate,
  ): Promise<void> {
    if (scene) {
      this.scene = scene;
      if (!this.worldRoot.parent) {
        this.scene.add(this.worldRoot);
      }
    }
    if (initialCoord) {
      const localCoord = toLocalCoord(initialCoord);
      validateCoordinate(localCoord);
      this.config.initialLocation = localCoord;
      this.frame = new TangentFrame(localCoord);
    }

    const epoch = this.epoch;
    await this.provider.init(this.options.dataMode === "live");
    if (this.disposed || epoch !== this.epoch) return;
    this.ready = true;
    this.reconcile(new THREE.Vector3());
    void this.refreshMacroShell(epoch);
    const center = this.desired.keys().next().value;
    if (center) await this.load(center, this.desired.get(center)!);
    this.pump();
  }

  private async refreshMacroShell(epoch: number): Promise<void> {
    if (this.disposed || epoch !== this.epoch) return;
    const ref = this.frame.reference;
    const macro =
      this.options.dataMode === "live"
        ? await this.provider.getMacroRegion(ref).catch(() => ({ dem: [], water: [] }))
        : { dem: [], water: [] };
    if (this.disposed || epoch !== this.epoch) return;

    // Prefetch the z=12 tiles under the tier-1 rim so the weld samples the
    // same elevations the streamed terrain was built from (cached, so this
    // is a no-op on repeat calls).
    let weldDem: DemGrid[] = [];
    if (this.options.dataMode === "live") {
      const offsetDeg = (this.config.streamingRadiusMeters * 1.08) / 111320;
      const probes = [
        ref,
        { lat: ref.lat - offsetDeg, lon: ref.lon - offsetDeg },
        { lat: ref.lat - offsetDeg, lon: ref.lon + offsetDeg },
        { lat: ref.lat + offsetDeg, lon: ref.lon - offsetDeg },
        { lat: ref.lat + offsetDeg, lon: ref.lon + offsetDeg },
      ];
      const results = await Promise.allSettled(
        probes.map((p) => this.provider.getDemAtZoom(p, 12)),
      );
      for (const result of results)
        if (result.status === "fulfilled") weldDem.push(result.value);
      if (weldDem.length) this.rememberDem(weldDem);
    }
    if (this.disposed || epoch !== this.epoch) return;

    const nearHeight = (x: number, z: number): number => {
      if (weldDem.length) {
        const geo = this.frame.localToGeo(new THREE.Vector3(x, 0, z));
        const alt = sampleDem(weldDem, geo.lat, geo.lon);
        if (alt !== undefined && Number.isFinite(alt))
          return this.frame.geoToLocal({ ...geo, alt }).y;
      }
      return this.getGroundHeightAt(x, z);
    };
    this.macroShell.rebuild(
      this.frame,
      macro.dem,
      macro.water,
      nearHeight,
      this.lastPosition.x,
      this.lastPosition.z,
    );
  }

  async waitForCenterRoads(timeoutMs = 2500): Promise<void> {
    const hasRoads = Array.from(this.chunks.values()).some((c) => c.trafficLanes.length > 0);
    if (hasRoads) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.centerReadyResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  setAtmosphere(preset: AtmospherePreset): void {
    this.macroShell.setAtmosphere(preset);
    this.materials.setHorizonColor(ATMOSPHERES[preset].skyHorizon);
  }

  private key(x: number, z: number): string {
    return `${Math.round(x / CELL_SIZE)}:${Math.round(z / CELL_SIZE)}`;
  }

  private reconcile(local: THREE.Vector3): void {
    const stable = local.clone().add(this.frame.offset);
    const gx = Math.round(stable.x / CELL_SIZE);
    const gz = Math.round(stable.z / CELL_SIZE);
    this.lastCell = `${gx}:${gz}:${this.config.streamingRadiusMeters}`;
    const range = Math.ceil(this.config.streamingRadiusMeters / CELL_SIZE);
    const cells: { key: string; x: number; z: number; distance: number }[] = [];
    for (let z = gz - range; z <= gz + range; z++) {
      for (let x = gx - range; x <= gx + range; x++) {
        const distance = Math.hypot(
          x * CELL_SIZE - stable.x,
          z * CELL_SIZE - stable.z,
        );
        if (distance <= this.config.streamingRadiusMeters + CELL_SIZE * 0.5) {
          cells.push({
            key: this.key(x * CELL_SIZE, z * CELL_SIZE),
            x: x * CELL_SIZE,
            z: z * CELL_SIZE,
            distance,
          });
        }
      }
    }
    cells.sort((a, b) => a.distance - b.distance);
    this.desired = new Map(
      cells.map((cell) => [cell.key, { x: cell.x, z: cell.z }]),
    );
    for (const key of this.chunks.keys()) {
      if (!this.desired.has(key)) this.unload(key);
    }
    for (const key of this.rebuilding) {
      if (!this.desired.has(key)) this.rebuilding.delete(key);
    }
    this.updateTelemetry();
  }

  private pump(): void {
    if (this.disposed || !this.ready) return;
    const limit = this.options.dataMode === "live" ? 1 : 4;
    for (const [key, center] of this.desired) {
      if (this.pending.size >= limit) break;
      if (
        (this.chunks.has(key) && !this.rebuilding.has(key)) ||
        this.pending.has(key) ||
        (this.failed.get(key) ?? 0) > Date.now()
      ) {
        continue;
      }
      void this.load(key, center).finally(() => this.pump());
    }
  }

  private async load(
    key: string,
    center: { x: number; z: number },
  ): Promise<void> {
    if (this.pending.has(key) || this.disposed) return;
    this.pending.add(key);
    this.updateTelemetry();
    const epoch = this.epoch;
    const reference = this.frame.reference;
    // Terrain/detail LOD for this chunk: full detail near the player,
    // reduced grids further out, with hysteresis so ring borders do not
    // thrash rebuilds.
    const playerStableX = this.lastPosition.x + this.frame.offset.x;
    const playerStableZ = this.lastPosition.z + this.frame.offset.z;
    const chunkDistance = Math.hypot(
      center.x - playerStableX,
      center.z - playerStableZ,
    );
    const currentLod = Number(
      this.chunks.get(key)?.group.userData.lod ?? 0,
    ) as 0 | 1 | 2;
    const lod = lodForDistance(chunkDistance, currentLod);
    const cacheKey = `baked:v13:${this.options.dataMode}:${this.options.theme}:${reference.lat.toFixed(7)}:${reference.lon.toFixed(7)}:${reference.alt ?? 0}:${key}:${this.config.enableBuildings}:lod${lod}`;
    try {
      let baked = await this.provider.cache.get<BakedChunk>(cacheKey);
      if (!baked) {
        let data: SpatialData = { roads: [], features: [], dem: [] };
        let buildMode: DataMode = this.options.dataMode;
        if (this.options.dataMode === "live") {
          try {
            const samples: GeoCoordinate[] = [];
            const frame = new TangentFrame(reference);
            for (const dx of [-0.5, 0, 0.5]) {
              for (const dz of [-0.5, 0, 0.5]) {
                samples.push(
                  frame.localToGeo(
                    new THREE.Vector3(
                      center.x + dx * CELL_SIZE,
                      0,
                      center.z + dz * CELL_SIZE,
                    ),
                  ),
                );
              }
            }
            data = await this.provider.getSpatialData(samples);
            if (data.dem.length) this.rememberDem(data.dem);
          } catch (liveErr) {
            // Graceful offline/mirror fallback to deterministic demo biome chunk
            buildMode = "demo";
            this.telemetry.lastError =
              liveErr instanceof Error ? liveErr.message : "Live data unavailable; using demo fallback.";
          }
        }
        if (this.disposed || epoch !== this.epoch || !this.desired.has(key)) {
          return;
        }
        baked = await this.worker.build({
          key,
          center,
          reference,
          cellSize: CELL_SIZE,
          theme: this.options.theme,
          mode: buildMode,
          buildings: this.config.enableBuildings,
          density: 1,
          data,
          lod,
        });
        if (this.disposed || epoch !== this.epoch) return;
        const bytes =
          baked.meshes.reduce(
            (sum, m) =>
              sum +
              m.positions.byteLength +
              m.indices.byteLength +
              (m.normals?.byteLength ?? 0) +
              (m.colors?.byteLength ?? 0),
            baked.colliderVertices.byteLength +
              baked.colliderIndices.byteLength,
          ) +
          baked.instances.reduce(
            (sum, instance) => sum + instance.transforms.byteLength,
            0,
          ) +
          baked.lanes.reduce((sum, lane) => sum + lane.points.byteLength, 0);
        await this.provider.cache.put(cacheKey, baked, bytes);
      }
      if (this.disposed || epoch !== this.epoch || !this.desired.has(key)) {
        return;
      }
      const payload = this.assemble(baked);
      if (this.chunks.has(key)) this.unload(key);
      this.chunks.set(key, payload);
      this.worldRoot.add(payload.group);
      this.rebuilding.delete(key);

      // Emit via master EventBus and legacy callback
      EventBus.emit("world:chunkReady", payload);
      if (payload.trafficLanes.length > 0 && this.centerReadyResolvers.length > 0) {
        const resolvers = this.centerReadyResolvers.splice(0);
        for (const r of resolvers) r();
      }
      this.config.onChunkReady({
        chunkKey: payload.chunkKey,
        group: payload.group,
        colliderVertices: payload.colliderVertices,
        colliderIndices: payload.colliderIndices,
        surfaceType: payload.surfaceType === "dirt" ? "dirt" : "asphalt",
        trafficLanes: payload.trafficLanes.map((lane) => {
          const pts = new Float32Array(lane.points.length * 3);
          for (let i = 0; i < lane.points.length; i++) {
            pts[i * 3] = lane.points[i].x;
            pts[i * 3 + 1] = lane.points[i].y;
            pts[i * 3 + 2] = lane.points[i].z;
          }
          return {
            id: lane.id,
            points: pts,
            speedLimitKmh: lane.speedLimitKmh,
            isBridge: lane.surfaceType === "bridge",
          };
        }),
        buildings: payload.buildings,
      });
      this.telemetry.lastError = null;
    } catch (error) {
      if (this.disposed || epoch !== this.epoch) return;
      this.failed.set(key, Date.now() + 60000);
      this.telemetry.lastError =
        error instanceof Error ? error.message : "World streaming failed.";
    } finally {
      if (epoch === this.epoch) this.pending.delete(key);
      this.updateTelemetry();
    }
  }

  private assemble(baked: BakedChunk): MasterWorldChunkPayload {
    const group = new THREE.Group();
    group.name = `world:${baked.key}`;
    group.position.set(
      baked.center.x - this.frame.offset.x,
      -this.frame.offset.y,
      baked.center.z - this.frame.offset.z,
    );

    for (const mesh of baked.meshes) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(mesh.positions, 3),
      );
      geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      if (mesh.normals) {
        geometry.setAttribute(
          "normal",
          new THREE.BufferAttribute(mesh.normals, 3),
        );
      }
      if (mesh.colors) {
        geometry.setAttribute(
          "color",
          new THREE.BufferAttribute(mesh.colors, 3),
        );
      }
      geometry.computeBoundingSphere();
      const object = new THREE.Mesh(
        geometry,
        this.materials.materials[mesh.kind],
      );
      object.name = mesh.kind;
      object.receiveShadow = true;
      object.castShadow = ["building", "roof", "concrete", "tunnel"].includes(
        mesh.kind,
      );
      object.renderOrder =
        mesh.kind === "marking" ? 2 : mesh.kind === "asphalt" ? 1 : 0;
      object.matrixAutoUpdate = false;
      object.updateMatrix();
      group.add(object);
    }

    // Wire TerrainAndBiomeFactory scatter kit (wind-swaying grass, regional trees, faceted boulders)
    const { group: biomeGroup, biomeKit } = this.materials.makeBiomeScatter(
      baked.instances,
      this.options.theme,
      this.config.foliageDensity,
    );
    if (biomeKit) {
      this.biomeKits.set(baked.key, biomeKit);
      group.add(biomeGroup);
    }

    // Wire roadside furniture (lamps, signs, piers)
    for (const instance of baked.instances) {
      if (["lamp", "sign", "pier"].includes(instance.kind)) {
        group.add(this.materials.makeInstances(instance));
      }
    }

    group.userData.source = baked.source;
    group.userData.lod = baked.lod ?? 0;
    // Collected once so the distance-based instance LOD can thin counts
    // without re-traversing the group every pass.
    const instancedMeshes: THREE.InstancedMesh[] = [];
    group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) instancedMeshes.push(obj);
    });
    group.userData.instanced = instancedMeshes;
    group.userData.laneMetadata = baked.lanes.map((lane) => ({
      id: lane.id,
      laneIndex: lane.laneIndex,
      isOneWay: lane.isOneWay,
    }));

    const translateVertices = (points: Float32Array) => {
      const result = points.slice();
      for (let i = 0; i < result.length; i += 3) {
        result[i] += group.position.x;
        result[i + 1] += group.position.y;
        result[i + 2] += group.position.z;
      }
      return result;
    };

    const trafficLanes: MasterTrafficLaneSpline[] = baked.lanes.map((lane) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < lane.points.length; i += 3) {
        pts.push(
          new THREE.Vector3(
            lane.points[i] + group.position.x,
            lane.points[i + 1] + group.position.y,
            lane.points[i + 2] + group.position.z,
          ),
        );
      }
      return {
        id: lane.id,
        points: pts,
        speedLimitKmh: lane.speedLimitKmh,
        lanes: 1,
        oneWay: lane.isOneWay,
        surfaceType: lane.isBridge
          ? "bridge"
          : (lane.surface ?? "asphalt"),
      };
    });

    const buildings = baked.buildings.map((b) => ({
      minX: b.minX + group.position.x,
      minZ: b.minZ + group.position.z,
      maxX: b.maxX + group.position.x,
      maxZ: b.maxZ + group.position.z,
    }));

    const dominant: "asphalt" | "dirt" = trafficLanes.some(
      (lane) => lane.surfaceType === "dirt",
    )
      ? "dirt"
      : "asphalt";
    return {
      chunkKey: baked.key,
      group,
      colliderVertices: translateVertices(baked.colliderVertices),
      colliderIndices: baked.colliderIndices,
      surfaceType: dominant,
      trafficLanes,
      buildings,
    };
  }

  update(playerLocalPosition: THREE.Vector3, dt: number): void {
    if (this.disposed || !this.ready) return;
    this.elapsedTime += Math.max(0, dt);

    // Update procedural TerrainAndBiomeFactory shaders, Tier-1 edge reveal & grass wind
    this.materials.update(this.elapsedTime, playerLocalPosition);
    for (const kit of this.biomeKits.values()) {
      kit.update(this.elapsedTime);
    }

    this.lastPosition.copy(playerLocalPosition);

    // 1,000m Floating Origin re-centering
    if (playerLocalPosition.length() > 1000) {
      const shiftVec = new THREE.Vector3(
        playerLocalPosition.x,
        0,
        playerLocalPosition.z,
      );
      this.frame.shift(shiftVec);
      this.macroShell.applyOriginShift(shiftVec);
      for (const chunk of this.chunks.values()) {
        chunk.group.position.sub(shiftVec);
        for (let i = 0; i < chunk.colliderVertices.length; i += 3) {
          chunk.colliderVertices[i] -= shiftVec.x;
          chunk.colliderVertices[i + 1] -= shiftVec.y;
          chunk.colliderVertices[i + 2] -= shiftVec.z;
        }
        for (const lane of chunk.trafficLanes) {
          for (const pt of lane.points) {
            pt.sub(shiftVec);
          }
        }
      }
      this.lastPosition.sub(shiftVec);
      this.telemetry.originShifts++;

      const originDelta: FloatingOriginDelta = {
        deltaX: shiftVec.x,
        deltaY: shiftVec.y,
        deltaZ: shiftVec.z,
        totalOffsetX: this.frame.offset.x,
        totalOffsetY: this.frame.offset.y,
        totalOffsetZ: this.frame.offset.z,
        originCoord: this.localToGeo(new THREE.Vector3(0, 0, 0)),
      };
      EventBus.emit("world:originShifted", originDelta);
      this.config.onOriginShifted(shiftVec.clone());
    }

    const stable = this.lastPosition.clone().add(this.frame.offset);
    const currentCell = `${Math.round(stable.x / CELL_SIZE)}:${Math.round(stable.z / CELL_SIZE)}:${this.config.streamingRadiusMeters}`;
    if (currentCell !== this.lastCell) {
      this.reconcile(this.lastPosition);
    }
    this.pump();

    // Detail pass: terrain LOD ring rebuilds + distance-based instance LOD,
    // throttled so it never runs per frame.
    this.detailClock += Math.max(0, dt);
    if (this.detailClock >= 0.35) {
      this.detailClock = 0;
      this.reconcileLods();
      this.applyInstanceLod();
    }
  }

  /**
   * Re-bakes any loaded chunk whose distance put it in a different terrain
   * LOD ring than the one it was built at. The old mesh stays up until the
   * replacement arrives, so the world never pops a hole.
   */
  private reconcileLods(): void {
    const playerX = this.lastPosition.x + this.frame.offset.x;
    const playerZ = this.lastPosition.z + this.frame.offset.z;
    for (const [key, chunk] of this.chunks) {
      if (this.failed.has(key)) {
        // A failed rebuild stays failed until the retry window expires.
        this.rebuilding.delete(key);
        continue;
      }
      if (this.pending.has(key)) continue;
      const centerX = chunk.group.position.x + this.frame.offset.x;
      const centerZ = chunk.group.position.z + this.frame.offset.z;
      const distance = Math.hypot(centerX - playerX, centerZ - playerZ);
      const current = Number(chunk.group.userData.lod ?? 0) as 0 | 1 | 2;
      const want = lodForDistance(distance, current);
      if (want === current || this.rebuilding.has(key)) continue;
      this.rebuilding.add(key);
    }
    this.pump();
  }

  /**
   * Thins instanced detail (grass, trees, rocks, roadside furniture) with
   * distance so far chunks keep their silhouette at a fraction of the cost.
   */
  private applyInstanceLod(): void {
    const playerX = this.lastPosition.x + this.frame.offset.x;
    const playerZ = this.lastPosition.z + this.frame.offset.z;
    for (const chunk of this.chunks.values()) {
      const meshes = chunk.group.userData.instanced as
        | THREE.InstancedMesh[]
        | undefined;
      if (!meshes?.length) continue;
      const centerX = chunk.group.position.x + this.frame.offset.x;
      const centerZ = chunk.group.position.z + this.frame.offset.z;
      const distance = Math.hypot(centerX - playerX, centerZ - playerZ);
      for (const mesh of meshes) {
        const full = Number(mesh.userData.fullCount ?? 0);
        if (!full) continue;
        const kind =
          mesh.name === "grass"
            ? "grass"
            : mesh.name === "pine" || mesh.name === "tree"
              ? "tree"
              : mesh.name === "rock"
                ? "rock"
                : "furniture";
        const scale =
          instanceLodScale(distance, kind) *
          Number(mesh.userData.densityScale ?? 1);
        mesh.count = Math.floor(full * scale);
      }
    }
  }

  applyOriginShift(_delta: FloatingOriginDelta): void {
    // Handled natively during WorldMapEngine.update(); external callers remain safe no-op
  }

  getLoadedRoadLanes(): MasterTrafficLaneSpline[] {
    const lanes: MasterTrafficLaneSpline[] = [];
    for (const chunk of this.chunks.values()) {
      for (const lane of chunk.trafficLanes) {
        lanes.push(lane);
      }
    }
    return lanes;
  }

  getLoadedBuildings(): Array<{
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
  }> {
    const buildings: Array<{
      minX: number;
      minZ: number;
      maxX: number;
      maxZ: number;
    }> = [];
    for (const chunk of this.chunks.values()) {
      for (const b of chunk.buildings) {
        buildings.push(b);
      }
    }
    return buildings;
  }

  getNearestRoadSpawn(
    localPos: THREE.Vector3,
  ): { position: THREE.Vector3; yawRad: number } | null {
    let bestDistSq = Infinity;
    let bestPos: THREE.Vector3 | null = null;
    let bestDir: THREE.Vector3 | null = null;

    for (const chunk of this.chunks.values()) {
      for (const lane of chunk.trafficLanes) {
        const pts = lane.points;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          const dx = p.x - localPos.x;
          const dz = p.z - localPos.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestPos = p.clone();
            const next = pts[Math.min(i + 1, pts.length - 1)];
            const prev = pts[Math.max(i - 1, 0)];
            bestDir = new THREE.Vector3().subVectors(next, prev);
          }
        }
      }
    }

    if (!bestPos || !bestDir || bestDir.lengthSq() < 1e-6) return null;
    bestDir.normalize();
    const yawRad = Math.atan2(-bestDir.x, -bestDir.z);
    return { position: bestPos, yawRad };
  }

  getGroundHeightAt(x: number, z: number): number {
    // In live mode, sample the resident DEM so ground queries (spawn
    // placement, macro-shell weld, off-road fallback) match the terrain the
    // chunks were actually built from instead of the procedural fallback.
    if (this.options.dataMode === "live" && this.liveDem.length > 0) {
      const geo = this.frame.localToGeo(new THREE.Vector3(x, 0, z));
      const alt = sampleDem(this.liveDem, geo.lat, geo.lon);
      if (alt !== undefined && Number.isFinite(alt)) {
        return this.frame.geoToLocal({ ...geo, alt }).y;
      }
    }
    return demoHeight(
      x + this.frame.offset.x,
      z + this.frame.offset.z,
      this.options.theme,
    );
  }

  async teleportTo(coord: MasterGeoCoordinate): Promise<void> {
    const localCoord = toLocalCoord(coord);
    validateCoordinate(localCoord);
    if (this.disposed) throw new Error("World engine was disposed.");
    this.ready = false;
    this.epoch++;
    this.pending.clear();
    this.failed.clear();
    this.desired.clear();
    this.rebuilding.clear();
    for (const key of Array.from(this.chunks.keys())) this.unload(key);
    this.frame = new TangentFrame(localCoord);
    this.config.initialLocation = { ...localCoord };
    this.lastPosition.set(0, 0, 0);
    this.lastCell = "";
    this.liveDem = [];
    this.liveDemKeys.clear();
    this.telemetry.lastError = null;
    await this.init(this.scene ?? undefined, coord);
  }

  setStreamingRadius(meters: number): void {
    if (!Number.isFinite(meters)) return;
    this.config.streamingRadiusMeters = THREE.MathUtils.clamp(
      meters,
      1000,
      8000,
    );
    // Re-anchor the horizon dissolve band and the macro shell to the new
    // tier-1 edge so the surface layers always meet without a seam.
    this.applyDetailBands();
    this.macroShell.setInnerRadius(this.config.streamingRadiusMeters);
    void this.refreshMacroShell(this.epoch);
    this.reconcile(this.lastPosition);
    this.pump();
  }

  setFoliageDensity(density: number): void {
    this.config.foliageDensity = THREE.MathUtils.clamp(density, 0, 1);
    for (const chunk of this.chunks.values()) {
      chunk.group.traverse((obj) => {
        if (
          obj instanceof THREE.InstancedMesh &&
          ["pine", "tree", "grass"].includes(obj.name) &&
          obj.userData.fullCount !== undefined
        ) {
          obj.userData.densityScale = this.config.foliageDensity;
        }
      });
    }
    this.applyInstanceLod();
  }

  setBuildings(enabled: boolean): void {
    if (this.config.enableBuildings === enabled) return;
    this.config.enableBuildings = enabled;
    this.epoch++;
    this.pending.clear();
    this.failed.clear();
    this.rebuilding = new Set(this.desired.keys());
    this.pump();
  }

  setTheme(theme: WorldTheme): void {
    this.options.theme = theme;
  }

  setDataMode(mode: DataMode): void {
    if (this.options.dataMode === mode) return;
    this.options.dataMode = mode;
    this.telemetry.source = mode;
    this.liveDem = [];
    this.liveDemKeys.clear();
    this.provider.dispose();
    this.provider = this.createProvider();
  }

  localToGeo(localPos: THREE.Vector3): MasterGeoCoordinate {
    return toMasterCoord(this.frame.localToGeo(localPos));
  }

  geoToLocal(coord: MasterGeoCoordinate): THREE.Vector3 {
    const localCoord = toLocalCoord(coord);
    validateCoordinate(localCoord);
    return this.frame.geoToLocal(localCoord);
  }

  getReference(): MasterGeoCoordinate {
    return toMasterCoord(this.frame.reference);
  }

  getRadius(): number {
    return this.config.streamingRadiusMeters;
  }

  async clearCache(): Promise<void> {
    await this.provider.cache.clear();
    this.updateTelemetry();
  }

  async retry(): Promise<void> {
    this.failed.clear();
    await this.provider.probeMirrors(true);
    this.pump();
  }

  private updateTelemetry(): void {
    this.telemetry.activeChunks = this.chunks.size;
    this.telemetry.pendingChunks = [...this.desired.keys()].filter(
      (key) =>
        (!this.chunks.has(key) || this.rebuilding.has(key)) &&
        !this.failed.has(key),
    ).length;
    this.telemetry.cacheHits = this.provider.cache.hits;
  }

  private unload(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    EventBus.emit("world:chunkUnloaded", { chunkKey: key });
    this.config.onChunkUnloaded(key);

    const kit = this.biomeKits.get(key);
    if (kit) {
      kit.dispose();
      this.biomeKits.delete(key);
    }

    chunk.group.removeFromParent();
    chunk.group.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
      if (object instanceof THREE.InstancedMesh) object.dispose();
    });
    this.chunks.delete(key);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch++;
    for (const key of Array.from(this.chunks.keys())) this.unload(key);
    this.biomeKits.clear();
    this.pending.clear();
    this.desired.clear();
    this.rebuilding.clear();
    this.liveDem = [];
    this.liveDemKeys.clear();
    this.worldRoot.removeFromParent();
    this.macroShell.dispose();
    this.worker.dispose();
    this.provider.dispose();
    this.materials.dispose();
  }
}
