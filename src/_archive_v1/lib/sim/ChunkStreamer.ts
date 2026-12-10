import * as THREE from "three";
import {
  CHUNK_SIZE,
  chunkKey,
  fromTransferable,
  generateChunk,
  type ChunkData,
  type ChunkRequest,
  type ChunkResponse,
} from "@/lib/sim/chunkgen";
import {
  chunkBudget,
  FADE_MS,
  fadeFor,
  lodScale,
  pressureLevel,
  streamingSummary,
} from "@/lib/streaming";
import { WorldDataStream } from "@/lib/sim/WorldDataStream";
import type { LatLon } from "@/lib/sim/geo";
import { terrainHeight, type RoadNetwork } from "@/lib/sim/world";
import type { WorldDataRegion } from "@/lib/sim/world-data";

/**
 * ChunkStreamer — the adjustable streaming bubble (1.0 – 8.0 km).
 *
 * Keeps a ring of generated chunks around the vehicle, pulls them from the
 * off-thread worker (with an IndexedDB cache for instant revisits), packs
 * them into four shared InstancedMesh pools with distance LOD rings, and
 * disposes chunk data the moment it leaves the bubble so VRAM is reclaimed.
 */

export type StreamStats = {
  chunks: number;
  pending: number;
  trees: number;
  grass: number;
  radius: number;
  bytes: number;
  buildings: number;
  cacheHits: number;
  workerActive: boolean;
  budgetBytes: number;
  pressure: "comfortable" | "high" | "critical";
  fadeMs: number;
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

type CacheRecord = {
  key: string;
  cx: number;
  cz: number;
  chunkSize: number;
  treeCount: number;
  treePos: ArrayBuffer;
  treeScale: ArrayBuffer;
  treeRot: ArrayBuffer;
  treeColor: ArrayBuffer;
  rockCount: number;
  rockPos: ArrayBuffer;
  rockScale: ArrayBuffer;
  rockRot: ArrayBuffer;
  grassCount: number;
  grassPos: ArrayBuffer;
  grassScale: ArrayBuffer;
  grassRot: ArrayBuffer;
  buildingCount: number;
  buildingPos: ArrayBuffer;
  buildingScale: ArrayBuffer;
  buildingRot: ArrayBuffer;
  buildingColor: ArrayBuffer;
  bytes: number;
};

const DB_NAME = "meridian-chunks";
const STORE = "chunks";
const RING_LOD_NEAR = 900;
const RING_LOD_MID = 2400;
const ROAD_CLEARANCE_M = 18;

class ChunkCache {
  private db: IDBDatabase | null = null;
  private disabled = false;
  hits = 0;

  private open(): Promise<IDBDatabase | null> {
    if (this.disabled) return Promise.resolve(null);
    if (this.db) return Promise.resolve(this.db);
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "key" });
        };
        request.onsuccess = () => {
          this.db = request.result;
          resolve(this.db);
        };
        request.onerror = () => {
          this.disabled = true;
          resolve(null);
        };
      } catch {
        this.disabled = true;
        resolve(null);
      }
    });
  }

  async get(key: string): Promise<ChunkData | null> {
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => {
          const record = req.result as CacheRecord | undefined;
          if (!record) return resolve(null);
          this.hits++;
          resolve(fromTransferable({ ...record, id: 0, chunkSize: record.chunkSize || CHUNK_SIZE }));
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(data: ChunkData): Promise<void> {
    const db = await this.open();
    if (!db) return;
    const record: CacheRecord = {
      key: data.key,
      cx: data.cx,
      cz: data.cz,
      chunkSize: CHUNK_SIZE,
      treeCount: data.treeCount,
      treePos: data.treePos.slice().buffer as ArrayBuffer,
      treeScale: data.treeScale.slice().buffer as ArrayBuffer,
      treeRot: data.treeRot.slice().buffer as ArrayBuffer,
      treeColor: data.treeColor.slice().buffer as ArrayBuffer,
      rockCount: data.rockCount,
      rockPos: data.rockPos.slice().buffer as ArrayBuffer,
      rockScale: data.rockScale.slice().buffer as ArrayBuffer,
      rockRot: data.rockRot.slice().buffer as ArrayBuffer,
      grassCount: data.grassCount,
      grassPos: data.grassPos.slice().buffer as ArrayBuffer,
      grassScale: data.grassScale.slice().buffer as ArrayBuffer,
      grassRot: data.grassRot.slice().buffer as ArrayBuffer,
      buildingCount: data.buildingCount,
      buildingPos: data.buildingPos.slice().buffer as ArrayBuffer,
      buildingScale: data.buildingScale.slice().buffer as ArrayBuffer,
      buildingRot: data.buildingRot.slice().buffer as ArrayBuffer,
      buildingColor: data.buildingColor.slice().buffer as ArrayBuffer,
      bytes: data.bytes,
    };
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
    } catch {
      /* cache is best-effort */
    }
  }
}

export class ChunkStreamer {
  private group = new THREE.Group();
  private cache = new ChunkCache();
  private worldData = new WorldDataStream();
  private worldDataActive = false;
  private worldDataOrigin: LatLon | null = null;
  private chunks = new Map<string, ChunkData>();
  private loadedAt = new Map<string, number>();
  private fadeUntil = 0;
  private pending = new Map<string, number>();
  private worker: Worker | null = null;
  private nextId = 1;
  private radius = 3000;
  private density = 0.85;
  private needsRepack = true;
  private lastChunkX = Number.NaN;
  private lastChunkZ = Number.NaN;
  private bytes = 0;
  private inFlight = 0;

  private canopy!: THREE.InstancedMesh;
  private trunk!: THREE.InstancedMesh;
  private rock!: THREE.InstancedMesh;
  private grass!: THREE.InstancedMesh;
  private building!: THREE.InstancedMesh;
  private buildingMaterial!: THREE.MeshStandardMaterial;

  constructor(parent: THREE.Object3D, private network: RoadNetwork) {
    this.group.name = "chunk-stream";
    parent.add(this.group);
    this.buildPools(6000);
    this.startWorker();
  }

  /* ---- pools -------------------------------------------------- */

  private buildPools(capacity: number) {
    for (const mesh of [this.canopy, this.trunk, this.rock, this.grass, this.building]) {
      if (mesh) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
    }

    const canopyGeo = new THREE.IcosahedronGeometry(3.1, 1);
    canopyGeo.translate(0, 6.4, 0);
    const trunkGeo = new THREE.CylinderGeometry(0.34, 0.5, 6.2, 6);
    trunkGeo.translate(0, 3.1, 0);
    const rockGeo = new THREE.DodecahedronGeometry(1.35, 0);
    const grassGeo = new THREE.ConeGeometry(0.26, 0.95, 4);
    grassGeo.translate(0, 0.46, 0);
    const buildingGeo = new THREE.BoxGeometry(1, 1, 1);
    buildingGeo.translate(0, 0.5, 0);

    // Procedural facade: a grid of windows, lit from within at night.
    const facadeCanvas = document.createElement("canvas");
    facadeCanvas.width = 64;
    facadeCanvas.height = 64;
    const fctx = facadeCanvas.getContext("2d");
    if (fctx) {
      fctx.fillStyle = "#241F1A";
      fctx.fillRect(0, 0, 64, 64);
      for (let y = 6; y < 58; y += 12) {
        for (let x = 6; x < 58; x += 12) {
          const lit = ((x * 7 + y * 13) % 11) / 11 > 0.42;
          fctx.fillStyle = lit ? "#FFD9A0" : "#3B342C";
          fctx.fillRect(x, y, 7, 8);
        }
      }
    }
    const facadeTexture = new THREE.CanvasTexture(facadeCanvas);
    facadeTexture.colorSpace = THREE.SRGBColorSpace;
    this.buildingMaterial = new THREE.MeshStandardMaterial({
      map: facadeTexture,
      emissiveMap: facadeTexture,
      emissive: new THREE.Color("#FFD9A0"),
      emissiveIntensity: 0.32,
      roughness: 0.86,
      metalness: 0.04,
    });

    this.canopy = new THREE.InstancedMesh(
      canopyGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, flatShading: true }),
      capacity,
    );
    this.trunk = new THREE.InstancedMesh(
      trunkGeo,
      new THREE.MeshStandardMaterial({ color: 0x59463a, roughness: 0.95 }),
      Math.ceil(capacity * 0.9),
    );
    this.rock = new THREE.InstancedMesh(
      rockGeo,
      new THREE.MeshStandardMaterial({ color: 0x8c8579, roughness: 1, flatShading: true }),
      Math.ceil(capacity * 0.25),
    );
    this.grass = new THREE.InstancedMesh(
      grassGeo,
      new THREE.MeshStandardMaterial({
        color: 0x7c8a4e,
        roughness: 1,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
      }),
      Math.ceil(capacity * 1.6),
    );
    this.building = new THREE.InstancedMesh(buildingGeo, this.buildingMaterial, Math.ceil(capacity * 0.12));

    this.canopy.castShadow = true;
    this.trunk.castShadow = true;
    this.rock.castShadow = true;
    this.rock.receiveShadow = true;
    this.building.castShadow = true;
    this.building.receiveShadow = true;
    this.canopy.count = 0;
    this.trunk.count = 0;
    this.rock.count = 0;
    this.grass.count = 0;
    this.building.count = 0;
    this.group.add(this.canopy, this.trunk, this.rock, this.grass, this.building);
    this.needsRepack = true;
  }

  /* ---- worker ------------------------------------------------- */

  private startWorker() {
    try {
      this.worker = new Worker(new URL("./chunk.worker.ts", import.meta.url));
      this.worker.onmessage = (event: MessageEvent<ChunkResponse>) => {
        const data = fromTransferable(event.data);
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.pending.delete(data.key);
        this.accept(data);
      };
      this.worker.onerror = () => {
        this.worker?.terminate();
        this.worker = null;
      };
    } catch {
      this.worker = null;
    }
  }

  private accept(data: ChunkData) {
    if (this.chunks.has(data.key)) return;
    this.chunks.set(data.key, data);
    this.loadedAt.set(data.key, Date.now());
    this.bytes += data.bytes;
    this.needsRepack = true;
    // keep repacking through the fade window so the chunk grows in
    this.fadeUntil = Math.max(this.fadeUntil, Date.now() + FADE_MS + 40);
    void this.cache.put(data);
  }

  /* ---- configuration ------------------------------------------ */

  setRadius(meters: number) {
    const next = Math.max(1000, Math.min(8000, meters));
    if (Math.abs(next - this.radius) < 1) return;
    this.radius = next;
    if (this.worldDataOrigin) this.worldData.setOrigin(this.worldDataOrigin, next);
    const capacity = chunkBudget(next, CHUNK_SIZE, this.density).treeCapacity;
    this.buildPools(capacity);
    this.prune(Number.NaN, Number.NaN);
  }

  setOrigin(origin: LatLon) {
    this.worldDataOrigin = { ...origin };
    this.worldData.setOrigin(this.worldDataOrigin, this.radius);
  }

  reportWorldDataIntegrationError(message: string) {
    this.worldData.reportIntegrationError(message);
  }

  getWorldDataRegion(): WorldDataRegion | null {
    return this.worldData.region;
  }

  getWorldDataStatus() {
    return this.worldData.currentStatus;
  }

  setDensity(density: number) {
    this.density = THREE.MathUtils.clamp(density, 0, 1);
    this.needsRepack = true;
  }

  setWorldDataActive(active: boolean) {
    const next = active && this.network.hasWorldData;
    if (this.worldDataActive === next) return;
    this.worldDataActive = next;
    this.needsRepack = true;
  }

  /* ---- per-frame ---------------------------------------------- */

  update(worldX: number, worldZ: number) {
    const chunkX = Math.floor(worldX / CHUNK_SIZE);
    const chunkZ = Math.floor(worldZ / CHUNK_SIZE);
    if (chunkX !== this.lastChunkX || chunkZ !== this.lastChunkZ) {
      this.lastChunkX = chunkX;
      this.lastChunkZ = chunkZ;
      this.needsRepack = true;
      this.prune(worldX, worldZ);
      this.requestMissing(worldX, worldZ);
    }
    if (this.needsRepack || Date.now() < this.fadeUntil) {
      this.needsRepack = false;
      this.repack(worldX, worldZ);
    }
  }

  private neededKeys(): Map<string, number> {
    const keys = new Map<string, number>();
    const range = Math.ceil(this.radius / CHUNK_SIZE) + 1;
    for (let dx = -range; dx <= range; dx++) {
      for (let dz = -range; dz <= range; dz++) {
        const cx = this.lastChunkX + dx;
        const cz = this.lastChunkZ + dz;
        const centerX = cx * CHUNK_SIZE + CHUNK_SIZE / 2;
        const centerZ = cz * CHUNK_SIZE + CHUNK_SIZE / 2;
        const distance = Math.hypot(centerX - this.lastChunkX * CHUNK_SIZE - CHUNK_SIZE / 2, centerZ - this.lastChunkZ * CHUNK_SIZE - CHUNK_SIZE / 2);
        if (distance > this.radius + CHUNK_SIZE) continue;
        keys.set(chunkKey(cx, cz), distance);
      }
    }
    return keys;
  }

  private requestMissing(worldX: number, worldZ: number) {
    const needed = [...this.neededKeys().entries()].sort((a, b) => a[1] - b[1]);
    for (const [key] of needed) {
      if (this.chunks.has(key) || this.pending.has(key)) continue;
      if (this.inFlight >= 3) break;
      const [cx, cz] = key.split(":").map(Number);
      void this.cache.get(key).then((cached) => {
        if (cached) {
          this.accept(cached);
        } else {
          this.dispatch(cx, cz);
        }
      });
    }
    void worldX;
    void worldZ;
  }

  private dispatch(cx: number, cz: number) {
    const key = chunkKey(cx, cz);
    if (this.chunks.has(key) || this.pending.has(key)) return;
    const request: ChunkRequest = { id: this.nextId++, key, cx, cz, chunkSize: CHUNK_SIZE };
    this.pending.set(key, request.id);
    this.inFlight++;
    if (this.worker) {
      this.worker.postMessage(request);
    } else {
      // synchronous fallback (workers unavailable / failed to boot)
      const data = generateChunk(cx, cz, CHUNK_SIZE);
      this.inFlight = Math.max(0, this.inFlight - 1);
      this.pending.delete(key);
      this.accept(data);
    }
  }

  private prune(worldX: number, worldZ: number) {
    const limit = this.radius + CHUNK_SIZE * 1.5;
    for (const [key, data] of this.chunks) {
      const cx = data.cx * CHUNK_SIZE + CHUNK_SIZE / 2;
      const cz = data.cz * CHUNK_SIZE + CHUNK_SIZE / 2;
      const distance = Math.hypot(cx - worldX, cz - worldZ);
      if (distance > limit) {
        this.bytes -= data.bytes;
        this.chunks.delete(key);
      }
    }
    this.needsRepack = true;
  }

  /* ---- LOD packing -------------------------------------------- */

  private repack(worldX: number, worldZ: number) {
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    const euler = new THREE.Euler();

    let trees = 0;
    let trunks = 0;
    let rocks = 0;
    let grass = 0;
    let buildings = 0;
    const treeCap = this.canopy.instanceMatrix.count;
    const trunkCap = this.trunk.instanceMatrix.count;
    const rockCap = this.rock.instanceMatrix.count;
    const grassCap = this.grass.instanceMatrix.count;
    const buildingCap = this.building.instanceMatrix.count;

    const now = Date.now();
    const entries = [...this.chunks.values()]
      .map((data) => ({
        data,
        distance: Math.hypot(
          data.cx * CHUNK_SIZE + CHUNK_SIZE / 2 - worldX,
          data.cz * CHUNK_SIZE + CHUNK_SIZE / 2 - worldZ,
        ),
      }))
      .sort((a, b) => a.distance - b.distance);

    for (const { data, distance } of entries) {
      // chunks grow in as they arrive; LOD fades instances through the ring
      const fade = 0.62 + 0.38 * fadeFor(now - (this.loadedAt.get(data.key) ?? now));

      for (let i = 0; i < data.treeCount; i++) {
        const lod = lodScale(i, distance, "tree");
        if (lod <= 0.02) continue;
        if (trees >= treeCap || trunks >= trunkCap) break;
        const i3 = i * 3;
        const s = data.treeScale[i] * lod * fade;
        euler.set(0, data.treeRot[i], 0);
        quaternion.setFromEuler(euler);
        const x = data.treePos[i3];
        const z = data.treePos[i3 + 2];
        if (this.worldDataActive && this.network.nearest(x, z).distance < ROAD_CLEARANCE_M) continue;
        const y = this.worldDataActive
          ? this.network.worldDataTerrainHeight(x, z) + data.treePos[i3 + 1] - terrainHeight(x, z)
          : data.treePos[i3 + 1];
        position.set(x, y, z);
        scale.set(s, s * (0.82 + s * 0.22), s);
        matrix.compose(position, quaternion, scale);
        this.canopy.setMatrixAt(trees, matrix);
        this.canopy.setColorAt(trees, color.setRGB(data.treeColor[i3], data.treeColor[i3 + 1], data.treeColor[i3 + 2]));
        trees++;
        this.trunk.setMatrixAt(trunks, matrix);
        trunks++;
      }

      for (let i = 0; i < data.rockCount; i++) {
        const lod = lodScale(i, distance, "rock");
        if (lod <= 0.02) continue;
        if (rocks >= rockCap) break;
        const i3 = i * 3;
        const s = data.rockScale[i] * lod * fade;
        euler.set(data.rockRot[i] * 0.4, data.rockRot[i], data.rockRot[i] * 0.25);
        quaternion.setFromEuler(euler);
        const x = data.rockPos[i3];
        const z = data.rockPos[i3 + 2];
        if (this.worldDataActive && this.network.nearest(x, z).distance < ROAD_CLEARANCE_M) continue;
        const y = this.worldDataActive
          ? this.network.worldDataTerrainHeight(x, z) + data.rockPos[i3 + 1] - terrainHeight(x, z)
          : data.rockPos[i3 + 1];
        position.set(x, y, z);
        scale.set(s * 1.2, s * 0.8, s * 1.1);
        matrix.compose(position, quaternion, scale);
        this.rock.setMatrixAt(rocks, matrix);
        rocks++;
      }

      for (let i = 0; i < data.grassCount; i++) {
        const lod = lodScale(i, distance, "grass");
        if (lod <= 0.02) continue;
        if (grass >= grassCap) break;
        const i3 = i * 3;
        const s = data.grassScale[i] * this.density * 1.15 * lod * fade;
        if (s <= 0.02) continue;
        euler.set(0, data.grassRot[i], 0);
        quaternion.setFromEuler(euler);
        const x = data.grassPos[i3];
        const z = data.grassPos[i3 + 2];
        if (this.worldDataActive && this.network.nearest(x, z).distance < ROAD_CLEARANCE_M) continue;
        const y = this.worldDataActive
          ? this.network.worldDataTerrainHeight(x, z) + data.grassPos[i3 + 1] - terrainHeight(x, z)
          : data.grassPos[i3 + 1];
        position.set(x, y, z);
        scale.set(s, s, s);
        matrix.compose(position, quaternion, scale);
        this.grass.setMatrixAt(grass, matrix);
        grass++;
      }

      // Settlements stay legible at every LOD — they are the landmarks.
      for (let i = 0; !this.worldDataActive && i < data.buildingCount; i++) {
        const lod = lodScale(i, distance, "building");
        if (lod <= 0.02) continue;
        if (buildings >= buildingCap) break;
        const i3 = i * 3;
        euler.set(0, data.buildingRot[i], 0);
        quaternion.setFromEuler(euler);
        position.set(data.buildingPos[i3], data.buildingPos[i3 + 1], data.buildingPos[i3 + 2]);
        const bScale = lod * fade;
        scale.set(data.buildingScale[i3] * bScale, data.buildingScale[i3 + 1] * bScale, data.buildingScale[i3 + 2] * bScale);
        matrix.compose(position, quaternion, scale);
        this.building.setMatrixAt(buildings, matrix);
        this.building.setColorAt(
          buildings,
          color.setRGB(data.buildingColor[i3], data.buildingColor[i3 + 1], data.buildingColor[i3 + 2]),
        );
        buildings++;
      }
    }

    this.canopy.count = trees;
    this.trunk.count = trunks;
    this.rock.count = rocks;
    this.grass.count = grass;
    this.building.count = buildings;
    this.canopy.instanceMatrix.needsUpdate = true;
    this.trunk.instanceMatrix.needsUpdate = true;
    this.rock.instanceMatrix.needsUpdate = true;
    this.grass.instanceMatrix.needsUpdate = true;
    this.building.instanceMatrix.needsUpdate = true;
    if (this.canopy.instanceColor) this.canopy.instanceColor.needsUpdate = true;
    if (this.building.instanceColor) this.building.instanceColor.needsUpdate = true;
    this.grass.visible = this.density > 0.02;
    void this.density;
  }

  /** Windows light up as the atmosphere darkens. */
  setWindowGlow(value: number) {
    if (this.buildingMaterial) this.buildingMaterial.emissiveIntensity = 0.08 + value * 1.9;
  }

  stats(): StreamStats {
    const summary = streamingSummary({
      radiusM: this.radius,
      chunkSize: CHUNK_SIZE,
      density: this.density,
      counts: {
        trees: this.canopy.count,
        grass: this.grass.count,
        rocks: this.rock.count,
        buildings: this.building.count,
        chunks: this.chunks.size,
      },
    });
    return {
      chunks: this.chunks.size,
      pending: this.pending.size,
      trees: this.canopy.count,
      buildings: this.building.count,
      grass: this.grass.count,
      radius: this.radius,
      bytes: summary.bytes,
      cacheHits: this.cache.hits,
      workerActive: Boolean(this.worker),
      budgetBytes: summary.budgetBytes,
      pressure: summary.pressure,
      fadeMs: FADE_MS,
      worldData: this.worldData.stats(),
    };
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.worldData.dispose();
    for (const mesh of [this.canopy, this.trunk, this.rock, this.grass, this.building]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.chunks.clear();
    this.pending.clear();
    this.group.clear();
    this.bytes = 0;
  }
}
