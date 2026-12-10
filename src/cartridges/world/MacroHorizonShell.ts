import * as THREE from "three";
import { ATMOSPHERES, type AtmospherePreset } from "@/lib/types";
import type { TangentFrame } from "./coordinates";
import type { DemGrid, LandFeature } from "./types";
import { sampleDem } from "./worldBuilder";

const ANGULAR_SEGMENTS = 48;
const RADIAL_RINGS = 24;
const INNER_RADIUS_M = 900;
const OUTER_RADIUS_M = 24000;
const WELD_END_M = 1050;

function pointInRing(x: number, z: number, ring: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Tier-2 Real-World Macro DEM & Regional Water Horizon Shell (900m to 24,000m).
 * Uses a single concentric radial clipmap (< 100 KB VRAM) sampled from z=9
 * Terrarium DEM tiles + z=9 OpenFreeMap water polygons, welded smoothly at
 * the 900m-1050m rim to Tier-1 terrain with GPU aerial perspective shading.
 */
export class MacroHorizonShell {
  readonly mesh: THREE.Mesh;
  private geometry: THREE.BufferGeometry;
  private material: THREE.MeshStandardMaterial;

  private uSunDir = { value: new THREE.Vector3(0.5, 0.6, 0.4).normalize() };
  private uSunColor = { value: new THREE.Color("#ffd9a0") };
  private uHorizonColor = { value: new THREE.Color("#d9a77a") };
  private uSkyTopColor = { value: new THREE.Color("#4e6d8a") };
  private uFogDensity = { value: 0.00055 };

  private ringRadii: number[] = [];

  constructor() {
    for (let r = 0; r <= RADIAL_RINGS; r++) {
      const t = r / RADIAL_RINGS;
      const radius = INNER_RADIUS_M * Math.pow(OUTER_RADIUS_M / INNER_RADIUS_M, t);
      this.ringRadii.push(radius);
    }

    const vertCount = (RADIAL_RINGS + 1) * ANGULAR_SEGMENTS;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    for (let r = 0; r <= RADIAL_RINGS; r++) {
      const rad = this.ringRadii[r];
      for (let a = 0; a < ANGULAR_SEGMENTS; a++) {
        const theta = (a / ANGULAR_SEGMENTS) * Math.PI * 2;
        const idx = (r * ANGULAR_SEGMENTS + a) * 3;
        positions[idx] = Math.cos(theta) * rad;
        positions[idx + 1] = -2;
        positions[idx + 2] = Math.sin(theta) * rad;
        colors[idx] = 0.42;
        colors[idx + 1] = 0.5;
        colors[idx + 2] = 0.43;
      }
    }

    for (let r = 0; r < RADIAL_RINGS; r++) {
      for (let a = 0; a < ANGULAR_SEGMENTS; a++) {
        const aNext = (a + 1) % ANGULAR_SEGMENTS;
        const i0 = r * ANGULAR_SEGMENTS + a;
        const i1 = r * ANGULAR_SEGMENTS + aNext;
        const i2 = (r + 1) * ANGULAR_SEGMENTS + a;
        const i3 = (r + 1) * ANGULAR_SEGMENTS + aNext;
        indices.push(i0, i2, i1, i1, i2, i3);
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.geometry.setIndex(indices);
    this.geometry.computeVertexNormals();

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
    });
    this.material.name = "MacroHorizonShell_Aerial";
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uSunDir = this.uSunDir;
      shader.uniforms.uSunColor = this.uSunColor;
      shader.uniforms.uHorizonColor = this.uHorizonColor;
      shader.uniforms.uSkyTopColor = this.uSkyTopColor;
      shader.uniforms.uMacroFogDensity = this.uFogDensity;

      shader.vertexShader =
        `varying vec3 vMacroWorldPos;\n${shader.vertexShader}`.replace(
          "#include <project_vertex>",
          "#include <project_vertex>\n vMacroWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
        );
      shader.fragmentShader =
        `varying vec3 vMacroWorldPos;\nuniform vec3 uSunDir;\nuniform vec3 uSunColor;\nuniform vec3 uHorizonColor;\nuniform vec3 uSkyTopColor;\nuniform float uMacroFogDensity;\n${shader.fragmentShader}`.replace(
          "#include <opaque_fragment>",
          `#include <opaque_fragment>
          vec3 macroView = normalize(vMacroWorldPos - cameraPosition);
          float macroDist = length(vMacroWorldPos - cameraPosition);
          float sunAlign = max(0.0, dot(macroView, normalize(uSunDir)));
          vec3 mieHaze = mix(uHorizonColor, uSunColor, pow(sunAlign, 4.0) * 0.55);
          vec3 aerialSky = mix(mieHaze, uSkyTopColor, clamp(macroView.y * 1.4, 0.0, 1.0));
          float aerialFactor = 1.0 - exp(-macroDist * max(0.00006, uMacroFogDensity * 0.22));
          // Cap well below 1.0: mixing the full shell toward the horizon haze turned
          // the 24km-radius disc into a solid brown mass (especially in golden hour,
          // where uHorizonColor is brown). Fade to sky instead so the distant terrain
          // reads as a horizon silhouette rather than a flat brown wall.
          gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialSky, clamp(aerialFactor, 0.0, 0.6));`,
        );
    };

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = "MacroHorizonShell";
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
  }

  setAtmosphere(preset: AtmospherePreset): void {
    const spec = ATMOSPHERES[preset];
    this.uSunColor.value.set(spec.sun);
    this.uHorizonColor.value.set(spec.skyHorizon);
    this.uSkyTopColor.value.set(spec.skyTop);
    this.uFogDensity.value = spec.fogDensity;
  }

  /**
   * Re-samples the radial clipmap vertices against z=9 DEM tiles & z=9 water polygons,
   * welding the 900m-1050m inner rim to `getNearHeight(x, z)`.
   */
  rebuild(
    frame: TangentFrame,
    macroDem: DemGrid[],
    waterFeatures: LandFeature[],
    getNearHeight: (x: number, z: number) => number,
    centerLocalX = 0,
    centerLocalZ = 0,
  ): void {
    const posAttr = this.geometry.getAttribute("position") as THREE.BufferAttribute;
    const colAttr = this.geometry.getAttribute("color") as THREE.BufferAttribute;

    const waterRings: THREE.Vector2[][] = [];
    for (const f of waterFeatures) {
      if (f.kind !== "water" || !f.rings[0]) continue;
      waterRings.push(
        f.rings[0].map(([lon, lat]) => {
          const p = frame.geoToLocal({ lat, lon });
          return new THREE.Vector2(p.x, p.z);
        }),
      );
    }

    const landLow = new THREE.Color("#5c7457");
    const landMid = new THREE.Color("#7f8772");
    const peakRock = new THREE.Color("#9ba096");
    const peakSnow = new THREE.Color("#e8ecea");
    const waterColor = new THREE.Color("#3b6d75");
    const tmpColor = new THREE.Color();
    const tmpLocal = new THREE.Vector3();

    this.mesh.position.set(centerLocalX, 0, centerLocalZ);

    for (let r = 0; r <= RADIAL_RINGS; r++) {
      const rad = this.ringRadii[r];
      const weldT = THREE.MathUtils.smoothstep(rad, INNER_RADIUS_M, WELD_END_M);
      for (let a = 0; a < ANGULAR_SEGMENTS; a++) {
        const theta = (a / ANGULAR_SEGMENTS) * Math.PI * 2;
        const lx = Math.cos(theta) * rad;
        const lz = Math.sin(theta) * rad;
        const sceneX = centerLocalX + lx;
        const sceneZ = centerLocalZ + lz;

        const nearY = getNearHeight(sceneX, sceneZ);
        let farY = nearY;
        if (macroDem.length > 0) {
          tmpLocal.set(sceneX, 0, sceneZ);
          const geo = frame.localToGeo(tmpLocal);
          const sampled = sampleDem(macroDem, geo.lat, geo.lon);
          if (sampled !== undefined && Number.isFinite(sampled)) {
            farY = frame.geoToLocal({ ...geo, alt: sampled }).y;
          }
        }

        const isWater =
          farY <= 1.5 &&
          waterRings.some((ring) => ring.length >= 3 && pointInRing(sceneX, sceneZ, ring));

        const y = isWater ? -0.5 : THREE.MathUtils.lerp(nearY, farY, weldT);
        const vertIdx = r * ANGULAR_SEGMENTS + a;
        posAttr.setXYZ(vertIdx, lx, y, lz);

        if (isWater) {
          tmpColor.copy(waterColor);
        } else {
          tmpColor.copy(landLow);
          tmpColor.lerp(landMid, THREE.MathUtils.smoothstep(y, 40, 260));
          tmpColor.lerp(peakRock, THREE.MathUtils.smoothstep(y, 260, 620));
          tmpColor.lerp(peakSnow, THREE.MathUtils.smoothstep(y, 650, 1250));
        }
        colAttr.setXYZ(vertIdx, tmpColor.r, tmpColor.g, tmpColor.b);
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }

  applyOriginShift(delta: THREE.Vector3): void {
    this.mesh.position.sub(delta);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
