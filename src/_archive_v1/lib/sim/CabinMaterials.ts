import * as THREE from "three";

/**
 * Cabin material kit — the surfaces you are closest to in the cockpit:
 * grained leather, soft-touch vinyl, brushed trim, stitched seams and the
 * ambient light strip. Every texture is generated on a canvas so the cabin
 * adds no external assets.
 */

export type CabinMaterialKit = {
  leather: THREE.MeshStandardMaterial;
  vinyl: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  stitch: THREE.MeshBasicMaterial;
  ambient: THREE.MeshStandardMaterial;
  setAmbient: (color: string, intensity: number) => void;
  dispose: () => void;
};

function grainTexture(size: number, base: string, contrast: number, cell: number): THREE.CanvasTexture {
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
        const i = (y * size + x) * 4;
        // leather cell: soft blobs plus fine noise
        const blob =
          Math.sin((x / size) * Math.PI * cell) * Math.sin((y / size) * Math.PI * cell) * 0.5 + 0.5;
        const noise = Math.random();
        const value = 1 + (blob - 0.5) * contrast + (noise - 0.5) * contrast * 0.55;
        image.data[i] = Math.min(255, Math.max(0, image.data[i] * value));
        image.data[i + 1] = Math.min(255, Math.max(0, image.data[i + 1] * value));
        image.data[i + 2] = Math.min(255, Math.max(0, image.data[i + 2] * value));
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function brushedTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#8E9493";
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y += 2) {
      ctx.strokeStyle = `rgba(255,255,255,${0.03 + Math.random() * 0.07})`;
      ctx.beginPath();
      ctx.moveTo(0, y + Math.random());
      ctx.lineTo(size, y + Math.random());
      ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${0.02 + Math.random() * 0.06})`;
      ctx.beginPath();
      ctx.moveTo(0, y + 1 + Math.random());
      ctx.lineTo(size, y + 1 + Math.random());
      ctx.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function stitchTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 16;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 16);
    ctx.fillStyle = "#E8D9B4";
    for (let x = 2; x < 128; x += 16) {
      ctx.fillRect(x, 6, 9, 4);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createCabinMaterials(): CabinMaterialKit {
  const leatherMap = grainTexture(128, "#2F3634", 0.16, 12);
  leatherMap.repeat.set(3, 3);
  const vinylMap = grainTexture(128, "#22282A", 0.11, 6);
  vinylMap.repeat.set(2, 2);
  const trimMap = brushedTexture();

  const leather = new THREE.MeshStandardMaterial({
    map: leatherMap,
    roughness: 0.82,
    metalness: 0.04,
    color: 0xb9b4a6,
  });
  const vinyl = new THREE.MeshStandardMaterial({
    map: vinylMap,
    roughness: 0.74,
    metalness: 0.08,
    color: 0x8d9294,
  });
  const trim = new THREE.MeshStandardMaterial({
    map: trimMap,
    roughness: 0.36,
    metalness: 0.82,
    color: 0xb9c0be,
  });
  const stitch = new THREE.MeshBasicMaterial({
    map: stitchTexture(),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const ambient = new THREE.MeshStandardMaterial({
    color: 0x14181a,
    emissive: new THREE.Color("#FFB25C"),
    emissiveIntensity: 1,
    roughness: 0.4,
    metalness: 0.1,
  });

  return {
    leather,
    vinyl,
    trim,
    stitch,
    ambient,
    setAmbient: (color: string, intensity: number) => {
      ambient.emissive.set(color);
      ambient.emissiveIntensity = Math.max(0, Math.min(2, intensity));
    },
    dispose: () => {
      leatherMap.dispose();
      vinylMap.dispose();
      trimMap.dispose();
      (stitch.map as THREE.Texture).dispose();
      for (const material of [leather, vinyl, trim, stitch, ambient]) material.dispose();
    },
  };
}
