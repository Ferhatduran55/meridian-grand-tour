import * as THREE from "three";
import { fbm2 } from "@/lib/sim/noise";

/**
 * TerrainLayer — the draped ground surface.
 *
 * Three procedural biome layers (upland grass, dry grit, weathered stone)
 * are blended in-shader by slope and altitude so the satellite drape never
 * reads as one stretched photograph, and a micro-normal keeps the surface
 * alive at bumper height. Hydrosphere (valley lakes + the bridge lake) is
 * built here too so water and ground share one material language.
 */

export type BiomeTextures = {
  grass: THREE.CanvasTexture;
  grit: THREE.CanvasTexture;
  stone: THREE.CanvasTexture;
};

export function createNoiseTexture(
  size: number,
  base: string,
  speck: string,
  speckle: number,
  scale: number,
  rough: number,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);
    const image = ctx.getImageData(0, 0, size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const n = fbm2((x / size) * scale, (y / size) * scale, 4);
        const grain = (Math.random() - 0.5) * rough;
        const i = (y * size + x) * 4;
        image.data[i] = Math.max(0, Math.min(255, image.data[i] * (0.72 + n * 0.56 + grain)));
        image.data[i + 1] = Math.max(0, Math.min(255, image.data[i + 1] * (0.72 + n * 0.56 + grain)));
        image.data[i + 2] = Math.max(0, Math.min(255, image.data[i + 2] * (0.72 + n * 0.56 + grain)));
      }
    }
    ctx.putImageData(image, 0, 0);

    // sparse speckle so the layer does not tile as a smooth blob
    ctx.fillStyle = speck;
    for (let i = 0; i < size * speckle; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const r = 0.6 + Math.random() * 2.2;
      ctx.globalAlpha = 0.12 + Math.random() * 0.22;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function createBiomeTextures(): BiomeTextures {
  return {
    // upland tussock — olive with straw flecks
    grass: createNoiseTexture(128, "#6C7A4A", "#B7A66A", 3.4, 7, 0.16),
    // dry grit / scree — warm ochre
    grit: createNoiseTexture(128, "#9A8258", "#D8C08C", 2.6, 9, 0.2),
    // weathered stone — cool grey with dark fractures
    stone: createNoiseTexture(128, "#7C7A76", "#2F3234", 1.8, 5, 0.24),
  };
}

export type TerrainSurface = {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
};

/**
 * The draped terrain material: one `MeshStandardMaterial` extended through
 * `onBeforeCompile` with slope/altitude biome blending, so it keeps the full
 * lighting, shadow and environment pipeline of the standard material.
 */
export function createTerrainMaterial(
  colorMap: THREE.Texture,
  normalMap: THREE.Texture,
  biomes: BiomeTextures,
): TerrainSurface {
  const material = new THREE.MeshStandardMaterial({
    map: colorMap,
    normalMap,
    normalScale: new THREE.Vector2(0.62, 0.62),
    vertexColors: true,
    roughness: 0.97,
    metalness: 0,
    color: 0xb7b195,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.tGrass = { value: biomes.grass };
    shader.uniforms.tGrit = { value: biomes.grit };
    shader.uniforms.tStone = { value: biomes.stone };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vBiomePos;\nvarying vec3 vBiomeNormal;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvBiomePos = (modelMatrix * vec4(position, 1.0)).xyz;\nvBiomeNormal = normalize(mat3(modelMatrix) * normal);",
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vBiomePos;\nvarying vec3 vBiomeNormal;\nuniform sampler2D tGrass;\nuniform sampler2D tGrit;\nuniform sampler2D tStone;",
      )
      .replace(
        "#include <map_fragment>",
        `
        #ifdef USE_MAP
          diffuseColor *= texture2D( map, vMapUv );
        #endif
        vec3 blendNormal = normalize(vBiomeNormal);
        float slope = 1.0 - clamp(blendNormal.y, 0.0, 1.0);
        float altitude = vBiomePos.y;

        vec2 uvFine = vBiomePos.xz * 0.021;
        vec2 uvWide = vBiomePos.xz * 0.0052;

        vec3 grassLayer = texture2D(tGrass, uvFine).rgb;
        vec3 gritLayer = texture2D(tGrit, uvFine * 1.7).rgb;
        vec3 stoneLayer = texture2D(tStone, uvWide).rgb;

        float wStone = smoothstep(0.16, 0.44, slope) + smoothstep(95.0, 185.0, altitude) * 0.85;
        float wGrit = smoothstep(34.0, 104.0, altitude) * (1.0 - clamp(wStone, 0.0, 1.0) * 0.75);
        float wGrass = max(0.0, 1.0 - wStone - wGrit);
        float total = max(0.0001, wGrass + wGrit + wStone);

        vec3 biome = (grassLayer * wGrass + gritLayer * wGrit + stoneLayer * wStone) / total;
        diffuseColor.rgb *= biome * 1.42;
        `,
      );
  };
  // force a recompile key so the custom shader is not shared with plain materials
  material.customProgramCacheKey = () => "meridian-terrain-biome";

  return {
    material,
    dispose: () => {
      colorMap.dispose();
      normalMap.dispose();
      biomes.grass.dispose();
      biomes.grit.dispose();
      biomes.stone.dispose();
      material.dispose();
    },
  };
}

/** Interference ripples used as the shared water normal map. */
export function createWaterNormal(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const image = ctx.createImageData(size, size);
    const height = (x: number, y: number) =>
      Math.sin(x * 0.19 + Math.sin(y * 0.11) * 1.7) * 0.5 +
      Math.sin(y * 0.23 + Math.cos(x * 0.13) * 1.4) * 0.5;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = height(x + 1, y) - height(x - 1, y);
        const dy = height(x, y + 1) - height(x, y - 1);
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
  return texture;
}

export type WaterSurface = {
  mesh: THREE.Mesh;
  normalMap: THREE.CanvasTexture;
  material: THREE.MeshPhysicalMaterial;
  dispose: () => void;
};

/**
 * A still water surface. `level` is the water height in metres; the mesh is
 * deliberately unbounded-ish so terrain that rises above it clips the shore
 * naturally, which is what makes a lake read as a lake.
 */
export function createWater(
  radius: number,
  level: number,
  center: THREE.Vector2,
  normalMap: THREE.CanvasTexture,
  tint = 0x1d3b45,
): WaterSurface {
  const geometry = new THREE.CircleGeometry(radius, 96);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshPhysicalMaterial({
    color: tint,
    roughness: 0.14,
    metalness: 0.06,
    transparent: true,
    opacity: 0.88,
    normalMap,
    normalScale: new THREE.Vector2(0.32, 0.32),
    envMapIntensity: 1.45,
    depthWrite: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(center.x, level, center.y);
  mesh.receiveShadow = true;
  mesh.name = "water";

  return {
    mesh,
    normalMap,
    material,
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
