import * as THREE from "three";
import type { CameraMode, VehicleSpec } from "@/lib/types";
import type { VehiclePhysics } from "@/lib/sim/physics";
import { clamp, lerp } from "@/lib/sim/noise";

export type CameraRigState = {
  mode: CameraMode;
  orbitYaw: number;
  orbitPitch: number;
  fov: number;
};

const MODE_FOV: Record<CameraMode, number> = {
  chase: 62,
  cockpit: 68,
  passenger: 66,
  phone: 54,
  infotainment: 56,
};

export class CameraRig {
  state: CameraRigState = { mode: "chase", orbitYaw: 0, orbitPitch: 0.16, fov: 62 };
  private current = new THREE.Vector3(0, 6, -12);
  private lookAt = new THREE.Vector3();
  private sway = new THREE.Vector3();
  private shake = 0;
  private kick = 0;

  /** An impact or a near-miss jolts the camera. */
  impulse(strength: number) {
    this.kick = Math.min(1.6, this.kick + Math.max(0, strength));
  }

  setMode(mode: CameraMode) {
    this.state.mode = mode;
  }

  cycle(): CameraMode {
    const order: CameraMode[] = ["chase", "cockpit", "passenger", "phone", "infotainment"];
    const idx = (order.indexOf(this.state.mode) + 1) % order.length;
    this.state.mode = order[idx];
    return this.state.mode;
  }

  update(
    dt: number,
    physics: VehiclePhysics,
    spec: VehicleSpec,
    camera: THREE.PerspectiveCamera,
    renderOffset: THREE.Vector3,
    reducedMotion: boolean,
  ) {
    const mode = this.state.mode;
    const quaternion = physics.quaternion;
    const pos = physics.position.clone().sub(renderOffset);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);

    const height = spec.silhouette === "suv" ? 1.55 : spec.silhouette === "gt" ? 1.04 : 1.24;
    const interiorZ = spec.silhouette === "suv" ? 0.28 : spec.silhouette === "gt" ? 0.16 : -0.08;

    let desired = new THREE.Vector3();
    let target = new THREE.Vector3();

    if (mode === "chase") {
      const orbit = new THREE.Vector3(Math.sin(this.state.orbitYaw), 0, Math.cos(this.state.orbitYaw));
      const distance = 7.6 + physics.speedKmh * 0.028;
      desired = pos
        .clone()
        .addScaledVector(orbit, -distance)
        .add(new THREE.Vector3(0, 2.6 + this.state.orbitPitch * 6, 0))
        .addScaledVector(forward, -1.2);
      target = pos.clone().addScaledVector(forward, 6.5).add(new THREE.Vector3(0, 1.1, 0));
    } else if (mode === "cockpit") {
      desired = pos
        .clone()
        .addScaledVector(right, -0.36)
        .add(new THREE.Vector3(0, height, 0))
        .addScaledVector(forward, interiorZ + 0.2);
      target = desired.clone().addScaledVector(forward, 30).add(new THREE.Vector3(0, -0.06, 0));
    } else if (mode === "passenger") {
      desired = pos.clone().addScaledVector(right, 0.38).add(new THREE.Vector3(0, height + 0.04, 0)).addScaledVector(forward, interiorZ + 0.1);
      target = desired.clone().addScaledVector(forward, 18).addScaledVector(right, -2.2).add(new THREE.Vector3(0, 0.2, 0));
    } else if (mode === "phone") {
      desired = pos
        .clone()
        .addScaledVector(right, -0.12)
        .add(new THREE.Vector3(0, height - 0.04, 0))
        .addScaledVector(forward, interiorZ + 0.34);
      target = desired.clone().addScaledVector(forward, 0.62).add(new THREE.Vector3(0, -0.14, 0));
    } else {
      desired = pos
        .clone()
        .addScaledVector(right, -0.02)
        .add(new THREE.Vector3(0, height - 0.02, 0))
        .addScaledVector(forward, interiorZ - 0.12);
      target = desired.clone().addScaledVector(forward, 0.95).addScaledVector(right, 0.12).add(new THREE.Vector3(0, -0.06, 0));
    }

    // G-force head sway inside the cabin, and a touch of speed shake.
    const swayAmount = mode === "chase" ? 0.06 : 0.22;
    this.sway.x = lerp(this.sway.x, -physics.gLateral * swayAmount, 1 - Math.exp(-dt * 4));
    this.sway.y = lerp(this.sway.y, -physics.gLongitudinal * swayAmount * 0.6, 1 - Math.exp(-dt * 4));
    if (!reducedMotion) desired.addScaledVector(right, this.sway.x).add(new THREE.Vector3(0, this.sway.y, 0));

    this.kick *= Math.exp(-dt * 3.4);
    this.shake = lerp(this.shake, clamp(physics.speedKmh / 260, 0, 1) * (physics.surface === "gravel" ? 1 : 0.28), 1 - Math.exp(-dt * 3));
    if (!reducedMotion) {
      const t = performance.now() * 0.001;
      const amplitude = this.shake + this.kick * 0.09;
      desired.x += Math.sin(t * 13.2) * amplitude * 0.022 + Math.sin(t * 21.7) * this.kick * 0.05;
      desired.y += Math.cos(t * 11.4) * amplitude * 0.019 + Math.cos(t * 17.3) * this.kick * 0.045;
    }

    const responsiveness = mode === "chase" ? 4.2 : 12;
    this.current.lerp(desired, 1 - Math.exp(-dt * responsiveness));
    this.lookAt.lerp(target, 1 - Math.exp(-dt * responsiveness * 1.15));

    camera.position.copy(this.current);
    camera.lookAt(this.lookAt);
    const targetFov = MODE_FOV[mode] + (mode === "cockpit" ? physics.speedKmh * 0.035 : physics.speedKmh * 0.02);
    camera.fov = lerp(camera.fov, clamp(targetFov, 42, 92), 1 - Math.exp(-dt * 3));
    camera.updateProjectionMatrix();

    // keep the shadow frustum tight around the car
    physics.position;
  }
}
