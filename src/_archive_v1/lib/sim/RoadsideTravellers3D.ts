import * as THREE from "three";
import type { RoadNetwork } from "@/lib/sim/world";
import {
  hitchhikePose,
  roadsideTravellers,
  type RoadFrame,
  type TravellerSpot,
} from "@/lib/presence";

/**
 * Roadside travellers — figures waiting for a lift beside the road. They
 * stand at deterministic spots from the presence model and their hailing
 * arm runs on the shared hitchhike cycle, so everyone sees the same people
 * in the same places, moving in the same rhythm.
 */

export type TravellersHandles = {
  group: THREE.Group;
  spots: TravellerSpot[];
  update: (timeMs: number) => void;
  /** a traveller answers a wave — their arm swings for a couple of seconds */
  pulse: () => void;
  dispose: () => void;
};

type Figure = {
  root: THREE.Group;
  arm: THREE.Mesh;
  pose: TravellerSpot["pose"];
};

function buildFigure(spot: TravellerSpot): Figure {
  const root = new THREE.Group();
  root.position.set(spot.x, spot.y, spot.z);
  root.rotation.y = spot.facing;

  const cloth = new THREE.MeshStandardMaterial({
    color: spot.pose === "hitchhiking" ? 0x8a4a32 : 0x3d4a44,
    roughness: 0.92,
    metalness: 0.02,
  });
  const skin = new THREE.MeshStandardMaterial({ color: 0xd8a279, roughness: 0.72 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x232a2c, roughness: 0.85 });

  const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.52, 5, 10), dark);
  legs.position.set(0, 0.42, 0);
  root.add(legs);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.34, 6, 12), cloth);
  torso.position.set(0, 1.02, 0);
  torso.scale.set(1.1, 1, 0.82);
  root.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 12), skin);
  head.position.set(0, 1.36, 0);
  root.add(head);

  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.132, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), dark);
  cap.position.set(0, 1.38, -0.01);
  root.add(cap);

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.34, 5, 8), cloth);
  leftArm.position.set(-0.22, 1.02, 0);
  leftArm.rotation.z = 0.16;
  root.add(leftArm);

  const armGeo = new THREE.CapsuleGeometry(0.052, 0.36, 5, 8);
  armGeo.translate(0, -0.24, 0);
  const arm = new THREE.Mesh(armGeo, cloth);
  arm.position.set(0.21, 1.16, 0.02);
  root.add(arm);

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) mesh.castShadow = true;
  });

  return { root, arm, pose: spot.pose };
}

export function buildRoadsideTravellers(network: RoadNetwork): TravellersHandles {
  const group = new THREE.Group();
  group.name = "roadside-travellers";

  const frames: RoadFrame[] = network.samples.map((sample) => ({
    x: sample.position.x,
    y: sample.position.y,
    z: sample.position.z,
    tangentX: sample.tangent.x,
    tangentZ: sample.tangent.z,
    distance: sample.distance,
    halfWidth: sample.halfWidth,
    isBridge: sample.isBridge,
  }));
  const spots = roadsideTravellers(frames);

  const figures: Figure[] = spots.map((spot) => {
    const figure = buildFigure(spot);
    group.add(figure.root);
    return figure;
  });

  let pulseUntil = 0;

  return {
    group,
    spots,
    update: (timeMs) => {
      const pose = hitchhikePose(timeMs);
      const answering = timeMs < pulseUntil;
      for (const figure of figures) {
        // everyone answers a wave; the rest only hail
        if (figure.pose !== "hitchhiking" && !answering) continue;
        const raise = answering ? 1 : pose.armRaise;
        figure.arm.rotation.x = -0.15 - raise * 1.35;
        figure.arm.rotation.z = 0.22 - raise * 0.35;
      }
    },
    pulse: () => {
      pulseUntil = performance.now() + 2200;
    },
    dispose: () => {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
      group.clear();
    },
  };
}
