import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { InstanceData, MaterialKind, WorldTheme } from "./types";
import {
  createBiomeScatterKit,
  createTerrainMaterial,
  type BiomeScatterKit,
  type TerrainSurfaceType,
} from "./TerrainAndBiomeFactory";

type TerrainMaterialHandle = ReturnType<typeof createTerrainMaterial>;

export class WorldMaterials {
  readonly materials: Record<MaterialKind, THREE.Material>;
  readonly surfaceMaterials: Record<TerrainSurfaceType, TerrainMaterialHandle>;
  private uPlayerPos = { value: new THREE.Vector3() };
  private uRevealInner = { value: 800 };
  private uRevealOuter = { value: 950 };
  private uHorizonColor = { value: new THREE.Color("#d9a77a") };
  private detail: THREE.DataTexture;
  private metal = new THREE.MeshStandardMaterial({
    color: "#929a92",
    roughness: 0.6,
    metalness: 0.25,
  });
  private sign = new THREE.MeshStandardMaterial({
    color: "#e9e5d8",
    roughness: 0.7,
  });
  private light = new THREE.MeshStandardMaterial({
    color: "#fff8d8",
    emissive: "#fff1ba",
    emissiveIntensity: 1.4,
  });

  constructor() {
    const bytes = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i++) {
      const value = 115 + Math.sin(i * 125.78) * 12;
      bytes[i * 4] = value;
      bytes[i * 4 + 1] = value;
      bytes[i * 4 + 2] = 255;
      bytes[i * 4 + 3] = 255;
    }
    this.detail = new THREE.DataTexture(bytes, 64, 64, THREE.RGBAFormat);
    this.detail.wrapS = this.detail.wrapT = THREE.RepeatWrapping;
    this.detail.needsUpdate = true;

    // Instantiate all 6 TerrainAndBiomeFactory surface materials
    this.surfaceMaterials = {
      grass: createTerrainMaterial("grass", 0.12),
      rock: createTerrainMaterial("rock", 0.14),
      water: createTerrainMaterial("water", 0.06),
      sand: createTerrainMaterial("sand", 0.16),
      gravel: createTerrainMaterial("gravel", 0.22),
      dirt: createTerrainMaterial("dirt", 0.18),
    };

    // Allow altitude-based vertex colors from worldBuilder terrain meshes to modulate grass albedo
    this.surfaceMaterials.grass.material.vertexColors = true;
    const backdropTerrain = createTerrainMaterial("grass", 0.06);
    backdropTerrain.material.vertexColors = true;
    backdropTerrain.material.flatShading = true;

    const standard = (color: string, roughness = 0.9) =>
      new THREE.MeshStandardMaterial({
        color,
        roughness,
        side: THREE.DoubleSide,
      });

    // Global shared material registry reused across all terrain/world chunks.
    // Asphalt carries vertex colours so OSM `surface` tags (gravel, dirt,
    // concrete, cobble) tint the carriageway instead of uniform tarmac.
    this.materials = {
      terrain: this.surfaceMaterials.grass.material,
      backdrop: backdropTerrain.material,
      asphalt: (() => {
        const mat = standard("#ffffff");
        mat.vertexColors = true;
        return mat;
      })(),
      marking: standard("#f7f3d8"),
      curb: standard("#c7c8b8"),
      skirt: standard("#93917a"),
      concrete: standard("#b4b6a9"),
      building: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.8,
        side: THREE.DoubleSide,
      }),
      roof: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1,
        side: THREE.DoubleSide,
      }),
      tunnel: standard("#474a48"),
      water: this.surfaceMaterials.water.material,
      rail: standard("#bac3b9", 0.45),
    };

    (this.materials.rail as THREE.MeshStandardMaterial).metalness = 0.3;

    this.materials.building.onBeforeCompile = (shader) => {
      shader.vertexShader =
        `varying vec3 vBuildingPosition;\n${shader.vertexShader}`.replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\n vBuildingPosition = position;",
        );
      shader.fragmentShader =
        `varying vec3 vBuildingPosition;\n${shader.fragmentShader}`.replace(
          "#include <color_fragment>",
          "#include <color_fragment>\n vec2 windowGrid = fract(vec2(vBuildingPosition.x + vBuildingPosition.z, vBuildingPosition.y) / vec2(3.0, 3.4)); float windowMask = step(0.22, windowGrid.x) * step(windowGrid.x, 0.72) * step(0.3, windowGrid.y) * step(windowGrid.y, 0.78); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.29, 0.38, 0.39), windowMask * 0.7);",
        );
    };

    this.materials.roof.onBeforeCompile = (shader) => {
      shader.vertexShader =
        `varying vec3 vRoofPosition;\n${shader.vertexShader}`.replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\n vRoofPosition = position;",
        );
      shader.fragmentShader =
        `varying vec3 vRoofPosition;\n${shader.fragmentShader}`.replace(
          "#include <color_fragment>",
          "#include <color_fragment>\n vec2 roofTile = fract(vec2(vRoofPosition.x * 0.9 + floor(vRoofPosition.z * 1.2) * 0.5, vRoofPosition.z * 1.2)); float roofSeam = step(0.08, roofTile.x) * step(0.12, roofTile.y); diffuseColor.rgb *= mix(0.8, 1.0, roofSeam);",
        );
    };

    // Tier-1 800m-950m GPU horizon dissolve (chained cleanly onto existing shaders)
    for (const key of ["terrain", "asphalt", "building", "roof"] as const) {
      const mat = this.materials[key];
      const prevCompile = mat.onBeforeCompile;
      const prevCacheKey = mat.customProgramCacheKey;
      mat.customProgramCacheKey = () =>
        `${prevCacheKey ? prevCacheKey.call(mat) : key}-tier1-reveal`;
      mat.onBeforeCompile = (shader, renderer) => {
        if (prevCompile) prevCompile.call(mat, shader, renderer);
        shader.uniforms.uPlayerPos = this.uPlayerPos;
        shader.uniforms.uRevealInner = this.uRevealInner;
        shader.uniforms.uRevealOuter = this.uRevealOuter;
        shader.uniforms.uTier1Horizon = this.uHorizonColor;
        shader.vertexShader =
          `varying vec3 vRevealWorldPos;\n${shader.vertexShader}`.replace(
            "#include <project_vertex>",
            "#include <project_vertex>\n vRevealWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
          );
        shader.fragmentShader =
          `varying vec3 vRevealWorldPos;\nuniform vec3 uPlayerPos;\nuniform float uRevealInner;\nuniform float uRevealOuter;\nuniform vec3 uTier1Horizon;\n${shader.fragmentShader}`.replace(
            "#include <opaque_fragment>",
            `#include <opaque_fragment>
            float chunkDist = length(vRevealWorldPos.xz - uPlayerPos.xz);
            float uChunkReveal = smoothstep(uRevealInner, uRevealOuter, chunkDist);
            // Gentle dissolve at the streamed edge: the macro shell is welded
            // to the same ground now, so it no longer needs a heavy haze mask
            // (which used to read as fog sitting on the mid-distance).
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uTier1Horizon, uChunkReveal * 0.35);`,
          );
      };
    }
  }

  setHorizonColor(hex: string): void {
    this.uHorizonColor.value.set(hex);
  }

  /**
   * Places the Tier-1 horizon-dissolve band at the actual edge of the
   * streamed terrain (it used to sit at a fixed 800–950 m, which hazed out
   * everything beyond a kilometre regardless of the streaming radius).
   */
  setRevealBand(innerMeters: number, outerMeters: number): void {
    const inner = Math.max(120, innerMeters);
    this.uRevealInner.value = inner;
    this.uRevealOuter.value = Math.max(inner + 60, outerMeters);
  }

  update(elapsedTime: number, playerLocalPos?: THREE.Vector3): void {
    if (playerLocalPos) {
      this.uPlayerPos.value.copy(playerLocalPos);
    }
    for (const handle of Object.values(this.surfaceMaterials)) {
      handle.update?.(elapsedTime);
    }
  }

  /**
   * Builds `BiomeScatterKit` (wind-swaying grass clumps, regional trees, faceted boulders)
   * from worker `InstanceData` transforms and attaches them to a chunk group.
   */
  makeBiomeScatter(
    instances: InstanceData[],
    theme: WorldTheme,
    foliageDensity: number,
  ): { group: THREE.Group; biomeKit: BiomeScatterKit | null } {
    const group = new THREE.Group();
    group.name = "biome_scatter";

    const toMatrices = (data: InstanceData | undefined, limitScale = 1): THREE.Matrix4[] => {
      if (!data) return [];
      const total = Math.floor(data.transforms.length / 7);
      const count = Math.floor(total * THREE.MathUtils.clamp(limitScale, 0, 1));
      const matrices: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();
      for (let i = 0; i < count; i++) {
        const j = i * 7;
        const t = data.transforms;
        dummy.position.set(t[j], t[j + 1], t[j + 2]);
        dummy.rotation.set(0, t[j + 6], 0);
        dummy.scale.set(t[j + 3], t[j + 4], t[j + 5]);
        dummy.updateMatrix();
        matrices.push(dummy.matrix.clone());
      }
      return matrices;
    };

    const grassData = instances.find((d) => d.kind === "grass");
    const pineData = instances.find((d) => d.kind === "pine");
    const treeData = instances.find((d) => d.kind === "tree");
    const rockData = instances.find((d) => d.kind === "rock");

    const grassMatrices = toMatrices(grassData, 1);
    const treeMatrices = [
      ...toMatrices(pineData, 1),
      ...toMatrices(treeData, 1),
    ];
    const rockMatrices = toMatrices(rockData, 1);

    if (grassMatrices.length === 0 && treeMatrices.length === 0 && rockMatrices.length === 0) {
      return { group, biomeKit: null };
    }

    const treeVariant =
      theme === "alpine" ? "pine" : theme === "francisco" ? "oak" : pineData ? "pine" : "oak";

    const biomeKit = createBiomeScatterKit({
      grassMatrices,
      treeMatrices,
      treeVariant,
      rockMatrices,
    });

    biomeKit.grass.name = "grass";
    biomeKit.trees.name = pineData ? "pine" : "tree";
    biomeKit.rocks.name = "rock";

    biomeKit.grass.userData.fullCount = grassMatrices.length;
    biomeKit.trees.userData.fullCount = treeMatrices.length;
    biomeKit.rocks.userData.fullCount = rockMatrices.length;

    const density = THREE.MathUtils.clamp(foliageDensity, 0, 1);
    // densityScale is recombined with the distance-based instance LOD
    // (WorldMapEngine.applyInstanceLod) every time counts are refreshed.
    biomeKit.grass.userData.densityScale = density;
    biomeKit.trees.userData.densityScale = density;
    biomeKit.rocks.userData.densityScale = 1;
    biomeKit.grass.count = Math.floor(grassMatrices.length * density);
    biomeKit.trees.count = Math.floor(treeMatrices.length * density);

    // Disable castShadow on grass tufts; freeze static instanced matrices
    biomeKit.grass.castShadow = false;
    biomeKit.grass.receiveShadow = true;
    biomeKit.trees.castShadow = true;
    biomeKit.trees.receiveShadow = true;
    biomeKit.rocks.castShadow = true;
    biomeKit.rocks.receiveShadow = true;
    for (const inst of [biomeKit.grass, biomeKit.trees, biomeKit.rocks]) {
      inst.matrixAutoUpdate = false;
      inst.updateMatrix();
    }

    if (grassMatrices.length > 0) group.add(biomeKit.grass);
    if (treeMatrices.length > 0) group.add(biomeKit.trees);
    if (rockMatrices.length > 0) group.add(biomeKit.rocks);

    return { group, biomeKit };
  }

  /**
   * Builds non-biome roadside furniture instances (`lamp`, `sign`, `pier`).
   */
  makeInstances(data: InstanceData): THREE.Group {
    const group = new THREE.Group();
    group.name = data.kind;
    const count = data.transforms.length / 7;
    const dummy = new THREE.Object3D();
    const add = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
    ) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.name = data.kind;
      mesh.userData.fullCount = count;
      mesh.userData.densityScale = 1;
      for (let i = 0; i < count; i++) {
        const j = i * 7;
        const t = data.transforms;
        dummy.position.set(t[j], t[j + 1], t[j + 2]);
        dummy.rotation.set(0, t[j + 6], 0);
        dummy.scale.set(t[j + 3], t[j + 4], t[j + 5]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.castShadow = data.kind !== "sign";
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.computeBoundingSphere();
      group.add(mesh);
    };
    const merged = (parts: THREE.BufferGeometry[]) => {
      const result = mergeGeometries(parts);
      parts.forEach((p) => p.dispose());
      return result;
    };

    if (data.kind === "pier") {
      add(
        new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
        this.materials.concrete,
      );
    } else if (data.kind === "lamp") {
      add(
        merged([
          new THREE.CylinderGeometry(0.12, 0.18, 8, 5).translate(0, 4, 0),
          new THREE.BoxGeometry(2.6, 0.16, 0.18).translate(-1.25, 8, 0),
        ]),
        this.metal,
      );
      add(
        new THREE.BoxGeometry(1.4, 0.12, 0.5).translate(-2, 7.88, 0),
        this.light,
      );
    } else if (data.kind === "sign") {
      add(
        new THREE.CylinderGeometry(0.07, 0.07, 2.7, 5).translate(0, 1.35, 0),
        this.metal,
      );
      add(
        new THREE.BoxGeometry(1.1, 0.8, 0.12).translate(0, 2.6, 0),
        this.sign,
      );
    }
    return group;
  }

  dispose(): void {
    Object.values(this.surfaceMaterials).forEach((h) => h.dispose());
    Object.values(this.materials).forEach((m) => m.dispose());
    [this.metal, this.sign, this.light].forEach((m) => m.dispose());
    this.detail.dispose();
  }
}
