import * as THREE from "three";
import { clampTuning, DEFAULT_TUNING, type SurfaceKind, type TuningSetup, type VehicleSpec } from "@/lib/types";
import { bodyRoll, frictionCircle, kerbImpulse, tyreLoads } from "@/lib/tyres";
import { wetSummary, type WetState } from "@/lib/wetroad";
import type { RoadNetwork } from "@/lib/sim/world";
import { clamp, lerp } from "@/lib/sim/noise";

export type PhysicsInput = {
  throttle: number;
  brake: number;
  steering: number;
  handbrake: number;
};

const GEAR_RATIOS = [3.6, 2.9, 2.2, 1.65, 1.28, 1.0, 0.82];

/**
 * Fixed-step raycast vehicle solver.
 * Four suspension rays against the road-aware ground height field, a
 * bicycle-model yaw solution limited by the friction circle, and a
 * gearbox model that drives both rpm and exhaust audio.
 */
export class VehiclePhysics {
  position = new THREE.Vector3(0, 0, 0);
  velocity = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  roll = 0;
  yawRate = 0;
  speed = 0; // m/s along heading
  rpm = 820;
  gear = 2;
  steeringAngle = 0;
  throttle = 0;
  brake = 0;
  handbrake = 0;
  slip = 0;
  surface: SurfaceKind = "asphalt";
  gLateral = 0;
  gLongitudinal = 0;
  suspensionTravel = [0, 0, 0, 0];
  /** decaying vertical disturbance — drives the kerb rattle sound */
  kerbRattle = 0;
  private wheelPrevHeights: number[] = [0, 0, 0, 0];
  distanceTravelled = 0;
  rideHeightScale = 1;
  private tuning: TuningSetup = DEFAULT_TUNING;
  /** Floating-origin offset: local position + worldOffset = world position. */
  worldOffset = new THREE.Vector3();

  constructor(private spec: VehicleSpec, private network: RoadNetwork) {
    const start = network.pointAtDistance(120);
    this.position.copy(start.position);
    this.yaw = Math.atan2(start.tangent.x, start.tangent.z);
    this.position.y = network.groundHeight(this.position.x, this.position.z) + spec.rideHeight + 0.2;
  }

  resetTo(roadDistance: number) {
    const s = this.network.pointAtDistance(roadDistance);
    this.position.copy(s.position);
    this.position.y = this.network.groundHeight(s.position.x, s.position.z) + this.spec.rideHeight + 0.2;
    this.yaw = Math.atan2(s.tangent.x, s.tangent.z);
    this.pitch = 0;
    this.roll = 0;
    this.velocity.set(0, 0, 0);
    this.speed = 0;
    this.yawRate = 0;
    this.steeringAngle = 0;
    this.throttle = 0;
    this.brake = 0;
    this.handbrake = 0;
    this.slip = 0;
    this.gLateral = 0;
    this.gLongitudinal = 0;
    this.kerbRattle = 0;
    this.rpm = this.spec.idleRpm;
    this.gear = 1;
    this.distanceTravelled = 0;
    this.suspensionTravel.fill(0);
    this.wheelPrevHeights.fill(0);
  }

  teleport(x: number, z: number) {
    this.position.set(x, this.network.groundHeight(x, z) + this.spec.rideHeight + 0.4, z);
    this.velocity.set(0, 0, 0);
    this.speed = 0;
    this.yawRate = 0;
  }

  placeAtRoad(x: number, z: number, yaw: number) {
    this.teleport(x, z);
    this.position.y =
      this.network.groundHeight(x + this.worldOffset.x, z + this.worldOffset.z) + this.spec.rideHeight + 0.2;
    this.yaw = yaw;
    this.pitch = 0;
    this.roll = 0;
    this.steeringAngle = 0;
    this.suspensionTravel.fill(0);
    this.wheelPrevHeights.fill(this.network.groundHeight(x + this.worldOffset.x, z + this.worldOffset.z));
  }

  setSpec(spec: VehicleSpec) {
    this.spec = spec;
  }

  private wetness = 0;
  private tread = 1;
  /** last wet-road state — for telemetry and the HUD warning */
  wetState: WetState = {
    waterDepthMm: 0,
    aquaplanRisk: 0,
    gripMultiplier: 1,
    brakeMultiplier: 1,
    wiperIntervalMs: 2600,
    wiperIntensity: 0,
    spray: 0,
  };

  /** Tyre tread remaining, 0–1 — worn tyres aquaplane far sooner. */
  setTread(tread: number) {
    this.tread = Math.max(0, Math.min(1, tread));
  }

  private extraMassKg = 0;
  private fuelDelivery = 1;

  /** Ballast from the people riding along. */
  setExtraMass(kg: number) {
    this.extraMassKg = Math.max(0, kg);
  }

  /** Share of engine power the tank can supply, 0–1. */
  setFuelDelivery(share: number) {
    this.fuelDelivery = Math.max(0, Math.min(1, share));
  }

  get extraMass() {
    return this.extraMassKg;
  }
  /** per-wheel vertical loads from the last step, for the HUD meters */
  axleLoad = { frontLeft: 0, frontRight: 0, rearLeft: 0, rearRight: 0, transferLateral: 0, transferLongitudinal: 0, frontBias: 0.5 };
  private wearGrip = 1;
  private wearBrake = 1;
  private wearPower = 1;
  private wearDamping = 1;

  /** Degradation multipliers derived from the mechanical wear state. */
  setWearEffects(effects: {
    grip: number;
    brakePower: number;
    enginePower: number;
    damping: number;
  }) {
    this.wearGrip = effects.grip;
    this.wearBrake = effects.brakePower;
    this.wearPower = effects.enginePower;
    this.wearDamping = effects.damping;
  }

  /** Surface wetness from the weather layer — reduces available grip. */
  setWetness(wetness: number) {
    this.wetness = Math.max(0, Math.min(1, wetness));
  }

  /** Live tuning — ride height, dampers, grip, brakes, gearing, steering. */
  setTuning(tuning: Partial<TuningSetup> | null) {
    this.tuning = clampTuning(tuning);
    this.rideHeightScale = this.tuning.rideHeight;
  }

  get currentTuning(): TuningSetup {
    return this.tuning;
  }

  update(dt: number, input: PhysicsInput) {
    const spec = this.spec;
    const mass = spec.massKg + this.extraMassKg;

    // --- driver inputs (rate limited for tactility) -----------------
    const steerRate = 3.4 - Math.abs(this.speed) * 0.022;
    const desiredSteering = clamp(input.steering, -1, 1);
    this.steeringAngle = clamp(
      this.steeringAngle + clamp(desiredSteering - this.steeringAngle, -steerRate * dt, steerRate * dt),
      -1,
      1,
    );
    this.throttle = lerp(this.throttle, clamp(input.throttle, 0, 1), 1 - Math.exp(-dt * 7));
    this.brake = lerp(this.brake, clamp(input.brake, 0, 1), 1 - Math.exp(-dt * 9));
    this.handbrake = lerp(this.handbrake, clamp(input.handbrake, 0, 1), 1 - Math.exp(-dt * 12));

    const forward = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const right = new THREE.Vector3(forward.z, 0, -forward.x);
    this.speed = this.velocity.dot(forward);
    const lateralSpeed = this.velocity.dot(right);

    // --- surface ---------------------------------------------------
    const wx0 = this.position.x + this.worldOffset.x;
    const wz0 = this.position.z + this.worldOffset.z;
    const lateral = this.network.lateralOffset(wx0, wz0);
    const halfWidth = this.network.nearest(wx0, wz0).halfWidth;
    this.surface = Math.abs(lateral) > halfWidth + 2.6 ? "gravel" : "asphalt";
    // standing water decides how much of the tyre is actually on the road
    const wet = wetSummary({
      wetness: this.wetness,
      speedKmh: Math.abs(this.speed) * 3.6,
      tread: this.tread,
      camber: 0.025,
      brake: this.brake,
    });
    this.wetState = wet;

    const gripScale =
      (this.surface === "gravel" ? 0.72 : 1) *
      (0.84 + this.tuning.grip * 0.16) *
      wet.gripMultiplier *
      this.wearGrip;

    // --- longitudinal forces --------------------------------------
    const topSpeed = spec.topSpeedKmh / 3.6 / (0.86 + this.tuning.finalDrive * 0.14);
    const maxForce =
      ((spec.powerKw * 1000) / Math.max(18, topSpeed) * 2.35) *
      this.tuning.finalDrive *
      this.wearPower;
    const gearRatio = GEAR_RATIOS[clamp(this.gear, 0, GEAR_RATIOS.length - 1)];
    const torqueCurve = clamp(1.25 - Math.abs(this.speed) / (topSpeed * 1.25), 0.28, 1.25);
    const engineForce =
      this.throttle * maxForce * torqueCurve * (gearRatio / 2.2) * this.fuelDelivery;
    const brakeForce =
      (this.brake *
        mass *
        (this.speed > 0.2 ? 9.4 : 3.2) *
        (0.78 + this.tuning.brakeBias * 0.42) *
        this.wearBrake) /
      wet.brakeMultiplier;
    const drag = 0.44 * this.speed * Math.abs(this.speed) * (1 + spec.downforce);
    const rolling = (this.surface === "gravel" ? 520 : 145) * Math.sign(this.speed || 1);
    const handbrakeForce = this.handbrake * mass * 5.6 * Math.sign(this.speed || 1);

    const accel =
      (engineForce - Math.sign(this.speed) * brakeForce - drag - rolling - handbrakeForce) / mass;
    this.gLongitudinal = lerp(this.gLongitudinal, accel / 9.81, 1 - Math.exp(-dt * 8));

    this.velocity.addScaledVector(forward, accel * dt);

    // --- yaw / cornering ------------------------------------------
    const wheelbase = spec.silhouette === "suv" ? 2.88 : spec.silhouette === "gt" ? 2.74 : 2.58;
    const speedFactor = clamp(Math.abs(this.speed) / 9, 0, 1);
    // per-wheel load transfer decides how much grip there is to work with
    const loads = tyreLoads({
      massKg: mass,
      weightBiasFront: spec.silhouette === "gt" ? 0.44 : spec.silhouette === "suv" ? 0.55 : 0.52,
      wheelbase,
      trackWidth: 1.64,
      gLateral: this.gLateral,
      gLongitudinal: this.gLongitudinal,
      speedMs: Math.abs(this.speed),
      grip: spec.grip * gripScale,
      wetness: this.wetness,
    });
    const innerFront = Math.min(loads.frontLeft, loads.frontRight);
    const reference = mass * 9.81 * 0.24;
    const loadFactor = clamp(0.74 + (innerFront / Math.max(1, reference)) * 0.32, 0.74, 1.1);
    this.axleLoad = loads;

    // once the tyres float, the steering goes light and the car pushes on
    const steeringAuthority = 1 - clamp((wet.aquaplanRisk - 0.45) * 1.15, 0, 0.72);
    const requested =
      (this.steeringAngle * 0.62 * this.tuning.steeringRatio * Math.abs(this.speed) * steeringAuthority) /
      (wheelbase + Math.abs(this.speed) * 0.045);
    const maxLat =
      ((spec.grip * gripScale * 9.81) / Math.max(6, Math.abs(this.speed) + 4)) *
      loadFactor *
      (0.86 + frictionCircle(innerFront, spec.grip, 1).saturation * 0.1);
    const targetYawRate = clamp(requested, -maxLat, maxLat) * speedFactor;
    const yawResponse = this.handbrake > 0.3 ? 2.1 : 3.3;
    const prevYawRate = this.yawRate;
    this.yawRate = lerp(this.yawRate, targetYawRate, 1 - Math.exp(-dt * yawResponse));
    if (this.handbrake > 0.3 && Math.abs(this.speed) > 6) {
      this.yawRate += this.steeringAngle * 0.9 * dt * 6;
    }
    this.yaw += this.yawRate * dt;

    // Lateral tyre slip — drives screech audio and body roll visuals.
    const latAccel = (this.yawRate - prevYawRate) * Math.max(4, Math.abs(this.speed));
    this.gLateral = lerp(this.gLateral, latAccel / 9.81, 1 - Math.exp(-dt * 6));
    const demanded = Math.abs(this.yawRate * this.speed);
    const available = spec.grip * gripScale * 9.81;
    this.slip = lerp(this.slip, clamp((demanded - available * 0.82) / (available * 0.5), 0, 1), 1 - Math.exp(-dt * 5));

    // Bleed lateral velocity so the car settles after a slide.
    this.velocity.addScaledVector(right, -lateralSpeed * clamp(dt * 2.4 * spec.grip, 0, 0.6));

    // --- vertical: suspension rays against the ground --------------
    const rideHeight = spec.rideHeight * this.rideHeightScale;
    const wheelbase2 = wheelbase / 2;
    const track = 0.82;
    const offsets: [number, number][] = [
      [track, wheelbase2],
      [-track, wheelbase2],
      [track, -wheelbase2],
      [-track, -wheelbase2],
    ];
    let frontAvg = 0;
    let rearAvg = 0;
    let leftAvg = 0;
    let rightAvg = 0;
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = offsets[i];
      const wx = this.position.x + forward.x * oz + right.x * ox;
      const wz = this.position.z + forward.z * oz + right.z * ox;
      const groundY = this.network.groundHeight(wx + this.worldOffset.x, wz + this.worldOffset.z);

      // kerb strikes: a discontinuity under the wheel kicks the body and
      // tugs at the steering, harder the faster you take it
      const heightDelta = groundY - (this.wheelPrevHeights[i] ?? groundY);
      this.wheelPrevHeights[i] = groundY;
      const kerb = kerbImpulse(heightDelta, Math.abs(this.speed));
      if (kerb.rattled) {
        this.position.y += kerb.vertical * 0.012;
        this.steeringAngle = clamp(
          this.steeringAngle + kerb.steeringKick * (ox > 0 ? 1 : -1) * 0.55,
          -1,
          1,
        );
        this.kerbRattle = Math.max(this.kerbRattle, Math.abs(kerb.vertical));
      }

      const targetY = groundY + rideHeight + 0.16;
      const delta = targetY - this.position.y;
      this.suspensionTravel[i] = lerp(this.suspensionTravel[i], clamp(delta, -0.22, 0.22), 1 - Math.exp(-dt * 9));
      const sample = groundY + rideHeight;
      if (oz > 0) frontAvg += sample * 0.5;
      else rearAvg += sample * 0.5;
      if (ox > 0) rightAvg += sample * 0.5;
      else leftAvg += sample * 0.5;
    }

    const targetY = (frontAvg + rearAvg) * 0.5;
    const spring =
      (this.surface === "gravel" ? 9 : 14) *
      (0.72 + this.tuning.suspension * 0.62) *
      this.wearDamping;
    this.position.y = lerp(this.position.y, targetY + 0.16, 1 - Math.exp(-dt * spring));

    const pitchTarget = clamp(Math.atan2(rearAvg - frontAvg, wheelbase) - this.gLongitudinal * 0.028, -0.18, 0.18);
    const rollTarget = clamp(
      Math.atan2(leftAvg - rightAvg, track * 2) -
        this.gLateral * 0.026 +
        bodyRoll(this.gLateral, this.slip, this.tuning.suspension),
      -0.24,
      0.24,
    );
    this.pitch = lerp(this.pitch, pitchTarget, 1 - Math.exp(-dt * 7));
    this.roll = lerp(this.roll, rollTarget, 1 - Math.exp(-dt * 7));

    // --- integrate -------------------------------------------------
    this.kerbRattle *= 0.86;
    this.velocity.multiplyScalar(1 - clamp(dt * (this.surface === "gravel" ? 0.55 : 0.16), 0, 0.2));
    if (Math.abs(this.speed) < 0.35 && this.throttle < 0.02) this.velocity.multiplyScalar(0.86);
    const previousPosition = this.position.clone();
    this.position.addScaledVector(this.velocity, dt);
    if (
      this.network.collidesWithBuilding(
        this.position.x + this.worldOffset.x,
        this.position.z + this.worldOffset.z,
        1.15,
      )
    ) {
      this.position.x = previousPosition.x;
      this.position.z = previousPosition.z;
      this.velocity.multiplyScalar(-0.12);
      this.yawRate *= 0.35;
    }
    this.distanceTravelled += Math.abs(this.speed) * dt;

    // --- gearbox ---------------------------------------------------
    const speedKmh = Math.abs(this.speed) * 3.6;
    const gearSpan = spec.topSpeedKmh / GEAR_RATIOS.length;
    let targetGear = clamp(Math.floor(speedKmh / gearSpan) + 1, 1, GEAR_RATIOS.length - 1);
    if (speedKmh < 3) targetGear = 1;
    if (targetGear !== this.gear && Math.abs(targetGear - this.gear) === 1) {
      this.gear = targetGear;
    }
    const gearSpeedSpan = gearSpan;
    const within = clamp((speedKmh - (this.gear - 1) * gearSpeedSpan) / gearSpeedSpan, 0, 1);
    const rpmTarget = spec.idleRpm + within * (spec.redline - spec.idleRpm) * (this.throttle > 0.1 ? 1 : 0.72);
    this.rpm = lerp(this.rpm, Math.max(spec.idleRpm, rpmTarget), 1 - Math.exp(-dt * (this.throttle > 0.2 ? 6.5 : 3.4)));
  }

  get speedKmh(): number {
    return Math.abs(this.speed) * 3.6;
  }

  get quaternion(): THREE.Quaternion {
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, this.roll, "YXZ"));
  }
}
