import * as THREE from "three";
import type { AvatarConfig, OccupantIKState } from "@/contracts";
import { EventBus } from "@/core/EventBus";

export interface BuiltAvatarRig {
  config: AvatarConfig;
  root: THREE.Group;
  headPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  updateIK: (state: OccupantIKState, dt: number) => void;
  dispose: () => void;
}

/**
 * Modular 3D Human Avatar + Cabin IK Cartridge.
 * Supports driver/passenger seating, head look quaternion, steering wheel grip,
 * gear-shifting reach, and smartphone-holding pose.
 */
export class AvatarAndIKCartridge {
  private rigs = new Map<string, BuiltAvatarRig>();
  private unsubscribers: (() => void)[] = [];
  private latestSteeringRad = 0;

  constructor() {
    this.unsubscribers.push(
      EventBus.on("telemetry:update", (telemetry) => {
        this.latestSteeringRad = -telemetry.steeringAngle * 2.1;
      }),
      EventBus.on("avatar:ikUpdate", (ik) => {
        const rig = this.rigs.get(ik.occupantId);
        if (rig) {
          rig.updateIK(ik, 1 / 60);
        }
      }),
    );
  }

  createAvatar(config: AvatarConfig): BuiltAvatarRig {
    const root = new THREE.Group();
    root.name = `Avatar_${config.id}`;

    const skinMat = new THREE.MeshStandardMaterial({
      color: config.skinTone,
      roughness: 0.65,
      metalness: 0.05,
    });
    const outfitMat = new THREE.MeshStandardMaterial({
      color: config.outfitColor,
      roughness: 0.78,
      metalness: 0.08,
    });
    const hairMat = new THREE.MeshStandardMaterial({
      color: config.hairColor,
      roughness: 0.85,
    });

    // Torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.48, 0.2), outfitMat);
    torso.position.set(0, 0.24, 0);
    root.add(torso);

    // Head pivot
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.56, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 14), skinMat);
    headPivot.add(head);

    if (config.hairstyle !== "none") {
      const hair = new THREE.Mesh(
        new THREE.SphereGeometry(0.122, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
        hairMat,
      );
      hair.position.y = 0.015;
      headPivot.add(hair);
    }

    if (config.glasses !== "none") {
      const frameMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.3, metalness: 0.7 });
      const glasses = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.036, 0.04), frameMat);
      glasses.position.set(0, 0.01, -0.11);
      headPivot.add(glasses);
    }

    if (config.hat !== "none") {
      const hatMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8 });
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.13, 0.08, 16), hatMat);
      cap.position.y = 0.08;
      headPivot.add(cap);
    }

    root.add(headPivot);

    // Left & Right Arms
    const armGeo = new THREE.CylinderGeometry(0.042, 0.036, 0.42, 10);
    armGeo.translate(0, -0.18, 0);

    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.22, 0.44, 0);
    leftArmPivot.add(new THREE.Mesh(armGeo, outfitMat));
    root.add(leftArmPivot);

    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.22, 0.44, 0);
    rightArmPivot.add(new THREE.Mesh(armGeo, outfitMat));
    root.add(rightArmPivot);

    const targetQuat = new THREE.Quaternion();

    const rig: BuiltAvatarRig = {
      config,
      root,
      headPivot,
      leftArmPivot,
      rightArmPivot,
      updateIK: (state: OccupantIKState, dt: number) => {
        targetQuat.set(
          state.headLookQuaternion[0],
          state.headLookQuaternion[1],
          state.headLookQuaternion[2],
          state.headLookQuaternion[3],
        );
        headPivot.quaternion.slerp(targetQuat, Math.min(1, dt * 10));

        const steer = state.steeringWheelAngleRad ?? this.latestSteeringRad;
        if (state.pose === "driving") {
          leftArmPivot.rotation.set(-1.12 + steer * 0.18, 0.15, 0.12);
          rightArmPivot.rotation.set(-1.12 - steer * 0.18, -0.15, -0.12);
        } else if (state.pose === "shifting") {
          leftArmPivot.rotation.set(-1.12, 0.15, 0.12);
          rightArmPivot.rotation.set(-0.78, -0.35, -0.25);
        } else if (state.pose === "holding_phone") {
          leftArmPivot.rotation.set(-1.12, 0.15, 0.12);
          rightArmPivot.rotation.set(-1.35, -0.22, -0.1);
        } else {
          leftArmPivot.rotation.set(-0.3, 0, 0.08);
          rightArmPivot.rotation.set(-0.3, 0, -0.08);
        }
      },
      dispose: () => {
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else if (mesh.material) {
            mesh.material.dispose();
          }
        });
      },
    };

    this.rigs.set(config.id, rig);
    return rig;
  }

  removeAvatar(id: string): void {
    const rig = this.rigs.get(id);
    if (!rig) return;
    rig.dispose();
    this.rigs.delete(id);
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    for (const id of Array.from(this.rigs.keys())) {
      this.removeAvatar(id);
    }
  }
}
