import * as THREE from "three";
import type { AvatarSpec, PaintSpec, VehicleSpec } from "@/lib/types";
import { brakeEnergy, discTemperature, type LightLevels } from "@/lib/lights";
import { SEAT_POSITIONS } from "@/lib/presence";
import { createCabinMaterials } from "@/lib/sim/CabinMaterials";

const UP = new THREE.Vector3(0, 1, 0);

export type VehicleDimensions = {
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  wheelRadius: number;
  beltline: number;
  roof: number;
  tailDrop: number;
};

export const DIMENSIONS: Record<VehicleSpec["silhouette"], VehicleDimensions> = {
  hatch: { length: 4.16, width: 1.79, height: 1.46, wheelbase: 2.58, wheelRadius: 0.325, beltline: 0.94, roof: 1.34, tailDrop: 0.12 },
  gt: { length: 4.64, width: 1.93, height: 1.26, wheelbase: 2.74, wheelRadius: 0.35, beltline: 0.82, roof: 1.14, tailDrop: 0.3 },
  suv: { length: 4.88, width: 1.96, height: 1.84, wheelbase: 2.88, wheelRadius: 0.415, beltline: 1.16, roof: 1.72, tailDrop: 0.06 },
};

/* ------------------------------------------------------------------ */
/* Instrument cluster — drawn on a canvas, updated every frame         */
/* ------------------------------------------------------------------ */

export class GaugeCluster {
  texture: THREE.CanvasTexture;
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private lastDraw = 0;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 640;
    this.canvas.height = 320;
    this.ctx = this.canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.draw({ speedKmh: 0, rpm: 800, redline: 6400, gear: 1, clock: "19:24", lights: false, indicators: 0, fuel: 0.72, range: 412 });
  }

  draw(state: {
    speedKmh: number;
    rpm: number;
    redline: number;
    gear: number;
    clock: string;
    lights: boolean;
    indicators: number; // -1 left, 0 none, 1 right, 2 hazard
    fuel: number;
    range: number;
    /** 0–1 instrument backlight, follows the headlamps and the hour */
    backlight?: number;
    /** 0–1 dashboard self-test sweep on ignition */
    selfTest?: number;
  }) {
    const now = performance.now();
    if (now - this.lastDraw < 46) return;
    this.lastDraw = now;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.fillStyle = "#12100C";
    ctx.fillRect(0, 0, w, h);

    // amber vignette — the binnacle's backlight, dimmed in bright daylight
    const backlight = Math.max(0.18, Math.min(1.35, state.backlight ?? 1));
    const glow = ctx.createRadialGradient(w / 2, h * 0.62, 20, w / 2, h * 0.62, w * 0.62);
    glow.addColorStop(0, `rgba(255,178,92,${(0.16 * backlight).toFixed(3)})`);
    glow.addColorStop(1, "rgba(255,178,92,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = `rgba(255,224,182,${(0.04 * backlight).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);

    const dial = (cx: number, cy: number, r: number, value: number, max: number, label: string, redlineAt: number) => {
      const start = Math.PI * 0.75;
      const end = Math.PI * 2.25;
      ctx.lineWidth = 9;
      ctx.strokeStyle = "rgba(255,224,182,0.16)";
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.stroke();

      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,224,182,0.5)";
      for (let i = 0; i <= 10; i++) {
        const a = start + (end - start) * (i / 10);
        const inner = i / 10 >= redlineAt ? "rgba(255,75,54,0.95)" : "rgba(255,224,182,0.72)";
        ctx.strokeStyle = inner;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * (r - 12), cy + Math.sin(a) * (r - 12));
        ctx.lineTo(cx + Math.cos(a) * (r + 2), cy + Math.sin(a) * (r + 2));
        ctx.stroke();
      }

      const angle = start + (end - start) * Math.min(1, value / max);
      ctx.strokeStyle = "#FFB25C";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(angle) * 12, cy - Math.sin(angle) * 12);
      ctx.lineTo(cx + Math.cos(angle) * (r - 16), cy + Math.sin(angle) * (r - 16));
      ctx.stroke();

      ctx.fillStyle = "rgba(255,224,182,0.62)";
      ctx.font = "600 15px 'IBM Plex Mono', monospace";
      ctx.textAlign = "center";
      ctx.fillText(label, cx, cy + r * 0.52);
    };

    // dashboard self-test: the needles sweep out and back on ignition
    const sweep = Math.max(0, Math.min(1, state.selfTest ?? 0));
    const sweepRpm = sweep > 0 ? sweep * state.redline : state.rpm;
    const sweepSpeed = sweep > 0 ? sweep * 260 : state.speedKmh;

    dial(170, 168, 112, sweepRpm, state.redline, "RPM ×1000", 0.8);
    dial(470, 168, 112, sweepSpeed, 260, "KM/H", 1.01);

    // digital speed + gear block
    ctx.fillStyle = "#FFE0B6";
    ctx.font = "700 62px 'IBM Plex Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText(String(Math.round(sweep > 0 ? sweepSpeed : state.speedKmh)).padStart(3, "0"), 470, 150);

    ctx.fillStyle = "#FFB25C";
    ctx.font = "700 46px 'IBM Plex Mono', monospace";
    ctx.fillText(state.gear <= 0 ? "R" : state.gear === 1 ? "N" : String(state.gear - 1), 170, 152);

    // status strip
    ctx.textAlign = "left";
    ctx.font = "600 17px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "rgba(255,224,182,0.72)";
    ctx.fillText(state.clock, 32, 302);
    ctx.fillText(`FUEL ${(state.fuel * 100).toFixed(0)}%`, 150, 302);
    ctx.fillText(`RANGE ${Math.round(state.range)} KM`, 300, 302);

    if (state.lights) {
      ctx.fillStyle = "#7FE3C6";
      ctx.fillText("◉ LIGHTS", 500, 302);
    }

    const blink = (x: number, dir: number, on: boolean) => {
      ctx.fillStyle = on ? "#FFB25C" : "rgba(255,178,92,0.14)";
      ctx.beginPath();
      ctx.moveTo(x + dir * 26, 44);
      ctx.lineTo(x - dir * 10, 28);
      ctx.lineTo(x - dir * 10, 60);
      ctx.closePath();
      ctx.fill();
    };
    const t = Date.now() / 420;
    const pulse = Math.floor(t) % 2 === 0;
    blink(78, -1, state.indicators === -1 || state.indicators === 2 ? pulse : false);
    blink(562, 1, state.indicators === 1 || state.indicators === 2 ? pulse : false);

    this.texture.needsUpdate = true;
  }

  dispose() {
    this.texture.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Avatar — modular rig with two-bone arm IK                           */
/* ------------------------------------------------------------------ */

const SKIN_TONES = ["#F3D3B8", "#E8B891", "#C98F63", "#A9714B", "#8D5A3B", "#603B28"];

function aimBone(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3) {
  const dir = to.clone().sub(from);
  const len = Math.max(0.02, dir.length());
  mesh.position.copy(from).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, dir.clone().normalize());
  mesh.scale.set(1, len, 1);
}

function twoBoneIK(shoulder: THREE.Vector3, target: THREE.Vector3, upper: number, lower: number, pole: THREE.Vector3) {
  const toTarget = target.clone().sub(shoulder);
  const dist = Math.min(upper + lower - 0.001, Math.max(0.02, toTarget.length()));
  const dir = toTarget.clone().normalize();
  const a = (upper * upper - lower * lower + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, upper * upper - a * a));
  const axis = new THREE.Vector3().crossVectors(dir, pole).normalize();
  const elbow = shoulder.clone().addScaledVector(dir, a).addScaledVector(axis, h);
  return { elbow, hand: shoulder.clone().addScaledVector(dir, dist) };
}

export type AvatarRig = {
  group: THREE.Group;
  head: THREE.Group;
  leftArm: { upper: THREE.Mesh; fore: THREE.Mesh; hand: THREE.Mesh };
  rightArm: { upper: THREE.Mesh; fore: THREE.Mesh; hand: THREE.Mesh };
  leftHandTarget: THREE.Vector3;
  rightHandTarget: THREE.Vector3;
  phoneAnchor: THREE.Object3D;
  setPhoneRaised: (raised: boolean) => void;
  setEmote: (id: number) => void;
  /** slide the occupant to another seat (animated) */
  setSeat: (seatIndex: number) => void;
  setSteeringGrip: (angle: number) => void;
  setLook: (yaw: number, pitch: number) => void;
  update: (dt: number) => void;
};

export function buildAvatar(spec: AvatarSpec, seatOffset = new THREE.Vector3(-0.36, 0, -0.12)): AvatarRig {
  const group = new THREE.Group();
  group.position.copy(seatOffset);

  const skin = new THREE.MeshStandardMaterial({
    color: SKIN_TONES.includes(spec.skin) ? spec.skin : "#E8B891",
    roughness: 0.72,
    metalness: 0,
  });
  const cloth = new THREE.MeshStandardMaterial({
    color: spec.outfit === "rally-gilet" ? "#2FA97F" : spec.outfit === "denim-trucker" ? "#4C6486" : spec.outfit === "canvas-parka" ? "#6E6A50" : "#3B4440",
    roughness: 0.92,
    metalness: 0.02,
  });
  const hairColor = spec.hair === "locs" ? "#2A1C15" : spec.hair === "braided" ? "#6B4A2C" : spec.hair === "fade" ? "#241A14" : "#4A3222";

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.32, 6, 12), cloth);
  torso.position.set(0, 1.0, -0.02);
  torso.scale.set(1.15, 1, 0.85);
  group.add(torso);

  const hips = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.22, 0.3), cloth);
  hips.position.set(0, 0.78, -0.03);
  group.add(hips);

  const head = new THREE.Group();
  head.position.set(0, 1.32, 0.02);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.125, 20, 16), skin);
  skull.scale.set(0.92, 1.12, 1);
  head.add(skull);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.033, 10, 8), skin);
  nose.position.set(0, -0.012, 0.118);
  head.add(nose);

  const eyeMat = new THREE.MeshStandardMaterial({ color: spec.eyes || "#4A3728", roughness: 0.35 });
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.021, 10, 8), eyeMat);
    eye.position.set(side * 0.043, 0.022, 0.108);
    head.add(eye);
    if (spec.glasses) {
      const lens = new THREE.Mesh(
        new THREE.TorusGeometry(0.036, 0.006, 8, 18),
        new THREE.MeshStandardMaterial({ color: 0x1b1f22, roughness: 0.25, metalness: 0.6 }),
      );
      lens.position.set(side * 0.046, 0.022, 0.112);
      head.add(lens);
    }
  }
  if (spec.glasses) {
    const bridge = new THREE.Mesh(
      new THREE.BoxGeometry(0.028, 0.006, 0.006),
      new THREE.MeshStandardMaterial({ color: 0x1b1f22, metalness: 0.6, roughness: 0.3 }),
    );
    bridge.position.set(0, 0.022, 0.112);
    head.add(bridge);
  }

  if (spec.hair !== "bald") {
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.134, 18, 14, 0, Math.PI * 2, 0, Math.PI * (spec.hair === "long-waves" ? 0.82 : 0.62)),
      new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.86 }),
    );
    hair.position.set(0, 0.012, -0.008);
    hair.scale.set(0.95, 1.16, 1.02);
    head.add(hair);
    if (spec.hair === "long-waves" || spec.hair === "shaggy" || spec.hair === "braided") {
      const back = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.088, 0.14, 5, 10),
        new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.9 }),
      );
      back.position.set(0, -0.03, -0.086);
      head.add(back);
    }
  }

  if (spec.facialHair && spec.facialHair !== "none") {
    const beard = new THREE.Mesh(
      new THREE.SphereGeometry(0.128, 16, 12, 0, Math.PI * 2, Math.PI * 0.52, Math.PI * 0.34),
      new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.9 }),
    );
    beard.position.set(0, -0.012, 0.006);
    beard.scale.set(0.98, 1, 1.06);
    head.add(beard);
    if (spec.facialHair === "mustache") {
      const tash = new THREE.Mesh(
        new THREE.BoxGeometry(0.072, 0.018, 0.018),
        new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.9 }),
      );
      tash.position.set(0, -0.032, 0.116);
      head.add(tash);
    }
  }

  if (spec.hat && spec.hat !== "none") {
    const hatMat = new THREE.MeshStandardMaterial({
      color: spec.hat === "beanie" ? "#B24A38" : spec.hat === "cap" ? "#2A322F" : "#C8B27A",
      roughness: 0.88,
    });
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.132, 0.138, spec.hat === "beanie" ? 0.1 : 0.075, 18), hatMat);
    crown.position.set(0, 0.108, -0.004);
    head.add(crown);
    if (spec.hat === "cap" || spec.hat === "bucket") {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.012, 18, 1, false, 0, Math.PI), hatMat);
      brim.position.set(0, 0.082, 0.03);
      head.add(brim);
    }
  }
  group.add(head);

  const limb = (radius: number) => {
    const geo = new THREE.CylinderGeometry(radius, radius * 0.92, 1, 8);
    geo.translate(0, 0.5, 0);
    return new THREE.Mesh(geo, cloth);
  };

  const leftArm = { upper: limb(0.058), fore: limb(0.05), hand: new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 8), skin) };
  const rightArm = { upper: limb(0.058), fore: limb(0.05), hand: new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 8), skin) };
  group.add(leftArm.upper, leftArm.fore, leftArm.hand, rightArm.upper, rightArm.fore, rightArm.hand);

  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.3, 5, 10), cloth);
    leg.position.set(side * 0.11, 0.56, 0.16);
    leg.rotation.x = -1.15;
    group.add(leg);
  }

  const phoneAnchor = new THREE.Object3D();
  phoneAnchor.position.set(0.12, 1.17, 0.37);
  phoneAnchor.rotation.set(-0.52, -0.22, 0.08);
  group.add(phoneAnchor);

  // The diegetic smartphone — a bezel-less slab with an illuminated screen
  // that throws a small pool of light onto the occupant's face and hands.
  const phoneGroup = new THREE.Group();
  const phoneBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.155, 0.3, 0.014),
    new THREE.MeshStandardMaterial({ color: 0x14181a, roughness: 0.34, metalness: 0.62 }),
  );
  const phoneScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.142, 0.284),
    new THREE.MeshBasicMaterial({ color: 0x21323d, transparent: true, opacity: 0.97, toneMapped: false }),
  );
  phoneScreen.position.z = 0.008;
  const phoneGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.22, 0.36),
    new THREE.MeshBasicMaterial({
      color: 0x9fd8ff,
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  phoneGlow.position.z = 0.014;
  const phoneLight = new THREE.PointLight(0xbfe4ff, 0, 0.95, 2);
  phoneLight.position.set(0, 0.06, 0.14);
  phoneGroup.add(phoneBody, phoneScreen, phoneGlow, phoneLight);
  phoneGroup.position.copy(phoneAnchor.position);
  phoneGroup.rotation.copy(phoneAnchor.rotation);
  phoneGroup.visible = false;
  group.add(phoneGroup);

  const leftShoulder = new THREE.Vector3(-0.19, 1.12, 0.02);
  const rightShoulder = new THREE.Vector3(0.19, 1.12, 0.02);
  const leftHandTarget = new THREE.Vector3(-0.28, 1.02, 0.34);
  const rightHandTarget = new THREE.Vector3(0.28, 1.02, 0.34);
  const pole = new THREE.Vector3(0, -1, 0.25);
  let phoneRaised = false;
  let emoteId = 0;
  let emotePhase = 0;
  let steeringAngle = 0;
  let baseX = 0;
  let baseZ = 0;
  let seatTargetX = 0;
  let seatTargetZ = 0;
  let seatCaptured = false;
  let lookYaw = 0;
  let lookPitch = 0;
  let breathe = 0;

  const rig: AvatarRig = {
    group,
    head,
    leftArm,
    rightArm,
    leftHandTarget,
    rightHandTarget,
    phoneAnchor,
    setPhoneRaised: (raised) => {
      phoneRaised = raised;
      phoneGroup.visible = raised;
      phoneLight.intensity = raised ? 0.62 : 0;
    },
    setSeat: (seatIndex) => {
      const seat = SEAT_POSITIONS[seatIndex] ?? SEAT_POSITIONS[0];
      seatTargetX = baseX + seat.x + 0.36;
      seatTargetZ = baseZ + seat.z;
    },
    setEmote: (id) => {
      if (id === emoteId) return;
      // Zero means "nothing queued" — a gesture already playing is allowed
      // to finish instead of being cut off mid-arc by a trailing zero.
      if (id === 0) return;
      emoteId = id > 0 && id <= 5 ? id : 0;
      emotePhase = 0;
    },
    setSteeringGrip: (angle) => {
      steeringAngle = angle;
    },
    setLook: (yaw, pitch) => {
      lookYaw = yaw;
      lookPitch = pitch;
    },
    update: (dt) => {
      // capture the seat origin once, then ease between seats
      if (!seatCaptured) {
        baseX = group.position.x;
        baseZ = group.position.z;
        seatTargetX = baseX;
        seatTargetZ = baseZ;
        seatCaptured = true;
      }
      const seatEase = 1 - Math.exp(-dt * 3.6);
      group.position.x += (seatTargetX - group.position.x) * seatEase;
      group.position.z += (seatTargetZ - group.position.z) * seatEase;

      breathe += dt * 1.1;
      const bob = Math.sin(breathe) * 0.006;
      torso.position.y = 1.0 + bob;
      head.position.y = 1.32 + bob * 1.6;
      // Gesture layer — plays over the IK and eases back to neutral.
      if (emoteId > 0) {
        emotePhase += dt / (emoteId === 1 ? 2.1 : 1.5);
        if (emotePhase >= 1) {
          emoteId = 0;
          emotePhase = 0;
        }
      }
      const nod = emoteId === 2 ? Math.sin(emotePhase * Math.PI * 4) * 0.22 : 0;
      const glance = emoteId === 3 ? -0.8 : emoteId === 4 ? 0.8 : 0;
      head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, lookYaw + glance, 1 - Math.exp(-dt * 6));
      head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, lookPitch + nod, 1 - Math.exp(-dt * 6));

      const gripRadius = 0.205;
      const wheelCenter = new THREE.Vector3(0, 1.095, 0.34);
      // Left hand keeps the wheel; the right hand takes the phone when raised.
      const target = wheelCenter
        .clone()
        .add(new THREE.Vector3(Math.cos(steeringAngle + Math.PI * 0.82) * gripRadius, Math.sin(steeringAngle + Math.PI * 0.82) * gripRadius * 0.42, 0));
      // Gestures take the right hand; the phone wins over the wheel.
      const emoteHand =
        emoteId === 1
          ? new THREE.Vector3(0.33, 1.42 + Math.sin(emotePhase * Math.PI * 5) * 0.09, 0.18)
          : emoteId === 5
            ? new THREE.Vector3(0.27, 1.24, 0.36)
            : null;
      const targetR = emoteHand
        ? emoteHand
        : phoneRaised
          ? new THREE.Vector3(0.13, 1.16, 0.38)
          : wheelCenter
              .clone()
              .add(new THREE.Vector3(Math.cos(steeringAngle - Math.PI * 0.18) * gripRadius, Math.sin(steeringAngle - Math.PI * 0.18) * gripRadius * 0.42, 0));

      leftHandTarget.lerp(target, 1 - Math.exp(-dt * 9));
      rightHandTarget.lerp(targetR, 1 - Math.exp(-dt * 9));

      const solve = (shoulder: THREE.Vector3, hand: THREE.Vector3, arm: AvatarRig["leftArm"]) => {
        const { elbow, hand: solved } = twoBoneIK(shoulder, hand, 0.28, 0.27, pole);
        aimBone(arm.upper, shoulder, elbow);
        aimBone(arm.fore, elbow, solved);
        arm.hand.position.copy(solved);
      };
      solve(leftShoulder, leftHandTarget, leftArm);
      solve(rightShoulder, rightHandTarget, rightArm);
    },
  };

  rig.update(0.016);
  return rig;
}

/* ------------------------------------------------------------------ */
/* Vehicle model — procedural body, glass, wheels, lights, cabin       */
/* ------------------------------------------------------------------ */

export type WheelRig = {
  pivot: THREE.Group;
  wheel: THREE.Group;
  steer: number;
  spin: number;
  isFront: boolean;
  contact: THREE.Vector3;
  suspensionOffset: number;
  /** brake disc temperature, 0–1 */
  heat: number;
  discMaterial: THREE.MeshStandardMaterial;
};

export type VehicleModel = {
  group: THREE.Group;
  wheels: WheelRig[];
  steeringWheel: THREE.Group;
  gearLever: THREE.Group;
  gauges: GaugeCluster;
  avatar: AvatarRig;
  headlightMaterial: THREE.MeshStandardMaterial;
  taillightMaterial: THREE.MeshStandardMaterial;
  glowMaterial: THREE.MeshBasicMaterial;
  cabinLight: THREE.PointLight;
  setPaint: (hex: string) => void;
  /** ambient strip + cabin lamp colour */
  setCabinColor: (hex: string) => void;
  setMedia: (title: string | null, playing: boolean) => void;
  setLights: (on: boolean) => void;
  /** per-lamp levels from the shared light pattern */
  applyLights: (levels: LightLevels) => void;
  /** rear-view render target texture for the interior mirror */
  setMirrorTexture: (texture: THREE.Texture | null) => void;
  /** swing the doors: 0 closed – 1 fully open */
  setDoorOpen: (amount: number) => void;
  /** seat a picked-up traveller; the rig is theirs to animate */
  addOccupant: (spec: AvatarSpec, seatIndex: number) => AvatarRig;
  removeOccupant: (rig: AvatarRig) => void;
  /** headlight beams: how far they throw and how visible the air is */
  setBeamScatter: (lengthM: number, opacity: number) => void;
  setBrake: (amount: number) => void;
  setIndicators: (mode: number) => void;
  _indicatorMode: number;
  update: (
    dt: number,
    state: {
      speedKmh: number;
      rpm: number;
      redline: number;
      gear: number;
      steering: number;
      clock: string;
      fuel: number;
      range: number;
      brake?: number;
      backlight?: number;
      selfTest?: number;
    },
  ) => void;
  dispose: () => void;
};

function bodyShape(dims: VehicleDimensions, kind: VehicleSpec["silhouette"]): THREE.Shape {
  const s = new THREE.Shape();
  const L = dims.length / 2;
  const belt = dims.beltline;
  const roof = dims.roof;
  s.moveTo(L - 0.02, 0.16);
  s.quadraticCurveTo(L + 0.04, 0.42, L - 0.1, 0.6);
  s.lineTo(L - 0.72, belt * 0.78);
  s.lineTo(L - 1.36, belt * 0.92);
  s.lineTo(L - 1.92, roof - 0.04);
  s.lineTo(-L + dims.tailDrop + 1.34, roof - 0.02);
  s.lineTo(-L + dims.tailDrop + 0.42, belt + 0.06);
  s.lineTo(-L + 0.02, belt - 0.02);
  s.quadraticCurveTo(-L - 0.04, 0.44, -L + 0.02, 0.18);
  s.lineTo(L - 0.02, 0.16);
  return s;
}

function greenhouseShape(dims: VehicleDimensions, kind: VehicleSpec["silhouette"]): THREE.Shape {
  const s = new THREE.Shape();
  const L = dims.length / 2;
  const belt = dims.beltline;
  const roof = dims.roof;
  s.moveTo(L - 1.32, belt * 0.94);
  s.lineTo(L - 1.94, roof - 0.045);
  s.lineTo(-L + dims.tailDrop + 1.32, roof - 0.03);
  s.lineTo(-L + dims.tailDrop + 0.44, belt + 0.04);
  s.lineTo(L - 1.32, belt * 0.94);
  return s;
}

export function createVehicle(spec: VehicleSpec, paint: PaintSpec, avatar: AvatarSpec): VehicleModel {
  const dims = DIMENSIONS[spec.silhouette];
  const group = new THREE.Group();
  group.name = "vehicle";

  const paintMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(paint.hex),
    metalness: paint.metalness,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.15,
  });
  const trimMaterial = new THREE.MeshStandardMaterial({ color: 0x1b2022, roughness: 0.58, metalness: 0.42 });
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x1b2833,
    metalness: 0,
    roughness: 0.08,
    transmission: 0,
    transparent: true,
    opacity: 0.42,
    envMapIntensity: 1.6,
  });

  const bodyGeo = new THREE.ExtrudeGeometry(bodyShape(dims, spec.silhouette), {
    depth: dims.width - 0.16,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.09,
    bevelSegments: 3,
    curveSegments: 12,
  });
  bodyGeo.translate(0, 0, -(dims.width - 0.16) / 2);
  bodyGeo.rotateY(-Math.PI / 2);
  const body = new THREE.Mesh(bodyGeo, paintMaterial);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const glassGeo = new THREE.ExtrudeGeometry(greenhouseShape(dims, spec.silhouette), {
    depth: dims.width - 0.34,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 10,
  });
  glassGeo.translate(0, 0, -(dims.width - 0.34) / 2);
  glassGeo.rotateY(-Math.PI / 2);
  const glass = new THREE.Mesh(glassGeo, glassMaterial);
  glass.castShadow = true;
  group.add(glass);

  // Roof panel + pillars so the cabin reads from the cockpit camera.
  const roofPanel = new THREE.Mesh(
    new THREE.BoxGeometry(dims.width - 0.38, 0.05, dims.length * 0.36),
    paintMaterial,
  );
  roofPanel.position.set(0, dims.roof - 0.02, -dims.length * 0.06);
  roofPanel.castShadow = true;
  group.add(roofPanel);

  for (const side of [-1, 1]) {
    const aPillar = new THREE.Mesh(new THREE.BoxGeometry(0.075, dims.roof - dims.beltline + 0.1, 0.1), paintMaterial);
    aPillar.position.set(side * (dims.width / 2 - 0.16), (dims.roof + dims.beltline) / 2, dims.length / 2 - 1.86);
    aPillar.rotation.x = -0.42;
    group.add(aPillar);
    const cPillar = new THREE.Mesh(new THREE.BoxGeometry(0.1, dims.roof - dims.beltline + 0.12, 0.12), paintMaterial);
    cPillar.position.set(side * (dims.width / 2 - 0.16), (dims.roof + dims.beltline) / 2, -dims.length / 2 + 1.34 + dims.tailDrop);
    cPillar.rotation.x = 0.34;
    group.add(cPillar);
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, dims.length * 0.62), trimMaterial);
    skirt.position.set(side * (dims.width / 2 - 0.07), 0.2, -0.1);
    group.add(skirt);
  }

  // Wheels
  const tyreGeo = new THREE.CylinderGeometry(dims.wheelRadius, dims.wheelRadius, 0.245, 26);
  tyreGeo.rotateZ(Math.PI / 2);
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x131617, roughness: 0.92, metalness: 0.05 });
  const rimGeo = new THREE.CylinderGeometry(dims.wheelRadius * 0.66, dims.wheelRadius * 0.66, 0.255, 22);
  rimGeo.rotateZ(Math.PI / 2);
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xcfd4d2, roughness: 0.28, metalness: 0.92 });
  const spokeGeo = new THREE.BoxGeometry(0.055, dims.wheelRadius * 1.18, 0.06);
  const caliperGeo = new THREE.BoxGeometry(0.06, 0.16, 0.1);
  const caliperMat = new THREE.MeshStandardMaterial({ color: 0xc2452f, roughness: 0.5, metalness: 0.4 });

  const wheels: WheelRig[] = [];
  const beamMeshes: THREE.Mesh[] = [];
  const halfTrack = dims.width / 2 - 0.1;
  const axleFront = dims.wheelbase / 2;
  const axleRear = -dims.wheelbase / 2;
  const wheelPositions: [number, number, boolean][] = [
    [halfTrack, axleFront, true],
    [-halfTrack, axleFront, true],
    [halfTrack, axleRear, false],
    [-halfTrack, axleRear, false],
  ];

  for (const [x, z, isFront] of wheelPositions) {
    const pivot = new THREE.Group();
    pivot.position.set(x, dims.wheelRadius, z);
    const wheel = new THREE.Group();
    const tyre = new THREE.Mesh(tyreGeo, tyreMat);
    tyre.castShadow = true;
    const rim = new THREE.Mesh(rimGeo, rimMat);
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(spokeGeo, rimMat);
      spoke.rotation.x = (i / 5) * Math.PI * 2;
      spoke.position.x = x > 0 ? 0.004 : -0.004;
      wheel.add(spoke);
    }
    const caliper = new THREE.Mesh(caliperGeo, caliperMat);
    caliper.position.set(x > 0 ? -0.09 : 0.09, 0.06, 0);

    // Brake disc — glows with the heat it accumulates under braking.
    const discMaterial = new THREE.MeshStandardMaterial({
      color: 0x3a3f42,
      emissive: new THREE.Color("#FF5A2A"),
      emissiveIntensity: 0,
      roughness: 0.55,
      metalness: 0.72,
    });
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(dims.wheelRadius * 0.58, dims.wheelRadius * 0.58, 0.035, 20),
      discMaterial,
    );
    disc.rotation.z = Math.PI / 2;
    wheel.add(tyre, rim, caliper, disc);
    pivot.add(wheel);
    group.add(pivot);
    wheels.push({
      pivot,
      wheel,
      steer: 0,
      spin: 0,
      isFront,
      contact: new THREE.Vector3(x, 0, z),
      suspensionOffset: 0,
      heat: 0,
      discMaterial,
    });
  }

  // Lights
  const headlightMaterial = new THREE.MeshStandardMaterial({
    color: 0xfff3dd,
    emissive: new THREE.Color("#FFE6B8"),
    emissiveIntensity: 0.25,
    roughness: 0.18,
    metalness: 0.1,
  });
  const taillightMaterial = new THREE.MeshStandardMaterial({
    color: 0x6e1410,
    emissive: new THREE.Color("#FF3B2F"),
    emissiveIntensity: 0.28,
    roughness: 0.3,
    metalness: 0.1,
  });
  const glowMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd9a0,
    transparent: true,
    opacity: 0.26,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const beamMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd9a8,
    transparent: true,
    opacity: 0.06,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Indicators are split left/right so each corner flashes on its own.
  const indicatorLeftMaterial = new THREE.MeshStandardMaterial({
    color: 0x5a3a12,
    emissive: new THREE.Color("#FFB25C"),
    emissiveIntensity: 0,
    roughness: 0.3,
    metalness: 0.12,
  });
  const indicatorRightMaterial = indicatorLeftMaterial.clone();
  const reverseMaterial = new THREE.MeshStandardMaterial({
    color: 0x2a2f31,
    emissive: new THREE.Color("#EAF2FF"),
    emissiveIntensity: 0,
    roughness: 0.25,
    metalness: 0.12,
  });

  for (const side of [-1, 1]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.17, 0.1), headlightMaterial);
    lamp.position.set(side * (dims.width / 2 - 0.36), dims.beltline * 0.72, dims.length / 2 - 0.03);
    lamp.rotation.x = -0.08;
    group.add(lamp);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.1), glowMaterial);
    glow.position.set(side * (dims.width / 2 - 0.36), dims.beltline * 0.72, dims.length / 2 + 0.08);
    group.add(glow);
    const beam = new THREE.Mesh(new THREE.ConeGeometry(0.9, 8.6, 20, 1, true), beamMaterial);
    // ConeGeometry's apex sits at the lamp while its wider base opens along the car's +Z front.
    beam.rotation.x = -Math.PI / 2;
    beam.position.set(side * (dims.width / 2 - 0.36), dims.beltline * 0.72 - 0.15, dims.length / 2 + 4.3);
    group.add(beam);
    beamMeshes.push(beam);

    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.09), taillightMaterial);
    tail.position.set(side * (dims.width / 2 - 0.32), dims.beltline * 0.86, -dims.length / 2 + 0.02);
    group.add(tail);

    const indicatorMaterial = side < 0 ? indicatorLeftMaterial : indicatorRightMaterial;
    const frontIndicator = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.1, 0.08), indicatorMaterial);
    frontIndicator.position.set(side * (dims.width / 2 - 0.09), dims.beltline * 0.72, dims.length / 2 - 0.05);
    group.add(frontIndicator);
    const rearIndicator = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.11, 0.08), indicatorMaterial);
    rearIndicator.position.set(side * (dims.width / 2 - 0.1), dims.beltline * 0.86, -dims.length / 2 + 0.04);
    group.add(rearIndicator);
    const reverseLamp = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 0.08), reverseMaterial);
    reverseLamp.position.set(side * (dims.width / 2 - 0.34), dims.beltline * 0.72, -dims.length / 2 + 0.04);
    group.add(reverseLamp);

    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.08), trimMaterial);
    mirror.position.set(side * (dims.width / 2 + 0.02), dims.beltline + 0.06, dims.length / 2 - 1.62);
    group.add(mirror);
    const mirrorArm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.13, 6), trimMaterial);
    mirrorArm.position.set(side * (dims.width / 2 - 0.06), dims.beltline + 0.04, dims.length / 2 - 1.62);
    mirrorArm.rotation.z = Math.PI / 2;
    group.add(mirrorArm);
  }

  const grille = new THREE.Mesh(new THREE.BoxGeometry(dims.width * 0.52, 0.16, 0.08), trimMaterial);
  grille.position.set(0, 0.5, dims.length / 2 - 0.02);
  group.add(grille);
  for (const side of [-1, 1]) {
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.16, 12), trimMaterial);
    exhaust.position.set(side * 0.34, 0.32, -dims.length / 2 + 0.04);
    exhaust.rotation.x = Math.PI / 2;
    group.add(exhaust);
  }

  if (spec.silhouette === "gt") {
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(dims.width * 0.82, 0.045, 0.3), trimMaterial);
    spoiler.position.set(0, dims.beltline + 0.22, -dims.length / 2 + 0.14);
    spoiler.rotation.x = -0.16;
    spoiler.castShadow = true;
    group.add(spoiler);
    for (const side of [-1, 1]) {
      const stay = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.2, 0.16), trimMaterial);
      stay.position.set(side * (dims.width / 2 - 0.3), dims.beltline + 0.11, -dims.length / 2 + 0.16);
      group.add(stay);
    }
  }
  if (spec.silhouette === "suv") {
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, dims.length * 0.34, 8), trimMaterial);
      rail.rotation.x = Math.PI / 2;
      rail.position.set(side * (dims.width / 2 - 0.32), dims.roof + 0.07, -dims.length * 0.05);
      group.add(rail);
    }
    const bullbar = new THREE.Mesh(new THREE.BoxGeometry(dims.width * 0.72, 0.11, 0.1), trimMaterial);
    bullbar.position.set(0, 0.72, dims.length / 2 + 0.06);
    group.add(bullbar);
    const snorkel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 1.15, 10), trimMaterial);
    snorkel.position.set(dims.width / 2 - 0.2, dims.beltline + 0.16, dims.length / 2 - 1.5);
    group.add(snorkel);
  }

  /* ---- Cabin ---------------------------------------------------- */
  const interior = new THREE.Group();
  interior.name = "interior";
  const seatZ = dims.length / 2 - 2.16;
  const cabin = createCabinMaterials();
  const dashMat: THREE.MeshStandardMaterial = cabin.vinyl;
  const fabricMat: THREE.MeshStandardMaterial = cabin.leather;

  const dash = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.24, 0.28, 0.66), dashMat);
  dash.position.set(0, dims.beltline + 0.02, dims.length / 2 - 1.28);
  interior.add(dash);

  const dashTop = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.16, 0.11, 0.82), dashMat);
  dashTop.position.set(0, dims.beltline + 0.16, dims.length / 2 - 1.34);
  dashTop.rotation.x = -0.12;
  interior.add(dashTop);

  const console = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.36, 1.5), dashMat);
  console.position.set(0, dims.beltline - 0.16, seatZ + 0.5);
  interior.add(console);

  const screenCanvas = document.createElement("canvas");
  screenCanvas.width = 320;
  screenCanvas.height = 160;
  const screenCtx = screenCanvas.getContext("2d")!;
  const screenTexture = new THREE.CanvasTexture(screenCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.36, 0.21),
    new THREE.MeshBasicMaterial({ map: screenTexture, toneMapped: false, transparent: true, opacity: 0.95 }),
  );
  screen.position.set(0, dims.beltline + 0.16, dims.length / 2 - 1.62);
  screen.rotation.x = -0.16;
  interior.add(screen);

  const roofLining = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.3, 0.05, dims.length * 0.5), fabricMat);
  roofLining.position.set(0, dims.roof - 0.09, seatZ + 0.1);
  interior.add(roofLining);

  for (const side of [-1, 1]) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.52, dims.length * 0.42), fabricMat);
    door.position.set(side * (dims.width / 2 - 0.18), dims.beltline - 0.16, seatZ + 0.2);
    interior.add(door);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.2), trimMaterial);
    handle.position.set(side * (dims.width / 2 - 0.26), dims.beltline - 0.02, seatZ + 0.44);
    interior.add(handle);
    const seatBack = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.66, 0.16), fabricMat);
    seatBack.position.set(side * 0.36, dims.beltline - 0.06, seatZ - 0.3);
    seatBack.rotation.x = -0.13;
    interior.add(seatBack);
    const seatBase = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.52), fabricMat);
    seatBase.position.set(side * 0.36, dims.beltline - 0.42, seatZ - 0.1);
    interior.add(seatBase);
    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.12), fabricMat);
    headrest.position.set(side * 0.36, dims.beltline + 0.36, seatZ - 0.38);
    interior.add(headrest);
  }

  // Swinging doors — they open while an occupant changes seat.
  const doorPivots: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * (dims.width / 2 - 0.12), dims.beltline - 0.08, seatZ + 1.05);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.58, 1.02), fabricMat);
    panel.position.set(0, 0, -0.51);
    panel.castShadow = true;
    pivot.add(panel);
    interior.add(pivot);
    doorPivots.push(pivot);
  }

  // Stitched seams — dash brow, seat edges and door tops.
  const dashSeam = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.55, 0.012, 0.032), cabin.stitch);
  dashSeam.position.set(0, dims.beltline + 0.19, seatZ + 1.02);
  interior.add(dashSeam);
  for (const side of [-1, 1]) {
    const seatSeam = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.012, 0.028), cabin.stitch);
    seatSeam.position.set(side * 0.36, dims.beltline + 0.012, seatZ - 0.32);
    interior.add(seatSeam);
    const doorSeam = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.012, dims.length * 0.3), cabin.stitch);
    doorSeam.position.set(side * (dims.width / 2 - 0.22), dims.beltline + 0.08, seatZ + 0.12);
    interior.add(doorSeam);
  }

  // Ambient light strip — follows the AutoMate colour, breathes slowly.
  for (const side of [-1, 1]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.03, dims.length * 0.32), cabin.ambient);
    strip.position.set(side * (dims.width / 2 - 0.235), dims.beltline - 0.03, seatZ + 0.12);
    interior.add(strip);
  }
  const dashStrip = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.62, 0.028, 0.018), cabin.ambient);
  dashStrip.position.set(0, dims.beltline - 0.035, seatZ + 0.98);
  interior.add(dashStrip);

  const rearBench = new THREE.Mesh(new THREE.BoxGeometry(dims.width - 0.5, 0.5, 0.42), fabricMat);
  rearBench.position.set(0, dims.beltline - 0.14, seatZ - 1.18);
  interior.add(rearBench);

  const mirrorMaterial = new THREE.MeshBasicMaterial({ color: 0x12181a, toneMapped: false });
  const rearView = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.115), mirrorMaterial);
  rearView.position.set(0, dims.roof - 0.21, seatZ + 0.6);
  rearView.rotation.y = Math.PI;
  interior.add(rearView);

  // Steering wheel
  const steeringWheel = new THREE.Group();
  const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.192, 0.026, 12, 32), new THREE.MeshStandardMaterial({ color: 0x1a1e20, roughness: 0.62, metalness: 0.2 }));
  steeringWheel.add(wheelRim);
  for (let i = 0; i < 3; i++) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.175, 0.022), new THREE.MeshStandardMaterial({ color: 0x2c3234, metalness: 0.55, roughness: 0.4 }));
    spoke.position.set(0, 0.088, 0);
    spoke.rotation.z = (i / 3) * Math.PI * 2 + Math.PI / 2;
    spoke.geometry.translate(0, -0.088, 0);
    spoke.position.set(0, 0, 0);
    steeringWheel.add(spoke);
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.05, 18), new THREE.MeshStandardMaterial({ color: 0x22282a, roughness: 0.5, metalness: 0.4 }));
  hub.rotation.x = Math.PI / 2;
  steeringWheel.add(hub);
  steeringWheel.position.set(-0.36, dims.beltline + 0.115, dims.length / 2 - 1.82);
  steeringWheel.rotation.x = -0.42;
  interior.add(steeringWheel);

  const binnacle = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.22, 0.1), dashMat);
  binnacle.position.set(-0.36, dims.beltline + 0.18, dims.length / 2 - 1.96);
  binnacle.rotation.x = -0.34;
  interior.add(binnacle);

  const gauges = new GaugeCluster();
  const gaugeFace = new THREE.Mesh(new THREE.PlaneGeometry(0.47, 0.2), new THREE.MeshBasicMaterial({ map: gauges.texture, toneMapped: false }));
  gaugeFace.position.set(-0.36, dims.beltline + 0.185, dims.length / 2 - 1.905);
  gaugeFace.rotation.x = -0.34;
  interior.add(gaugeFace);

  // Gear lever
  const gearLever = new THREE.Group();
  const leverStick = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.021, 0.24, 10), trimMaterial);
  leverStick.position.y = 0.12;
  const leverKnob = new THREE.Mesh(new THREE.SphereGeometry(0.043, 14, 10), new THREE.MeshStandardMaterial({ color: 0x1d2224, roughness: 0.35, metalness: 0.3 }));
  leverKnob.position.y = 0.25;
  gearLever.add(leverStick, leverKnob);
  gearLever.position.set(0.02, dims.beltline - 0.06, seatZ + 0.36);
  interior.add(gearLever);

  const cabinLight = new THREE.PointLight(0xffb877, 0.0, 3.2, 2);
  cabinLight.position.set(0, dims.roof - 0.16, dims.length / 2 - 2.6);
  interior.add(cabinLight);

  const avatarRig = buildAvatar(avatar, new THREE.Vector3(-0.36, 0, 0));
  avatarRig.group.position.set(-0.36, dims.beltline - 0.98, seatZ);
  interior.add(avatarRig.group);

  // Picked-up travellers get their own rig in their own seat.
  const occupants: AvatarRig[] = [];
  const seatY = dims.beltline - 0.98;

  group.add(interior);

  let mediaTitle: string | null = null;
  let mediaPlaying = false;
  let lastScreenDraw = 0;

  const drawScreen = (clock: string, speedKmh: number) => {
    const w = screenCanvas.width;
    const h = screenCanvas.height;
    screenCtx.fillStyle = "#0B141B";
    screenCtx.fillRect(0, 0, w, h);
    const grad = screenCtx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(255,178,92,0.16)");
    grad.addColorStop(1, "rgba(255,178,92,0)");
    screenCtx.fillStyle = grad;
    screenCtx.fillRect(0, 0, w, h);

    screenCtx.fillStyle = "#FFB25C";
    screenCtx.font = "600 13px 'IBM Plex Mono', monospace";
    screenCtx.fillText("MERIDIAN · CARSYNC", 16, 30);

    screenCtx.fillStyle = "#E8E2D4";
    screenCtx.font = "500 17px 'IBM Plex Sans', sans-serif";
    const title = mediaTitle ?? "No media — tune the radio";
    const words = title.split(" ");
    let line = "";
    let y = 66;
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (screenCtx.measureText(test).width > w - 32) {
        screenCtx.fillText(line, 16, y);
        line = word;
        y += 22;
        if (y > 104) break;
      } else {
        line = test;
      }
    }
    screenCtx.fillText(line.slice(0, 34), 16, y);

    screenCtx.fillStyle = mediaPlaying ? "#2FA97F" : "#8B9A94";
    screenCtx.font = "600 11px 'IBM Plex Mono', monospace";
    screenCtx.fillText(mediaPlaying ? "▶ PLAYING · SYNCED" : "❚❚ PAUSED", 16, h - 34);

    screenCtx.textAlign = "right";
    screenCtx.fillStyle = "#FFE0B6";
    screenCtx.fillText(`${Math.round(speedKmh)} KM/H`, w - 16, h - 34);
    screenCtx.fillStyle = "rgba(232,226,212,0.55)";
    screenCtx.fillText(clock, w - 16, 30);
    screenCtx.textAlign = "left";
    screenTexture.needsUpdate = true;
  };
  drawScreen("--:--", 0);

  const model: VehicleModel = {
    group,
    wheels,
    steeringWheel,
    gearLever,
    gauges,
    avatar: avatarRig,
    headlightMaterial,
    taillightMaterial,
    glowMaterial,
    cabinLight,
    setPaint: (hex) => {
      paintMaterial.color.set(hex);
    },
    setCabinColor: (hex) => {
      cabin.setAmbient(hex, 1.15);
      cabinLight.color.set(hex);
      cabinLight.intensity = 1.7;
    },
    setMedia: (title, playing) => {
      mediaTitle = title;
      mediaPlaying = playing;
      drawScreen("--:--", 0);
    },
    setLights: (on) => {
      headlightMaterial.emissiveIntensity = on ? 2.6 : 0.22;
      glowMaterial.opacity = on ? 0.32 : 0.05;
      beamMaterial.opacity = on ? 0.16 : 0.015;
      taillightMaterial.emissiveIntensity = on ? 1.5 : 0.3;
      cabinLight.intensity = on ? 1.4 : 0.35;
    },
    setBrake: (amount) => {
      taillightMaterial.emissiveIntensity = 0.5 + amount * 3.6;
    },
    applyLights: (levels) => {
      indicatorLeftMaterial.emissiveIntensity = levels.leftIndicator * 3.4;
      indicatorRightMaterial.emissiveIntensity = levels.rightIndicator * 3.4;
      reverseMaterial.emissiveIntensity = levels.reverse * 2.6;
      if (levels.brake > 0.02) {
        taillightMaterial.emissiveIntensity = 0.5 + levels.brake * 3.6;
      }
    },
    setMirrorTexture: (texture) => {
      mirrorMaterial.map = texture;
      mirrorMaterial.color.set(texture ? 0xffffff : 0x12181a);
      mirrorMaterial.needsUpdate = true;
    },
    setDoorOpen: (amount) => {
      const open = Math.max(0, Math.min(1, amount));
      doorPivots.forEach((pivot, index) => {
        pivot.rotation.y = (index === 0 ? -1 : 1) * open * 0.92;
      });
    },
    addOccupant: (spec, seatIndex) => {
      const seat = SEAT_POSITIONS[seatIndex] ?? SEAT_POSITIONS[1];
      const rig = buildAvatar(spec, new THREE.Vector3(seat.x, 0, 0));
      rig.group.position.set(seat.x, seatY, seatZ + seat.z);
      interior.add(rig.group);
      occupants.push(rig);
      return rig;
    },
    removeOccupant: (rig) => {
      const index = occupants.indexOf(rig);
      if (index < 0) return;
      occupants.splice(index, 1);
      interior.remove(rig.group);
      rig.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
    },
    setBeamScatter: (lengthM, opacity) => {
      const length = Math.max(0, lengthM);
      beamMaterial.opacity = length > 0 ? Math.max(0.02, opacity) : 0.015;
      const stretch = Math.max(0.12, length / 8.6);
      for (const mesh of beamMeshes) mesh.scale.y = stretch;
    },
    setIndicators: (mode) => {
      model._indicatorMode = mode;
    },
    _indicatorMode: 0,
    update: (dt, state) => {
      const energy = brakeEnergy(state.brake ?? 0, state.speedKmh);
      const steeringInput = THREE.MathUtils.clamp(state.steering, -1, 1);
      for (const w of wheels) {
        w.heat = discTemperature(w.heat, energy, state.speedKmh, dt);
        w.discMaterial.emissiveIntensity = w.heat * 2.8;
        w.spin += (state.speedKmh / 3.6 / dims.wheelRadius) * dt;
        w.wheel.rotation.x = w.spin;
        const targetSteer = w.isFront ? steeringInput * 0.56 : 0;
        w.steer += (targetSteer - w.steer) * (1 - Math.exp(-dt * 12));
        w.pivot.rotation.y = w.steer;
        w.pivot.position.y = dims.wheelRadius + w.suspensionOffset;
      }
      steeringWheel.rotation.z = -steeringInput * 2.35;
      gearLever.rotation.x = -0.12 * Math.sin(state.gear * 1.1);
      avatarRig.setSteeringGrip(-steeringInput * 2.35);
      avatarRig.update(dt);
      for (const rig of occupants) rig.update(dt);
      if (model._indicatorMode === 2) {
        const on = Math.floor(Date.now() / 420) % 2 === 0;
        taillightMaterial.emissiveIntensity = on ? 3.4 : 0.55;
      }
      if (performance.now() - lastScreenDraw > 240) {
        lastScreenDraw = performance.now();
        drawScreen(state.clock, state.speedKmh);
      }
      gauges.draw({
        speedKmh: state.speedKmh,
        rpm: state.rpm,
        redline: state.redline,
        gear: state.gear,
        clock: state.clock,
        lights: state.speedKmh >= 0 && headlightMaterial.emissiveIntensity > 1,
        indicators: model._indicatorMode,
        fuel: state.fuel,
        range: state.range,
        backlight: state.backlight ?? 1,
        selfTest: state.selfTest ?? 0,
      });
    },
    dispose: () => {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
      occupants.length = 0;
      gauges.dispose();
      screenTexture.dispose();
      cabin.dispose();
    },
  };

  return model;
}
