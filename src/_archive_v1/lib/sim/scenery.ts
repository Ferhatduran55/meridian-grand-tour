import * as THREE from "three";
import {
  BRIDGE_END,
  BRIDGE_START,
  RoadNetwork,
  terrainHeight,
  terrainNormal,
} from "@/lib/sim/world";
import {
  createBiomeTextures,
  createNoiseTexture,
  createTerrainMaterial,
  createWater,
  createWaterNormal,
  type TerrainSurface,
  type WaterSurface,
} from "@/lib/sim/TerrainLayer";
import {
  conditionsAt,
  type AtmosphereState,
  type WeatherKey,
} from "@/lib/atmosphere";
import { buildRoadFurniture } from "@/lib/sim/RoadFurniture3D";
import { buildFuelStations, type FuelStationsHandles } from "@/lib/sim/FuelStations3D";

const PRESET_MAP: Record<AtmospherePreset, [number, WeatherKey]> = {
  "golden-hour": [18.9, "clear"],
  daylight: [12.6, "clear"],
  dusk: [20.4, "clear"],
  night: [23, "clear"],
  mist: [7.2, "mist"],
};
import { clamp, fbm2, lerp, smoothstep } from "@/lib/sim/noise";
import { ATMOSPHERES, type AtmospherePreset, type GraphicsSettings } from "@/lib/types";

export type WorldHandles = {
  group: THREE.Group;
  sky: THREE.Mesh;
  skyMaterial: THREE.ShaderMaterial;
  sun: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  lampMaterial: THREE.MeshStandardMaterial;
  lampGlowMaterial: THREE.MeshBasicMaterial;
  headlightGlowMaterial: THREE.MeshBasicMaterial;
  fog: THREE.FogExp2;

  lampPools: THREE.InstancedMesh;
  fuelStations: FuelStationsHandles;
  waterSurfaces: WaterSurface[];
  waterNormal: THREE.CanvasTexture;
  setGeographicMode: (enabled: boolean) => void;
  roadMaterial: THREE.MeshStandardMaterial;
  terrainMaterial: THREE.MeshStandardMaterial;
  rain: RainLayer;
  dispose: () => void;
};

const SKY_VERT = `
varying vec3 vWorldPosition;
void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPosition = worldPosition.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = `
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 groundColor;
uniform float exponent;
varying vec3 vWorldPosition;
void main() {
  float h = normalize(vWorldPosition).y;
  float upper = pow(max(h, 0.0), exponent);
  vec3 col = mix(horizonColor, topColor, upper);
  float lower = smoothstep(0.0, -0.16, h);
  col = mix(col, groundColor, lower);
  gl_FragColor = vec4(col, 1.0);
}`;

/**
 * Procedural micro-surface normal map — the ground detail layer that keeps
 * terrain and asphalt from going flat when the camera drops to bumper
 * height. Generated once on a canvas from the same value-noise field the
 * world is built from, so the bumps agree with the landscape.
 */
function makeDetailNormal(size = 128, frequency = 5.5, strength = 2.4): THREE.CanvasTexture {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      heights[y * size + x] = fbm2((x / size) * frequency, (y / size) * frequency, 4);
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const left = heights[y * size + ((x - 1 + size) % size)];
        const right = heights[y * size + ((x + 1) % size)];
        const up = heights[((y - 1 + size) % size) * size + x];
        const down = heights[((y + 1) % size) * size + x];
        const dx = (right - left) * strength;
        const dy = (down - up) * strength;
        const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const i = (y * size + x) * 4;
        image.data[i] = (-dx * invLen * 0.5 + 0.5) * 255;
        image.data[i + 1] = (-dy * invLen * 0.5 + 0.5) * 255;
        image.data[i + 2] = (invLen * 0.5 + 0.5) * 255;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

function buildTerrain(network: RoadNetwork): { mesh: THREE.Mesh; surface: TerrainSurface } {
  const size = 5200;
  const segments = 260;
  const geometry = new THREE.PlaneGeometry(size, size, segments, segments);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const cLow = new THREE.Color("#5B6744");
  const cHigh = new THREE.Color("#8A8358");
  const cRock = new THREE.Color("#6B6357");
  const tmp = new THREE.Color();
  const normal = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = network.groundHeight(x, z);
    pos.setY(i, y);
    terrainNormal(x, z, normal);
    const steep = clamp(1 - normal.y, 0, 1);
    const n = (Math.sin(x * 0.011) * Math.cos(z * 0.013) + 1) * 0.5;
    tmp.copy(cLow).lerp(cHigh, clamp(y / 130, 0, 1) * 0.65 + n * 0.35);
    tmp.lerp(cRock, clamp(steep * 2.4, 0, 0.8));
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();

  const texture = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
    THREE.RGBAFormat,
  );
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const detailNormal = makeDetailNormal(128, 6.5, 2.1);
  detailNormal.repeat.set(220, 220);

  const surface = createTerrainMaterial(texture, detailNormal, createBiomeTextures());
  const mesh = new THREE.Mesh(geometry, surface.material);
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  return { mesh, surface };
}

function buildFarRing(): THREE.Mesh {
  const geometry = new THREE.RingGeometry(2540, 9800, 160, 14);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  const base = new THREE.Color("#4A5548");
  const peak = new THREE.Color("#8E9AA6");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    const rise = smoothstep(2600, 7200, r);
    const h = terrainHeight(x, z) * 0.8 + rise * (260 + 620 * Math.abs(Math.sin(x * 0.00042) * Math.cos(z * 0.00037)));
    pos.setY(i, h - 4);
    tmp.copy(base).lerp(peak, clamp(h / 620, 0, 1));
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true }),
  );
  mesh.receiveShadow = true;
  mesh.name = "far-ring";
  return mesh;
}

function buildRoad(network: RoadNetwork): {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = "road";
  const samples = network.samples;
  const count = samples.length;

  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const s = samples[i];
    const right = s.normal.clone();
    const up = new THREE.Vector3(0, 1, 0);
    const bankOffset = Math.tan(s.bank) * s.halfWidth;
    const left = s.position.clone().addScaledVector(right, -s.halfWidth).addScaledVector(up, bankOffset);
    const rgt = s.position.clone().addScaledVector(right, s.halfWidth).addScaledVector(up, -bankOffset);
    positions.set([left.x, left.y + 0.06, left.z], i * 6);
    positions.set([rgt.x, rgt.y + 0.06, rgt.z], i * 6 + 3);
    const v = s.distance / 8;
    uvs.set([0, v], i * 4);
    uvs.set([1, v], i * 4 + 2);
    if (i < count - 1) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const asphalt = createNoiseTexture(128, "#464644", "#85837D", 3.4, 12, 0.14);

  const asphaltNormal = makeDetailNormal(128, 9, 1.35);
  asphaltNormal.repeat.set(2, 1);

  const roadMaterial = new THREE.MeshStandardMaterial({
    map: asphalt,
    normalMap: asphaltNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    color: 0x8d8c86,
    roughness: 0.82,
    metalness: 0.02,
  });
  const roadMesh = new THREE.Mesh(geometry, roadMaterial);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // Painted markings — edge lines and a dashed centre line, offset to
  // avoid z-fighting with the deck.
  const lineMaterial = new THREE.MeshStandardMaterial({
    color: 0xf2ead6,
    roughness: 0.62,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const edgePositions: number[] = [];
  const edgeUvs: number[] = [];
  const edgeIndices: number[] = [];
  const dashPositions: number[] = [];
  const dashIndices: number[] = [];

  for (let i = 0; i < count - 1; i++) {
    const s = samples[i];
    const n = samples[i + 1];
    const up = new THREE.Vector3(0, 1, 0);
    const bankOffset = Math.tan(s.bank);
    for (const side of [-1, 1]) {
      const inner = s.halfWidth - 0.62;
      const a = s.position.clone().addScaledVector(s.normal, side * inner).addScaledVector(up, -side * bankOffset * inner);
      const b = s.position
        .clone()
        .addScaledVector(s.normal, side * (inner + 0.18))
        .addScaledVector(up, -side * bankOffset * (inner + 0.18));
      const c = n.position.clone().addScaledVector(n.normal, side * inner).addScaledVector(up, -side * bankOffset * inner);
      const d = n.position
        .clone()
        .addScaledVector(n.normal, side * (inner + 0.18))
        .addScaledVector(up, -side * bankOffset * (inner + 0.18));
      const base = edgePositions.length / 3;
      edgePositions.push(
        a.x, a.y + 0.075, a.z,
        b.x, b.y + 0.075, b.z,
        c.x, c.y + 0.075, c.z,
        d.x, d.y + 0.075, d.z,
      );
      edgeUvs.push(0, s.distance / 6, 1, s.distance / 6, 0, n.distance / 6, 1, n.distance / 6);
      edgeIndices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }

    if (i % 6 < 3) {
      const w = 0.13;
      const a = s.position.clone().addScaledVector(s.normal, -w).addScaledVector(up, 0);
      const b = s.position.clone().addScaledVector(s.normal, w);
      const c = n.position.clone().addScaledVector(n.normal, -w);
      const d = n.position.clone().addScaledVector(n.normal, w);
      const base = dashPositions.length / 3;
      dashPositions.push(
        a.x, a.y + 0.078, a.z,
        b.x, b.y + 0.078, b.z,
        c.x, c.y + 0.078, c.z,
        d.x, d.y + 0.078, d.z,
      );
      dashIndices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute("position", new THREE.Float32BufferAttribute(edgePositions, 3));
  edgeGeo.setAttribute("uv", new THREE.Float32BufferAttribute(edgeUvs, 2));
  edgeGeo.setIndex(edgeIndices);
  edgeGeo.computeVertexNormals();
  group.add(new THREE.Mesh(edgeGeo, lineMaterial));

  const dashGeo = new THREE.BufferGeometry();
  dashGeo.setAttribute("position", new THREE.Float32BufferAttribute(dashPositions, 3));
  dashGeo.setIndex(dashIndices);
  dashGeo.computeVertexNormals();
  group.add(new THREE.Mesh(dashGeo, lineMaterial));

  // Guardrails: instanced posts + continuous rail ribbons.
  const postGeo = new THREE.BoxGeometry(0.16, 0.92, 0.16);
  postGeo.translate(0, 0.46, 0);
  const railGeo = new THREE.BoxGeometry(0.09, 0.3, 0.09);
  const metal = new THREE.MeshStandardMaterial({ color: 0xb9bcbd, roughness: 0.45, metalness: 0.75 });
  const postCount = Math.floor(count / 4) * 2;
  const posts = new THREE.InstancedMesh(postGeo, metal, postCount);
  const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.26, 4.9), metal, postCount);
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);
  const position = new THREE.Vector3();
  let pi = 0;
  for (let i = 0; i < count - 4; i += 4) {
    const s = samples[i];
    const n = samples[i + 4];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    for (const side of [-1, 1]) {
      position.copy(s.position).addScaledVector(s.normal, side * (s.halfWidth + 1.15));
      quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
      matrix.compose(position, quaternion, scale);
      posts.setMatrixAt(pi, matrix);
      const mid = s.position.clone().addScaledVector(s.normal, side * (s.halfWidth + 1.15)).lerp(n.position.clone().addScaledVector(n.normal, side * (n.halfWidth + 1.15)), 0.5);
      mid.y += 0.82;
      const segLen = s.position.distanceTo(n.position) + 0.4;
      matrix.compose(mid, quaternion, new THREE.Vector3(1, 1, segLen / 4.9));
      rails.setMatrixAt(pi, matrix);
      pi++;
    }
  }
  posts.count = pi;
  rails.count = pi;
  posts.castShadow = true;
  rails.castShadow = true;
  group.add(posts, rails);

  // Bridge deck: girders and grounded piers through the valley.
  const girderMat = new THREE.MeshStandardMaterial({ color: 0x7a7d78, roughness: 0.72, metalness: 0.28 });
  const pierMat = new THREE.MeshStandardMaterial({ color: 0x8b8478, roughness: 0.95 });
  const bridgeSamples = samples.filter((s) => s.u > BRIDGE_START - 0.005 && s.u < BRIDGE_END + 0.005);
  for (let i = 0; i < bridgeSamples.length; i += 12) {
    const s = bridgeSamples[i];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    for (const side of [-1, 1]) {
      const girder = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.1, 12 * 11.6), girderMat);
      girder.position.copy(s.position).addScaledVector(s.normal, side * (s.halfWidth - 0.5));
      girder.position.y -= 0.55;
      girder.rotation.y = yaw;
      girder.castShadow = true;
      group.add(girder);
    }
    const groundY = terrainHeight(s.position.x, s.position.z);
    const height = Math.max(2, s.position.y - groundY);
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.6, height, 2.2), pierMat);
    pier.position.set(s.position.x, groundY + height / 2, s.position.z);
    pier.rotation.y = yaw;
    pier.castShadow = true;
    pier.receiveShadow = true;
    group.add(pier);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(s.halfWidth * 2 + 1.4, 0.8, 2.6), pierMat);
    cap.position.set(s.position.x, s.position.y - 1.1, s.position.z);
    cap.rotation.y = yaw;
    group.add(cap);
  }

  return {
    group,
    material: roadMaterial,
    dispose: () => {
      asphalt.dispose();
      asphaltNormal.dispose();
    },
  };
}

/**
 * Precipitation — a wrap-around point field that follows the camera.
 * Intensity, fall angle and speed come from the atmosphere state.
 */
/**
 * Spray thrown up by the wheels — water on tarmac, dust and gravel
 * off-road. A small wrap-around field that follows the car.
 */
export type SprayLayer = {
  points: THREE.Points;
  update: (dt: number, intensity: number, speedKmh: number) => void;
  dispose: () => void;
};

export function createSprayLayer(count = 420): SprayLayer {
  const positions = new Float32Array(count * 3);
  const speeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * 3.4;
    positions[i * 3 + 1] = Math.random() * 1.6;
    positions[i * 3 + 2] = -Math.random() * 9;
    speeds[i] = 0.4 + Math.random();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0xd8c9a8,
    size: 0.12,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.visible = false;

  return {
    points,
    update: (dt, intensity, speedKmh) => {
      const amount = Math.max(0, Math.min(1, intensity));
      material.opacity = amount * 0.55;
      material.size = 0.1 + amount * 0.16;
      points.visible = amount > 0.015;
      if (!points.visible) return;
      const array = geometry.attributes.position.array as Float32Array;
      const spread = (1.4 + speedKmh * 0.012) * dt;
      for (let i = 0; i < count; i++) {
        array[i * 3 + 2] -= spread * speeds[i] * 6;
        array[i * 3 + 1] += spread * speeds[i] * 1.1;
        if (array[i * 3 + 2] < -10 || array[i * 3 + 1] > 2.6) {
          array[i * 3] = (Math.random() - 0.5) * 3.4;
          array[i * 3 + 1] = Math.random() * 0.5;
          array[i * 3 + 2] = -Math.random() * 2.5;
        }
      }
      geometry.attributes.position.needsUpdate = true;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

export type RainLayer = {
  points: THREE.Points;
  update: (dt: number, wind: number, intensity: number) => void;
  dispose: () => void;
};

export function createRainLayer(count = 2600): RainLayer {
  const positions = new Float32Array(count * 3);
  const speeds = new Float32Array(count);
  const spread = 90;
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * spread;
    positions[i * 3 + 1] = Math.random() * 46;
    positions[i * 3 + 2] = (Math.random() - 0.5) * spread;
    speeds[i] = 0.6 + Math.random() * 0.8;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0xbfd6e4,
    size: 0.16,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.visible = false;

  return {
    points,
    update: (dt, wind, intensity) => {
      const amount = Math.max(0, Math.min(1.4, intensity));
      material.opacity = Math.min(0.62, amount * 0.5);
      points.visible = amount > 0.01;
      if (!points.visible) return;
      const array = geometry.attributes.position.array as Float32Array;
      const fall = (26 + amount * 26) * dt;
      const drift = wind * 11 * dt;
      for (let i = 0; i < count; i++) {
        array[i * 3 + 1] -= fall * speeds[i];
        array[i * 3] += drift * speeds[i];
        if (array[i * 3 + 1] < -2) {
          array[i * 3 + 1] = 44;
          array[i * 3] = (Math.random() - 0.5) * spread;
          array[i * 3 + 2] = (Math.random() - 0.5) * spread;
        }
      }
      geometry.attributes.position.needsUpdate = true;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

function buildLamps(network: RoadNetwork): {
  group: THREE.Group;
  lampMaterial: THREE.MeshStandardMaterial;
  glowMaterial: THREE.MeshBasicMaterial;
  pools: THREE.InstancedMesh;
} {
  const group = new THREE.Group();
  group.name = "street-lamps";
  const samples = network.samples;
  const step = 8;
  const total = Math.floor(samples.length / step);

  const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 7.4, 8);
  poleGeo.translate(0, 3.7, 0);
  const armGeo = new THREE.BoxGeometry(0.12, 0.12, 2.2);
  const metal = new THREE.MeshStandardMaterial({ color: 0x39413f, roughness: 0.55, metalness: 0.6 });
  const lampMaterial = new THREE.MeshStandardMaterial({
    color: 0x2b2320,
    emissive: new THREE.Color("#FFC98A"),
    emissiveIntensity: 1.2,
    roughness: 0.35,
    metalness: 0.2,
  });
  const glowMaterial = new THREE.MeshBasicMaterial({
    color: 0xffc27a,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const poles = new THREE.InstancedMesh(poleGeo, metal, total);
  const arms = new THREE.InstancedMesh(armGeo, metal, total);
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.2, 1.05), lampMaterial, total);
  const glows = new THREE.InstancedMesh(new THREE.PlaneGeometry(7, 7), glowMaterial, total);
  const pools = new THREE.InstancedMesh(new THREE.CircleGeometry(5.4, 20), glowMaterial.clone(), total);
  (pools.material as THREE.MeshBasicMaterial).opacity = 0.13;

  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < total; i++) {
    const s = samples[i * step];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    const side = i % 2 === 0 ? 1 : -1;
    const base = s.position.clone().addScaledVector(s.normal, side * (s.halfWidth + 2.1));
    euler.set(0, yaw, 0);
    quat.setFromEuler(euler);
    matrix.compose(base, quat, one);
    poles.setMatrixAt(i, matrix);

    pos.copy(base).add(new THREE.Vector3(0, 7.3, 0)).addScaledVector(s.normal, -side * 1.1);
    matrix.compose(pos, quat, one);
    arms.setMatrixAt(i, matrix);

    pos.copy(base).add(new THREE.Vector3(0, 7.2, 0)).addScaledVector(s.normal, -side * 2.05);
    matrix.compose(pos, quat, one);
    heads.setMatrixAt(i, matrix);

    matrix.compose(pos.clone().add(new THREE.Vector3(0, -0.2, 0)), new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), one);
    glows.setMatrixAt(i, matrix);

    const groundY = network.groundHeight(base.x, base.z) + 0.12;
    matrix.compose(
      new THREE.Vector3(base.x - s.normal.x * side * 2.05, groundY, base.z - s.normal.z * side * 2.05),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)),
      one,
    );
    pools.setMatrixAt(i, matrix);
  }
  poles.castShadow = true;
  group.add(poles, arms, heads, glows, pools);
  return { group, lampMaterial, glowMaterial, pools };
}

/**
 * Biome scattering no longer lives in the static world: trees, rocks and
 * grass stream per-chunk through `ChunkStreamer` + `chunk.worker.ts`, so
 * foliage density, LOD rings, streaming radius and VRAM disposal all
 * respond to the graphics settings in real time.
 */

export function buildWorld(network: RoadNetwork, graphics: GraphicsSettings): WorldHandles {
  const group = new THREE.Group();
  group.name = "world";

  const skyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      topColor: { value: new THREE.Color("#2A4A6B") },
      horizonColor: { value: new THREE.Color("#F0A15C") },
      groundColor: { value: new THREE.Color("#2B2118") },
      exponent: { value: 0.62 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 42, 24), skyMaterial);
  sky.frustumCulled = false;

  const sun = new THREE.Mesh(
    new THREE.CircleGeometry(210, 32),
    new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.92, fog: false, depthWrite: false }),
  );
  sun.frustumCulled = false;

  const terrain = buildTerrain(network);
  const farRing = buildFarRing();
  const roadBuild = buildRoad(network);
  const road = roadBuild.group;
  const lamps = buildLamps(network);
  const rain = createRainLayer();
  const furniture = buildRoadFurniture(network);
  const fuelStations = buildFuelStations(network);

  // Hydrosphere — valley lakes plus the lake the bridge deck crosses.
  const waterNormal = createWaterNormal(128);
  const waterSurfaces: WaterSurface[] = [];
  const valleyWater = createWater(8600, -12, new THREE.Vector2(0, 0), waterNormal, 0x1b3742);
  valleyWater.normalMap.repeat.set(140, 140);
  waterSurfaces.push(valleyWater);

  const bridgeSamples = network.samples.filter((s) => s.isBridge);
  if (bridgeSamples.length > 0) {
    const mid = bridgeSamples[Math.floor(bridgeSamples.length / 2)];
    const lake = createWater(
      340,
      mid.position.y - 17,
      new THREE.Vector2(mid.position.x, mid.position.z),
      waterNormal,
      0x22454f,
    );
    waterSurfaces.push(lake);
  }

  const hemi = new THREE.HemisphereLight(0xbcd7f2, 0x5f5744, 0.75);
  const ambient = new THREE.AmbientLight(0xffffff, 0.45);
  const sunLight = new THREE.DirectionalLight(0xffd9b0, 2.4);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 900;
  const extent = 140;
  sunLight.shadow.camera.left = -extent;
  sunLight.shadow.camera.right = extent;
  sunLight.shadow.camera.top = extent;
  sunLight.shadow.camera.bottom = -extent;
  sunLight.shadow.bias = -0.0012;

  group.add(
    sky,
    sun,
    terrain.mesh,
    farRing,
    road,
    lamps.group,
    rain.points,
    furniture.group,
    fuelStations.group,
    ...waterSurfaces.map((water) => water.mesh),
  );

  const fog = new THREE.FogExp2(0xd9945c, 0.00042);

  return {
    group,
    sky,
    skyMaterial,
    sun,
    sunLight,
    hemi,
    ambient,
    lampMaterial: lamps.lampMaterial,
    lampGlowMaterial: lamps.glowMaterial,
    headlightGlowMaterial: new THREE.MeshBasicMaterial({
      color: 0xffe0b0,
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    fog,

    lampPools: lamps.pools,
    fuelStations,
    waterSurfaces,
    waterNormal,
    setGeographicMode: (enabled) => {
      terrain.mesh.visible = !enabled;
      farRing.visible = !enabled;
      for (const water of waterSurfaces) water.mesh.visible = !enabled;
      road.visible = !enabled;
      lamps.group.visible = !enabled;
      furniture.group.visible = !enabled;
      fuelStations.group.visible = !enabled;
    },
    roadMaterial: roadBuild.material,
    terrainMaterial: terrain.surface.material,
    rain,
    dispose: () => {
      rain.dispose();
      furniture.dispose();
      fuelStations.dispose();
      for (const water of waterSurfaces) water.dispose();
      waterNormal.dispose();
      terrain.surface.dispose();
      roadBuild.dispose();
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    },
  };
}

export function applyAtmosphereState(handles: WorldHandles, state: AtmosphereState): void {
  const skyMat = handles.skyMaterial;
  (skyMat.uniforms.topColor.value as THREE.Color).set(state.skyTop);
  (skyMat.uniforms.horizonColor.value as THREE.Color).set(state.skyHorizon);
  (skyMat.uniforms.groundColor.value as THREE.Color).set(state.fog).multiplyScalar(0.62);

  handles.fog.color.set(state.fog);
  handles.fog.density = state.fogDensity;

  const elevation = clamp(state.elevation, -0.22, 1.28);
  const dir = new THREE.Vector3(
    Math.cos(state.azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    Math.sin(state.azimuth) * Math.cos(elevation),
  ).normalize();

  handles.sunLight.position.copy(dir).multiplyScalar(520);
  handles.sunLight.color.set(state.sunColor);
  handles.sunLight.intensity = Math.max(0, state.sunIntensity);
  handles.hemi.intensity = Math.max(0.12, state.hemi);
  handles.ambient.intensity = 0.14 + state.ambient * 0.36;
  handles.sun.position.copy(dir).multiplyScalar(7200);
  handles.sun.lookAt(0, 0, 0);
  (handles.sun.material as THREE.MeshBasicMaterial).color.set(state.sunColor);
  (handles.sun.material as THREE.MeshBasicMaterial).opacity = clamp(
    0.12 + state.sunIntensity * 0.3,
    0.06,
    0.92,
  );

  const lamps = clamp(state.lamps, 0, 1.2);
  handles.lampMaterial.emissiveIntensity = lerp(0.12, 3.6, lamps);
  handles.lampGlowMaterial.opacity = lerp(0.02, 0.3, lamps);

  // Wet tarmac pools and stretches the light lying on it.
  const poolWet = clamp(state.wetness, 0, 1);
  const poolSpread = 1 + poolWet * 0.85;
  handles.lampPools.scale.set(poolSpread, 1, poolSpread);
  (handles.lampPools.material as THREE.MeshBasicMaterial).opacity = lerp(0.015, 0.22, lamps) * (1 + poolWet * 1.15);
  handles.lampPools.visible = lamps > 0.05;
  // forecourt canopies light up with the streetlamps
  handles.fuelStations.setLampLevel(lamps);

  // Wetness: tarmac darkens and turns glossy, ground loses its bite.
  const wet = clamp(state.wetness, 0, 1);
  handles.roadMaterial.roughness = 0.82 - wet * 0.46;
  handles.roadMaterial.metalness = 0.02 + wet * 0.36;
  handles.terrainMaterial.roughness = 0.97 - wet * 0.24;
  handles.terrainMaterial.metalness = wet * 0.08;
}

/** Preset mapping onto the continuous model (studio + legacy callers). */
export function presetState(preset: AtmospherePreset): AtmosphereState {
  const [hour, weather] = PRESET_MAP[preset];
  return conditionsAt(hour, weather);
}

export function applyAtmosphere(handles: WorldHandles, preset: AtmospherePreset, azimuth = 2.2): void {
  const state = presetState(preset);
  state.azimuth = azimuth;
  applyAtmosphereState(handles, state);
}

export function applyShadowQuality(handles: WorldHandles, quality: 0 | 1 | 2 | 3): void {
  const sizes = [0, 1024, 2048, 4096];
  const size = sizes[quality];
  handles.sunLight.castShadow = quality > 0;
  if (size > 0) {
    handles.sunLight.shadow.mapSize.set(size, size);
    handles.sunLight.shadow.map?.dispose();
    handles.sunLight.shadow.map = null as unknown as THREE.WebGLRenderTarget;
  }
}


