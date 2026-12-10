import * as THREE from "three";
import { CSS3DObject } from "three/examples/jsm/renderers/CSS3DRenderer.js";
import type { BuiltVehicleAsset } from "@/contracts";
import { EventBus } from "@/core/EventBus";

export type PhoneCameraMode = "chase" | "driverEye" | "passengerEye" | "infotainmentFocus";

/**
 * Diegetic 3D Smartphone & Center-Console Infotainment CSS3D Bridge.
 * - Cockpit (`driverEye` / `passengerEye`):
 *   - `M` (Mounted): attaches to `vehicle.phoneMountAnchor` angled toward the driver.
 *   - `TAB` (Handheld): positions cleanly in camera-local space at `(0.24, -0.13, -0.48)`
 *     so it is unmistakably visible and clickable inside the cabin.
 * - 3rd-Person (`chase`): keeps the 3D cabin phone docked on `phoneMountAnchor`
 *   with CSS3D pointerEvents disabled while `App.tsx` renders the right-side docked OS.
 */
export class DiegeticPhone3D {
  readonly phoneGroup = new THREE.Group();
  readonly phoneCssObject: CSS3DObject;
  readonly infotainmentCssObject: CSS3DObject;

  private phoneElement: HTMLElement;
  private infotainmentElement: HTMLElement;
  private screenPlane: THREE.Mesh;
  private vehicleRoot: THREE.Object3D | null = null;
  private phoneAnchor: THREE.Object3D | null = null;
  private infotainmentAnchor: THREE.Object3D | null = null;

  private isOpen = false;
  private isMounted = true;
  private cameraMode: PhoneCameraMode = "chase";
  private pullFactor = 0;
  private unsubscribers: (() => void)[] = [];

  private tmpWorldPos = new THREE.Vector3();
  private tmpLocalPos = new THREE.Vector3();
  private tmpCamLocalPos = new THREE.Vector3();
  private tmpCamWorldPos = new THREE.Vector3();
  private tmpCamWorldQuat = new THREE.Quaternion();
  private tmpWorldQuat = new THREE.Quaternion();
  private tmpRootInvQuat = new THREE.Quaternion();
  private tmpMountQuat = new THREE.Quaternion();
  private tmpHandQuat = new THREE.Quaternion();
  private tmpTiltQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.06, -0.22, 0));
  private tmpNormalOffset = new THREE.Vector3();

  constructor(phoneElement: HTMLElement, infotainmentElement: HTMLElement) {
    this.phoneElement = phoneElement;
    this.infotainmentElement = infotainmentElement;
    this.phoneGroup.name = "DiegeticPhone3D";

    // Bezel-less 3D phone body (72mm x 152mm x 7.5mm)
    const bodyGeo = new THREE.BoxGeometry(0.072, 0.152, 0.0075);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x111318,
      roughness: 0.25,
      metalness: 0.85,
    });
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    this.phoneGroup.add(bodyMesh);

    const screenMat = new THREE.MeshBasicMaterial({ color: 0x05070a });
    this.screenPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.068, 0.146), screenMat);
    this.screenPlane.position.z = 0.004;
    this.phoneGroup.add(this.screenPlane);

    // CSS3DObject for interactive React PhoneOS (320x680px -> 0.068x0.146m)
    this.phoneCssObject = new CSS3DObject(phoneElement);
    this.phoneCssObject.scale.set(0.068 / 320, 0.146 / 680, 1);
    this.phoneCssObject.position.set(0, 0, 0.0045);
    this.phoneGroup.add(this.phoneCssObject);

    // CSS3DObject for Center-Console Infotainment (640x360px -> 0.304x0.171m)
    this.infotainmentCssObject = new CSS3DObject(infotainmentElement);
    this.infotainmentCssObject.scale.set(0.304 / 640, 0.171 / 360, 1);

    this.syncPointerEvents();

    this.unsubscribers.push(
      EventBus.on("phone:toggle", ({ open, mounted }) => {
        this.isOpen = open;
        this.isMounted = mounted;
        this.syncPointerEvents();
      }),
    );
  }

  setCameraMode(mode: PhoneCameraMode): void {
    this.cameraMode = mode;
    this.syncPointerEvents();
  }

  private syncPointerEvents(): void {
    const inCockpit = this.cameraMode === "driverEye" || this.cameraMode === "passengerEye";
    this.phoneElement.style.pointerEvents = this.isOpen && inCockpit ? "auto" : "none";
    this.infotainmentElement.style.pointerEvents =
      (this.isOpen && inCockpit) || this.cameraMode === "infotainmentFocus" ? "auto" : "none";
    this.syncVisibility();
  }

  /**
   * The opaque black screen-plane mesh represents the phone's off-state; the
   * PhoneOS CSS3D layer is the on-state. Toggling them prevents the black plane
   * from occluding the live OS (which looked like a black rectangle) and keeps
   * the phone looking off when closed.
   */
  private syncVisibility(): void {
    this.screenPlane.visible = !this.isOpen;
    this.phoneCssObject.visible = this.isOpen;
  }

  attachToVehicle(vehicle: BuiltVehicleAsset, cssScene: THREE.Scene): void {
    this.vehicleRoot = vehicle.root;
    this.phoneAnchor = vehicle.phoneMountAnchor;
    this.infotainmentAnchor = vehicle.infotainmentAnchor;

    const wMeters = Number(this.infotainmentAnchor.userData?.widthMeters ?? 0.304);
    const hMeters = Number(this.infotainmentAnchor.userData?.heightMeters ?? 0.171);
    this.infotainmentCssObject.scale.set(wMeters / 640, hMeters / 360, 1);

    vehicle.root.add(this.phoneGroup);
    if (!this.infotainmentCssObject.parent) {
      cssScene.add(this.infotainmentCssObject);
    }
    if (!this.phoneCssObject.parent) {
      this.phoneGroup.add(this.phoneCssObject);
    }
  }

  update(dt: number, camera: THREE.Camera): void {
    if (!this.vehicleRoot || !this.phoneAnchor) return;

    const inCockpit = this.cameraMode === "driverEye" || this.cameraMode === "passengerEye";
    const handheld = this.isOpen && !this.isMounted && inCockpit;
    const targetPull = handheld ? 1 : 0;
    this.pullFactor += (targetPull - this.pullFactor) * Math.min(1, dt * 12);

    // Hide the infotainment screen from outside the cabin (chase / 3rd-person)
    // so it doesn't clutter the exterior view, and while the phone is handheld so
    // it doesn't occlude the phone the player is holding. It stays visible in the
    // cockpit (mounted) and when the camera is focused on it.
    const showInfotainment =
      this.cameraMode === "infotainmentFocus" || (inCockpit && !handheld);
    this.infotainmentCssObject.visible = showInfotainment;

    this.vehicleRoot.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);

    // 1. Mount transform in vehicle.root local space
    this.phoneAnchor.getWorldPosition(this.tmpWorldPos);
    this.tmpLocalPos.copy(this.tmpWorldPos);
    this.vehicleRoot.worldToLocal(this.tmpLocalPos);

    this.phoneAnchor.getWorldQuaternion(this.tmpWorldQuat);
    this.vehicleRoot.getWorldQuaternion(this.tmpRootInvQuat).invert();
    this.tmpMountQuat.multiplyQuaternions(this.tmpRootInvQuat, this.tmpWorldQuat);

    // 2. Handheld camera-local target (0.24, -0.13, -0.48) transformed into vehicle.root local space
    this.tmpCamLocalPos.set(0.24, -0.13, -0.48).applyMatrix4(camera.matrixWorld);
    this.vehicleRoot.worldToLocal(this.tmpCamLocalPos);

    camera.getWorldQuaternion(this.tmpCamWorldQuat);
    this.tmpHandQuat
      .multiplyQuaternions(this.tmpRootInvQuat, this.tmpCamWorldQuat)
      .multiply(this.tmpTiltQuat);

    this.phoneGroup.position.lerpVectors(this.tmpLocalPos, this.tmpCamLocalPos, this.pullFactor);
    this.phoneGroup.quaternion.slerpQuaternions(this.tmpMountQuat, this.tmpHandQuat, this.pullFactor);

    // Sync world transform of CSS3D infotainment screen with infotainmentAnchor (+0.004m normal offset)
    if (this.infotainmentAnchor) {
      this.infotainmentAnchor.getWorldPosition(this.tmpCamWorldPos);
      this.infotainmentCssObject.position.copy(this.tmpCamWorldPos);
      this.infotainmentAnchor.getWorldQuaternion(this.infotainmentCssObject.quaternion);
      this.tmpNormalOffset.set(0, 0, 0.004).applyQuaternion(this.infotainmentCssObject.quaternion);
      this.infotainmentCssObject.position.add(this.tmpNormalOffset);
    }
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.phoneGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (mesh.material) {
        mesh.material.dispose();
      }
    });
  }
}
