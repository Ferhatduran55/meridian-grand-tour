import * as THREE from "three";
import { enuToLatLon, latLonToEnu, type LatLon } from "@/lib/sim/geo";
import { CHUNK_SIZE } from "@/lib/sim/chunkgen";
import { terrainHeight, type RoadNetwork, type RoadSample, type WorldDataBuilding } from "@/lib/sim/world";
import { terrariumElevation, type SatelliteTile, type TerrariumTile, type WorldDataRegion } from "@/lib/sim/world-data";

type RasterTile = {
  x: number;
  y: number;
  z: number;
  pixels: Uint8ClampedArray;
};

type RasterSet = {
  zoom: number;
  tiles: Map<string, RasterTile>;
};

type Anchor = { x: number; z: number };
type LocalPoint = { x: number; z: number };
type TerrainChunk = {
  centerX: number;
  centerZ: number;
  lodIndices: [Uint32Array, Uint32Array, Uint32Array];
};

const TERRAIN_CHUNK_SEGMENTS = 16;
const TERRAIN_CHUNK_MARGIN = 2;
const TERRAIN_EDGE_BLEND_M = 320;
const TERRAIN_TEXTURE_SIZE = 256;
const TERRAIN_LOD_SEGMENTS = [16, 8, 4] as const;
const MAX_RENDERED_ROADS = 2000;
const MAX_RENDERED_BUILDINGS = 4000;
const MAX_ROAD_SAMPLES = 120_000;

function terrainChunkIndices(
  baseRow: number,
  baseColumn: number,
  width: number,
  segments: number,
  skirtBase: number,
) {
  const stride = TERRAIN_CHUNK_SEGMENTS / segments;
  const indices = new Uint32Array(segments * segments * 6 + segments * 4 * 6);
  let offset = 0;
  for (let row = 0; row < TERRAIN_CHUNK_SEGMENTS; row += stride) {
    for (let column = 0; column < TERRAIN_CHUNK_SEGMENTS; column += stride) {
      const a = (baseRow + row) * width + baseColumn + column;
      const b = a + stride;
      const c = a + stride * width;
      const d = c + stride;
      indices[offset++] = a;
      indices[offset++] = c;
      indices[offset++] = b;
      indices[offset++] = b;
      indices[offset++] = c;
      indices[offset++] = d;
    }
  }
  const edges = [
    (point: number) => baseRow * width + baseColumn + point,
    (point: number) => (baseRow + TERRAIN_CHUNK_SEGMENTS) * width + baseColumn + point,
    (point: number) => (baseRow + point) * width + baseColumn,
    (point: number) => (baseRow + point) * width + baseColumn + TERRAIN_CHUNK_SEGMENTS,
  ];
  for (let edge = 0; edge < edges.length; edge++) {
    for (let point = 0; point < TERRAIN_CHUNK_SEGMENTS; point += stride) {
      const topA = edges[edge](point);
      const topB = edges[edge](point + stride);
      const bottomA = skirtBase + edge * (TERRAIN_CHUNK_SEGMENTS + 1) + point;
      const bottomB = bottomA + stride;
      indices[offset++] = topA;
      indices[offset++] = bottomA;
      indices[offset++] = topB;
      indices[offset++] = topB;
      indices[offset++] = bottomA;
      indices[offset++] = bottomB;
    }
  }
  return indices;
}

function rasterKey(z: number, x: number, y: number) {
  return `${z}/${x}/${y}`;
}

function mercatorPixel(point: LatLon, zoom: number) {
  const tileCount = 2 ** zoom;
  const latitude = THREE.MathUtils.clamp(point.latitude, -85.05112878, 85.05112878);
  const sinLatitude = Math.sin((latitude * Math.PI) / 180);
  const x = ((point.longitude + 180) / 360) * tileCount * 256;
  const y = ((1 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (2 * Math.PI)) / 2) * tileCount * 256;
  return { x, y };
}

async function decodeRasterTiles<T extends TerrariumTile | SatelliteTile>(
  tiles: T[],
  getBuffer: (tile: T) => ArrayBuffer,
  getType: (tile: T) => string,
): Promise<RasterSet | null> {
  if (tiles.length === 0) return null;
  const decoded = new Map<string, RasterTile>();
  for (const tile of tiles) {
    const bitmap = await createImageBitmap(new Blob([getBuffer(tile)], { type: getType(tile) }));
    try {
      if (bitmap.width !== 256 || bitmap.height !== 256) {
        throw new Error(`Map provider returned a ${bitmap.width}×${bitmap.height} tile instead of 256×256`);
      }
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 256;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Could not create a map tile decoding context");
      context.drawImage(bitmap, 0, 0);
      decoded.set(rasterKey(tile.z, tile.x, tile.y), {
        x: tile.x,
        y: tile.y,
        z: tile.z,
        pixels: context.getImageData(0, 0, 256, 256).data,
      });
    } finally {
      bitmap.close();
    }
  }
  return { zoom: tiles[0].z, tiles: decoded };
}

function pixelAt(raster: RasterSet, x: number, y: number): [number, number, number] | null {
  const tileCount = 2 ** raster.zoom;
  const px = Math.floor(x);
  const py = Math.floor(y);
  const tileX = ((Math.floor(px / 256) % tileCount) + tileCount) % tileCount;
  const tileY = Math.floor(py / 256);
  if (tileY < 0 || tileY >= tileCount) return null;
  const tile = raster.tiles.get(rasterKey(raster.zoom, tileX, tileY));
  if (!tile) return null;
  const localX = ((px % 256) + 256) % 256;
  const localY = ((py % 256) + 256) % 256;
  const offset = (localY * 256 + localX) * 4;
  return [tile.pixels[offset], tile.pixels[offset + 1], tile.pixels[offset + 2]];
}

function sampleRaster(raster: RasterSet, point: LatLon): [number, number, number] | null {
  const pixel = mercatorPixel(point, raster.zoom);
  const x0 = Math.floor(pixel.x);
  const y0 = Math.floor(pixel.y);
  const fx = pixel.x - x0;
  const fy = pixel.y - y0;
  const samples = [
    pixelAt(raster, x0, y0),
    pixelAt(raster, x0 + 1, y0),
    pixelAt(raster, x0, y0 + 1),
    pixelAt(raster, x0 + 1, y0 + 1),
  ];
  if (samples.some((sample) => sample === null)) {
    return samples.find((sample): sample is [number, number, number] => sample !== null) ?? null;
  }
  return [0, 1, 2].map((channel) => {
    const top = THREE.MathUtils.lerp(samples[0]![channel], samples[1]![channel], fx);
    const bottom = THREE.MathUtils.lerp(samples[2]![channel], samples[3]![channel], fx);
    return THREE.MathUtils.lerp(top, bottom, fy);
  }) as [number, number, number];
}

function localPoint(point: LatLon, regionOrigin: LatLon, anchor: Anchor): LocalPoint {
  const enu = latLonToEnu(regionOrigin, point);
  return { x: enu.east + anchor.x, z: enu.north + anchor.z };
}

function roadWidth(tags: Record<string, string>): number {
  const taggedWidth = Number.parseFloat(tags.width ?? "");
  if (Number.isFinite(taggedWidth)) return THREE.MathUtils.clamp(taggedWidth, 3.2, 18);
  const lanes = Number.parseFloat(tags.lanes ?? "");
  const defaultWidth =
    tags.highway === "motorway" || tags.highway === "trunk"
      ? 11
      : tags.highway === "primary" || tags.highway === "secondary"
        ? 8
        : tags.highway === "track"
          ? 4.5
          : 6;
  return THREE.MathUtils.clamp(Number.isFinite(lanes) ? lanes * 3.2 : defaultWidth, 3.2, 18);
}

function bridgeHeight(tags: Record<string, string>): number {
  if (!tags.bridge || tags.bridge === "no") return 0;
  const layer = Number.parseFloat(tags.layer ?? "");
  return (Number.isFinite(layer) && layer > 0 ? layer : 1) * 4.5;
}

function parseBuildingHeight(tags: Record<string, string>): number {
  const taggedHeight = Number.parseFloat(tags.height ?? "");
  if (Number.isFinite(taggedHeight)) return THREE.MathUtils.clamp(taggedHeight, 3, 80);
  const levels = Number.parseFloat(tags["building:levels"] ?? "");
  return THREE.MathUtils.clamp((Number.isFinite(levels) ? levels : 2) * 3.2, 3, 80);
}

function pushTriangle(positions: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

function buildBuildingGeometry(
  buildings: NonNullable<WorldDataRegion["osm"]>["buildings"],
  origin: LatLon,
  anchor: Anchor,
  heightAt: (x: number, z: number) => number | null,
): { geometry: THREE.BufferGeometry | null; colliders: WorldDataBuilding[] } {
  const positions: number[] = [];
  const colors: number[] = [];
  const colliders: WorldDataBuilding[] = [];
  const color = new THREE.Color();

  for (const building of buildings.slice(0, MAX_RENDERED_BUILDINGS)) {
    const points = building.geometry.map((point) => localPoint(point, origin, anchor));
    if (points.length < 3) continue;
    const minX = Math.min(...points.map((point) => point.x));
    const maxX = Math.max(...points.map((point) => point.x));
    const minZ = Math.min(...points.map((point) => point.z));
    const maxZ = Math.max(...points.map((point) => point.z));
    if (Math.max(maxX - minX, maxZ - minZ) > 250) continue;
    colliders.push({ points, minX, maxX, minZ, maxZ });

    const contour = points.map((point) => new THREE.Vector2(point.x, point.z));
    if (contour.length > 3 && contour[0].distanceToSquared(contour[contour.length - 1]) < 0.01) {
      contour.pop();
      points.pop();
    }
    const triangles = THREE.ShapeUtils.triangulateShape(contour, []);
    const baseHeights = points.map((point) => heightAt(point.x, point.z) ?? terrainHeight(point.x, point.z));
    const height = parseBuildingHeight(building.tags);
    const hue = ((building.id * 31) % 29) / 290;
    color.setHSL(0.09 + hue, 0.16, 0.58);

    for (const triangle of triangles) {
      const a = triangle[0];
      const b = triangle[1];
      const c = triangle[2];
      pushTriangle(
        positions,
        new THREE.Vector3(points[a].x, baseHeights[a] + height, points[a].z),
        new THREE.Vector3(points[b].x, baseHeights[b] + height, points[b].z),
        new THREE.Vector3(points[c].x, baseHeights[c] + height, points[c].z),
      );
      for (let vertex = 0; vertex < 3; vertex++) colors.push(color.r, color.g, color.b);
    }

    for (let i = 0; i < points.length; i++) {
      const next = (i + 1) % points.length;
      const a = points[i];
      const b = points[next];
      const aBase = baseHeights[i];
      const bBase = baseHeights[next];
      const aTop = new THREE.Vector3(a.x, aBase + height, a.z);
      const bTop = new THREE.Vector3(b.x, bBase + height, b.z);
      const aBottom = new THREE.Vector3(a.x, aBase, a.z);
      const bBottom = new THREE.Vector3(b.x, bBase, b.z);
      pushTriangle(positions, aBottom, bBottom, aTop);
      pushTriangle(positions, bBottom, bTop, aTop);
      for (let vertex = 0; vertex < 6; vertex++) colors.push(color.r, color.g, color.b);
    }
  }

  if (positions.length === 0) return { geometry: null, colliders };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return { geometry, colliders };
}

function buildRoadGeometry(
  roads: NonNullable<WorldDataRegion["osm"]>["roads"],
  origin: LatLon,
  anchor: Anchor,
  heightAt: (x: number, z: number) => number | null,
): { geometry: THREE.BufferGeometry | null; supports: THREE.BufferGeometry | null; samples: RoadSample[] } {
  const positions: number[] = [];
  const supportPositions: number[] = [];
  const samples: RoadSample[] = [];
  const junctions = new Map<
    string,
    { point: LocalPoint; directions: THREE.Vector2[]; roads: Set<number>; radius: number }
  >();
  const roadFeatures = roads.slice(0, MAX_RENDERED_ROADS);
  for (let roadIndex = 0; roadIndex < roadFeatures.length; roadIndex++) {
    const road = roadFeatures[roadIndex];
    if (road.geometry.length < 2 || road.tags.bridge || road.tags.tunnel || Number(road.tags.layer ?? 0) !== 0) {
      continue;
    }
    for (let pointIndex = 0; pointIndex < road.geometry.length; pointIndex++) {
      const source = road.geometry[pointIndex];
      const point = localPoint(source, origin, anchor);
      const key = `${source.latitude.toFixed(7)}:${source.longitude.toFixed(7)}`;
      let junction = junctions.get(key);
      if (!junction) {
        junction = { point, directions: [], roads: new Set(), radius: 0 };
        junctions.set(key, junction);
      }
      junction.roads.add(roadIndex);
      junction.radius = Math.max(junction.radius, roadWidth(road.tags) / 2);
      const previous = road.geometry[pointIndex - 1];
      const next = road.geometry[pointIndex + 1];
      for (const neighbor of [previous, next]) {
        if (!neighbor) continue;
        const nearby = localPoint(neighbor, origin, anchor);
        const direction = new THREE.Vector2(nearby.x - point.x, nearby.z - point.z).normalize();
        if (!junction.directions.some((existing) => existing.dot(direction) > 0.96)) {
          junction.directions.push(direction);
        }
      }
    }
  }

  let distance = 0;
  let remainingSamples = MAX_ROAD_SAMPLES;
  for (const road of roadFeatures) {
    if (remainingSamples <= 0 || road.geometry.length < 2) break;
    const localPoints = road.geometry.map((point) => localPoint(point, origin, anchor));
    const control = localPoints.map((point) => new THREE.Vector3(point.x, 0, point.z));
    const curve = new THREE.CatmullRomCurve3(control, false, "centripetal");
    const count = Math.min(remainingSamples, Math.max(2, Math.ceil(curve.getLength() / 12) + 1));
    remainingSamples -= count;
    const points = curve.getPoints(count - 1);
    const segmentDistances = [0];
    for (let i = 1; i < points.length; i++) {
      segmentDistances.push(segmentDistances[i - 1] + points[i].distanceTo(points[i - 1]));
    }
    const roadLength = segmentDistances[segmentDistances.length - 1];
    const halfWidth = roadWidth(road.tags) / 2;
    const fullBridgeHeight = bridgeHeight(road.tags);
    const isBridge = fullBridgeHeight > 0;
    const transitionLength = Math.min(24, roadLength / 2);
    const samplesForRoad: RoadSample[] = [];
    let lastSupportDistance = 0;

    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const previous = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const tangent = new THREE.Vector3(next.x - previous.x, 0, next.z - previous.z);
      if (tangent.lengthSq() < 1e-8) continue;
      tangent.normalize();
      const normal = new THREE.Vector3(tangent.z, 0, -tangent.x);
      const ground = heightAt(point.x, point.z) ?? terrainHeight(point.x, point.z);
      const distanceFromEndpoint = Math.min(segmentDistances[i], roadLength - segmentDistances[i]);
      const bridgeOffset = isBridge
        ? fullBridgeHeight * THREE.MathUtils.smoothstep(distanceFromEndpoint, 0, Math.max(0.01, transitionLength))
        : 0;
      const sample: RoadSample = {
        position: new THREE.Vector3(point.x, ground + bridgeOffset + 0.12, point.z),
        tangent,
        normal,
        halfWidth,
        bank: 0,
        curvature: 0,
        u: samples.length / MAX_ROAD_SAMPLES,
        distance,
        isBridge,
      };
      if (samplesForRoad.length > 0) {
        distance += sample.position.distanceTo(samplesForRoad[samplesForRoad.length - 1].position);
      }
      sample.distance = distance;
      samplesForRoad.push(sample);
      samples.push(sample);

      if (i === 0) continue;
      const before = samplesForRoad[samplesForRoad.length - 2];
      const current = sample;
      const beforeLeft = before.position.clone().addScaledVector(before.normal, -halfWidth);
      const beforeRight = before.position.clone().addScaledVector(before.normal, halfWidth);
      const currentLeft = current.position.clone().addScaledVector(current.normal, -halfWidth);
      const currentRight = current.position.clone().addScaledVector(current.normal, halfWidth);
      positions.push(
        beforeLeft.x, beforeLeft.y, beforeLeft.z,
        beforeRight.x, beforeRight.y, beforeRight.z,
        currentLeft.x, currentLeft.y, currentLeft.z,
        beforeRight.x, beforeRight.y, beforeRight.z,
        currentRight.x, currentRight.y, currentRight.z,
        currentLeft.x, currentLeft.y, currentLeft.z,
      );
      if (current.isBridge) {
        const deckBottom = Math.min(before.position.y, current.position.y) - 2.4;
        const leftA = new THREE.Vector3(beforeLeft.x, deckBottom, beforeLeft.z);
        const leftB = new THREE.Vector3(currentLeft.x, deckBottom, currentLeft.z);
        const rightA = new THREE.Vector3(beforeRight.x, deckBottom, beforeRight.z);
        const rightB = new THREE.Vector3(currentRight.x, deckBottom, currentRight.z);
        pushTriangle(positions, beforeLeft, leftA, currentLeft);
        pushTriangle(positions, leftA, leftB, currentLeft);
        pushTriangle(positions, beforeRight, currentRight, rightA);
        pushTriangle(positions, rightA, currentRight, rightB);
      }

      const supportDistance = segmentDistances[i];
      if (isBridge && supportDistance - lastSupportDistance >= 24) {
        const baseY = heightAt(point.x, point.z) ?? terrainHeight(point.x, point.z);
        const topY = sample.position.y - 2.4;
        const supportHeight = topY - baseY;
        if (supportHeight > 2.5 && supportHeight < 28) {
          const half = Math.min(0.42, halfWidth * 0.16);
          const corners = [
            new THREE.Vector3(point.x - half, baseY, point.z - half),
            new THREE.Vector3(point.x + half, baseY, point.z - half),
            new THREE.Vector3(point.x + half, baseY, point.z + half),
            new THREE.Vector3(point.x - half, baseY, point.z + half),
          ];
          const topCorners = corners.map((corner) => new THREE.Vector3(corner.x, topY, corner.z));
          for (let side = 0; side < 4; side++) {
            const nextSide = (side + 1) % 4;
            pushTriangle(supportPositions, corners[side], corners[nextSide], topCorners[side]);
            pushTriangle(supportPositions, corners[nextSide], topCorners[nextSide], topCorners[side]);
          }
        }
        lastSupportDistance = supportDistance;
      }
    }
  }

  for (const junction of junctions.values()) {
    if (junction.roads.size < 2 || junction.directions.length < 3) continue;
    const centerY = (heightAt(junction.point.x, junction.point.z) ?? terrainHeight(junction.point.x, junction.point.z)) + 0.14;
    const radius = junction.radius * 1.12;
    const segments = 12;
    const center = new THREE.Vector3(junction.point.x, centerY, junction.point.z);
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const b = ((i + 1) / segments) * Math.PI * 2;
      pushTriangle(
        positions,
        center,
        new THREE.Vector3(center.x + Math.cos(a) * radius, centerY, center.z + Math.sin(a) * radius),
        new THREE.Vector3(center.x + Math.cos(b) * radius, centerY, center.z + Math.sin(b) * radius),
      );
    }
  }

  if (positions.length === 0) return { geometry: null, supports: null, samples };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  let supports: THREE.BufferGeometry | null = null;
  if (supportPositions.length > 0) {
    supports = new THREE.BufferGeometry();
    supports.setAttribute("position", new THREE.Float32BufferAttribute(supportPositions, 3));
    supports.computeVertexNormals();
  }
  return { geometry, supports, samples };
}

export class WorldDataLayer {
  private group = new THREE.Group();
  private generation = 0;
  private region: WorldDataRegion | null = null;
  private lastAnchor: Anchor | null = null;
  private terrainGeometry: THREE.BufferGeometry | null = null;
  private terrainChunks: TerrainChunk[] = [];
  private lastTerrainLodKey = "";

  constructor(
    parent: THREE.Object3D,
    private network: RoadNetwork,
    private setGeographicMode: (enabled: boolean) => void,
    private reportError: (message: string) => void,
  ) {
    this.group.name = "world-data";
    parent.add(this.group);
  }

  async setRegion(region: WorldDataRegion | null, anchor: Anchor) {
    if (!region) {
      this.clear();
      return;
    }
    if (this.region === region && this.lastAnchor?.x === anchor.x && this.lastAnchor.z === anchor.z) return;

    const generation = ++this.generation;
    this.region = region;
    this.lastAnchor = { ...anchor };
    try {
      const [dem, imagery] = await Promise.all([
        decodeRasterTiles(region.demTiles, (tile) => tile.png, () => "image/png"),
        decodeRasterTiles(region.satelliteTiles, (tile) => tile.image, (tile) => tile.contentType).catch((error: unknown) => {
          this.reportError(
            error instanceof Error ? `Satellite imagery could not be decoded: ${error.message}` : "Satellite imagery could not be decoded",
          );
          return null;
        }),
      ]);
      if (generation !== this.generation) return;
      if (!dem || !region.osm?.roads.length) {
        this.network.clearWorldData();
        this.setGeographicMode(false);
        this.replaceChildren([]);
        this.terrainGeometry = null;
        this.terrainChunks = [];
        this.lastTerrainLodKey = "";
        return;
      }

      const origin = region.origin;
      const heightAt = (x: number, z: number): number | null => {
        const point = enuToLatLon(origin, x - anchor.x, z - anchor.z);
        const channels = sampleRaster(dem, point);
        if (!channels) return null;
        const elevation = terrariumElevation(
          Math.round(channels[0]),
          Math.round(channels[1]),
          Math.round(channels[2]),
        );
        const edgeDistance = region.radiusM - Math.max(Math.abs(x - anchor.x), Math.abs(z - anchor.z));
        const dataWeight = THREE.MathUtils.smoothstep(edgeDistance, 0, TERRAIN_EDGE_BLEND_M);
        return THREE.MathUtils.lerp(terrainHeight(x, z), elevation, dataWeight);
      };
      const terrain = this.buildTerrain(region, anchor, heightAt, imagery);
      const roadBuild = buildRoadGeometry(region.osm.roads, origin, anchor, heightAt);
      if (!roadBuild.geometry || roadBuild.samples.length === 0) {
        terrain.geometry.dispose();
        terrain.material.map?.dispose();
        terrain.material.dispose();
        roadBuild.geometry?.dispose();
        roadBuild.supports?.dispose();
        throw new Error("OpenStreetMap roads did not produce usable driving geometry");
      }
      const buildingBuild = buildBuildingGeometry(region.osm.buildings, origin, anchor, heightAt);
      if (generation !== this.generation) {
        terrain.geometry.dispose();
        terrain.material.map?.dispose();
        terrain.material.dispose();
        roadBuild.geometry?.dispose();
        roadBuild.supports?.dispose();
        buildingBuild.geometry?.dispose();
        return;
      }

      this.network.setWorldData(roadBuild.samples, buildingBuild.colliders, heightAt);
      const meshes: THREE.Object3D[] = [terrain.mesh];
      if (roadBuild.geometry) {
        const material = new THREE.MeshStandardMaterial({ color: 0x555653, roughness: 0.9, side: THREE.DoubleSide });
        const roads = new THREE.Mesh(roadBuild.geometry, material);
        roads.name = "osm-roads";
        roads.receiveShadow = true;
        roads.castShadow = false;
        meshes.push(roads);
      }
      if (roadBuild.supports) {
        const supports = new THREE.Mesh(
          roadBuild.supports,
          new THREE.MeshStandardMaterial({ color: 0x77756f, roughness: 0.94, side: THREE.DoubleSide }),
        );
        supports.name = "osm-bridge-supports";
        supports.castShadow = true;
        supports.receiveShadow = true;
        meshes.push(supports);
      }
      if (buildingBuild.geometry) {
        const material = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.88,
          metalness: 0.02,
          side: THREE.DoubleSide,
        });
        const buildings = new THREE.Mesh(buildingBuild.geometry, material);
        buildings.name = "osm-buildings";
        buildings.castShadow = true;
        buildings.receiveShadow = true;
        meshes.push(buildings);
      }
      this.replaceChildren(meshes);
      this.terrainGeometry = terrain.geometry;
      this.terrainChunks = terrain.chunks;
      this.lastTerrainLodKey = "";
      this.setGeographicMode(true);
      this.updateTerrain(anchor.x, anchor.z, region.radiusM);
    } catch (error) {
      if (generation !== this.generation) return;
      this.network.clearWorldData();
      this.setGeographicMode(false);
      this.replaceChildren([]);
      this.terrainGeometry = null;
      this.terrainChunks = [];
      this.lastTerrainLodKey = "";
      const message = error instanceof Error ? error.message : "Could not build real-world map geometry";
      console.error("[meridian] geographic world integration failed; retaining procedural world", error);
      this.reportError(message);
    }
  }

  private buildTerrain(
    region: WorldDataRegion,
    anchor: Anchor,
    heightAt: (x: number, z: number) => number | null,
    imagery: RasterSet | null,
  ) {
    const minChunkX =
      Math.floor((anchor.x - region.radiusM) / CHUNK_SIZE) - TERRAIN_CHUNK_MARGIN;
    const maxChunkX =
      Math.floor((anchor.x + region.radiusM) / CHUNK_SIZE) + TERRAIN_CHUNK_MARGIN;
    const minChunkZ =
      Math.floor((anchor.z - region.radiusM) / CHUNK_SIZE) - TERRAIN_CHUNK_MARGIN;
    const maxChunkZ =
      Math.floor((anchor.z + region.radiusM) / CHUNK_SIZE) + TERRAIN_CHUNK_MARGIN;
    const chunksX = maxChunkX - minChunkX + 1;
    const chunksZ = maxChunkZ - minChunkZ + 1;
    const segmentsX = chunksX * TERRAIN_CHUNK_SEGMENTS;
    const segmentsZ = chunksZ * TERRAIN_CHUNK_SEGMENTS;
    const width = segmentsX + 1;
    const height = segmentsZ + 1;
    const surfaceVertexCount = width * height;
    const chunkCount = chunksX * chunksZ;
    const skirtVertexCount = chunkCount * 4 * (TERRAIN_CHUNK_SEGMENTS + 1);
    const vertexCount = surfaceVertexCount + skirtVertexCount;
    const radius = region.radiusM;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const colors = new Float32Array(vertexCount * 3);
    const baseColor = new THREE.Color("#71805d");
    const highColor = new THREE.Color("#918c79");
    const smooth = new THREE.Color();
    const terrainChunks: TerrainChunk[] = [];
    const imageCanvas = document.createElement("canvas");
    imageCanvas.width = TERRAIN_TEXTURE_SIZE;
    imageCanvas.height = TERRAIN_TEXTURE_SIZE;
    const imageContext = imageCanvas.getContext("2d");
    if (!imageContext) throw new Error("Could not create the satellite texture canvas");
    const imageData = imageContext.createImageData(TERRAIN_TEXTURE_SIZE, TERRAIN_TEXTURE_SIZE);

    let chunkIndex = 0;
    for (let chunkZ = minChunkZ; chunkZ <= maxChunkZ; chunkZ++) {
      for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX++) {
        const baseRow = (chunkZ - minChunkZ) * TERRAIN_CHUNK_SEGMENTS;
        const baseColumn = (chunkX - minChunkX) * TERRAIN_CHUNK_SEGMENTS;
        const skirtBase = surfaceVertexCount + chunkIndex * 4 * (TERRAIN_CHUNK_SEGMENTS + 1);
        for (let row = 0; row <= TERRAIN_CHUNK_SEGMENTS; row++) {
          const globalRow = baseRow + row;
          const z = chunkZ * CHUNK_SIZE + (row / TERRAIN_CHUNK_SEGMENTS) * CHUNK_SIZE;
          for (let column = 0; column <= TERRAIN_CHUNK_SEGMENTS; column++) {
            const globalColumn = baseColumn + column;
            const x = chunkX * CHUNK_SIZE + (column / TERRAIN_CHUNK_SEGMENTS) * CHUNK_SIZE;
            const index = globalRow * width + globalColumn;
            const groundHeight = heightAt(x, z) ?? terrainHeight(x, z);
            positions.set([x, groundHeight, z], index * 3);
            uvs.set([(x - anchor.x + radius) / (radius * 2), (z - anchor.z + radius) / (radius * 2)], index * 2);
            if (imagery) colors.set([1, 1, 1], index * 3);
            else {
              smooth.copy(baseColor).lerp(highColor, THREE.MathUtils.clamp(groundHeight / 150, 0, 1));
              colors.set([smooth.r, smooth.g, smooth.b], index * 3);
            }
          }
        }
        const edges = [
          (point: number) => baseRow * width + baseColumn + point,
          (point: number) => (baseRow + TERRAIN_CHUNK_SEGMENTS) * width + baseColumn + point,
          (point: number) => (baseRow + point) * width + baseColumn,
          (point: number) => (baseRow + point) * width + baseColumn + TERRAIN_CHUNK_SEGMENTS,
        ];
        for (let edge = 0; edge < edges.length; edge++) {
          for (let point = 0; point <= TERRAIN_CHUNK_SEGMENTS; point++) {
            const sourceIndex = edges[edge](point);
            const skirtIndex = skirtBase + edge * (TERRAIN_CHUNK_SEGMENTS + 1) + point;
            const positionOffset = sourceIndex * 3;
            positions[skirtIndex * 3] = positions[positionOffset];
            positions[skirtIndex * 3 + 1] = positions[positionOffset + 1] - 120;
            positions[skirtIndex * 3 + 2] = positions[positionOffset + 2];
            uvs[skirtIndex * 2] = uvs[sourceIndex * 2];
            uvs[skirtIndex * 2 + 1] = uvs[sourceIndex * 2 + 1];
            colors[skirtIndex * 3] = colors[positionOffset];
            colors[skirtIndex * 3 + 1] = colors[positionOffset + 1];
            colors[skirtIndex * 3 + 2] = colors[positionOffset + 2];
          }
        }
        terrainChunks.push({
          centerX: (chunkX + 0.5) * CHUNK_SIZE,
          centerZ: (chunkZ + 0.5) * CHUNK_SIZE,
          lodIndices: TERRAIN_LOD_SEGMENTS.map((segments) =>
            terrainChunkIndices(baseRow, baseColumn, width, segments, skirtBase),
          ) as TerrainChunk["lodIndices"],
        });
        chunkIndex++;
      }
    }

    const imageSize = TERRAIN_TEXTURE_SIZE;
    for (let row = 0; row < imageSize; row++) {
      const z = anchor.z + ((row + 0.5) / imageSize * 2 - 1) * radius;
      for (let column = 0; column < imageSize; column++) {
        const x = anchor.x + ((column + 0.5) / imageSize * 2 - 1) * radius;
        const point = enuToLatLon(region.origin, x - anchor.x, z - anchor.z);
        const rgb = imagery ? sampleRaster(imagery, point) : null;
        const offset = (row * imageSize + column) * 4;
        imageData.data[offset] = rgb ? Math.round(rgb[0]) : 96;
        imageData.data[offset + 1] = rgb ? Math.round(rgb[1]) : 108;
        imageData.data[offset + 2] = rgb ? Math.round(rgb[2]) : 86;
        imageData.data[offset + 3] = 255;
      }
    }
    imageContext.putImageData(imageData, 0, 0);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const fullIndexCount = terrainChunks.reduce((count, chunk) => count + chunk.lodIndices[0].length, 0);
    const fullIndices = new Uint32Array(fullIndexCount);
    let fullIndexOffset = 0;
    for (const chunk of terrainChunks) {
      fullIndices.set(chunk.lodIndices[0], fullIndexOffset);
      fullIndexOffset += chunk.lodIndices[0].length;
    }
    geometry.setIndex(new THREE.BufferAttribute(fullIndices, 1));
    geometry.computeVertexNormals();
    geometry.setDrawRange(0, 0);

    const texture = new THREE.CanvasTexture(imageCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.anisotropy = 8;
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      vertexColors: true,
      roughness: 0.98,
      metalness: 0,
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = "dem-terrain";
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return { mesh, geometry, material, chunks: terrainChunks };
  }

  updateTerrain(worldX: number, worldZ: number, radiusM: number) {
    if (!this.terrainGeometry || this.terrainChunks.length === 0) return;
    const chunkX = Math.floor(worldX / CHUNK_SIZE);
    const chunkZ = Math.floor(worldZ / CHUNK_SIZE);
    const radius = Math.max(CHUNK_SIZE, radiusM);
    const key = `${chunkX}:${chunkZ}:${Math.round(radius)}`;
    if (key === this.lastTerrainLodKey) return;

    const active: Uint32Array[] = [];
    let indexCount = 0;
    for (const chunk of this.terrainChunks) {
      const distance = Math.hypot(chunk.centerX - worldX, chunk.centerZ - worldZ);
      if (distance > radius + CHUNK_SIZE * 0.75) continue;
      const lod = distance < 1_000 ? 0 : distance < 2_800 ? 1 : 2;
      const indices = chunk.lodIndices[lod];
      active.push(indices);
      indexCount += indices.length;
    }

    const index = this.terrainGeometry.index;
    if (!index) return;
    let offset = 0;
    for (const chunkIndices of active) {
      index.array.set(chunkIndices, offset);
      offset += chunkIndices.length;
    }
    index.clearUpdateRanges();
    index.addUpdateRange(0, indexCount);
    index.needsUpdate = true;
    this.terrainGeometry.setDrawRange(0, indexCount);
    this.lastTerrainLodKey = key;
  }

  private replaceChildren(children: THREE.Object3D[]) {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const material of materials) {
          for (const value of Object.values(material)) {
            if (value instanceof THREE.Texture) value.dispose();
          }
          material.dispose();
        }
      });
    }
    const valid = children.filter((c): c is THREE.Object3D => c instanceof THREE.Object3D);
    if (valid.length > 0) this.group.add(...valid);
  }

  clear() {
    this.generation++;
    this.region = null;
    this.lastAnchor = null;
    this.network.clearWorldData();
    this.setGeographicMode(false);
    this.replaceChildren([]);
    this.terrainGeometry = null;
    this.terrainChunks = [];
    this.lastTerrainLodKey = "";
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
