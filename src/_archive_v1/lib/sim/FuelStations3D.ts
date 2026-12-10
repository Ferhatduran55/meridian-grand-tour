import * as THREE from "three";
import type { RoadNetwork } from "@/lib/sim/world";
import { stationSpots, type FuelStation } from "@/lib/fuel";

/**
 * Forecourts — the places the fuel gauge points you towards. A canopy on
 * legs, a pair of pumps under it, a small shop and a lit price sign, laid
 * out from the same deterministic station spots the fuel model uses.
 */

export type FuelStationsHandles = {
  group: THREE.Group;
  spots: FuelStation[];
  /** canopy lights come on with the lamps at dusk */
  setLampLevel: (level: number) => void;
  dispose: () => void;
};

function signTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#1F5B45";
    ctx.fillRect(0, 0, 256, 128);
    ctx.fillStyle = "#EFEAD9";
    ctx.font = '700 44px "IBM Plex Mono", monospace';
    ctx.fillText("FUEL", 20, 66);
    ctx.font = '600 20px "IBM Plex Mono", monospace';
    ctx.fillText("OPEN 24H", 22, 100);
    ctx.fillStyle = "#FFB25C";
    ctx.beginPath();
    ctx.moveTo(206, 30);
    ctx.lineTo(222, 30);
    ctx.lineTo(210, 52);
    ctx.lineTo(226, 52);
    ctx.lineTo(196, 96);
    ctx.lineTo(208, 62);
    ctx.lineTo(192, 62);
    ctx.closePath();
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function buildFuelStations(network: RoadNetwork): FuelStationsHandles {
  const group = new THREE.Group();
  group.name = "fuel-stations";

  const spots = stationSpots(
    network.samples.map((sample) => ({
      x: sample.position.x,
      y: sample.position.y,
      z: sample.position.z,
      tangentX: sample.tangent.x,
      tangentZ: sample.tangent.z,
      curvature: sample.curvature,
      distance: sample.distance,
      halfWidth: sample.halfWidth,
      isBridge: sample.isBridge,
    })),
  );

  const concrete = new THREE.MeshStandardMaterial({ color: 0x9a9b93, roughness: 0.94 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0xe6e2d4, roughness: 0.62, metalness: 0.1 });
  const structure = new THREE.MeshStandardMaterial({ color: 0x39413f, roughness: 0.5, metalness: 0.6 });
  const shopMat = new THREE.MeshStandardMaterial({ color: 0xbfb6a4, roughness: 0.86 });
  const pumpMat = new THREE.MeshStandardMaterial({ color: 0x2f5d4a, roughness: 0.55, metalness: 0.25 });
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0x2a2723,
    emissive: new THREE.Color("#FFD9A0"),
    emissiveIntensity: 0.4,
    roughness: 0.4,
  });
  const textures: THREE.Texture[] = [];
  const sign = signTexture();
  textures.push(sign);
  const signMat = new THREE.MeshStandardMaterial({ map: sign, roughness: 0.6, metalness: 0.05 });

  for (const spot of spots) {
    const station = new THREE.Group();
    station.position.set(spot.x, spot.y, spot.z);
    station.rotation.y = spot.rotation;
    // forecourts face away from the carriageway
    station.rotation.y += spot.side > 0 ? 0 : Math.PI;

    const apron = new THREE.Mesh(new THREE.BoxGeometry(20, 0.12, 15), concrete);
    apron.position.set(0, 0.06, 5);
    apron.receiveShadow = true;
    station.add(apron);

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(15, 0.5, 9), canopyMat);
    canopy.position.set(0, 5.2, 5);
    canopy.castShadow = true;
    station.add(canopy);

    const edge = new THREE.Mesh(new THREE.BoxGeometry(15.2, 0.22, 9.2), pumpMat);
    edge.position.set(0, 4.94, 5);
    station.add(edge);

    for (const x of [-6, 6]) {
      for (const z of [1.4, 8.6]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.42, 5, 0.42), structure);
        leg.position.set(x, 2.5, z);
        leg.castShadow = true;
        station.add(leg);
      }
    }

    for (const x of [-2.4, 2.4]) {
      const pump = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.9, 0.75), pumpMat);
      pump.position.set(x, 0.95, 5);
      pump.castShadow = true;
      station.add(pump);
      const pumpTop = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.28, 0.85), canopyMat);
      pumpTop.position.set(x, 2.05, 5);
      station.add(pumpTop);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.32), lampMat);
      screen.position.set(x, 1.42, 5.39);
      station.add(screen);
      const hose = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 6), structure);
      hose.position.set(x + 0.62, 1.2, 5.05);
      hose.rotation.z = 0.24;
      station.add(hose);
    }

    for (const z of [3.4, 6.6]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(12, 0.12, 0.5), lampMat);
      strip.position.set(0, 4.86, z);
      station.add(strip);
    }

    const shop = new THREE.Mesh(new THREE.BoxGeometry(7, 3.4, 4.4), shopMat);
    shop.position.set(9.5, 1.7, 11.4);
    shop.castShadow = true;
    shop.receiveShadow = true;
    station.add(shop);
    const shopRoof = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.24, 4.8), canopyMat);
    shopRoof.position.set(9.5, 3.5, 11.4);
    station.add(shopRoof);
    const window = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 1.7), lampMat);
    window.position.set(9.5, 1.9, 9.17);
    station.add(window);

    const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 6.4, 8), structure);
    signPost.position.set(-8.4, 3.2, 9.5);
    station.add(signPost);
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(4.6, 2.3, 0.16), signMat);
    signBoard.position.set(-8.4, 7, 9.5);
    signBoard.rotation.y = spot.side > 0 ? Math.PI : 0;
    signBoard.castShadow = true;
    station.add(signBoard);

    group.add(station);
  }

  return {
    group,
    spots,
    setLampLevel: (level: number) => {
      lampMat.emissiveIntensity = 0.22 + Math.max(0, Math.min(1, level)) * 2.6;
    },
    dispose: () => {
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
      for (const material of [concrete, canopyMat, structure, shopMat, pumpMat, lampMat, signMat]) {
        material.dispose();
      }
      for (const texture of textures) texture.dispose();
      group.clear();
    },
  };
}
