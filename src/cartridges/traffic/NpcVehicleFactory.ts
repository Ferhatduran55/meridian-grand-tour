/**
 * Fieldform NPC traffic cartridge.
 * Ultra-low-poly, exterior-only traffic vehicles for crowd scenes.
 *
 * - Zero interior: no cabin, seats, dashboard, steering wheel, or driver silhouette.
 * - Zero transparency: every material is opaque; windows are solid dark charcoal glass.
 * - No steering pivots: wheels roll around the X axis only (forward = -Z).
 * - 1 unit = 1 meter, Y-up. Triangle budget ~800-1,800 per vehicle.
 * - Self-contained: imports only `three`. No renderer, network, or external assets.
 */
import * as THREE from 'three';
import type {
  BuiltNpcAsset as MasterBuiltNpcAsset,
  FloatingOriginDelta,
  NpcArchetypeId,
  NpcVehicleState,
  TrafficLaneSpline,
} from '@/contracts';
import { EventBus } from '@/core/EventBus';
import {
  cloneGLBScene,
  loadCachedGLB,
  NPC_VEHICLE_GLB_URLS,
} from '@/core/ModelAssetLoader';

export type NpcArchetype = 'compact' | 'taxi' | 'van' | 'bus' | 'truck';

export interface NpcTelemetryVisuals {
  wheelSpinDelta: number; // radians per frame (X-axis forward roll only)
  braking: boolean;
  headlights: boolean;
  turnSignal: 'none' | 'left' | 'right' | 'hazard';
}

export interface BuiltNpcAsset {
  root: THREE.Group;
  boundingBox: { width: number; height: number; length: number };
  wheels: THREE.Object3D[];
  setPaintColor: (hex: string) => void;
  updateVisuals: (state: NpcTelemetryVisuals, elapsedTime: number) => void;
  dispose: () => void;
}

type P = [number, number, number];
type Profile = [number, number];
type Corner = 'fl' | 'fr' | 'rl' | 'rr';

const PI = Math.PI;
const corners: Corner[] = ['fl', 'fr', 'rl', 'rr'];

function group(parent: THREE.Object3D, name: string) {
  const g = new THREE.Group();
  g.name = name;
  parent.add(g);
  return g;
}

function box(parent: THREE.Object3D, size: P, p: P, mat: THREE.Material, name = '') {
  const m = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), mat);
  m.name = name;
  m.position.set(p[0], p[1], p[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function quad(parent: THREE.Object3D, pts: [P, P, P, P], mat: THREE.Material, name = '') {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...pts[0], ...pts[1], ...pts[2], ...pts[3]], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.name = name;
  parent.add(m);
  return m;
}

/**
 * Closed silhouette slab. The profile is the (z, y) outline traced from the
 * front bottom, along the top to the rear bottom, then back along the floor
 * (through the wheel arches) to close. One extrusion yields a fully solid
 * low-poly body: side caps, nose, tail, roof and floor.
 */
function slab(
  parent: THREE.Object3D,
  points: Profile[],
  x: number,
  depth: number,
  mat: THREE.Material,
  bevel: number,
  name = 'body',
) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelSegments: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    steps: 1,
    curveSegments: 4,
  });
  g.rotateY(-PI / 2);
  const m = new THREE.Mesh(g, mat);
  m.name = name;
  m.position.x = x;
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Append wheel-arch arcs (rear to front) to the floor path of an outline. */
function arches(outline: Profile[], axleZs: number[], r: number, sill: number) {
  const R = r + 0.05;
  for (const z of axleZs) {
    const angle = Math.asin(THREE.MathUtils.clamp((sill - r) / R, -0.95, 0.95));
    for (let i = 0; i <= 8; i++) {
      const t = angle + (PI - 2 * angle) * (i / 8);
      outline.push([z + Math.cos(t) * R, r + Math.sin(t) * R]);
    }
  }
}

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('NpcVehicleFactory requires a Canvas 2D context.');
  draw(ctx);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 2;
  return map;
}

function makeWheel(
  parent: THREE.Object3D,
  name: string,
  r: number,
  width: number,
  x: number,
  z: number,
  tireMat: THREE.Material,
  rimMat: THREE.Material,
) {
  const wheel = group(parent, name);
  const tire = new THREE.CylinderGeometry(r, r, width, 10);
  tire.rotateZ(PI / 2);
  const rim = new THREE.CylinderGeometry(r * 0.56, r * 0.56, width * 0.45, 10);
  rim.rotateZ(PI / 2);
  const tm = new THREE.Mesh(tire, tireMat);
  tm.castShadow = true;
  wheel.add(tm);
  const rm = new THREE.Mesh(rim, rimMat);
  rm.castShadow = true;
  wheel.add(rm);
  wheel.position.set(x, r, z);
  return wheel;
}

const spec = {
  compact: { color: '#5f8291', bbox: { width: 1.86, height: 1.55, length: 3.86 } },
  taxi: { color: '#e8c14d', bbox: { width: 1.92, height: 1.66, length: 4.66 } },
  van: { color: '#c9cdc5', bbox: { width: 2.08, height: 2.1, length: 5.18 } },
  bus: { color: '#3e7d6b', bbox: { width: 2.62, height: 3.36, length: 11.42 } },
  truck: { color: '#b2543a', bbox: { width: 2.62, height: 3.4, length: 8.66 } },
} as const;

export function createNpcVehicleAsset(archetype: NpcArchetype, paintHex?: string): BuiltNpcAsset {
  const s = spec[archetype];
  if (!s) throw new RangeError(`Unknown NPC archetype: ${archetype}`);
  const root = new THREE.Group();
  root.name = `${archetype}_npc`;
  root.userData = {
    archetype,
    kind: 'npc-traffic',
    units: 'meters',
    up: '+Y',
    forward: '-Z',
    boundingBox: { ...s.bbox },
  };

  const wheelGroup = group(root, 'wheels');
  const lights = group(root, 'lights');
  const headlights = group(lights, 'headlights');
  const taillights = group(lights, 'taillights');
  const brakeLights = group(lights, 'brake_lights');
  const signals = group(lights, 'turn_signals');
  const signalMats = {} as Record<Corner, THREE.MeshStandardMaterial>;
  const signalParts = {} as Record<Corner, THREE.Group>;
  for (const c of corners) {
    signalMats[c] = new THREE.MeshStandardMaterial({ color: '#d98d36', roughness: 0.3 });
    signalMats[c].name = `amber_${c}`;
    signalMats[c].emissive.set('#ff9a16');
    signalMats[c].emissiveIntensity = 0.05;
    signalParts[c] = group(signals, c);
  }

  const paint = new THREE.MeshStandardMaterial({ color: paintHex ?? s.color, metalness: 0.5, roughness: 0.42 });
  paint.name = 'metallic_paint';
  const glass = new THREE.MeshStandardMaterial({ color: '#141820', roughness: 0.15, metalness: 0.6 });
  glass.name = 'solid_windows';
  const dark = new THREE.MeshStandardMaterial({ color: '#1a1e1d', roughness: 0.85 });
  dark.name = 'rubber_trims';
  const steel = new THREE.MeshStandardMaterial({ color: '#a7aaa4', roughness: 0.4, metalness: 0.7 });
  steel.name = 'body_steel';
  const cream = new THREE.MeshStandardMaterial({ color: '#d8d5c6', roughness: 0.6 });
  cream.name = 'service_grey';
  const tireMat = new THREE.MeshStandardMaterial({ color: '#242726', roughness: 0.95 });
  tireMat.name = 'tire_rubber';
  const rimMat = new THREE.MeshStandardMaterial({ color: '#9fa39f', roughness: 0.35, metalness: 0.75 });
  rimMat.name = 'wheel_rim';
  const headMat = new THREE.MeshStandardMaterial({ color: '#dfe6d8', roughness: 0.3 });
  headMat.name = 'headlamp_glass';
  headMat.emissive.set('#fff2cb');
  headMat.emissiveIntensity = 0.08;
  const tailMat = new THREE.MeshStandardMaterial({ color: '#7e2018', roughness: 0.3 });
  tailMat.name = 'red_tail_lens';
  tailMat.emissive.set('#ff2c18');
  tailMat.emissiveIntensity = 0.06;
  const brakeMat = new THREE.MeshStandardMaterial({ color: '#6e1c15', roughness: 0.3 });
  brakeMat.name = 'brake_lens';
  brakeMat.emissive.set('#ff2415');
  brakeMat.emissiveIntensity = 0.04;

  let signMat: THREE.MeshStandardMaterial | null = null;
  let routeMat: THREE.MeshStandardMaterial | null = null;
  const wheels: THREE.Object3D[] = [];

  const lamp = (parent: THREE.Object3D, size: P, p: P, mat: THREE.Material) => box(parent, size, p, mat);

  if (archetype === 'compact' || archetype === 'taxi') {
    // One solid extruded slab: the 3-box / hatchback silhouette lives in the
    // profile, so the body has zero interior gaps to light through.
    const taxi = archetype === 'taxi';
    const r = taxi ? 0.315 : 0.3;
    const tireW = taxi ? 0.2 : 0.19;
    const axleF = taxi ? -1.32 : -1.14;
    const axleR = taxi ? 1.34 : 1.08;
    const sill = 0.35;
    const depth = taxi ? 1.68 : 1.56;
    const sideFace = depth / 2 + 0.015;
    const top: Profile[] = taxi
      ? [
          [-2.26, 0.64], [-2.08, 0.74], [-1.32, 0.98], [-0.64, 1.02], [-0.2, 1.45],
          [0.72, 1.45], [1.16, 1.04], [1.78, 1.03], [2.2, 1.0], [2.26, 0.8],
        ]
      : [
          [-1.86, 0.62], [-1.7, 0.72], [-1.14, 0.95], [-0.52, 0.99], [-0.08, 1.42],
          [0.45, 1.42], [1.02, 1.385], [1.72, 1.18], [1.86, 1.02],
        ];
    const outline: Profile[] = [];
    outline.push(taxi ? [-2.24, 0.46] : [-1.84, 0.46]);
    outline.push(...top);
    outline.push(taxi ? [2.24, 0.46] : [1.84, 0.46]);
    arches(outline, [axleR, axleF], r, sill);
    outline.push(taxi ? [-2.24, 0.38] : [-1.84, 0.38]);
    slab(root, outline, depth / 2, depth, paint, 0.015, 'body_shell');
    // Sloped glass panels sit on the profile's windshield / tail line.
    const windshield = box(root, [depth - 0.3, 0.03, 0.68], [0, 1.24, taxi ? -0.42 : -0.44], glass, 'windshield');
    windshield.rotation.x = taxi ? -0.75 : -0.72;
    const rearGlass = box(root, [depth - 0.34, 0.03, taxi ? 0.62 : 0.82], [0, taxi ? 1.24 : 1.27, taxi ? 0.95 : 1.38], glass, taxi ? 'rear_window' : 'hatch_window');
    rearGlass.rotation.x = taxi ? 0.72 : 0.31;
    for (const side of [-1, 1]) {
      const x = side * (sideFace + 0.004);
      quad(root, [[x, 1.05, taxi ? -0.62 : -0.48], [x, 1.05, taxi ? -0.05 : 0.04], [x, 1.4, taxi ? -0.05 : 0.04], [x, 1.4, taxi ? -0.62 : -0.48]], glass, 'side_window_front');
      quad(root, [[x, 1.05, taxi ? 0.03 : 0.1], [x, 1.05, taxi ? 0.7 : 0.94], [x, 1.38, taxi ? 0.7 : 0.94], [x, 1.38, taxi ? 0.03 : 0.1]], glass, 'side_window_rear');
    }
    if (taxi) {
      const signMap = canvasTexture(128, 64, (c) => {
        c.fillStyle = '#f4f1e0';
        c.fillRect(0, 0, 128, 64);
        c.fillStyle = '#191d1c';
        c.font = 'bold 40px Arial';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText('TAXI', 64, 34);
      });
      signMat = new THREE.MeshStandardMaterial({ map: signMap, roughness: 0.5 });
      signMat.name = 'taxi_sign';
      signMat.emissive.set('#fff6dd');
      signMat.emissiveMap = signMap;
      signMat.emissiveIntensity = 1.0;
      box(lights, [0.34, 0.11, 0.11], [0, 1.535, 0.1], signMat, 'roof_sign');
      const checkerMap = canvasTexture(512, 32, (c) => {
        c.fillStyle = '#f0eee0';
        c.fillRect(0, 0, 512, 32);
        c.fillStyle = '#20262a';
        for (let i = 0; i < 16; i++) for (const row of [0, 1]) if ((i + row) % 2 === 0) c.fillRect(i * 32, row * 16, 32, 16);
      });
      const checkerMat = new THREE.MeshStandardMaterial({ map: checkerMap, roughness: 0.45 });
      checkerMat.name = 'fare_checker';
      for (const side of [-1, 1]) box(root, [0.016, 0.17, 3.9], [side * (sideFace + 0.006), 0.8, 0], checkerMat, 'fare_stripe');
      lamp(headlights, [0.3, 0.12, 0.05], [-0.58, 0.72, -2.278], headMat);
      lamp(headlights, [0.3, 0.12, 0.05], [0.58, 0.72, -2.278], headMat);
      box(lights, [0.74, 0.16, 0.03], [0, 0.55, -2.278], dark, 'front_grille');
      lamp(taillights, [0.28, 0.1, 0.04], [-0.56, 1.06, 2.278], tailMat);
      lamp(taillights, [0.28, 0.1, 0.04], [0.56, 1.06, 2.278], tailMat);
      lamp(brakeLights, [0.18, 0.06, 0.04], [-0.56, 0.93, 2.278], brakeMat);
      lamp(brakeLights, [0.18, 0.06, 0.04], [0.56, 0.93, 2.278], brakeMat);
      lamp(signalParts.fl, [0.13, 0.07, 0.03], [-0.76, 0.72, -2.278], signalMats.fl);
      lamp(signalParts.fr, [0.13, 0.07, 0.03], [0.76, 0.72, -2.278], signalMats.fr);
      lamp(signalParts.rl, [0.11, 0.06, 0.03], [-0.75, 1.06, 2.278], signalMats.rl);
      lamp(signalParts.rr, [0.11, 0.06, 0.03], [0.75, 1.06, 2.278], signalMats.rr);
      box(root, [1.68, 0.2, 0.1], [0, 0.3, -2.255], dark, 'front_bumper');
      box(root, [1.68, 0.18, 0.09], [0, 0.3, 2.255], dark, 'rear_bumper');
      box(root, [0.11, 0.09, 0.1], [-0.915, 1.12, -0.56], paint, 'mirror_left');
      box(root, [0.11, 0.09, 0.1], [0.915, 1.12, -0.56], paint, 'mirror_right');
      box(root, [1.6, 0.09, 4.2], [0, 0.34, 0], dark, 'rocker_skirt');
      box(root, [0.34, 0.1, 0.02], [0, 0.44, 2.285], steel, 'license_plate');
      box(root, [0.09, 0.05, 0.1], [0.45, 0.24, 2.27], dark, 'exhaust_pipe');
      for (const [fx, fz] of [[-0.86, axleF], [0.86, axleF], [-0.86, axleR], [0.86, axleR]] as const) {
        box(root, [0.06, 0.1, 0.62], [fx, 0.66, fz], dark, 'fender_flare');
      }
      for (const side of [-1, 1]) box(root, [0.02, 0.05, 0.12], [side * (sideFace + 0.004), 0.98, -0.01], steel, 'door_handle');
    } else {
      lamp(headlights, [0.3, 0.11, 0.05], [-0.55, 0.7, -1.878], headMat);
      lamp(headlights, [0.3, 0.11, 0.05], [0.55, 0.7, -1.878], headMat);
      box(lights, [0.66, 0.14, 0.03], [0, 0.52, -1.878], dark, 'front_grille');
      lamp(taillights, [0.26, 0.1, 0.04], [-0.56, 1.12, 1.878], tailMat);
      lamp(taillights, [0.26, 0.1, 0.04], [0.56, 1.12, 1.878], tailMat);
      lamp(brakeLights, [0.16, 0.06, 0.04], [-0.56, 0.97, 1.878], brakeMat);
      lamp(brakeLights, [0.16, 0.06, 0.04], [0.56, 0.97, 1.878], brakeMat);
      lamp(signalParts.fl, [0.13, 0.07, 0.03], [-0.74, 0.7, -1.878], signalMats.fl);
      lamp(signalParts.fr, [0.13, 0.07, 0.03], [0.74, 0.7, -1.878], signalMats.fr);
      lamp(signalParts.rl, [0.12, 0.06, 0.03], [-0.76, 1.12, 1.878], signalMats.rl);
      lamp(signalParts.rr, [0.12, 0.06, 0.03], [0.76, 1.12, 1.878], signalMats.rr);
      box(root, [1.6, 0.2, 0.1], [0, 0.3, -1.845], dark, 'front_bumper');
      box(root, [1.6, 0.18, 0.09], [0, 0.3, 1.845], dark, 'rear_bumper');
      box(root, [0.11, 0.09, 0.1], [-0.855, 1.08, -0.4], paint, 'mirror_left');
      box(root, [0.11, 0.09, 0.1], [0.855, 1.08, -0.4], paint, 'mirror_right');
      box(root, [1.5, 0.09, 3.3], [0, 0.34, 0], dark, 'rocker_skirt');
      box(root, [0.34, 0.1, 0.02], [0, 0.44, 1.885], steel, 'license_plate');
      box(root, [0.09, 0.05, 0.1], [0.45, 0.24, 1.87], dark, 'exhaust_pipe');
      for (const [fx, fz] of [[-0.86, axleF], [0.86, axleF], [-0.86, axleR], [0.86, axleR]] as const) {
        box(root, [0.06, 0.1, 0.62], [fx, 0.66, fz], dark, 'fender_flare');
      }
      for (const side of [-1, 1]) box(root, [0.02, 0.05, 0.12], [side * (sideFace + 0.004), 0.98, -0.02], steel, 'door_handle');
    }
    for (const [c, x, z] of [['fl', -1, axleF], ['fr', 1, axleF], ['rl', -1, axleR], ['rr', 1, axleR]] as const) {
      wheels.push(makeWheel(wheelGroup, `wheel_${c}`, r, tireW, x * (taxi ? 0.72 : 0.68), z, tireMat, rimMat));
    }
  } else if (archetype === 'van') {
    const r = 0.375;
    const tireW = 0.26;
    const sill = 0.42;
    const outline: Profile[] = [[-2.46, 0.46]];
    outline.push(
      [-2.5, 0.56], [-2.5, 1.08], [-2.3, 1.32], [-1.6, 1.66], [-0.9, 1.9],
      [2.1, 1.94], [2.42, 1.86], [2.5, 1.62], [2.5, 0.56], [2.46, 0.46],
    );
    arches(outline, [1.46, -1.55], r, sill);
    outline.push([-2.46, 0.4]);
    slab(root, outline, 0.88, 1.76, paint, 0.025, 'van_body');
    quad(root, [[-0.6, 1.4, -2.512], [0.6, 1.4, -2.512], [0.6, 1.84, -2.512], [-0.6, 1.84, -2.512]], glass, 'windshield');
    for (const side of [-1, 1]) {
      const x = side * 0.909;
      quad(root, [[x, 1.36, -1.82], [x, 1.36, -1.0], [x, 1.82, -1.0], [x, 1.5, -1.62]], glass, 'door_window');
    }
    box(root, [0.86, 1.3, 0.03], [-0.445, 1.15, 2.545], paint, 'cargo_door_left');
    box(root, [0.86, 1.3, 0.03], [0.445, 1.15, 2.545], paint, 'cargo_door_right');
    box(root, [0.02, 1.3, 0.035], [0, 1.15, 2.545], dark, 'door_seam');
    box(root, [0.1, 0.05, 0.02], [-0.12, 1.42, 2.565], steel, 'door_handle_left');
    box(root, [0.1, 0.05, 0.02], [0.12, 1.42, 2.565], steel, 'door_handle_right');
    for (const [hx, hy] of [[-0.885, 1.72], [-0.885, 0.62], [0.885, 1.72], [0.885, 0.62]] as const) {
      box(root, [0.03, 0.12, 0.02], [hx, hy, 2.565], dark, 'door_hinge');
    }
    lamp(headlights, [0.34, 0.14, 0.05], [-0.58, 0.95, -2.555], headMat);
    lamp(headlights, [0.34, 0.14, 0.05], [0.58, 0.95, -2.555], headMat);
    box(lights, [0.9, 0.18, 0.03], [0, 0.68, -2.555], dark, 'front_grille');
    box(root, [1.78, 0.26, 0.12], [0, 0.34, -2.505], dark, 'front_bumper');
    box(root, [1.78, 0.24, 0.12], [0, 0.34, 2.505], dark, 'rear_bumper');
    lamp(taillights, [0.3, 0.12, 0.04], [-0.7, 1.55, 2.555], tailMat);
    lamp(taillights, [0.3, 0.12, 0.04], [0.7, 1.55, 2.555], tailMat);
    lamp(brakeLights, [0.2, 0.08, 0.04], [-0.7, 1.4, 2.555], brakeMat);
    lamp(brakeLights, [0.2, 0.08, 0.04], [0.7, 1.4, 2.555], brakeMat);
    lamp(signalParts.fl, [0.12, 0.08, 0.03], [-0.8, 0.95, -2.555], signalMats.fl);
    lamp(signalParts.fr, [0.12, 0.08, 0.03], [0.8, 0.95, -2.555], signalMats.fr);
    lamp(signalParts.rl, [0.12, 0.08, 0.03], [-0.84, 1.55, 2.555], signalMats.rl);
    lamp(signalParts.rr, [0.12, 0.08, 0.03], [0.84, 1.55, 2.555], signalMats.rr);
    box(root, [0.1, 0.24, 0.1], [-0.97, 1.6, -1.8], dark, 'mirror_left');
    box(root, [0.1, 0.24, 0.1], [0.97, 1.6, -1.8], dark, 'mirror_right');
    box(root, [0.08, 0.06, 1.0], [-0.9, 0.3, -1.2], dark, 'entry_step_left');
    box(root, [0.08, 0.06, 1.0], [0.9, 0.3, -1.2], dark, 'entry_step_right');
    box(root, [0.012, 0.06, 0.3], [-0.909, 1.5, 1.85], dark, 'vent_left');
    box(root, [0.012, 0.06, 0.3], [0.909, 1.5, 1.85], dark, 'vent_right');
    box(root, [0.012, 0.16, 0.2], [-0.909, 1.05, 1.9], dark, 'fuel_door');
    box(root, [0.36, 0.12, 0.02], [0, 0.55, 2.565], steel, 'license_plate');
    box(root, [0.5, 0.02, 0.25], [-0.55, 0.4, 1.75], dark, 'mudflap_left');
    box(root, [0.5, 0.02, 0.25], [0.55, 0.4, 1.75], dark, 'mudflap_right');
    box(root, [0.06, 0.05, 4.4], [-0.5, 1.975, 0], dark, 'roof_rail_left');
    box(root, [0.06, 0.05, 4.4], [0.5, 1.975, 0], dark, 'roof_rail_right');
    for (const [c, x, z] of [['fl', -1, -1.55], ['fr', 1, -1.55], ['rl', -1, 1.46], ['rr', 1, 1.46]] as const) {
      wheels.push(makeWheel(wheelGroup, `wheel_${c}`, r, tireW, x * 0.72, z, tireMat, rimMat));
    }
  } else if (archetype === 'bus') {
    const r = 0.52;
    const tireW = 0.3;
    const sill = 0.55;
    const outline: Profile[] = [[-5.56, 0.6]];
    outline.push(
      [-5.6, 0.9], [-5.6, 1.6], [-5.3, 2.3], [-4.6, 2.78], [-3.9, 2.98],
      [4.2, 3.0], [5.2, 2.88], [5.54, 2.5], [5.6, 2.1], [5.56, 0.6],
    );
    arches(outline, [3.65, -3.55], r, sill);
    outline.push([-5.56, 0.54]);
    slab(root, outline, 1.22, 2.44, paint, 0.03, 'bus_body');
    box(root, [0.03, 0.85, 9.6], [-1.258, 2.15, -0.4], glass, 'window_band_left');
    box(root, [0.03, 0.85, 9.6], [1.258, 2.15, -0.4], glass, 'window_band_right');
    quad(root, [[-1.05, 1.6, -5.614], [1.05, 1.6, -5.614], [1.05, 2.62, -5.614], [-1.05, 2.62, -5.614]], glass, 'windshield');
    quad(root, [[-0.9, 1.5, 5.614], [0.9, 1.5, 5.614], [0.9, 2.4, 5.614], [-0.9, 2.4, 5.614]], glass, 'rear_window');
    box(root, [0.03, 1.78, 0.6], [1.258, 1.48, -2.35], glass, 'passenger_door_front');
    box(root, [0.03, 1.78, 0.6], [1.258, 1.48, -3.02], glass, 'passenger_door_rear');
    box(root, [0.02, 1.85, 0.06], [1.254, 1.48, -2.685], dark, 'door_seam');
    box(root, [0.06, 0.1, 1.3], [1.27, 0.42, -2.68], dark, 'door_threshold');
    box(root, [0.1, 0.08, 1.2], [1.27, 0.3, -2.68], dark, 'entry_step');
    box(root, [1.7, 0.16, 1.4], [0, 3.1, -1.4], cream, 'ac_pod_front');
    box(root, [1.7, 0.16, 1.4], [0, 3.1, 1.4], cream, 'ac_pod_rear');
    box(root, [2.42, 0.05, 10.3], [0, 3.0, 0], dark, 'roof_trim');
    const routeMap = canvasTexture(256, 64, (c) => {
      c.fillStyle = '#0e1210';
      c.fillRect(0, 0, 256, 64);
      c.fillStyle = '#ffd98f';
      c.font = 'bold 44px monospace';
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.fillText('14', 18, 34);
      c.font = 'bold 20px monospace';
      c.textAlign = 'right';
      c.fillText('CENTRAL', 240, 34);
    });
    routeMat = new THREE.MeshStandardMaterial({ map: routeMap, roughness: 0.4 });
    routeMat.name = 'route_sign';
    routeMat.emissive.set('#ffffff');
    routeMat.emissiveMap = routeMap;
    routeMat.emissiveIntensity = 0.55;
    box(lights, [1.4, 0.24, 0.04], [0, 2.75, -5.645], routeMat, 'route_sign');
    box(root, [0.028, 0.18, 9.4], [-1.258, 1.42, -0.4], cream, 'transit_band_left');
    box(root, [0.028, 0.18, 9.4], [1.258, 1.42, -0.4], cream, 'transit_band_right');
    box(root, [0.03, 0.14, 10.6], [-1.258, 0.48, 0], dark, 'floor_skirt_left');
    box(root, [0.03, 0.14, 10.6], [1.258, 0.48, 0], dark, 'floor_skirt_right');
    box(root, [2.44, 0.6, 0.16], [0, 0.35, -5.58], dark, 'front_bumper');
    box(root, [2.44, 0.5, 0.16], [0, 0.4, 5.58], dark, 'rear_bumper');
    lamp(headlights, [0.42, 0.16, 0.05], [-0.85, 0.85, -5.645], headMat);
    lamp(headlights, [0.42, 0.16, 0.05], [0.85, 0.85, -5.645], headMat);
    lamp(taillights, [0.4, 0.14, 0.04], [-0.95, 2.35, 5.645], tailMat);
    lamp(taillights, [0.4, 0.14, 0.04], [0.95, 2.35, 5.645], tailMat);
    lamp(brakeLights, [0.3, 0.08, 0.04], [-0.95, 2.15, 5.645], brakeMat);
    lamp(brakeLights, [0.3, 0.08, 0.04], [0.95, 2.15, 5.645], brakeMat);
    lamp(signalParts.fl, [0.14, 0.09, 0.03], [-1.1, 0.85, -5.645], signalMats.fl);
    lamp(signalParts.fr, [0.14, 0.09, 0.03], [1.1, 0.85, -5.645], signalMats.fr);
    lamp(signalParts.rl, [0.13, 0.09, 0.03], [-1.12, 2.35, 5.645], signalMats.rl);
    lamp(signalParts.rr, [0.13, 0.09, 0.03], [1.12, 2.35, 5.645], signalMats.rr);
    box(root, [0.08, 0.2, 0.08], [-1.29, 2.55, -5.35], dark, 'mirror_left');
    box(root, [0.08, 0.2, 0.08], [1.29, 2.55, -5.35], dark, 'mirror_right');
    box(root, [0.02, 0.3, 0.4], [-1.258, 1.0, 3.9], dark, 'fuel_hatch');
    for (const [mx, mz] of [[-1.258, -4.8], [-1.258, 4.8], [1.258, -4.8], [1.258, 4.8]] as const) {
      box(root, [0.02, 0.06, 0.1], [mx, 0.62, mz], dark, 'side_marker');
    }
    for (const y of [0.85, 0.95, 1.05]) box(root, [0.9, 0.05, 0.02], [0, y, 5.645], dark, 'engine_vent');
    for (const [c, x, z] of [['fl', -1, -3.55], ['fr', 1, -3.55], ['rl', -1, 3.65], ['rr', 1, 3.65]] as const) {
      wheels.push(makeWheel(wheelGroup, `wheel_${c}`, r, tireW, x * 1.05, z, tireMat, rimMat));
    }
  } else {
    const r = 0.46;
    const tireW = 0.29;
    const sill = 0.5;
    const cabOutline: Profile[] = [[-4.02, 0.52]];
    cabOutline.push([-4.05, 0.6], [-4.05, 1.35], [-3.8, 1.7], [-3.4, 2.05], [-3.0, 2.26], [-1.83, 2.3]);
    cabOutline.push([-1.83, 0.55]);
    arches(cabOutline, [-3.2], r, sill);
    cabOutline.push([-4.02, 0.46]);
    slab(root, cabOutline, 1.15, 2.3, paint, 0.02, 'cab_body');
    box(root, [2.45, 2.55, 5.5], [0, 1.85, 1.65], paint, 'cargo_box');
    box(root, [2.47, 0.12, 5.52], [0, 3.18, 1.65], dark, 'cargo_top_band');
    box(root, [2.2, 0.35, 5.9], [0, 0.42, 0.3], dark, 'chassis_frame');
    box(root, [1.2, 2.3, 0.04], [-0.615, 1.75, 4.435], paint, 'cargo_door_left');
    box(root, [1.2, 2.3, 0.04], [0.615, 1.75, 4.435], paint, 'cargo_door_right');
    box(root, [0.03, 2.3, 0.045], [0, 1.75, 4.435], dark, 'cargo_seam');
    box(root, [0.05, 2.1, 0.05], [-0.95, 1.75, 4.455], steel, 'lock_bar_left');
    box(root, [0.05, 2.1, 0.05], [0.95, 1.75, 4.455], steel, 'lock_bar_right');
    quad(root, [[-0.72, 1.28, -4.062], [0.72, 1.28, -4.062], [0.72, 2.06, -4.062], [-0.72, 2.06, -4.062]], glass, 'windshield');
    for (const side of [-1, 1]) {
      const x = side * 1.178;
      quad(root, [[x, 1.34, -3.3], [x, 1.34, -2.1], [x, 2.04, -2.1], [x, 2.04, -3.3]], glass, 'cab_window');
    }
    box(root, [2.3, 0.5, 0.14], [0, 0.35, -4.1], dark, 'front_bumper');
    lamp(headlights, [0.36, 0.15, 0.05], [-0.75, 1.1, -4.065], headMat);
    lamp(headlights, [0.36, 0.15, 0.05], [0.75, 1.1, -4.065], headMat);
    lamp(taillights, [0.34, 0.14, 0.04], [-1.02, 2.35, 4.47], tailMat);
    lamp(taillights, [0.34, 0.14, 0.04], [1.02, 2.35, 4.47], tailMat);
    lamp(brakeLights, [0.24, 0.08, 0.04], [-1.02, 2.15, 4.47], brakeMat);
    lamp(brakeLights, [0.24, 0.08, 0.04], [1.02, 2.15, 4.47], brakeMat);
    lamp(signalParts.fl, [0.13, 0.08, 0.03], [-1.02, 1.1, -4.065], signalMats.fl);
    lamp(signalParts.fr, [0.13, 0.08, 0.03], [1.02, 1.1, -4.065], signalMats.fr);
    lamp(signalParts.rl, [0.12, 0.08, 0.03], [-1.14, 2.35, 4.47], signalMats.rl);
    lamp(signalParts.rr, [0.12, 0.08, 0.03], [1.14, 2.35, 4.47], signalMats.rr);
    box(root, [0.9, 0.02, 0.25], [-1.0, 0.38, 3.62], dark, 'mudflap_left');
    box(root, [0.9, 0.02, 0.25], [1.0, 0.38, 3.62], dark, 'mudflap_right');
    box(root, [0.09, 1.1, 0.09], [1.16, 1.2, 1.2], steel, 'exhaust_stack');
    box(root, [0.06, 0.45, 0.06], [-1.24, 2.0, -3.75], dark, 'mirror_arm_left');
    box(root, [0.06, 0.3, 0.12], [-1.28, 2.05, -3.75], dark, 'mirror_head_left');
    box(root, [0.06, 0.45, 0.06], [1.24, 2.0, -3.75], dark, 'mirror_arm_right');
    box(root, [0.06, 0.3, 0.12], [1.28, 2.05, -3.75], dark, 'mirror_head_right');
    box(root, [0.4, 0.1, 1.0], [1.2, 0.28, -2.55], dark, 'entry_step');
    box(root, [0.02, 0.28, 0.36], [-1.23, 1.0, 2.9], dark, 'fuel_door');
    wheels.push(makeWheel(wheelGroup, 'wheel_fl', r, tireW, -0.78, -3.2, tireMat, rimMat));
    wheels.push(makeWheel(wheelGroup, 'wheel_fr', r, tireW, 0.78, -3.2, tireMat, rimMat));
    wheels.push(makeWheel(wheelGroup, 'wheel_r1l', r, tireW, -0.78, 2.6, tireMat, rimMat));
    wheels.push(makeWheel(wheelGroup, 'wheel_r1r', r, tireW, 0.78, 2.6, tireMat, rimMat));
    wheels.push(makeWheel(wheelGroup, 'wheel_r2l', r, tireW, -0.78, 3.4, tireMat, rimMat));
    wheels.push(makeWheel(wheelGroup, 'wheel_r2r', r, tireW, 0.78, 3.4, tireMat, rimMat));
  }

  let spin = 0;
  for (const wheel of wheels) wheel.rotation.order = 'YXZ';
  const updateVisuals = (state: NpcTelemetryVisuals, elapsedTime: number) => {
    spin = (spin + state.wheelSpinDelta) % (PI * 2);
    for (const wheel of wheels) wheel.rotation.x = spin;
    const on = Math.floor(elapsedTime * 2.7) % 2 === 0;
    for (const corner of corners) {
      const enabled =
        state.turnSignal === 'hazard' || state.turnSignal === (corner.endsWith('l') ? 'left' : 'right');
      signalMats[corner].emissiveIntensity = enabled && on ? 2.4 : 0.05;
    }
    headMat.emissiveIntensity = state.headlights ? 2.6 : 0.08;
    tailMat.emissiveIntensity = state.headlights ? 0.7 : 0.06;
    brakeMat.emissiveIntensity = state.braking ? 3.0 : 0.05;
    if (routeMat) routeMat.emissiveIntensity = state.headlights ? 1.8 : 0.55;
    if (signMat) signMat.emissiveIntensity = state.headlights ? 1.8 : 1.0;
  };

  const dispose = () => {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const maps = new Set<THREE.Texture>();
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      geos.add(o.geometry);
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m);
    });
    mats.forEach((m) => {
      for (const value of Object.values(m)) if (value instanceof THREE.Texture) maps.add(value);
      m.dispose();
    });
    maps.forEach((t) => t.dispose());
    geos.forEach((g) => g.dispose());
    root.removeFromParent();
  };

  updateVisuals({ wheelSpinDelta: 0, braking: false, headlights: false, turnSignal: 'none' }, 0);
  root.updateMatrixWorld(true);
  return { root, boundingBox: { ...s.bbox }, wheels, setPaintColor: (hex) => paint.color.set(hex), updateVisuals, dispose };
}

/**
 * Adapter connecting `createNpcVehicleAsset` to the frozen `src/contracts.ts`
 * `BuiltNpcAsset` contract without altering internal 5-archetype geometry.
 */
export function createNpcVehicle(
  archetype: NpcArchetypeId,
  paintHex?: string,
): MasterBuiltNpcAsset {
  const built = createNpcVehicleAsset(archetype, paintHex);
  const { width, height, length } = built.boundingBox;
  const boundingBox = new THREE.Box3(
    new THREE.Vector3(-width * 0.5, 0, -length * 0.5),
    new THREE.Vector3(width * 0.5, height, length * 0.5),
  );

  return {
    archetype,
    root: built.root,
    boundingBox,
    wheels: built.wheels,
    setPaintColor: built.setPaintColor,
    updateVisuals: (state: NpcVehicleState, elapsedTime: number) => {
      built.updateVisuals(
        {
          wheelSpinDelta: state.wheelSpinDelta,
          braking: state.brakeLights,
          headlights: state.headlights,
          turnSignal: 'none',
        },
        elapsedTime,
      );
    },
    dispose: built.dispose,
  };
}

interface ActiveNpcAgent {
  asset: MasterBuiltNpcAsset;
  lane: TrafficLaneSpline;
  distanceM: number;
  totalLengthM: number;
  speedMs: number;
  wheelRadius: number;
}

const NPC_WHEEL_RADIUS: Record<NpcArchetypeId, number> = {
  compact: 0.305,
  taxi: 0.325,
  van: 0.36,
  bus: 0.49,
  truck: 0.5,
};

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Loads a pre-baked NPC `.glb` from `/models/vehicles/<archetype>.glb`
 * with cached geometries and cloned mutable materials, falling back
 * automatically to the procedural `createNpcVehicle` factory if loading fails.
 */
export async function loadNpcVehicleGLB(
  archetype: NpcArchetypeId,
  paintHex?: string,
): Promise<MasterBuiltNpcAsset> {
  const url = NPC_VEHICLE_GLB_URLS[archetype];
  try {
    const template = await loadCachedGLB(url);
    const mutableNames = new Set([
      'npc_paint',
      'npc_headlamp',
      'npc_taillamp',
      'npc_signal_left',
      'npc_signal_right',
    ]);
    const { root, materialsByName, clonedMaterials } = cloneGLBScene(template, mutableNames);

    const wheelsGroup = root.getObjectByName('wheels');
    const wheels: THREE.Object3D[] = wheelsGroup
      ? [...wheelsGroup.children]
      : [];
    if (wheels.length === 0) {
      root.traverse((obj) => {
        if (/^wheel/i.test(obj.name) && obj.name !== 'wheels') {
          wheels.push(obj);
        }
      });
    }
    for (const w of wheels) {
      w.rotation.order = 'YXZ';
    }

    const paintMat = materialsByName.get('npc_paint') as THREE.MeshStandardMaterial | undefined;
    if (paintHex && paintMat) paintMat.color.set(paintHex);

    const headMat = materialsByName.get('npc_headlamp') as THREE.MeshStandardMaterial | undefined;
    const tailMat = materialsByName.get('npc_taillamp') as THREE.MeshStandardMaterial | undefined;

    const boundingBox = new THREE.Box3().setFromObject(root);
    let spin = 0;

    return {
      archetype,
      root,
      boundingBox,
      wheels,
      setPaintColor: (hex: string) => {
        paintMat?.color.set(hex);
      },
      updateVisuals: (state: NpcVehicleState, _elapsedTime: number) => {
        spin = (spin + state.wheelSpinDelta) % (PI * 2);
        for (const w of wheels) {
          w.rotation.x = spin;
        }
        if (headMat) headMat.emissiveIntensity = state.headlights ? 2.6 : 0.08;
        if (tailMat) tailMat.emissiveIntensity = state.brakeLights ? 2.8 : state.headlights ? 0.7 : 0.06;
      },
      dispose: () => {
        clonedMaterials.forEach((m) => m.dispose());
        root.removeFromParent();
      },
    };
  } catch {
    return createNpcVehicle(archetype, paintHex);
  }
}

/**
 * Lightweight NPC Traffic Spawner driven by `world:chunkReady`, `world:chunkUnloaded`,
 * and `world:originShifted` events via `EventBus`.
 * Uses pre-baked `.glb` models via `loadNpcVehicleGLB` with automatic procedural fallback
 * and full 3D slope pitch/yaw/roll alignment along `TrafficLaneSpline`.
 */
export class TrafficSpawner {
  private scene: THREE.Scene;
  private chunkAgents = new Map<string, ActiveNpcAgent[]>();
  private activeChunks = new Set<string>();
  private unsubscribers: (() => void)[] = [];
  private maxPerChunk: number;
  private disposed = false;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private tmpPos = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpBack = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpBasis = new THREE.Matrix4();
  private tmpTargetQuat = new THREE.Quaternion();

  constructor(scene: THREE.Scene, maxPerChunk = 6) {
    this.scene = scene;
    this.maxPerChunk = maxPerChunk;

    this.unsubscribers.push(
      EventBus.on('world:chunkReady', (payload) => {
        void this.spawnForChunk(payload.chunkKey, payload.trafficLanes);
      }),
      EventBus.on('world:chunkUnloaded', ({ chunkKey }) => {
        this.despawnChunk(chunkKey);
      }),
      EventBus.on('world:originShifted', (delta) => {
        this.applyOriginShift(delta);
      }),
    );
  }

  async spawnForChunk(chunkKey: string, lanes: TrafficLaneSpline[]): Promise<void> {
    this.despawnChunk(chunkKey);
    if (this.disposed || lanes.length === 0) return;

    this.activeChunks.add(chunkKey);
    const archetypes: NpcArchetypeId[] = ['compact', 'taxi', 'van', 'bus', 'truck'];
    const palette = ['#4b6b8a', '#e6b830', '#dde2e5', '#b9382c', '#5b646d', '#3e7a5e'];
    const spawnCount = Math.min(this.maxPerChunk, lanes.length * 2);

    const buildPromises: Promise<ActiveNpcAgent | null>[] = [];
    for (let i = 0; i < spawnCount; i++) {
      const lane = lanes[i % lanes.length];
      if (lane.points.length < 2) continue;

      let totalLen = 0;
      for (let p = 1; p < lane.points.length; p++) {
        totalLen += lane.points[p].distanceTo(lane.points[p - 1]);
      }
      if (totalLen < 12) continue;

      const archetype = archetypes[(i + chunkKey.length) % archetypes.length];
      const color = archetype === 'taxi' ? '#e8b931' : palette[(i * 3 + chunkKey.length) % palette.length];
      const wheelRadius = NPC_WHEEL_RADIUS[archetype];
      const initialDist = (totalLen / spawnCount) * i;

      buildPromises.push(
        loadNpcVehicleGLB(archetype, color).then((asset) => {
          if (this.disposed || !this.activeChunks.has(chunkKey)) {
            asset.dispose();
            return null;
          }
          this.scene.add(asset.root);
          return {
            asset,
            lane,
            distanceM: initialDist,
            totalLengthM: totalLen,
            speedMs: Math.max(7, (lane.speedLimitKmh / 3.6) * 0.8),
            wheelRadius,
          };
        }),
      );
    }

    const built = await Promise.all(buildPromises);
    if (this.disposed || !this.activeChunks.has(chunkKey)) {
      for (const a of built) a?.asset.dispose();
      return;
    }
    const agents = built.filter((a): a is ActiveNpcAgent => a !== null);
    if (agents.length > 0) {
      this.chunkAgents.set(chunkKey, agents);
    }
  }

  despawnChunk(chunkKey: string): void {
    this.activeChunks.delete(chunkKey);
    const existing = this.chunkAgents.get(chunkKey);
    if (!existing) return;
    for (const agent of existing) {
      this.scene.remove(agent.asset.root);
      agent.asset.dispose();
    }
    this.chunkAgents.delete(chunkKey);
  }

  applyOriginShift(delta: FloatingOriginDelta): void {
    for (const agents of this.chunkAgents.values()) {
      for (const agent of agents) {
        agent.asset.root.position.x -= delta.deltaX;
        agent.asset.root.position.y -= delta.deltaY;
        agent.asset.root.position.z -= delta.deltaZ;
        for (const pt of agent.lane.points) {
          pt.x -= delta.deltaX;
          pt.y -= delta.deltaY;
          pt.z -= delta.deltaZ;
        }
      }
    }
  }

  update(dt: number, elapsedTime: number, headlightsOn: boolean): void {
    const slerpAlpha = Math.min(1, dt * 10);
    for (const agents of this.chunkAgents.values()) {
      for (const agent of agents) {
        agent.distanceM = (agent.distanceM + agent.speedMs * dt) % agent.totalLengthM;
        samplePolylineInto(agent.lane.points, agent.distanceM, this.tmpPos, this.tmpDir);
        agent.asset.root.position.copy(this.tmpPos);

        // Full 3D slope orientation (-Z forward along 3D road tangent)
        this.tmpBack.copy(this.tmpDir).negate().normalize();
        this.tmpRight.crossVectors(WORLD_UP, this.tmpBack);
        if (this.tmpRight.lengthSq() < 1e-6) {
          this.tmpRight.set(1, 0, 0);
        } else {
          this.tmpRight.normalize();
        }
        this.tmpUp.crossVectors(this.tmpBack, this.tmpRight).normalize();
        this.tmpBasis.makeBasis(this.tmpRight, this.tmpUp, this.tmpBack);
        this.tmpTargetQuat.setFromRotationMatrix(this.tmpBasis);
        agent.asset.root.quaternion.slerp(this.tmpTargetQuat, slerpAlpha);

        const spinDelta = -(agent.speedMs * dt) / agent.wheelRadius;
        agent.asset.updateVisuals(
          {
            speedKmh: agent.speedMs * 3.6,
            wheelSpinDelta: spinDelta,
            brakeLights: false,
            headlights: headlightsOn,
          },
          elapsedTime,
        );
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    for (const key of Array.from(this.activeChunks)) {
      this.despawnChunk(key);
    }
  }
}

function samplePolylineInto(
  points: THREE.Vector3[],
  distM: number,
  outPos: THREE.Vector3,
  outDir: THREE.Vector3,
): void {
  let remaining = distM;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segLen = a.distanceTo(b);
    if (remaining <= segLen || i === points.length - 1) {
      const t = segLen > 0.001 ? Math.min(1, Math.max(0, remaining / segLen)) : 0;
      outPos.lerpVectors(a, b, t);
      outDir.subVectors(b, a);
      if (outDir.lengthSq() < 1e-6) {
        outDir.set(0, 0, -1);
      } else {
        outDir.normalize();
      }
      return;
    }
    remaining -= segLen;
  }
  outPos.copy(points[0]);
  outDir.set(0, 0, -1);
}
