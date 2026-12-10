/**
 * Terrainlab procedural asset cartridge. Three.js r180, WebGL 2, Y-up, meters.
 * No DOM, asset loaders, network requests, or imports other than Three.js.
 * Each factory result owns its GPU resources; dispose it after removing its meshes.
 */
import * as THREE from 'three';

export type TerrainSurfaceType =
  'grass' | 'rock' | 'water' | 'sand' | 'gravel' | 'dirt';

export interface BiomeScatterKit {
  grass: THREE.InstancedMesh;
  trees: THREE.InstancedMesh;
  rocks: THREE.InstancedMesh;
  /** Absolute elapsed time in seconds, not the per-frame delta. */
  update: (elapsedTime: number) => void;
  dispose: () => void;
}

type TreeVariant = 'pine' | 'oak' | 'palm';
type Point = [number, number, number];
const TAU = Math.PI * 2;
const SIZE = 256;
const clamp = (n: number, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (v: number, n: number) => ((v % n) + n) % n;

function hash(x: number, y: number, seed = 0) {
  let h = Math.imul(x + seed * 17, 374761393) + Math.imul(y + 53, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function random(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Periodic lattice coordinates and wrapped normal derivatives keep every map seamless.
function noise(u: number, v: number, nx: number, ny = nx, seed = 0) {
  u *= nx;
  v *= ny;
  const x = Math.floor(u),
    y = Math.floor(v);
  let a = u - x,
    b = v - y;
  a = a * a * (3 - 2 * a);
  b = b * b * (3 - 2 * b);
  const x0 = wrap(x, nx),
    x1 = wrap(x + 1, nx),
    y0 = wrap(y, ny),
    y1 = wrap(y + 1, ny);
  return mix(
    mix(hash(x0, y0, seed), hash(x1, y0, seed), a),
    mix(hash(x0, y1, seed), hash(x1, y1, seed), a),
    b,
  );
}

type Pixels = { albedo: Uint8Array; normal: Uint8Array; roughness: Uint8Array };
const pixelCache = new Map<TerrainSurfaceType, Pixels>();

function surfacePixels(type: TerrainSurfaceType): Pixels {
  const cached = pixelCache.get(type);
  if (cached) return cached;
  const count = SIZE * SIZE;
  const albedo = new Uint8Array(count * 4),
    normal = new Uint8Array(count * 4);
  const roughness = new Uint8Array(count * 4),
    heights = new Float32Array(count);
  const palette: Record<TerrainSurfaceType, Point> = {
    grass: [91, 116, 54],
    rock: [126, 128, 120],
    water: [64, 148, 151],
    sand: [210, 185, 137],
    gravel: [135, 132, 119],
    dirt: [124, 91, 58],
  };
  const base = palette[type];
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE,
        v = y / SIZE,
        i = y * SIZE + x;
      const cloud = noise(u, v, 5, 5, 8),
        mid = noise(u, v, 19, 19, 3);
      const grain = hash(x, y, 44),
        fine = noise(u, v, 76, 76, 7);
      let shade = 1,
        h = 0,
        r = 0.9,
        warmth = 0;
      if (type === 'grass') {
        const blades = noise(u + 0.022 * mid, v, 117, 24, 31);
        shade = 0.59 + cloud * 0.36 + mid * 0.22 + blades * 0.22 + grain * 0.16;
        h = mid * 0.22 + blades * 0.46 + grain * 0.15;
        warmth = (cloud - 0.46) * 27;
        r = 0.8 + fine * 0.19;
      } else if (type === 'rock') {
        const bands = Math.sin(
          TAU * (v * 12 + cloud * 0.67 + mid * 0.13 + u * 2),
        );
        const vein = Math.pow(1 - Math.abs(bands), 6);
        shade =
          0.63 +
          cloud * 0.31 +
          mid * 0.23 +
          grain * 0.14 +
          bands * 0.054 -
          vein * 0.13;
        h = cloud * 0.5 + mid * 0.6 + bands * 0.14 - vein * 0.22 + fine * 0.19;
        warmth = (mid - 0.5) * 12;
        r = 0.71 + fine * 0.25;
      } else if (type === 'sand') {
        const ripple = Math.sin(
          TAU * (v * 11 + u * 3 + cloud * 0.85 + 0.08 * mid),
        );
        h = ripple * 0.25 + grain * 0.09 + fine * 0.06;
        shade = 0.86 + ripple * 0.045 + cloud * 0.1 + grain * 0.12;
        r = 0.73 + grain * 0.22;
      } else if (type === 'gravel') {
        const cells = 29,
          gx = u * cells,
          gy = v * cells;
        let d1 = 9,
          d2 = 9,
          id = 0;
        for (let j = -1; j <= 1; j++)
          for (let k = -1; k <= 1; k++) {
            const cx = Math.floor(gx) + k,
              cy = Math.floor(gy) + j;
            const sx = wrap(cx, cells),
              sy = wrap(cy, cells);
            const dx = cx + 0.12 + 0.76 * hash(sx, sy, 1) - gx;
            const dy = cy + 0.12 + 0.76 * hash(sx, sy, 2) - gy;
            const d = dx * dx + dy * dy;
            if (d < d1) {
              d2 = d1;
              d1 = d;
              id = hash(sx, sy, 6);
            } else if (d < d2) d2 = d;
          }
        const edge = clamp((Math.sqrt(d2) - Math.sqrt(d1)) * 8);
        h = edge * (0.25 + id * 0.65) + fine * 0.09;
        shade = 0.46 + id * 0.69 + edge * 0.15 + grain * 0.16;
        warmth = (id - 0.5) * 20;
        r = 0.66 + id * 0.29;
      } else if (type === 'dirt') {
        const mud = clamp((cloud * 0.65 + mid * 0.35 - 0.49) * 5);
        const fleck = grain > 0.94 ? 0.2 : 0;
        shade =
          0.72 + mid * 0.33 + fine * 0.16 + grain * 0.14 - mud * 0.24 + fleck;
        h = mid * 0.45 + fine * 0.3 + grain * 0.1 + fleck - mud * 0.1;
        r = 0.94 - mud * 0.52;
        warmth = (cloud - 0.5) * 14;
      } else {
        const wave = Math.sin(TAU * (u * 3 + v * 9 + cloud * 0.9));
        const cross = Math.sin(TAU * (u * 13 - v * 4 + mid * 0.3));
        h = wave * 0.29 + cross * 0.095 + fine * 0.045;
        shade = 0.88 + cloud * 0.15 + wave * 0.045;
        r = 0.72 + fine * 0.22;
      }
      const p = i * 4;
      albedo[p] = clamp(base[0] * shade + warmth, 0, 255);
      albedo[p + 1] = clamp(base[1] * shade, 0, 255);
      albedo[p + 2] = clamp(base[2] * shade - warmth * 0.4, 0, 255);
      albedo[p + 3] = 255;
      heights[i] = h;
      roughness[p] = roughness[p + 1] = roughness[p + 2] = Math.round(r * 255);
      roughness[p + 3] = 255;
    }
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const p = (y * SIZE + x) * 4;
      const dx =
        (heights[y * SIZE + wrap(x - 1, SIZE)] -
          heights[y * SIZE + wrap(x + 1, SIZE)]) *
        2.6;
      const dy =
        (heights[wrap(y - 1, SIZE) * SIZE + x] -
          heights[wrap(y + 1, SIZE) * SIZE + x]) *
        2.6;
      const inv = 1 / Math.hypot(dx, dy, 1);
      normal[p] = (0.5 + dx * inv * 0.5) * 255;
      normal[p + 1] = (0.5 + dy * inv * 0.5) * 255;
      normal[p + 2] = (0.5 + inv * 0.5) * 255;
      normal[p + 3] = 255;
    }
  const result = { albedo, normal, roughness };
  pixelCache.set(type, result);
  return result;
}

function texture(data: Uint8Array, size: number, srgb = false) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const varyingWorld =
  'varying vec3 vTerrainWorld;\nvarying vec3 vTerrainNormal;';
const worldVertex = `
  vec4 terrainPosition = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    terrainPosition = instanceMatrix * terrainPosition;
  #endif
  vTerrainWorld = (modelMatrix * terrainPosition).xyz;
  vTerrainNormal = inverseTransformDirection(transformedNormal, viewMatrix);
`;
const shaderNoise = `
  float terrainHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * .1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float terrainNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
    return mix(mix(terrainHash(i), terrainHash(i+vec2(1,0)), f.x),
      mix(terrainHash(i+vec2(0,1)), terrainHash(i+1.0), f.x), f.y);
  }
`;

/**
 * uvScale is texture repetitions per world meter. The live scalar is also
 * available at material.userData.uvScale.value without recompiling the shader.
 * Water accepts a float `waterDepth` geometry attribute (meters to the bed).
 * Without that attribute, depth is measured to userData.seabedHeight.value.
 */
export function createTerrainMaterial(
  type: TerrainSurfaceType,
  uvScale?: number,
): {
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  update?: (elapsedTime: number) => void;
  dispose: () => void;
} {
  if (!['grass', 'rock', 'water', 'sand', 'gravel', 'dirt'].includes(type))
    throw new Error('Unknown terrain surface: ' + type);
  const pixels = surfacePixels(type);
  const map = texture(pixels.albedo, SIZE, true),
    normalMap = texture(pixels.normal, SIZE);
  const roughnessMap = texture(pixels.roughness, SIZE);
  const water = type === 'water',
    rock = type === 'rock';
  const rough: Record<TerrainSurfaceType, number> = {
    grass: 0.92,
    rock: 0.84,
    water: 0.21,
    sand: 0.81,
    gravel: 0.94,
    dirt: 0.87,
  };
  const props = {
    map,
    normalMap,
    roughnessMap,
    roughness: rough[type],
    metalness: 0,
  };
  const material =
    water || type === 'sand'
      ? new THREE.MeshPhysicalMaterial({
          ...props,
          ior: water ? 1.333 : 1.48,
          specularColor: water ? 0xffffff : 0xffedc9,
          clearcoat: water ? 0.32 : 0,
          clearcoatRoughness: 0.19,
          transparent: water,
          depthWrite: !water,
        })
      : new THREE.MeshStandardMaterial(props);
  material.name = 'Terrainlab / ' + type;
  material.normalScale.setScalar(
    type === 'gravel' ? 1.05 : rock ? 0.67 : water ? 0.72 : 0.43,
  );
  const repetitions = uvScale ?? 1;
  const scale = {
    value: Number.isFinite(repetitions) ? Math.max(0.001, repetitions) : 1,
  };
  const time = { value: 0 },
    hasDepth = { value: 0 },
    bed = { value: -2 };
  material.userData.uvScale = scale;
  material.userData.seabedHeight = bed;
  material.userData.surfaceType = type;
  if (water)
    material.onBeforeRender = (_r, _s, _c, g) => {
      hasDepth.value = g.hasAttribute('waterDepth') ? 1 : 0;
    };
  material.customProgramCacheKey = () => 'terrainlab-r180-' + type;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      terrainScale: scale,
      terrainTime: time,
      terrainHasDepth: hasDepth,
      terrainBed: bed,
    });
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${varyingWorld}\n${water ? 'attribute float waterDepth; varying float vWaterDepth;' : ''}`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n${worldVertex}\n${water ? 'vWaterDepth = waterDepth;' : ''}`,
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
      ${varyingWorld} uniform float terrainScale; uniform float terrainTime;
      ${water ? 'varying float vWaterDepth; uniform float terrainHasDepth; uniform float terrainBed;' : ''}
      ${shaderNoise}`,
    );
    if (rock) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        vec3 tn = normalize(vTerrainNormal);
        #ifdef FLAT_SHADED
          tn = normalize(cross(dFdx(vTerrainWorld), dFdy(vTerrainWorld)));
        #endif
        vec3 tw = pow(abs(tn), vec3(4.0)); tw /= max(dot(tw, vec3(1.0)), .00001);
        vec3 tp = vTerrainWorld * terrainScale;
        vec2 ux = vec2(-tp.z*sign(tn.x),tp.y), uy = vec2(tp.x,-tp.z*sign(tn.y)), uz = vec2(tp.x*sign(tn.z),tp.y);
        vec3 stone = texture2D(map,ux).rgb*tw.x + texture2D(map,uy).rgb*tw.y + texture2D(map,uz).rgb*tw.z;
        vec3 detail = texture2D(map,ux*4.37+.3).rgb*tw.x + texture2D(map,uy*4.37+.3).rgb*tw.y + texture2D(map,uz*4.37+.3).rgb*tw.z;
        diffuseColor.rgb *= mix(stone,detail,.17) * (.85 + .3*terrainNoise(tp.xz*.13+tp.y*.037));`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness * (texture2D(roughnessMap,ux).g*tw.x + texture2D(roughnessMap,uy).g*tw.y + texture2D(roughnessMap,uz).g*tw.z);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          vec2 ax = texture2D(normalMap,ux).xy*2.0-1.0, ay = texture2D(normalMap,uy).xy*2.0-1.0, az = texture2D(normalMap,uz).xy*2.0-1.0;
          vec3 micro = vec3(0.,ax.y,-ax.x*sign(tn.x))*tw.x + vec3(ay.x,0.,-ay.y*sign(tn.y))*tw.y + vec3(az.x*sign(tn.z),az.y,0.)*tw.z;
          normal = normalize(mat3(viewMatrix) * (tn + micro*normalScale.x));`,
        );
    } else if (water) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        vec2 waterUV = vTerrainWorld.xz * terrainScale;
        vec2 flowA = waterUV*.53 + terrainTime*vec2(.024,.011);
        vec2 flowB = mat2(.8,-.6,.6,.8)*waterUV*1.17 + terrainTime*vec2(-.016,.022);
        float depthM = max(0., mix(vTerrainWorld.y-terrainBed, vWaterDepth, terrainHasDepth));
        float absorption = 1.-exp(-depthM*.92);
        vec3 waterTint = mix(vec3(.16,.46,.34),vec3(.012,.137,.181),absorption);
        diffuseColor.rgb *= waterTint * (.86 + texture2D(map,flowA).g*.46);
        float foamNoise = terrainNoise(waterUV*7.+terrainTime*.18)*.6 + terrainNoise(waterUV*19.-terrainTime*.13)*.4;
        float foam = (1.-smoothstep(.015,.24,depthM)) * smoothstep(.38,.77,foamNoise);
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.76,.86,.79),foam*.72);
        diffuseColor.a *= mix(.65,.98,absorption);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          'float roughnessFactor = roughness * texture2D(roughnessMap, flowA).g;',
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          vec3 wa = texture2D(normalMap,flowA).xyz*2.-1., wb = texture2D(normalMap,flowB).xyz*2.-1.;
          vec2 waveSlope = wa.xy + mat2(.8,.6,-.6,.8)*wb.xy*.53;
          vec3 waterNormal = normalize(vTerrainNormal + vec3(waveSlope.x,0.,waveSlope.y)*normalScale.x);
          normal = normalize(mat3(viewMatrix)*waterNormal);`,
        )
        .replace(
          '#include <opaque_fragment>',
          `
          vec3 viewDir = normalize(cameraPosition-vTerrainWorld);
          float fresnel = .0204 + .9796*pow(1.-clamp(dot(viewDir,waterNormal),0.,1.),5.);
          vec3 reflected = reflect(-viewDir,waterNormal);
          vec3 sky = mix(vec3(.62,.75,.76),vec3(.24,.46,.64),clamp(reflected.y,0.,1.));
          outgoingLight = mix(outgoingLight,sky,fresnel*.86);
          float glint = pow(max(0.,dot(reflected,normalize(vec3(-.45,.8,-.35)))),240.);
          outgoingLight += vec3(1.,.95,.8)*glint*.9;
          #include <opaque_fragment>`,
        );
    } else {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        vec2 groundUV = vTerrainWorld.xz * terrainScale;
        float broad = terrainNoise(vTerrainWorld.xz*.17);
        groundUV += vec2(broad,terrainNoise(vTerrainWorld.zx*.19+8.))*.34;
        vec2 microUV = mat2(.8,-.6,.6,.8)*groundUV*4.37 + vec2(.27,.61);
        diffuseColor.rgb *= mix(texture2D(map,groundUV).rgb,texture2D(map,microUV).rgb,.21)*(.81+.39*broad);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          'float roughnessFactor = roughness * texture2D(roughnessMap,groundUV).g;',
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          vec2 largeN = texture2D(normalMap,groundUV).xy*2.-1.;
          vec2 fineN = mat2(.8,.6,-.6,.8)*(texture2D(normalMap,microUV).xy*2.-1.);
          vec2 groundSlope = (largeN + fineN*.32) * normalScale;
          normal = normalize(normal + mat3(viewMatrix)*vec3(groundSlope.x,0.,groundSlope.y));`,
        );
    }
  };
  let disposed = false;
  return {
    material,
    ...(water
      ? {
          update: (t: number) => {
            if (Number.isFinite(t)) time.value = t;
          },
        }
      : {}),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      material.dispose();
    },
  };
}

class GeometryBatch {
  positions: number[] = [];
  colors: number[] = [];
  uvs: number[] = [];
  triangle(a: Point, b: Point, c: Point, ca: THREE.Color, cb = ca, cc = ca) {
    this.positions.push(...a, ...b, ...c);
    this.colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    this.uvs.push(0, 0, 1, 0, 0.5, 1);
  }
  append(geometry: THREE.BufferGeometry, color: THREE.Color, tint = 0) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = flat.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      const col = color
        .clone()
        .multiplyScalar(1 - tint * 0.5 + hash(i, 1) * tint);
      this.triangle(
        [p.getX(i), p.getY(i), p.getZ(i)],
        [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)],
        [p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)],
        col,
      );
    }
    if (flat !== geometry) flat.dispose();
    geometry.dispose();
  }
  finish() {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(this.positions, 3),
    );
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function branch(
  batch: GeometryBatch,
  a: Point,
  b: Point,
  r0: number,
  r1: number,
  color: THREE.Color,
  sides = 7,
) {
  const start = new THREE.Vector3(...a),
    end = new THREE.Vector3(...b),
    axis = end.clone().sub(start);
  const g = new THREE.CylinderGeometry(r1, r0, axis.length(), sides, 2);
  g.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      axis.normalize(),
    ),
  );
  const mid = start.lerp(end, 0.5);
  g.translate(mid.x, mid.y, mid.z);
  batch.append(g, color, 0.21);
}

function instances(
  g: THREE.BufferGeometry,
  m: THREE.Material | THREE.Material[],
  matrices: THREE.Matrix4[],
  name: string,
) {
  const mesh = new THREE.InstancedMesh(g, m, matrices.length);
  mesh.name = name;
  matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = mesh.receiveShadow = true;
  if (matrices.length) {
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
  }
  return mesh;
}

function createGrassInstances(
  matrices: THREE.Matrix4[],
  time: { value: number },
) {
  const rng = random(618),
    batch = new GeometryBatch();
  const greens = [0x82943c, 0x849849, 0x9da951, 0x657d36, 0xadb459, 0x708c42];
  for (let i = 0; i < 23; i++) {
    const a = rng() * TAU,
      bx = (rng() - 0.5) * 0.32,
      bz = (rng() - 0.5) * 0.32;
    const h = 0.24 + rng() * 0.37,
      w = 0.016 + rng() * 0.018,
      lean = 0.08 + rng() * 0.21;
    const col = new THREE.Color(greens[i % greens.length]);
    const point = (t: number, side: number): Point => [
      bx + Math.cos(a) * lean * t * t + Math.sin(a) * w * (1 - t) * side,
      h * t - 0.08 * t * t,
      bz + Math.sin(a) * lean * t * t - Math.cos(a) * w * (1 - t) * side,
    ];
    for (let s = 0; s < 3; s++) {
      const t = s / 3,
        t2 = (s + 1) / 3;
      const c0 = col.clone().multiplyScalar(0.54 + t * 0.55),
        c1 = col.clone().multiplyScalar(0.54 + t2 * 0.55);
      batch.triangle(point(t, -1), point(t, 1), point(t2, 1), c0, c0, c1);
      batch.uvs.splice(-6, 6, 0, t, 1, t, 1, t2);
      batch.triangle(point(t, -1), point(t2, 1), point(t2, -1), c0, c1, c1);
      batch.uvs.splice(-6, 6, 0, t, 1, t2, 0, t2);
    }
  }
  const alpha = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const p = (y * 32 + x) * 4,
        margin = 1.1 + 1.4 * Math.sin(y * 0.53);
      alpha[p] =
        alpha[p + 1] =
        alpha[p + 2] =
          Math.round(clamp(Math.min(x, 31 - x) - margin) * 255);
      alpha[p + 3] = 255;
    }
  const alphaMap = texture(alpha, 32);
  alphaMap.wrapS = alphaMap.wrapT = THREE.ClampToEdgeWrapping;
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.94,
    alphaMap,
    alphaTest: 0.28,
  });
  const depth = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    side: THREE.DoubleSide,
    alphaMap,
    alphaTest: 0.28,
  });
  const distance = new THREE.MeshDistanceMaterial({
    side: THREE.DoubleSide,
    alphaMap,
    alphaTest: 0.28,
  });
  const wind = { value: 1 };
  for (const mat of [material, depth, distance]) {
    mat.userData.windStrength = wind;
    mat.customProgramCacheKey = () => 'terrainlab-grass-wind-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.grassTime = time;
      shader.uniforms.grassWind = wind;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float grassTime; uniform float grassWind;',
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec3 root = (modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz;
          float phase = dot(root.xz,vec2(.67,.39));
          float sway = sin(grassTime*1.7+phase)*.13 + sin(grassTime*2.8+phase*1.9)*.038;
          transformed.xz += vec2(sway,sway*.41)*position.y*position.y*grassWind;`,
        );
    };
  }
  const g = batch.finish(),
    mesh = instances(g, material, matrices, 'Wind-swept grass clumps');
  mesh.customDepthMaterial = depth;
  mesh.customDistanceMaterial = distance;
  if (mesh.boundingSphere) mesh.boundingSphere.radius += 0.1;
  return {
    mesh,
    dispose: () => {
      mesh.dispose();
      g.dispose();
      material.dispose();
      depth.dispose();
      distance.dispose();
      alphaMap.dispose();
    },
  };
}

function createTreeInstances(matrices: THREE.Matrix4[], variant: TreeVariant) {
  const batch = new GeometryBatch(),
    rng = random(892),
    bark = new THREE.Color(0x70543a);
  const H = variant === 'pine' ? 6.4 : variant === 'oak' ? 4.6 : 5.5;
  const end: Point = variant === 'palm' ? [0.42, H, 0.12] : [0, H, 0];
  branch(
    batch,
    [0, 0, 0],
    end,
    variant === 'oak' ? 0.27 : 0.14,
    0.025,
    bark,
    9,
  );
  if (variant === 'oak') {
    for (let i = 0; i < 8; i++) {
      const a = i * 2.4,
        y = 1.4 + (i % 3) * 0.42;
      branch(
        batch,
        [0, y, 0],
        [Math.cos(a) * 1.35, y + 1.6, Math.sin(a) * 1.35],
        0.12,
        0.033,
        bark,
      );
    }
  }
  if (variant === 'pine')
    for (let k = 0; k < 15; k++) {
      const a = k * 2.4,
        y = 0.6 + k * 0.27;
      branch(
        batch,
        [0, y, 0],
        [Math.cos(a) * 0.59, y + 0.08, Math.sin(a) * 0.59],
        0.036,
        0.009,
        bark,
        5,
      );
    }
  const barkCount = batch.positions.length / 3;
  if (variant === 'pine') {
    // Ragged, overlapping branch fans leave air between tiers instead of solid cones.
    const colors = [0x31583c, 0x3b6140, 0x456c43, 0x4b6c42, 0x416846, 0x56754a];
    for (let tier = 0; tier < 15; tier++) {
      const t = tier / 15,
        y = 0.95 + t * (H - 0.98),
        maxR = (1 - Math.pow(t, 0.89)) * 1.57 + 0.08;
      const arms = 10 - Math.floor(t * 4);
      for (let j = 0; j < arms; j++) {
        const a = (j / arms) * TAU + tier * 2.399 + rng() * 0.28,
          radius = maxR * (0.82 + rng() * 0.28);
        const col = new THREE.Color(
          colors[Math.floor(rng() * colors.length)],
        ).multiplyScalar(0.89 + t * 0.2);
        const at = (s: number, side: number, lift = 0): Point => [
          Math.cos(a) * radius * s - Math.sin(a) * side,
          y + 0.18 * radius * Math.sin(s * Math.PI) - radius * 0.31 * s + lift,
          Math.sin(a) * radius * s + Math.cos(a) * side,
        ];
        for (let k = 0; k < 6; k++) {
          const s = k / 6,
            s2 = (k + 1) / 6,
            w =
              radius *
              (0.1 + 0.21 * Math.sin((s * 0.82 + 0.12) * Math.PI)) *
              (1 - s * 0.78);
          const c = col.clone().multiplyScalar(0.68 + s * 0.35),
            tip = col.clone().multiplyScalar(1.05 + rng() * 0.12);
          for (const side of [-1, 1]) {
            const l = at(s, 0, 0.045),
              r = at(s2, 0, 0.025),
              blade = at(s2 + 0.09, w * side, -0.085 * radius);
            batch.triangle(l, r, blade, c, tip, tip);
            batch.triangle(
              l,
              blade,
              at(s + 0.02, w * side * 0.62, -0.04 * radius),
              c,
              tip,
              c,
            );
          }
        }
      }
    }
    const spire = new THREE.ConeGeometry(0.12, 0.69, 7);
    spire.translate(0, H - 0.12, 0);
    batch.append(spire, new THREE.Color(0x53764d), 0.15);
  } else if (variant === 'oak') {
    const colors = [0x728546, 0x677d3f, 0x7e914e, 0x526d3d, 0x879451];
    for (let i = 0; i < 27; i++) {
      const a = i * 2.399,
        radial = i < 18 ? 1.08 + rng() * 0.6 : rng() * 0.83;
      const g = new THREE.IcosahedronGeometry(0.79 + rng() * 0.36, 1);
      const p = g.getAttribute('position');
      for (let k = 0; k < p.count; k++) {
        const x = p.getX(k),
          y = p.getY(k),
          z = p.getZ(k),
          d =
            0.9 +
            hash(Math.round(x * 71 + z * 22), Math.round(y * 89), i) * 0.23;
        p.setXYZ(k, x * d, y * d * 0.83, z * d);
      }
      g.translate(
        Math.cos(a) * radial,
        3.55 + (1 - radial / 2) * 1.7 + rng() * 0.55,
        Math.sin(a) * radial,
      );
      batch.append(g, new THREE.Color(colors[i % 5]), 0.19);
    }
  } else {
    for (let i = 0; i < 17; i++) {
      const a = i * 2.399,
        length = 2.05 + rng() * 0.83,
        lift = 0.7 + rng() * 0.7;
      const at = (t: number, s: number, dy = 0): Point => [
        end[0] + Math.cos(a) * t * length - Math.sin(a) * s,
        H + Math.sin(t * Math.PI) * lift - t * t * 1.05 + dy,
        end[2] + Math.sin(a) * t * length + Math.cos(a) * s,
      ];
      const col = new THREE.Color(
        i % 3 === 0 ? 0x789244 : i % 3 === 1 ? 0x4b773b : 0x658c42,
      );
      for (let j = 0; j < 17; j++) {
        const t = j / 18,
          w = (0.13 + 0.39 * Math.sin(t * Math.PI)) * (1 - t * 0.65);
        for (const side of [-1, 1]) {
          const tip = at(t + 0.15, w * side, -0.18 - w * 0.3);
          batch.triangle(
            at(t, 0),
            at(t + 0.08, 0),
            tip,
            col,
            col,
            col.clone().multiplyScalar(1.18),
          );
        }
        batch.triangle(
          at(t, -0.026),
          at(t, 0.026),
          at(t + 0.09, 0),
          new THREE.Color(0x96a45b),
        );
      }
    }
  }
  const g = batch.finish();
  g.addGroup(0, barkCount, 0);
  g.addGroup(barkCount, g.getAttribute('position').count - barkCount, 1);
  const barkMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    flatShading: true,
  });
  const leafMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  barkMat.name = 'Weathered bark';
  leafMat.name = variant + ' canopy';
  const mesh = instances(g, [barkMat, leafMat], matrices, variant + ' trees');
  matrices.forEach((_, i) =>
    mesh.setColorAt(
      i,
      new THREE.Color().setRGB(
        0.86 + hash(i, 1) * 0.2,
        0.88 + hash(i, 2) * 0.17,
        0.82 + hash(i, 3) * 0.22,
      ),
    ),
  );
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return {
    mesh,
    dispose: () => {
      mesh.dispose();
      g.dispose();
      barkMat.dispose();
      leafMat.dispose();
    },
  };
}

function createRockInstances(matrices: THREE.Matrix4[]) {
  const g = new THREE.IcosahedronGeometry(1, 1),
    source = g.getAttribute('position').clone();
  const positions: THREE.Float32BufferAttribute[] = [];
  for (let v = 0; v < 3; v++) {
    const out = new Float32Array(source.count * 3);
    for (let i = 0; i < source.count; i++) {
      const x = source.getX(i),
        y = source.getY(i),
        z = source.getZ(i);
      const n = hash(
        Math.round(x * 213 + z * 43),
        Math.round(z * 327 + y * 139),
        v + 5,
      );
      const d = 0.75 + n * 0.38;
      out[i * 3] = x * d * [1.02, 0.77, 1.23][v] + y * 0.1;
      out[i * 3 + 1] = Math.max(0, (y * d + 0.37) * [0.67, 0.97, 0.46][v]);
      out[i * 3 + 2] = z * d * [0.77, 0.86, 0.65][v];
    }
    positions.push(new THREE.Float32BufferAttribute(out, 3));
  }
  g.setAttribute('position', positions[0]);
  g.computeVertexNormals();
  g.morphAttributes.position = [positions[1], positions[2]];
  g.morphTargetsRelative = false;
  g.computeBoundingBox();
  g.computeBoundingSphere();
  const surface = createTerrainMaterial('rock', 1.2);
  surface.material.flatShading = true;
  const mesh = instances(
    g,
    surface.material,
    matrices,
    'Three faceted boulder profiles',
  );
  // Per-instance morph weights provide three actual silhouettes in one draw call.
  const sample = new THREE.Mesh(g, surface.material);
  matrices.forEach((_, i) => {
    sample.morphTargetInfluences![0] = i % 3 === 1 ? 1 : 0;
    sample.morphTargetInfluences![1] = i % 3 === 2 ? 1 : 0;
    mesh.setMorphAt(i, sample);
    const tint = 0.77 + hash(i, 27) * 0.42;
    mesh.setColorAt(
      i,
      new THREE.Color().setRGB(
        tint,
        tint * (0.97 + hash(i, 2) * 0.06),
        tint * 0.94,
      ),
    );
  });
  if (mesh.morphTexture) mesh.morphTexture.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return {
    mesh,
    dispose: () => {
      mesh.dispose();
      g.dispose();
      surface.dispose();
    },
  };
}

/** Build independently owned batches from right-handed, Y-up transforms in meters. */
export function createBiomeScatterKit(options: {
  grassMatrices: THREE.Matrix4[];
  treeMatrices: THREE.Matrix4[];
  treeVariant?: 'pine' | 'oak' | 'palm';
  rockMatrices: THREE.Matrix4[];
}): BiomeScatterKit {
  const time = { value: 0 };
  const grass = createGrassInstances(options.grassMatrices, time);
  const trees = createTreeInstances(
    options.treeMatrices,
    options.treeVariant ?? 'pine',
  );
  const rocks = createRockInstances(options.rockMatrices);
  let disposed = false;
  return {
    grass: grass.mesh,
    trees: trees.mesh,
    rocks: rocks.mesh,
    update: (elapsedTime) => {
      if (Number.isFinite(elapsedTime)) time.value = elapsedTime;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      grass.dispose();
      trees.dispose();
      rocks.dispose();
    },
  };
}
