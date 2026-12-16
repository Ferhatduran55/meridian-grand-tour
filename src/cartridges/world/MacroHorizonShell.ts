import * as THREE from "three";
import { ATMOSPHERES, type AtmospherePreset } from "@/lib/types";
import type { TangentFrame } from "./coordinates";
import type { DemGrid, LandFeature } from "./types";
import { sampleDem } from "./worldBuilder";

const ANGULAR_SEGMENTS = 48;
const RADIAL_RINGS = 24;
const OUTER_RADIUS_M = 24000;
/** Shell starts this far inside the streamed tier-1 radius (never a gap). */
const INNER_INSET_M = 400;
/** Near→far DEM transition runs this far past the tier-1 radius. */
const WELD_TAIL_M = 1600;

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
 * Tier-2 Real-World Macro DEM & Regional Water Horizon Shell (streaming
 * radius to 24,000m). Uses a single concentric radial clipmap (< 100 KB VRAM)
 * sampled from z=9 Terrarium DEM tiles + z=9 OpenFreeMap water polygons.
 *
 * The inner rim starts just inside the streamed tier-1 terrain and welds to
 * the same ground height across the whole (ragged) tier-1 coverage edge, so
 * there is never a gap ring or a height step where the two tiers meet. Its
 * material opts out of scene fog — the shader owns the aerial perspective
 * out here, and double-fogging turned the far field into a flat wall.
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
  private innerRadiusM: number;
  private weldEndM: number;
  private tier1RadiusM: number;

  constructor(tier1RadiusM = 2400) {
    this.tier1RadiusM = tier1RadiusM;
    this.innerRadiusM = Math.max(500, tier1RadiusM - INNER_INSET_M);
    this.weldEndM = tier1RadiusM + WELD_TAIL_M;
    this.recomputeRadii();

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
    // Scene fog is linear and reaches to the horizon colour; letting it also
    // hit this shell stacked two aerial terms and buried the far field in a
    // flat wall. The shell's own shader is the only fog it receives.
    this.material.fog = false;
  }

  private recomputeRadii(): void {
    this.ringRadii = [];
    for (let r = 0; r <= RADIAL_RINGS; r++) {
      const t = r / RADIAL_RINGS;
      const radius =
        this.innerRadiusM *
        Math.pow(OUTER_RADIUS_M / this.innerRadiusM, t);
      this.ringRadii.push(radius);
    }
  }

  /**
   * Re-anchors the shell to a new streamed radius: the inner rim tracks the
   * tier-1 edge so the two tiers always meet on the ground, never in a hole.
   * Call `rebuild` afterwards to re-sample the geometry.
   */
  setInnerRadius(tier1RadiusM: number): void {
    if (tier1RadiusM === this.tier1RadiusM) return;
    this.tier1RadiusM = tier1RadiusM;
    this.innerRadiusM = Math.max(500, tier1RadiusM - INNER_INSET_M);
    this.weldEndM = tier1RadiusM + WELD_TAIL_M;
    this.recomputeRadii();
  }

  setAtmosphere(preset: AtmospherePreset): void {
    const spec = ATMOSPHERES[preset];
    this.uSunColor.value.set(spec.sun);
    this.uHorizonColor.value.set(spec.skyHorizon);
    this.uSkyTopColor.value.set(spec.skyTop);
    this.uFogDensity.value = spec.fogDensity;
  }

  /**
   * Re-samples the radial clipmap vertices against z=9 DEM tiles & z=9
   * water polygons. Across the tier-1 overlap the shell tracks
   * `getNearHeight(x, z)` (the same ground the streamed terrain is built
   * from) and is held just below it, so it can neither leave a gap nor poke
   * through the near terrain; beyond the overlap it blends to the coarse
   * regional DEM.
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
      const weldT = THREE.MathUtils.smoothstep(
        rad,
        this.innerRadiusM,
        this.weldEndM,
      );
      // While tier-1 terrain can still be overhead, hold the shell just
      // below the near ground (fading out past the ragged coverage edge) so
      // it can never z-fight with or poke through the streamed surface.
      const capT = 1 - THREE.MathUtils.smoothstep(
        rad,
        this.tier1RadiusM - 300,
        this.tier1RadiusM + 1500,
      );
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

        let y = isWater ? -0.5 : THREE.MathUtils.lerp(nearY, farY, weldT);
        if (capT > 0)
          y = y + (Math.min(y, nearY - 0.12) - y) * capT;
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
