import type { GeoCoordinate, WorldEngineConfig } from "./contracts";
import type { DemGrid, LandFeature, RoadFeature, SpatialData } from "./types";
import { quantizedCell, tileAt } from "./coordinates";
import { SpatialCache } from "./SpatialCache";
import type { WorkerClient } from "./WorkerClient";

export const OVERPASS_MIRRORS = [
  "https://overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.osm.ch/api/interpreter",
  "https://overpass.nchc.org.tw/api/interpreter",
];

interface Mirror {
  url: string;
  latency: number;
  failures: number;
  retryAt: number;
}
interface OverpassResponse {
  elements: (
    | { type: "node"; id: number; lat: number; lon: number }
    | {
        type: "way";
        id: number;
        nodes: number[];
        tags?: Record<string, string>;
      }
  )[];
  remark?: string;
}
class HttpError extends Error {
  constructor(
    public status: number,
    public retryMs: number,
  ) {
    super(`Map service returned HTTP ${status}.`);
  }
}

function sanitizeDemGrid(grid: DemGrid): DemGrid {
  const size = grid.size;
  const h = grid.heights;
  if (!h || h.length !== size * size) return grid;
  const out = new Float32Array(h.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const val = Number.isFinite(h[idx]) && h[idx] >= -500 && h[idx] <= 9000 ? h[idx] : 0;
      let sum = 0;
      let count = 0;
      if (x > 0 && Number.isFinite(h[idx - 1])) { sum += h[idx - 1]; count++; }
      if (x + 1 < size && Number.isFinite(h[idx + 1])) { sum += h[idx + 1]; count++; }
      if (y > 0 && Number.isFinite(h[idx - size])) { sum += h[idx - size]; count++; }
      if (y + 1 < size && Number.isFinite(h[idx + size])) { sum += h[idx + size]; count++; }
      const avg = count > 0 ? sum / count : val;
      const delta = val - avg;
      out[idx] = Math.abs(delta) > 20 ? avg + Math.sign(delta) * 20 : val;
    }
  }
  return { ...grid, heights: out };
}

export class GeoDataProvider {
  readonly cache = new SpatialCache();
  activeMirror = "Offline demo";
  latencyMs = 0;
  private mirrors: Mirror[];
  private disposed = false;
  private requests = new Map<string, Promise<unknown>>();
  private controllers = new Set<AbortController>();
  private spatialTail: Promise<unknown> = Promise.resolve();
  private nextQueryAt = 0;
  private globalCooldown = 0;
  private lastProbeAt = 0;
  private probeTask?: Promise<void>;
  private tileTemplate =
    "https://tiles.openfreemap.org/planet/latest/{z}/{x}/{y}.pbf";
  private tileVersion = "latest";
  private queries = 0;
  private initialization?: Promise<void>;

  constructor(
    private worker: WorkerClient,
    private status?: WorldEngineConfig["onMirrorStatusChange"],
    endpoints = OVERPASS_MIRRORS,
  ) {
    this.mirrors = endpoints.map((url) => ({
      url,
      latency: Infinity,
      failures: 0,
      retryAt: 0,
    }));
  }

  init(live: boolean): Promise<void> {
    this.initialization ??= this.initialize(live);
    return this.initialization;
  }

  private async initialize(live: boolean): Promise<void> {
    await this.cache.open();
    if (!live) {
      this.notify();
      return;
    }
    await Promise.allSettled([
      this.probeMirrors(),
      this.once("tilejson", async () => {
        const cached = await this.cache.get<{
          tiles: string[];
          version?: string;
        }>("vector:tilejson");
        const data =
          cached ??
          ((await (
            await this.fetch("https://tiles.openfreemap.org/planet", {}, 9000)
          ).json()) as { tiles: string[]; version?: string });
        if (!data.tiles?.[0])
          throw new Error("OpenFreeMap did not return a tile URL.");
        this.tileTemplate = data.tiles[0];
        this.tileVersion = this.tileTemplate.split("/").slice(-4, -3)[0];
        if (!cached)
          await this.cache.put("vector:tilejson", data, 5000, 3600000);
      }),
    ]);
  }

  private notify(): void {
    this.status?.({
      activeMirror: this.activeMirror,
      latencyMs: this.latencyMs,
      cacheHits: this.cache.hits,
    });
  }

  private async fetch(
    url: string,
    init: RequestInit = {},
    timeout = 20000,
  ): Promise<Response> {
    if (this.disposed) throw new Error("Data provider was disposed.");
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        referrerPolicy: "strict-origin-when-cross-origin",
      });
      if (!response.ok) {
        const retry = response.headers.get("Retry-After");
        const retryMs = retry
          ? /^\d+$/.test(retry)
            ? Number(retry) * 1000
            : Math.max(0, Date.parse(retry) - Date.now())
          : 30000;
        throw new HttpError(response.status, retryMs);
      }
      return response;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  async probeMirrors(force = false): Promise<void> {
    if (this.probeTask) return this.probeTask;
    if (
      Date.now() < this.globalCooldown ||
      (!force && Date.now() - this.lastProbeAt < 300000)
    )
      return;
    this.lastProbeAt = Date.now();
    this.probeTask = (async () => {
      const available = this.mirrors.filter((m) => m.retryAt <= Date.now());
      await Promise.allSettled(
        available.map(async (mirror) => {
          const start = performance.now();
          try {
            const response = await this.fetch(
              mirror.url,
              this.queryOptions("[out:json][timeout:5];node(0,0,0,0);out;"),
              7000,
            );
            const data = (await response.json()) as OverpassResponse;
            if (!Array.isArray(data.elements) || data.remark)
              throw new Error("Mirror health check failed.");
            mirror.latency = Math.round(performance.now() - start);
            mirror.failures = 0;
          } catch (error) {
            this.penalize(mirror, error);
          }
        }),
      );
      const fastest = this.mirrors
        .filter((m) => m.retryAt <= Date.now())
        .sort((a, b) => a.latency - b.latency)[0];
      if (fastest && Number.isFinite(fastest.latency)) {
        this.activeMirror = fastest.url;
        this.latencyMs = fastest.latency;
      } else this.activeMirror = "Mirrors unavailable";
      this.notify();
    })().finally(() => {
      this.probeTask = undefined;
    });
    return this.probeTask;
  }

  private queryOptions(query: string): RequestInit {
    return {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        data: `/* Overland WorldMapEngine/1.0 - browser sandbox; origin identifies operator. */\n${query}`,
      }).toString(),
    };
  }

  private penalize(mirror: Mirror, error: unknown): void {
    mirror.failures++;
    const delay = Math.min(300000, 4000 * 2 ** mirror.failures);
    mirror.retryAt =
      Date.now() +
      Math.max(delay, error instanceof HttpError ? error.retryMs : 0);
    mirror.latency = Infinity;
    // A 429 is a client quota, not permission to evade it with another mirror.
    if (error instanceof HttpError && error.status === 429)
      this.globalCooldown = mirror.retryAt;
  }

  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const existing = this.requests.get(key);
    if (existing) return existing as Promise<T>;
    const task = work().finally(() => this.requests.delete(key));
    this.requests.set(key, task);
    return task;
  }

  async getRoads(coord: GeoCoordinate): Promise<RoadFeature[]> {
    const cell = quantizedCell(coord);
    return this.once(`roads:${cell.key}`, async () => {
      const cached = await this.cache.get<RoadFeature[]>(`osm:${cell.key}`);
      if (cached) {
        this.notify();
        return cached;
      }
      const task = this.spatialTail
        .catch(() => undefined)
        .then(async () => {
          if (this.disposed) throw new Error("Request cancelled.");
          if (this.queries >= 96)
            throw new Error(
              "Demo session query budget reached. Use a self-hosted endpoint for extended driving.",
            );
          const wait =
            Math.max(this.nextQueryAt, this.globalCooldown) - Date.now();
          if (wait > 0)
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(wait, 60000)),
            );
          if (this.disposed) throw new Error("Request cancelled.");
          if (Date.now() < this.globalCooldown)
            throw new Error("Map service is cooling down. Please retry later.");
          const query = `[out:json][timeout:15][maxsize:16777216];way[highway][highway!~"^(footway|steps|path|cycleway|pedestrian|construction)$"](${cell.bbox.join(",")});(._;>;);out body;`;
          for (let attempt = 0; attempt < 2; attempt++) {
            const mirror = this.mirrors
              .filter((m) => m.retryAt <= Date.now())
              .sort((a, b) => a.latency - b.latency)[0];
            if (!mirror)
              throw new Error(
                "All Overpass mirrors are temporarily unavailable.",
              );
            this.queries++;
            const start = performance.now();
            try {
              const response = await this.fetch(
                mirror.url,
                this.queryOptions(query),
              );
              const data = (await response.json()) as OverpassResponse;
              if (data.remark || !Array.isArray(data.elements))
                throw new Error(data.remark || "Invalid OSM response.");
              const nodes = new Map(
                data.elements
                  .filter((n) => n.type === "node")
                  .map((n) => [n.id, n]),
              );
              const roads: RoadFeature[] = [];
              for (const way of data.elements) {
                if (way.type !== "way") continue;
                const points = way.nodes.flatMap((id) => {
                  const node = nodes.get(id);
                  return node && node.type === "node"
                    ? [{ id, lat: node.lat, lon: node.lon }]
                    : [];
                });
                if (points.length > 1)
                  roads.push({
                    id: String(way.id),
                    nodes: points,
                    tags: way.tags ?? {},
                  });
              }
              this.activeMirror = mirror.url;
              this.latencyMs = Math.round(performance.now() - start);
              this.nextQueryAt = Date.now() + Math.max(1800, this.latencyMs);
              await this.cache.put(
                `osm-raw:${cell.key}`,
                data,
                JSON.stringify(data).length * 2,
              );
              await this.cache.put(
                `osm:${cell.key}`,
                roads,
                JSON.stringify(roads).length * 2,
              );
              this.notify();
              return roads;
            } catch (error) {
              this.penalize(mirror, error);
              if (error instanceof HttpError && error.status === 429)
                throw error;
              if (attempt === 1) {
                void this.probeMirrors();
                throw error;
              }
              await new Promise((resolve) => setTimeout(resolve, 2500));
            }
          }
          return [];
        });
      this.spatialTail = task;
      return task;
    });
  }

  private async getDem(coord: GeoCoordinate): Promise<DemGrid> {
    const t = tileAt(coord, 12);
    return this.getDemAtZoom(coord, 12);
  }

  async getDemAtZoom(coord: GeoCoordinate, z: number): Promise<DemGrid> {
    const t = tileAt(coord, z);
    const key = `dem:${t.z}:${t.x}:${t.y}`;
    return this.once(key, async () => {
      const cached = await this.cache.get<DemGrid>(key);
      if (cached) return sanitizeDemGrid(cached);
      const response = await this.fetch(
        `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`,
        {},
        12000,
      );
      const grid = sanitizeDemGrid(
        await this.worker.decodeDem({
          ...t,
          blob: await response.blob(),
        }),
      );
      await this.cache.put(key, grid, grid.heights.byteLength, 30 * 86400000);
      return grid;
    });
  }

  private async getVector(coord: GeoCoordinate): Promise<LandFeature[]> {
    const t = tileAt(coord, 14);
    return this.getVectorAtZoom(coord, 14);
  }

  async getVectorAtZoom(coord: GeoCoordinate, z: number): Promise<LandFeature[]> {
    const t = tileAt(coord, z);
    const key = `mvt:${this.tileVersion}:${t.z}:${t.x}:${t.y}`;
    return this.once(key, async () => {
      const cached = await this.cache.get<LandFeature[]>(key);
      if (cached) return cached;
      const url = this.tileTemplate
        .replace("{z}", String(t.z))
        .replace("{x}", String(t.x))
        .replace("{y}", String(t.y));
      const data = await (await this.fetch(url, {}, 12000)).arrayBuffer();
      const features = await this.worker.decodeVector({ ...t, data });
      await this.cache.put(key, features, data.byteLength * 3);
      return features;
    });
  }

  /**
   * Fetches a 2x2 neighborhood of z=9 regional Terrarium DEM tiles and coarse
   * z=9 OpenFreeMap water polygons covering ~40km around `coord` for the Macro Horizon Shell.
   */
  async getMacroRegion(coord: GeoCoordinate): Promise<{ dem: DemGrid[]; water: LandFeature[] }> {
    if (Math.abs(coord.lat) > 85.05112878) {
      return { dem: [], water: [] };
    }
    const offsetDeg = 0.22;
    const samples: GeoCoordinate[] = [
      { lat: coord.lat - offsetDeg, lon: coord.lon - offsetDeg },
      { lat: coord.lat - offsetDeg, lon: coord.lon + offsetDeg },
      { lat: coord.lat + offsetDeg, lon: coord.lon - offsetDeg },
      { lat: coord.lat + offsetDeg, lon: coord.lon + offsetDeg },
    ];
    const uniqueSamples = [
      ...new Map(
        samples.map((p) => {
          const t = tileAt(p, 9);
          return [`${t.x}:${t.y}`, p];
        }),
      ).values(),
    ];

    const [demResults, vecResults] = await Promise.all([
      Promise.allSettled(uniqueSamples.map((p) => this.getDemAtZoom(p, 9))),
      Promise.allSettled(uniqueSamples.map((p) => this.getVectorAtZoom(p, 9))),
    ]);

    const dem: DemGrid[] = [];
    for (const res of demResults) {
      if (res.status === "fulfilled") dem.push(res.value);
    }
    const waterMap = new Map<string, LandFeature>();
    for (const res of vecResults) {
      if (res.status === "fulfilled") {
        for (const f of res.value) {
          if (f.kind === "water") waterMap.set(f.id, f);
        }
      }
    }
    return { dem, water: Array.from(waterMap.values()) };
  }

  async getSpatialData(samples: GeoCoordinate[]): Promise<SpatialData> {
    if (samples.some((point) => Math.abs(point.lat) > 85.05112878))
      throw new Error(
        "Live Web Mercator tiles do not cover the polar regions beyond 85.0511 degrees. Use demo mode or a polar data provider.",
      );
    const roadSamples = [
      ...new Map(samples.map((p) => [quantizedCell(p).key, p])).values(),
    ];
    const vectorSamples = [
      ...new Map(
        samples.map((p) => {
          const t = tileAt(p, 14);
          return [`${t.x}:${t.y}`, p];
        }),
      ).values(),
    ];
    const demSamples = [
      ...new Map(
        samples.map((p) => {
          const t = tileAt(p, 12);
          return [`${t.x}:${t.y}`, p];
        }),
      ).values(),
    ];
    const [roads, features, dem] = await Promise.all([
      Promise.all(roadSamples.map((p) => this.getRoads(p))).then((parts) => [
        ...new Map(parts.flat().map((r) => [r.id, r])).values(),
      ]),
      Promise.all(vectorSamples.map((p) => this.getVector(p))).then((parts) => [
        ...new Map(parts.flat().map((f) => [f.id, f])).values(),
      ]),
      Promise.all(demSamples.map((p) => this.getDem(p))),
    ]);
    this.notify();
    return { roads, features, dem };
  }

  dispose(): void {
    this.disposed = true;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.cache.close();
  }
}
