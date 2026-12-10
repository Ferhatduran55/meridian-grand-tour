import * as THREE from "three";
import type { RoadNetwork } from "@/lib/sim/world";
import { placeFurniture, type Placement, type RoadFrame } from "@/lib/sim/furniture";

/**
 * Roadside furniture builders — chevrons, speed discs, marker posts,
 * reflectors, direction boards and painted arrows. Everything is instanced
 * and every sign face is drawn on a canvas, so the kit adds no external
 * assets and no extra draw calls beyond one per kind.
 */

function signCanvas(draw: (ctx: CanvasRenderingContext2D, size: number) => void, size = 128) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function chevronTexture() {
  return signCanvas((ctx, size) => {
    ctx.fillStyle = "#F2EFE6";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#14181A";
    for (const offset of [-size * 0.16, size * 0.16]) {
      ctx.beginPath();
      ctx.moveTo(size * 0.5 + offset - size * 0.16, size * 0.2);
      ctx.lineTo(size * 0.5 + offset + size * 0.1, size * 0.5);
      ctx.lineTo(size * 0.5 + offset - size * 0.16, size * 0.8);
      ctx.lineTo(size * 0.5 + offset - size * 0.02, size * 0.5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = "#14181A";
    ctx.lineWidth = 5;
    ctx.strokeRect(6, 6, size - 12, size - 12);
  });
}

function speedTexture(limit: number) {
  return signCanvas((ctx, size) => {
    ctx.fillStyle = "#F2EFE6";
    ctx.fillRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = "#C7362B";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size * 0.33, 0, Math.PI * 2);
    ctx.fillStyle = "#F2EFE6";
    ctx.fill();
    ctx.fillStyle = "#14181A";
    ctx.font = `700 ${size * 0.34}px "IBM Plex Mono", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(limit), size / 2, size / 2 + 2);
  });
}

function directionTexture(label: string) {
  return signCanvas((ctx, size) => {
    ctx.fillStyle = "#1F5B45";
    ctx.fillRect(0, 0, size, size * 0.42);
    ctx.fillStyle = "#EFEAD9";
    ctx.font = `600 ${size * 0.11}px "IBM Plex Mono", monospace`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let cursor = size * 0.06;
    for (const char of label.toUpperCase()) {
      ctx.fillText(char, cursor, size * 0.21);
      cursor += ctx.measureText(char).width + size * 0.012;
    }
    ctx.fillStyle = "#EFEAD9";
    ctx.fillRect(size * 0.06, size * 0.3, size * 0.88, 3);
    ctx.fillStyle = "rgba(239,234,217,0.6)";
    ctx.font = `500 ${size * 0.07}px "IBM Plex Mono", monospace`;
    ctx.fillText("MERIDIAN REGION", size * 0.06, size * 0.36);
  }, 256);
}

function arrowTexture() {
  return signCanvas((ctx, size) => {
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = "rgba(242,239,230,0.92)";
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.08);
    ctx.lineTo(size * 0.82, size * 0.46);
    ctx.lineTo(size * 0.63, size * 0.46);
    ctx.lineTo(size * 0.63, size * 0.92);
    ctx.lineTo(size * 0.37, size * 0.92);
    ctx.lineTo(size * 0.37, size * 0.46);
    ctx.lineTo(size * 0.18, size * 0.46);
    ctx.closePath();
    ctx.fill();
  });
}

export type FurnitureHandles = {
  group: THREE.Group;
  dispose: () => void;
};

export function buildRoadFurniture(network: RoadNetwork): FurnitureHandles {
  const group = new THREE.Group();
  group.name = "road-furniture";
  const textures: THREE.Texture[] = [];

  const frames: RoadFrame[] = network.samples.map((sample) => ({
    x: sample.position.x,
    y: sample.position.y,
    z: sample.position.z,
    tangentX: sample.tangent.x,
    tangentZ: sample.tangent.z,
    curvature: sample.curvature,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));
  const placements = placeFurniture(frames);

  const byKind = new Map<string, Placement[]>();
  for (const placement of placements) {
    const bucket = byKind.get(placement.kind);
    if (bucket) bucket.push(placement);
    else byKind.set(placement.kind, [placement]);
  }

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3(1, 1, 1);
  const euler = new THREE.Euler();

  const instance = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    items: Placement[],
    height: number,
    faceTraffic: boolean,
    sizeScale = 1,
  ) => {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, items.length));
    items.forEach((item, index) => {
      position.set(item.x, item.y + height, item.z);
      euler.set(0, item.rotation + (faceTraffic ? Math.PI : 0), 0);
      quaternion.setFromEuler(euler);
      scale.set(sizeScale, sizeScale, sizeScale);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(index, matrix);
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const metal = new THREE.MeshStandardMaterial({ color: 0x8d9492, roughness: 0.55, metalness: 0.7 });
  const white = new THREE.MeshStandardMaterial({ color: 0xe9e4d6, roughness: 0.72, metalness: 0.05 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x22282a, roughness: 0.8, metalness: 0.2 });
  const reflectorMat = new THREE.MeshStandardMaterial({
    color: 0x6d201a,
    emissive: new THREE.Color("#FF4B36"),
    emissiveIntensity: 0.6,
    roughness: 0.35,
  });

  // marker posts — white with a red reflector band
  const markers = byKind.get("markerPost") ?? [];
  if (markers.length) {
    const postGeo = new THREE.BoxGeometry(0.09, 1.05, 0.09);
    postGeo.translate(0, 0.52, 0);
    instance(postGeo, white, markers, 0, false);
    const bandGeo = new THREE.BoxGeometry(0.11, 0.12, 0.11);
    bandGeo.translate(0, 0.86, 0);
    instance(bandGeo, reflectorMat, markers, 0, false);
  }

  // reflectors on the outside of bends
  const reflectors = byKind.get("reflector") ?? [];
  if (reflectors.length) {
    const geo = new THREE.BoxGeometry(0.08, 0.55, 0.08);
    geo.translate(0, 0.28, 0);
    instance(geo, dark, reflectors, 0, false);
    const cap = new THREE.SphereGeometry(0.075, 8, 6);
    cap.translate(0, 0.56, 0);
    instance(cap, reflectorMat, reflectors, 0, false);
  }

  // chevron boards on tight bends
  const chevrons = byKind.get("chevron") ?? [];
  if (chevrons.length) {
    const boardGeo = new THREE.BoxGeometry(1.6, 1.15, 0.07);
    boardGeo.translate(0, 1.45, 0);
    const chevronTex = chevronTexture();
    textures.push(chevronTex);
    const boardMat = new THREE.MeshStandardMaterial({
      map: chevronTex,
      roughness: 0.62,
      metalness: 0.06,
    });
    instance(boardGeo, boardMat, chevrons, 0, true);
    const postGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.4, 8);
    postGeo.translate(0, 0.7, 0);
    instance(postGeo, metal, chevrons, 0, true);
  }

  // speed discs — one texture per limit
  const signs = byKind.get("speedLimit") ?? [];
  const limits = [...new Set(signs.map((s) => s.value))];
  for (const limit of limits) {
    const items = signs.filter((s) => s.value === limit);
    const tex = speedTexture(limit);
    textures.push(tex);
    const discGeo = new THREE.CylinderGeometry(0.52, 0.52, 0.06, 26);
    discGeo.rotateX(Math.PI / 2);
    discGeo.translate(0, 1.95, 0);
    const discMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.08 });
    instance(discGeo, discMat, items, 0, true);
    const postGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.95, 8);
    postGeo.translate(0, 0.97, 0);
    instance(postGeo, metal, items, 0, true);
  }

  // direction boards
  const directions = byKind.get("directionSign") ?? [];
  const labels = [...new Set(directions.map((d) => d.label))];
  for (const label of labels) {
    const items = directions.filter((d) => d.label === label);
    const tex = directionTexture(label);
    textures.push(tex);
    const boardGeo = new THREE.BoxGeometry(3.1, 1.28, 0.09);
    boardGeo.translate(0, 2.25, 0);
    const boardMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.68, metalness: 0.08 });
    instance(boardGeo, boardMat, items, 0, true);
    const postGeo = new THREE.BoxGeometry(0.11, 2.3, 0.11);
    postGeo.translate(0, 1.15, 0);
    instance(postGeo, metal, items, 0, true);
  }

  // painted arrows, laid flat on the tarmac
  const arrows = byKind.get("roadArrow") ?? [];
  if (arrows.length) {
    const arrowGeo = new THREE.PlaneGeometry(1.5, 3.2);
    arrowGeo.rotateX(-Math.PI / 2);
    const tex = arrowTexture();
    textures.push(tex);
    const arrowMat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      roughness: 0.7,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const mesh = new THREE.InstancedMesh(arrowGeo, arrowMat, arrows.length);
    arrows.forEach((item, index) => {
      position.set(item.x, item.y, item.z);
      euler.set(0, item.rotation + (item.value < 0 ? Math.PI : 0), 0);
      quaternion.setFromEuler(euler);
      matrix.compose(position, quaternion, one());
      mesh.setMatrixAt(index, matrix);
    });
    mesh.count = arrows.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  return {
    group,
    dispose: () => {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
      for (const texture of textures) texture.dispose();
      group.clear();
    },
  };
}

function one(): THREE.Vector3 {
  return new THREE.Vector3(1, 1, 1);
}
