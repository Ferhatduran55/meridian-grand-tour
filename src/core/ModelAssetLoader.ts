import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { NpcArchetypeId, VehicleArchetypeId } from "@/contracts";

export const PLAYER_VEHICLE_GLB_URLS: Record<VehicleArchetypeId, string> = {
  sedan: "/models/vehicles/sedan.glb",
  suv: "/models/vehicles/suv.glb",
  sports: "/models/vehicles/sports.glb",
  offroad: "/models/vehicles/offroad.glb",
};

export const NPC_VEHICLE_GLB_URLS: Record<NpcArchetypeId, string> = {
  compact: "/models/vehicles/compact.glb",
  taxi: "/models/vehicles/taxi.glb",
  van: "/models/vehicles/van.glb",
  bus: "/models/vehicles/bus.glb",
  truck: "/models/vehicles/truck.glb",
};

const glbCache = new Map<string, Promise<THREE.Group>>();
const loader = new GLTFLoader();

/**
 * Loads a `.glb` model once and caches the parsed Three.js scene graph promise.
 * Geometries and static textures remain shared across all cloned instances.
 */
export function loadCachedGLB(url: string): Promise<THREE.Group> {
  const existing = glbCache.get(url);
  if (existing) return existing;

  const task = new Promise<THREE.Group>((resolve, reject) => {
    loader.load(
      url,
      (gltf) => {
        gltf.scene.updateMatrixWorld(true);
        resolve(gltf.scene);
      },
      undefined,
      (error) => {
        glbCache.delete(url);
        reject(error instanceof Error ? error : new Error(`Failed to load GLB: ${url}`));
      },
    );
  });

  glbCache.set(url, task);
  return task;
}

export interface ClonedGLBResult {
  root: THREE.Group;
  materialsByName: Map<string, THREE.Material>;
  clonedMaterials: THREE.Material[];
}

/**
 * Clones a cached GLB scene graph while keeping `BufferGeometry` shared
 * and cloning only mutable materials (paint, lamps, signals, cabin LEDs)
 * so individual vehicles can change paint/lights independently.
 */
export function cloneGLBScene(
  template: THREE.Group,
  mutableMaterialNames: Set<string>,
): ClonedGLBResult {
  const root = template.clone(true) as THREE.Group;
  const materialsByName = new Map<string, THREE.Material>();
  const clonedMaterials: THREE.Material[] = [];
  const sourceToClone = new Map<THREE.Material, THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;

    const handleMat = (mat: THREE.Material): THREE.Material => {
      const name = mat.name || "";
      if (mutableMaterialNames.has(name)) {
        let cloned = sourceToClone.get(mat);
        if (!cloned) {
          cloned = mat.clone();
          sourceToClone.set(mat, cloned);
          clonedMaterials.push(cloned);
          materialsByName.set(name, cloned);
        }
        return cloned;
      }
      if (name && !materialsByName.has(name)) {
        materialsByName.set(name, mat);
      }
      return mat;
    };

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(handleMat);
    } else if (obj.material) {
      obj.material = handleMat(obj.material);
    }
  });

  return { root, materialsByName, clonedMaterials };
}
