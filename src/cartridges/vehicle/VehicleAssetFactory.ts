/**
 * Fieldform vehicle cartridge. All dimensions are meters; Y is up, -Z is forward.
 * Browser-side factory. No renderer, network requests, or external assets required.
 * Named parts are available through root.getObjectByName() and root.userData.parts.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  AvatarConfig,
  BuiltVehicleAsset as MasterBuiltVehicleAsset,
  VehicleArchetypeId,
  VehicleTelemetry,
} from '@/contracts';
import {
  cloneGLBScene,
  loadCachedGLB,
  PLAYER_VEHICLE_GLB_URLS,
} from '@/core/ModelAssetLoader';

export type VehicleArchetype = 'sedan' | 'suv' | 'sports' | 'offroad';

export interface VehicleTelemetryVisuals {
  speedKmh: number;
  rpm: number;
  gear: number;
  steeringAngle: number;
  wheelSpinDelta: number;
  throttle: number;
  brake: number;
  headlights: boolean;
  turnSignal: 'none' | 'left' | 'right' | 'hazard';
  cabinLedColor: string;
}

export interface BuiltVehicleAsset {
  root: THREE.Group;
  wheels: { fl: THREE.Object3D; fr: THREE.Object3D; rl: THREE.Object3D; rr: THREE.Object3D };
  steeringWheel: THREE.Object3D;
  gearShifter: THREE.Object3D;
  phoneMountAnchor: THREE.Object3D;
  infotainmentAnchor: THREE.Mesh;
  cameraAnchors: {
    chase: THREE.Vector3;
    driverEye: THREE.Vector3;
    passengerEye: THREE.Vector3;
    infotainmentFocus: THREE.Vector3;
  };
  setPaintColor: (hex: string) => void;
  updateVisuals: (state: VehicleTelemetryVisuals, elapsedTime: number) => void;
}

type Corner = 'fl' | 'fr' | 'rl' | 'rr';
type P = [number, number, number];
type Profile = [number, number];
const PI = Math.PI;
const clamp = THREE.MathUtils.clamp;
const corners: Corner[] = ['fl', 'fr', 'rl', 'rr'];
const V = (p: P) => new THREE.Vector3(...p);
const specs = {
  sedan: {
    w: 1.82,
    l: 4.42,
    wheelbase: 2.68,
    r: 0.332,
    tire: 0.215,
    sill: 0.31,
    belt: 0.94,
    roof: 1.47,
    cf: -1.04,
    tf: -0.49,
    cr: 1.64,
    tr: 0.99,
    rw: 0.716,
    color: '#89a8b8',
  },
  suv: {
    w: 1.94,
    l: 4.57,
    wheelbase: 2.76,
    r: 0.375,
    tire: 0.248,
    sill: 0.43,
    belt: 1.13,
    roof: 1.79,
    cf: -1.1,
    tf: -0.6,
    cr: 2.1,
    tr: 1.77,
    rw: 0.806,
    color: '#728675',
  },
  sports: {
    w: 1.99,
    l: 4.55,
    wheelbase: 2.68,
    r: 0.345,
    tire: 0.294,
    sill: 0.244,
    belt: 0.82,
    roof: 1.28,
    cf: -0.9,
    tf: -0.18,
    cr: 1.78,
    tr: 0.91,
    rw: 0.711,
    color: '#c76a43',
  },
  offroad: {
    w: 1.87,
    l: 4.28,
    wheelbase: 2.62,
    r: 0.456,
    tire: 0.344,
    sill: 0.585,
    belt: 1.365,
    roof: 2.105,
    cf: -0.79,
    tf: -0.555,
    cr: 2.055,
    tr: 1.98,
    rw: 0.858,
    color: '#d6a136',
  },
};

function group(parent: THREE.Object3D, name: string) {
  const g = new THREE.Group();
  g.name = name;
  parent.add(g);
  return g;
}

function mesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  p: P,
  name = '',
) {
  const m = new THREE.Mesh(geometry, material);
  m.name = name;
  m.position.set(...p);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function box(parent: THREE.Object3D, size: P, p: P, material: THREE.Material, bevel = 0, name = '') {
  return mesh(
    parent,
    bevel > 0 ? new RoundedBoxGeometry(...size, 1, bevel) : new THREE.BoxGeometry(...size),
    material,
    p,
    name,
  );
}

function rod(parent: THREE.Object3D, a: P, b: P, radius: number, material: THREE.Material, segments = 8) {
  const av = V(a),
    bv = V(b),
    direction = bv.clone().sub(av);
  const m = mesh(
    parent,
    new THREE.CylinderGeometry(radius, radius, direction.length(), segments),
    material,
    [0, 0, 0],
  );
  m.position.copy(av).lerp(bv, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  return m;
}

function beam(parent: THREE.Object3D, a: P, b: P, width: number, depth: number, material: THREE.Material) {
  const av = V(a),
    bv = V(b),
    d = bv.clone().sub(av);
  const m = box(parent, [width, d.length(), depth], [0, 0, 0], material, 0.006);
  m.position.copy(av).lerp(bv, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}

function quad(parent: THREE.Object3D, pts: [P, P, P, P], material: THREE.Material, name: string) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  return mesh(parent, g, material, [0, 0, 0], name);
}

function texture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, color = true) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('VehicleAssetFactory requires a Canvas 2D context.');
  draw(ctx);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  map.anisotropy = 4;
  return map;
}

function meterTexture(tach: boolean) {
  return texture(256, 256, (c) => {
    c.fillStyle = '#172322';
    c.fillRect(0, 0, 256, 256);
    c.translate(128, 128);
    c.strokeStyle = '#839c91';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(0, 0, 115, 0, 2 * PI);
    c.stroke();
    for (let i = 0; i <= 40; i++) {
      const a = PI * 0.75 + (i / 40) * PI * 1.5;
      const major = i % 5 === 0;
      c.strokeStyle = tach && i >= 33 ? '#f19267' : '#dce8d8';
      c.lineWidth = major ? 4 : 2;
      c.beginPath();
      c.moveTo(Math.cos(a) * (major ? 89 : 98), Math.sin(a) * (major ? 89 : 98));
      c.lineTo(Math.cos(a) * 108, Math.sin(a) * 108);
      c.stroke();
      if (major) {
        c.fillStyle = '#eef0df';
        c.font = 'bold 19px Arial';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(String(tach ? i / 5 : i * 6), Math.cos(a) * 73, Math.sin(a) * 73);
      }
    }
    c.fillStyle = '#a9c9b8';
    c.font = '13px monospace';
    c.textAlign = 'center';
    c.fillText(tach ? 'RPM x1000' : 'km/h', 0, 40);
    c.font = 'bold 9px monospace';
    c.fillText('F I E L D F O R M', 0, -28);
  });
}

function navigationTexture() {
  return texture(512, 288, (c) => {
    c.fillStyle = '#263e37';
    c.fillRect(0, 0, 512, 288);
    for (let i = 0; i < 12; i++) {
      c.beginPath();
      c.strokeStyle = '#3d5548';
      c.lineWidth = 2;
      for (let x = -10; x <= 522; x += 8) {
        const y = i * 28 + Math.sin(x / 47 + i * 0.3) * 19 + Math.cos(x / 78) * 24;
        if (x === -10) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.stroke();
    }
    c.strokeStyle = '#8e9f8e';
    c.lineWidth = 11;
    c.beginPath();
    c.moveTo(0, 195);
    c.bezierCurveTo(140, 140, 205, 226, 310, 140);
    c.lineTo(512, 93);
    c.stroke();
    c.strokeStyle = '#e3ae52';
    c.lineWidth = 5;
    c.stroke();
    c.fillStyle = '#faf3dc';
    c.beginPath();
    c.moveTo(264, 157);
    c.lineTo(251, 189);
    c.lineTo(266, 182);
    c.lineTo(280, 189);
    c.closePath();
    c.fill();
    c.fillStyle = '#182b26';
    c.fillRect(0, 0, 512, 43);
    c.font = 'bold 15px monospace';
    c.fillStyle = '#e7eadc';
    c.fillText('FIELD NAV', 20, 28);
    c.fillText('10:24', 438, 28);
    c.font = '14px monospace';
    c.fillText('ALPINE ROUTE', 20, 263);
  });
}

// Combine rigid details by material, without ever baking an animated pivot.
function batch(parent: THREE.Group) {
  const buckets = new Map<THREE.Material, THREE.Mesh[]>();
  for (const child of [...parent.children]) {
    if (!(child instanceof THREE.Mesh) || Array.isArray(child.material) || child.userData.anchor) continue;
    const list = buckets.get(child.material) ?? [];
    list.push(child);
    buckets.set(child.material, list);
  }
  for (const [mat, list] of buckets) {
    if (list.length < 2) continue;
    const geometries = list.map((m) => {
      m.updateMatrix();
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      g.applyMatrix4(m.matrix);
      g.clearGroups();
      return g;
    });
    const combined = mergeGeometries(geometries, false);
    if (combined) {
      const indexed = mergeVertices(combined, 0.00001);
      mesh(parent, indexed, mat, [0, 0, 0], mat.name || 'rigid_detail');
      combined.dispose();
      for (const m of list) {
        parent.remove(m);
        m.geometry.dispose();
      }
    }
    geometries.forEach((g) => g.dispose());
  }
}

function sideExtrusion(
  parent: THREE.Object3D,
  points: Profile[],
  x: number,
  depth: number,
  mat: THREE.Material,
  bevel = 0.009,
) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelSegments: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    steps: 1,
    curveSegments: 6,
  });
  g.rotateY(-PI / 2);
  return mesh(parent, g, mat, [x, 0, 0]);
}

// A longitudinal loft gives the hood a gently crowned surface instead of a box.
function loft(parent: THREE.Object3D, stations: [number, number, number, number][], mat: THREE.Material) {
  const vertices: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  const count = 10;
  stations.forEach(([z, w, b, t], i) => {
    const bevel = Math.min(0.045, (t - b) * 0.33);
    const ring: Profile[] = [
      [-w * 0.95, b],
      [-w, b + bevel * 0.8],
      [-w, t - bevel],
      [-w * 0.94, t],
      [-w * 0.56, t + 0.012],
      [w * 0.56, t + 0.012],
      [w * 0.94, t],
      [w, t - bevel],
      [w, b + bevel * 0.8],
      [w * 0.95, b],
    ];
    ring.forEach(([x, y], j) => {
      vertices.push(x, y, z);
      uvs.push(j / count, i / (stations.length - 1));
    });
    if (i > 0)
      for (let j = 0; j < count; j++) {
        const a = (i - 1) * count + j,
          b0 = (i - 1) * count + ((j + 1) % count);
        indices.push(a, a + count, b0 + count, a, b0 + count, b0);
      }
  });
  for (let j = 1; j < count - 1; j++) {
    indices.push(0, j, j + 1);
    const n = (stations.length - 1) * count;
    indices.push(n, n + j + 1, n + j);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return mesh(parent, geo, mat, [0, 0, 0]);
}

export function createVehicleAsset(archetype: VehicleArchetype, paintHex?: string): BuiltVehicleAsset {
  const s = specs[archetype];
  if (!s) throw new RangeError(`Unknown vehicle archetype: ${archetype}`);
  const off = archetype === 'offroad',
    sport = archetype === 'sports',
    suv = archetype === 'suv';
  const { w, l, r, tire, belt, roof, sill, cf, tf, cr, tr, rw } = s;
  const hw = w / 2,
    front = -l / 2,
    rear = l / 2,
    axle = s.wheelbase / 2;
  const root = new THREE.Group();
  root.name = `${archetype}_vehicle`;
  root.userData = {
    archetype,
    units: 'meters',
    up: '+Y',
    forward: '-Z',
    wheelRadius: r,
    wheelbase: s.wheelbase,
  };
  const exterior = group(root, 'exterior_body'),
    trim = group(exterior, 'exterior_details');
  const windows = group(exterior, 'windows'),
    interior = group(root, 'cockpit_interior');
  const cabin = group(interior, 'cabin_fittings'),
    wheelGroup = group(root, 'wheels');
  const brakes = group(root, 'brake_calipers'),
    lights = group(root, 'lights');
  const headlights = group(lights, 'headlights'),
    tails = group(lights, 'taillights');
  const brakeLights = group(lights, 'brake_lights'),
    signals = group(lights, 'turn_signals');
  const material = (name: string, color: string, roughness = 0.5, metalness = 0) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    m.name = name;
    return m;
  };
  const grain = texture(
    64,
    64,
    (c) => {
      const data = c.createImageData(64, 64);
      let seed = 173;
      for (let i = 0; i < data.data.length; i += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const v = 186 + (seed % 69);
        data.data.set([v, v, v, 255], i);
      }
      c.putImageData(data, 0, 0);
    },
    false,
  );
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.repeat.set(3, 3);
  const paint = new THREE.MeshPhysicalMaterial({
    color: paintHex ?? s.color,
    metalness: off ? 0.27 : 0.56,
    roughness: 0.32,
    roughnessMap: grain,
    clearcoat: 1.0,
    clearcoatRoughness: 0.1,
  });
  paint.name = 'metallic_paint';
  const black = material('graphite_trim', '#242a29', 0.66, 0.08),
    dark = material('rubber_seals', '#151b1c', 0.86);
  const steel = material('brushed_steel', '#a9afa9', 0.33, 0.79),
    rim = material('wheel_alloy', off ? '#cbc7ae' : '#c2c8c9', 0.32, off ? 0.46 : 0.81);
  const cream = material('limestone_roof', '#e4dfc7', 0.46, 0.19),
    dash = material('dashboard_grain', '#26312f', 0.83);
  const upholstery = material('seat_upholstery', sport ? '#343b3b' : off ? '#9c8058' : '#8a8d7b', 0.88);
  const insert = material('seat_inserts', sport ? '#805443' : off ? '#baa17c' : '#b0ad98', 0.93);
  upholstery.roughnessMap = grain;
  dash.roughnessMap = grain;
  const windowMat = new THREE.MeshPhysicalMaterial({
    color: '#36565b',
    transparent: true,
    opacity: 0.45,
    metalness: 0.18,
    roughness: 0.105,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  windowMat.name = 'smoked_glass';
  const headMat = material('projector_glass', '#e0e8db', 0.19, 0.28);
  headMat.emissive.set('#fff2cb');
  headMat.emissiveIntensity = 0.1;
  const tailMat = material('red_tail_lens', '#9f2a20', 0.23, 0.12);
  tailMat.emissive.set('#ff2c18');
  tailMat.emissiveIntensity = 0.08;
  const brakeMat = material('brake_lens', '#8e211b', 0.24, 0.09);
  brakeMat.emissive.set('#ff2415');
  brakeMat.emissiveIntensity = 0.04;
  const signalMats = {} as Record<Corner, THREE.MeshStandardMaterial>;
  const signalParts = {} as Record<Corner, THREE.Group>;
  for (const c of corners) {
    signalMats[c] = material(`amber_${c}`, '#d98d36', 0.25, 0.08);
    signalMats[c].emissive.set('#ff9a16');
    signalMats[c].emissiveIntensity = 0.05;
    signalParts[c] = group(signals, c);
  }

  const noseY = belt - (off ? 0.035 : sport ? 0.22 : suv ? 0.125 : 0.185);
  const archR = r + (off ? 0.065 : 0.035);
  const top: Profile[] = [
    [front + 0.025, noseY - 0.06],
    [front + 0.12, noseY],
    [-axle, belt - (off ? 0.012 : 0.042)],
    [cf, belt],
    [cr, belt + 0.016],
    [rear - 0.08, belt - (off || suv ? 0.018 : 0.075)],
    [rear, belt - (off || suv ? 0.05 : 0.13)],
  ];
  const outline: Profile[] = [[front + 0.025, sill + 0.06], ...top, [rear, sill + 0.05]];
  for (const z of [axle, -axle]) {
    const angle = Math.asin(clamp((sill - r) / archR, -0.95, 0.95));
    for (let i = 0; i <= 18; i++) {
      const t = angle + ((PI - 2 * angle) * i) / 18;
      outline.push([z + Math.cos(t) * archR, r + Math.sin(t) * archR]);
    }
  }
  outline.push([front + 0.025, sill]);
  for (const side of [-1, 1])
    sideExtrusion(exterior, outline, side < 0 ? -hw + 0.085 : hw, 0.085, paint, off ? 0.014 : 0.022);
  box(trim, [w - tire * 1.65, 0.18, l - 0.18], [0, sill + 0.045, 0], dark, 0.035);
  box(cabin, [w - 0.14, 0.058, cr - cf], [0, sill + 0.105, (cf + cr) / 2], dash);
  loft(
    exterior,
    [
      [front + 0.015, hw - 0.04, noseY - 0.22, noseY - 0.045],
      [front + 0.13, hw - 0.019, noseY - 0.18, noseY + 0.009],
      [-axle, hw - 0.02, Math.min(belt - 0.115, r * 2 + 0.04), belt - 0.025],
      [cf + 0.025, hw - 0.03, belt - 0.14, belt + 0.01],
    ],
    paint,
  );
  loft(
    exterior,
    [
      [cr - 0.035, hw - 0.025, belt - 0.2, belt + 0.02],
      [rear - 0.075, hw - 0.028, sill + 0.06, top[5][1] + 0.005],
      [rear + 0.003, hw - 0.065, sill + 0.08, top[6][1]],
    ],
    paint,
  );
  box(
    exterior,
    [w - 0.09, noseY - sill - 0.1, 0.13],
    [0, (noseY + sill) / 2 - 0.025, front + 0.078],
    paint,
    0.025,
  );

  for (const side of [-1, 1]) {
    for (const z of [-axle, axle]) {
      const well: Profile[] = [];
      for (let j = 0; j <= 20; j++) {
        const a = (j * PI) / 20;
        well.push([z + Math.cos(a) * (archR + 0.01), r + Math.sin(a) * (archR + 0.01)]);
      }
      sideExtrusion(trim, well, side * (hw - tire - 0.02), 0.045, dark, 0);
      const points: Profile[] = [],
        n = off ? 10 : 20;
      const outer = archR + (off ? 0.09 : suv ? 0.065 : 0.034);
      for (let i = 0; i <= n; i++) {
        const a = -0.13 + ((PI + 0.26) * i) / n;
        points.push([z + Math.cos(a) * outer, r + Math.sin(a) * outer]);
      }
      for (let i = n; i >= 0; i--) {
        const a = -0.13 + ((PI + 0.26) * i) / n;
        points.push([z + Math.cos(a) * archR, r + Math.sin(a) * archR]);
      }
      const thickness = off ? 0.155 : suv ? 0.085 : 0.048;
      sideExtrusion(
        trim,
        points,
        side * hw + (side > 0 ? thickness - 0.015 : 0.015),
        thickness,
        off || suv ? black : paint,
        0.009,
      );
    }
    box(
      trim,
      [off ? 0.18 : 0.074, off ? 0.08 : 0.085, s.wheelbase - 2 * archR + 0.12],
      [side * (hw + (off ? 0.052 : 0.012)), sill - (off ? 0.055 : -0.01), 0],
      black,
      0.018,
    );
    if (off)
      for (let i = 0; i < 12; i++)
        box(trim, [0.125, 0.009, 0.025], [side * (hw + 0.045), sill - 0.01, -0.635 + i * 0.115], steel);
  }

  const split = off ? 0.32 : 0.3,
    quarter = off ? 1.35 : cr - 0.34;
  const topSplit = split + (off ? 0.012 : 0.075),
    topQ = off ? 1.35 : tr - 0.19;
  const low = belt + 0.027,
    high = roof - 0.061;
  const frames = group(exterior, 'roof_pillars');
  const windshield: [P, P, P, P] = [
    [-hw + 0.068, low, cf],
    [hw - 0.068, low, cf],
    [rw, high, tf],
    [-rw, high, tf],
  ];
  const backglass: [P, P, P, P] = [
    [hw - 0.065, low, cr],
    [-hw + 0.065, low, cr],
    [-rw, high, tr],
    [rw, high, tr],
  ];
  for (const [name, pts] of [
    ['windshield', windshield],
    ['rear_window', backglass],
  ] as const) {
    quad(windows, pts, windowMat, name).castShadow = false;
    for (let i = 0; i < 4; i++) rod(frames, pts[i], pts[(i + 1) % 4], 0.022, dark);
  }
  for (const side of [-1, 1]) {
    const xb = side * (hw - 0.035),
      xt = side * rw;
    const stations: [number, number][] = [
      [cf, tf],
      [split, topSplit],
      [quarter, topQ],
      [cr, tr],
    ];
    stations.forEach(([zb, zt], i) => {
      const pillar = beam(
        frames,
        [xb, low - 0.008, zb],
        [xt, high + (off ? 0.012 : 0.002), zt],
        0.082,
        i === 0 ? 0.074 : i === 3 ? (off ? 0.13 : 0.072) : 0.057,
        i === 1 ? black : paint,
      );
      pillar.name = `${['A', 'B', 'C', 'D'][i]}_pillar_${side < 0 ? 'left' : 'right'}`;
      pillar.userData.anchor = true;
      if (i < 3) {
        const [nb, nt] = stations[i + 1];
        const pts: [P, P, P, P] = [
          [xb, low, zb + 0.03],
          [xb, low, nb - 0.03],
          [xt, high, nt - 0.03],
          [xt, high, zt + 0.03],
        ];
        const pane = quad(windows, pts, windowMat, `side_window_${side}_${i}`);
        pane.castShadow = false;
        for (let j = 0; j < 4; j++) rod(frames, pts[j], pts[(j + 1) % 4], 0.013, dark, 6);
        const skin = (p: [P, P, P, P]) =>
          quad(frames, side < 0 ? p : [p[1], p[0], p[3], p[2]], paint, 'window_surround');
        if (off) {
          skin([
            [xb + side * 0.014, low - 0.012, zb],
            [xb + side * 0.014, low - 0.012, nb],
            [xb + side * 0.012, low + (i === 2 ? 0.093 : 0.031), nb],
            [xb + side * 0.012, low + (i === 2 ? 0.093 : 0.031), zb],
          ]);
          skin([
            [xt + side * 0.014, high - 0.061, zt - 0.008],
            [xt + side * 0.014, high - 0.061, nt + 0.009],
            [xt + side * 0.014, high + 0.013, nt],
            [xt + side * 0.014, high + 0.013, zt],
          ]);
        }
        if (i === 2) {
          const rearWidth = off ? 0.115 : suv ? 0.2 : 0.32;
          skin([
            [xb + side * 0.015, low, cr - rearWidth],
            [xb + side * 0.015, low, cr + 0.016],
            [xt + side * 0.016, high, tr + 0.017],
            [xt + side * 0.016, high, tr - (off ? 0.1 : 0.135)],
          ]);
        }
      }
    });
    rod(trim, [side * hw, belt + 0.011, cf], [side * hw, belt + 0.021, cr], 0.015, off ? steel : black);
    for (const z of [cf, split, quarter]) {
      const minY = Math.max(
        sill + 0.075,
        Math.abs(z - axle) < archR ? r + Math.sqrt(archR ** 2 - (z - axle) ** 2) + 0.03 : sill + 0.075,
      );
      rod(trim, [side * (hw + 0.018), minY, z], [side * (hw + 0.018), belt - 0.017, z], 0.006, dark, 5);
    }
    for (const z of [split - 0.15, quarter - 0.17]) {
      box(trim, [0.028, 0.064, 0.165], [side * (hw + 0.02), belt - 0.12, z], dark, 0.014);
      box(trim, [0.041, 0.025, 0.129], [side * (hw + 0.04), belt - 0.107, z], off ? black : steel, 0.008);
    }
    for (const y of [sill + 0.23, belt - 0.2])
      if (off) box(trim, [0.025, 0.065, 0.095], [side * (hw + 0.031), y, cf + 0.061], steel, 0.005);
    const mirrorZ = cf + 0.16;
    rod(
      trim,
      [side * (hw - 0.015), belt + 0.055, mirrorZ],
      [side * (hw + 0.15), belt + 0.15, mirrorZ + 0.045],
      0.025,
      black,
    );
    box(
      trim,
      [0.107, off ? 0.176 : 0.115, 0.165],
      [side * (hw + 0.17), belt + 0.165, mirrorZ + 0.013],
      off ? black : paint,
      0.035,
    );
    box(
      trim,
      [0.086, off ? 0.149 : 0.086, 0.009],
      [side * (hw + 0.17), belt + 0.165, mirrorZ + 0.099],
      steel,
      0.01,
    );
    const wiperX = side * 0.445;
    rod(
      trim,
      [wiperX + 0.15, low + 0.011, cf - 0.024],
      [wiperX - 0.12, low + 0.09, cf + (tf - cf) * 0.1 - 0.022],
      0.009,
      dark,
    );
    rod(
      trim,
      [wiperX - 0.28, low + 0.09, cf + (tf - cf) * 0.1 - 0.026],
      [wiperX + 0.07, low + 0.136, cf + (tf - cf) * 0.165 - 0.026],
      0.013,
      black,
    );
  }
  const roofLength = tr - tf + 0.16;
  if (off) box(exterior, [rw * 2 + 0.145, 0.115, roofLength], [0, roof - 0.006, (tf + tr) / 2], cream, 0.048);
  else
    loft(
      exterior,
      [
        [tf - 0.053, rw + 0.014, high - 0.005, roof - 0.036],
        [tf + 0.14, rw + 0.037, high - 0.005, roof + 0.003],
        [(tf + tr) / 2, rw + 0.049, high - 0.009, roof + 0.025],
        [tr - 0.12, rw + 0.026, high - 0.005, roof - 0.003],
        [tr + 0.06, rw + 0.008, high - 0.011, roof - 0.035],
      ],
      paint,
    );
  if (off)
    box(
      exterior,
      [rw * 2 + 0.166, 0.027, roofLength + 0.023],
      [0, roof - 0.043, (tf + tr) / 2],
      cream,
      0.011,
    );

  const grilleW = off ? 0.96 : sport ? 1.27 : 1.1;
  const grilleY = noseY - (off ? 0.235 : 0.172),
    grilleH = off ? 0.37 : 0.22;
  box(
    trim,
    [grilleW + 0.06, grilleH + 0.045, 0.064],
    [0, grilleY, front - 0.014],
    off ? paint : black,
    0.025,
  );
  box(trim, [grilleW, grilleH, 0.037], [0, grilleY, front - 0.051], dark, 0.018);
  for (let i = 0; i < (off ? 7 : 5); i++)
    box(
      trim,
      [grilleW - 0.04, off ? 0.02 : 0.014, 0.022],
      [0, grilleY - grilleH * 0.4 + (i * grilleH * 0.8) / (off ? 6 : 4), front - 0.078],
      black,
      0.004,
    );
  if (!off) {
    for (let i = -7; i <= 7; i++)
      box(trim, [0.011, grilleH - 0.024, 0.01], [(i * grilleW) / 16, grilleY, front - 0.071], steel);
    box(trim, [0.105, 0.043, 0.014], [0, grilleY + 0.031, front - 0.093], steel, 0.014);
  }
  const bumperY = sill + (off ? 0.13 : 0.07);
  box(
    trim,
    [w + (off ? 0.105 : 0.012), off ? 0.177 : 0.13, off ? 0.22 : 0.15],
    [0, bumperY, front + 0.003],
    off || suv ? black : paint,
    0.044,
  );
  box(trim, [w - 0.045, 0.137, 0.16], [0, sill + 0.078, rear - 0.016], off || suv ? black : paint, 0.031);
  const disc = (
    parent: THREE.Object3D,
    rad: number,
    dep: number,
    pos: P,
    mat: THREE.Material,
    axis: 'x' | 'z',
    sides = 20,
  ) => {
    const g = new THREE.CylinderGeometry(rad, rad, dep, sides);
    if (axis === 'x') g.rotateZ(PI / 2);
    else g.rotateX(PI / 2);
    return mesh(parent, g, mat, pos);
  };
  for (const side of [-1, 1]) {
    const x = side * (hw - (off ? 0.218 : 0.22));
    if (off) {
      box(trim, [0.347, 0.34, 0.056], [x, noseY - 0.206, front - 0.025], black, 0.025);
      disc(headlights, 0.135, 0.04, [x, noseY - 0.172, front - 0.069], steel, 'z', 32);
      disc(headlights, 0.114, 0.045, [x, noseY - 0.172, front - 0.092], headMat, 'z', 32);
      disc(headlights, 0.075, 0.018, [x, noseY - 0.172, front - 0.123], headMat, 'z', 24);
      const projector = mesh(
        headlights,
        new THREE.SphereGeometry(0.096, 24, 10),
        headMat,
        [x, noseY - 0.172, front - 0.116],
        'projector_lens',
      );
      projector.scale.z = 0.27;
      const halo = mesh(headlights, new THREE.TorusGeometry(0.097, 0.007, 6, 28), cream, [
        x,
        noseY - 0.172,
        front - 0.124,
      ]);
      halo.castShadow = false;
      disc(
        signalParts[side < 0 ? 'fl' : 'fr'],
        0.047,
        0.032,
        [x + side * 0.115, noseY - 0.316, front - 0.076],
        signalMats[side < 0 ? 'fl' : 'fr'],
        'z',
      );
    } else {
      const lamp = box(
        headlights,
        [0.375, sport ? 0.087 : 0.117, 0.09],
        [x, noseY - 0.036, front + 0.016],
        dark,
        0.031,
      );
      lamp.rotation.y = side * -0.14;
      const led = box(headlights, [0.336, 0.023, 0.085], [x, noseY + 0.006, front - 0.006], headMat, 0.009);
      led.rotation.y = side * -0.14;
      for (const dx of [-0.065, 0.065])
        disc(headlights, sport ? 0.029 : 0.038, 0.024, [x + dx, noseY - 0.042, front - 0.043], headMat, 'z');
      box(
        signalParts[side < 0 ? 'fl' : 'fr'],
        [0.091, 0.022, 0.036],
        [x + side * 0.107, noseY - 0.078, front - 0.029],
        signalMats[side < 0 ? 'fl' : 'fr'],
        0.006,
      );
    }
    const tailX = side * (hw - (off ? 0.112 : 0.2)),
      tailY = belt - 0.168;
    box(trim, [off ? 0.166 : 0.37, off ? 0.285 : 0.13, 0.062], [tailX, tailY, rear + 0.012], black, 0.018);
    box(
      tails,
      [off ? 0.12 : 0.32, off ? 0.09 : 0.042, 0.042],
      [tailX, tailY + 0.054, rear + 0.049],
      tailMat,
      0.015,
    );
    box(brakeLights, [off ? 0.12 : 0.29, 0.039, 0.039], [tailX, tailY - 0.019, rear + 0.05], brakeMat, 0.009);
    box(
      signalParts[side < 0 ? 'rl' : 'rr'],
      [off ? 0.12 : 0.14, 0.035, 0.036],
      [tailX, tailY - 0.074, rear + 0.05],
      signalMats[side < 0 ? 'rl' : 'rr'],
      0.009,
    );
  }
  box(brakeLights, [0.32, 0.026, 0.035], [0, high - 0.031, tr + 0.026], brakeMat, 0.008);
  const plateMap = texture(256, 72, (c) => {
    c.fillStyle = '#e4e3cb';
    c.fillRect(0, 0, 256, 72);
    c.strokeStyle = '#454e45';
    c.lineWidth = 3;
    c.strokeRect(3, 3, 250, 66);
    c.fillStyle = '#29382f';
    c.textAlign = 'center';
    c.font = 'bold 42px monospace';
    c.fillText(`FLD ${off ? '004' : sport ? '003' : suv ? '002' : '001'}`, 128, 52);
  });
  const plateMat = new THREE.MeshStandardMaterial({ map: plateMap, roughness: 0.48 });
  for (const sign of [-1, 1]) {
    const plate = mesh(
      trim,
      new THREE.PlaneGeometry(0.36, 0.102),
      plateMat,
      [0, sign < 0 ? bumperY : sill + 0.26, sign < 0 ? front - 0.118 : rear + 0.051],
      'license_plate',
    );
    if (sign < 0) plate.rotation.y = PI;
  }

  if (off || suv) {
    const rack = group(exterior, 'roof_rack'),
      ry = roof + 0.14;
    const rz0 = tf + 0.055,
      rz1 = tr - 0.095,
      rx = rw - 0.075;
    for (const side of [-1, 1]) {
      for (const z of [rz0 + 0.19, (rz0 + rz1) / 2, rz1 - 0.17])
        box(rack, [0.078, 0.107, 0.114], [side * rx, roof + 0.087, z], black, 0.018);
      rod(rack, [side * rx, ry, rz0], [side * rx, ry, rz1], off ? 0.031 : 0.025, black, 10);
      if (off) {
        rod(rack, [side * rx, ry + 0.115, rz0], [side * rx, ry + 0.115, rz1], 0.022, black);
        for (let i = 0; i < 5; i++)
          rod(
            rack,
            [side * rx, ry, rz0 + (i * (rz1 - rz0)) / 4],
            [side * rx, ry + 0.115, rz0 + (i * (rz1 - rz0)) / 4],
            0.018,
            black,
          );
      }
    }
    for (let i = 0; i < (off ? 10 : 2); i++) {
      const z = rz0 + (i * (rz1 - rz0)) / (off ? 9 : 1);
      box(rack, [rx * 2, 0.03, off ? 0.053 : 0.08], [0, ry, z], black, 0.01);
    }
    if (off) {
      for (const z of [rz0, rz1]) rod(rack, [-rx, ry + 0.115, z], [rx, ry + 0.115, z], 0.023, black);
      const bag = material('expedition_canvas', '#847a50', 0.91);
      box(rack, [1.03, 0.225, 0.68], [-0.13, ry + 0.135, rz1 - 0.48], bag, 0.082);
      for (const x of [-0.44, 0.2])
        box(rack, [0.046, 0.232, 0.684], [x, ry + 0.139, rz1 - 0.48], dark, 0.044);
      for (const x of [-0.58, -0.21, 0.21, 0.58]) {
        box(rack, [0.21, 0.143, 0.095], [x, ry + 0.052, rz0 - 0.019], black, 0.027);
        box(headlights, [0.168, 0.103, 0.017], [x, ry + 0.052, rz0 - 0.076], headMat, 0.017);
      }
    }
    batch(rack);
  }
  if (off) {
    const py = bumperY + 0.245;
    const wordmark = texture(512, 42, (c) => {
      c.clearRect(0, 0, 512, 42);
      c.font = 'bold 33px Arial';
      c.textAlign = 'center';
      c.fillStyle = '#f9efca';
      c.fillText('F I E L D F O R M', 256, 33);
    });
    box(exterior, [w - 0.115, 0.065, 0.065], [0, noseY - 0.034, front + 0.014], paint, 0.012);
    const badge = mesh(
      trim,
      new THREE.PlaneGeometry(0.746, 0.061),
      new THREE.MeshStandardMaterial({ map: wordmark, transparent: true, alphaTest: 0.25, roughness: 0.44 }),
      [0, noseY - 0.035, front - 0.021],
    );
    badge.rotation.y = PI;
    badge.castShadow = false;
    for (const z of [-axle, axle]) {
      rod(trim, [-hw + 0.17, r, z], [hw - 0.17, r, z], 0.054, dark, 10);
      box(trim, [0.221, 0.176, 0.206], [0.115, r, z], black, 0.065);
      for (const side of [-1, 1]) {
        beam(trim, [side * 0.54, r + 0.012, z], [side * 0.54, sill + 0.02, z + 0.42], 0.069, 0.04, black);
        beam(trim, [side * 0.54, r + 0.012, z], [side * 0.54, sill + 0.02, z - 0.42], 0.069, 0.04, black);
      }
    }
    rod(trim, [0.105, r + 0.027, -axle], [0.105, r + 0.027, axle], 0.039, steel);
    rod(trim, [-0.535, py, front - 0.18], [0.535, py, front - 0.18], 0.035, black, 10);
    for (const side of [-1, 1]) {
      rod(
        trim,
        [side * 0.59, bumperY - 0.052, front - 0.15],
        [side * 0.535, py, front - 0.18],
        0.039,
        black,
        10,
      );
      rod(
        trim,
        [side * 0.49, py - 0.115, front - 0.174],
        [side * 0.72, py - 0.12, front - 0.12],
        0.024,
        black,
      );
      box(trim, [0.065, 0.058, 0.15], [side * 0.56, bumperY - 0.102, front - 0.08], steel, 0.02);
      for (const z of [front + 0.34, cf - 0.17])
        box(trim, [0.059, 0.062, 0.11], [side * (hw - 0.08), belt - 0.003, z], black, 0.009);
    }
    const skid = box(trim, [1.07, 0.068, 0.5], [0, sill - 0.017, front + 0.12], steel, 0.027);
    skid.rotation.x = -0.25;
    for (let i = -2; i <= 2; i++)
      box(trim, [0.055, 0.013, 0.22], [i * 0.16, sill + 0.017, front + 0.14], dark, 0.012).rotation.x = -0.25;
    const sx = -hw - 0.085;
    rod(trim, [sx, belt - 0.16, cf - 0.13], [sx, belt + 0.16, cf - 0.13], 0.055, black, 12);
    rod(trim, [sx, belt + 0.16, cf - 0.13], [sx, roof + 0.005, tf - 0.046], 0.055, black, 12);
    box(trim, [0.137, 0.09, 0.18], [sx, roof + 0.018, tf - 0.09], black, 0.022);
    for (const side of [-1, 1]) {
      box(trim, [0.145, 0.025, 0.78], [side * 0.682, belt + 0.006, -1.418], paint, 0.013);
      for (let i = 0; i < 6; i++)
        box(trim, [0.14, 0.012, 0.022], [side * 0.677, belt + 0.025, cf - 0.15 - i * 0.046], black, 0.004);
    }
    const expeditionMark = texture(256, 256, (c) => {
      c.clearRect(0, 0, 256, 256);
      c.fillStyle = '#f1e8c9';
      c.beginPath();
      c.arc(128, 124, 105, 0, PI * 2);
      c.fill();
      c.strokeStyle = '#4b5140';
      c.lineWidth = 3;
      c.beginPath();
      c.arc(128, 124, 96, 0, PI * 2);
      c.stroke();
      c.fillStyle = '#414a3c';
      c.textAlign = 'center';
      c.font = 'bold 18px Arial';
      c.fillText('FIELD SERIES', 128, 82);
      c.font = 'bold 88px Arial';
      c.fillText('04', 128, 165);
      c.font = 'bold 11px monospace';
      c.fillText('ALL TERRAIN', 128, 187);
    });
    const decal = new THREE.MeshStandardMaterial({
      map: expeditionMark,
      transparent: true,
      alphaTest: 0.1,
      roughness: 0.55,
      depthWrite: false,
    });
    for (const side of [-1, 1]) {
      const d = mesh(trim, new THREE.PlaneGeometry(0.405, 0.405), decal, [
        side * (hw + 0.023),
        belt - 0.342,
        -0.215,
      ]);
      d.rotation.y = (side * PI) / 2;
      d.castShadow = false;
    }
  }
  if (sport) {
    box(trim, [w + 0.095, 0.054, 0.34], [0, sill - 0.017, front + 0.032], black, 0.025);
    for (const side of [-1, 1]) {
      box(trim, [0.32, 0.158, 0.1], [side * 0.724, sill + 0.153, front - 0.015], dark, 0.028);
      for (let j = 0; j < 3; j++)
        box(trim, [0.27, 0.012, 0.105], [side * 0.724, sill + 0.1 + j * 0.044, front - 0.031], black);
      box(trim, [0.059, 0.145, 0.11], [side * 0.6, belt - 0.014, rear - 0.22], black, 0.014);
    }
    box(exterior, [w - 0.23, 0.047, 0.189], [0, belt + 0.072, rear - 0.224], paint, 0.021);
    box(trim, [w - 0.31, 0.12, 0.33], [0, sill + 0.007, rear - 0.02], black, 0.024);
    for (let j = -3; j <= 3; j++)
      box(trim, [0.026, 0.14, 0.32], [j * 0.181, sill - 0.007, rear - 0.005], dark);
  }

  const tread = texture(
    256,
    128,
    (c) => {
      c.fillStyle = '#9a9b95';
      c.fillRect(0, 0, 256, 128);
      for (let i = -1; i < 17; i++)
        for (let j = 0; j < 4; j++) {
          c.fillStyle = '#c9cbc3';
          c.beginPath();
          const x = i * 16 + (j % 2) * 8,
            y = j * 32;
          c.moveTo(x, y + 3);
          c.lineTo(x + 11, y + 3);
          c.lineTo(x + 18, y + 27);
          c.lineTo(x + 7, y + 27);
          c.closePath();
          c.fill();
        }
    },
    false,
  );
  tread.wrapS = THREE.RepeatWrapping;
  tread.repeat.x = 3;
  const rubber = material('tire_rubber', '#303331', 0.94);
  rubber.bumpMap = tread;
  rubber.bumpScale = off ? 0.006 : 0.003;
  const lugMat = material('tread_blocks', '#343734', 0.93),
    hubDark = material('hub_inset', '#393d39', 0.54, 0.5);
  const wheels = {} as Record<Corner, THREE.Object3D>,
    calipers = {} as Record<Corner, THREE.Group>;
  const rr = r * (off ? 0.53 : sport ? 0.77 : suv ? 0.663 : 0.718);
  const wheelTemplates = new Map<number, THREE.Group>();
  const makeWheel = (parent: THREE.Object3D, name: string, side: number) => {
    const template = wheelTemplates.get(side);
    if (template) {
      const copy = template.clone(true);
      copy.name = name;
      copy.position.set(0, 0, 0);
      copy.rotation.set(0, 0, 0, 'YXZ');
      parent.add(copy);
      return copy;
    }
    const wheel = group(parent, name);
    wheel.rotation.order = 'YXZ';
    const pt = (rad: number, x: number) => new THREE.Vector2(rad, x);
    const rad = r - (off ? 0.023 : 0);
    const profile = [
      pt(rr - 0.01, -tire * 0.47),
      pt(rr + 0.018, -tire * 0.508),
      pt(rad * 0.84, -tire * 0.53),
      pt(rad * 0.945, -tire * 0.48),
      pt(rad, -tire * 0.35),
      pt(rad, tire * 0.35),
      pt(rad * 0.945, tire * 0.48),
      pt(rad * 0.84, tire * 0.53),
      pt(rr + 0.018, tire * 0.508),
      pt(rr - 0.01, tire * 0.47),
      pt(rr - 0.01, -tire * 0.47),
    ];
    const tg = new THREE.LatheGeometry(profile, 40);
    tg.rotateZ(PI / 2);
    mesh(wheel, tg, rubber, [0, 0, 0]);
    if (off)
      for (let i = 0; i < 34; i++)
        for (const row of [-1, 1]) {
          const a = (i * 2 * PI) / 34 + row * 0.027;
          const lug = box(
            wheel,
            [tire * 0.55, 0.039, 0.068],
            [row * tire * 0.253, (r - 0.019) * Math.cos(a), (r - 0.019) * Math.sin(a)],
            lugMat,
          );
          lug.rotation.order = 'XYZ';
          lug.rotation.x = a;
          lug.rotateY(row * 0.34);
          if (i % 2 === 0) {
            const shoulder = box(
              wheel,
              [0.018, 0.066, 0.072],
              [row * tire * 0.504, r * 0.906 * Math.cos(a), r * 0.906 * Math.sin(a)],
              lugMat,
            );
            shoulder.rotation.x = a + 0.14;
          }
        }
    const faceX = side * tire * 0.488;
    disc(wheel, rr, tire * 0.9, [0, 0, 0], hubDark, 'x', 36);
    disc(wheel, rr * 0.865, 0.013, [side * tire * 0.409, 0, 0], steel, 'x', 32);
    const ring = mesh(wheel, new THREE.TorusGeometry(rr - 0.008, 0.014, 6, 40), rim, [faceX, 0, 0]);
    ring.rotation.y = PI / 2;
    for (const ratio of [0.84, 0.887]) {
      const bead = mesh(wheel, new THREE.TorusGeometry(rad * ratio, 0.0035, 4, 40), rubber, [
        side * tire * 0.528,
        0,
        0,
      ]);
      bead.rotation.y = PI / 2;
    }
    if (off) {
      const shape = new THREE.Shape();
      shape.absarc(0, 0, rr * 0.92, 0, PI * 2, false);
      for (let j = 0; j < 8; j++) {
        const a = (j * PI) / 4;
        const hole = new THREE.Path();
        hole.absarc(Math.cos(a) * rr * 0.674, Math.sin(a) * rr * 0.674, rr * 0.168, 0, PI * 2, true);
        shape.holes.push(hole);
      }
      const g = new THREE.ExtrudeGeometry(shape, {
        depth: 0.016,
        bevelEnabled: true,
        bevelSegments: 1,
        bevelSize: 0.003,
        bevelThickness: 0.003,
        curveSegments: 4,
      });
      g.rotateY((side * PI) / 2);
      mesh(wheel, g, rim, [faceX - side * 0.013, 0, 0]);
    } else {
      const n = sport ? 5 : suv ? 6 : 10;
      for (let j = 0; j < n; j++) {
        const a = (j * PI * 2) / n;
        for (const fork of sport ? [-1, 1] : [0]) {
          const ab = a + fork * 0.158 + (suv ? 0.075 : 0);
          beam(
            wheel,
            [faceX + side * 0.002, Math.sin(a) * rr * 0.205, Math.cos(a) * rr * 0.205],
            [faceX, Math.sin(ab) * rr * 0.932, Math.cos(ab) * rr * 0.932],
            0.028,
            suv ? 0.052 : 0.026,
            rim,
          );
        }
      }
    }
    disc(wheel, rr * 0.33, 0.036, [faceX + side * 0.012, 0, 0], rim, 'x');
    disc(wheel, rr * 0.182, 0.047, [faceX + side * 0.035, 0, 0], hubDark, 'x');
    for (let j = 0; j < 5; j++) {
      const a = (j * PI * 2) / 5;
      disc(
        wheel,
        0.014,
        0.021,
        [faceX + side * 0.036, Math.sin(a) * rr * 0.26, Math.cos(a) * rr * 0.26],
        steel,
        'x',
        6,
      );
    }
    batch(wheel);
    wheelTemplates.set(side, wheel);
    return wheel;
  };
  const caliperMat = material('caliper_finish', sport ? '#b9482f' : '#5b625b', 0.53, 0.35);
  for (const corner of corners) {
    const side = corner[1] === 'l' ? -1 : 1,
      z = corner[0] === 'f' ? -axle : axle;
    const wheel = makeWheel(wheelGroup, corner, side);
    wheel.rotation.order = 'YXZ';
    wheel.position.set(side * (hw - tire * (off ? 0.19 : 0.34)), r, z);
    wheels[corner] = wheel;
    const caliper = group(brakes, `caliper_${corner}`);
    caliper.rotation.order = 'YXZ';
    caliper.position.copy(wheel.position);
    box(caliper, [0.055, rr * 0.61, 0.067], [side * tire * 0.445, 0.015, rr * 0.64], caliperMat, 0.018);
    calipers[corner] = caliper;
  }
  if (off) {
    const spare = makeWheel(exterior, 'rear_spare', 1);
    spare.rotation.y = -PI / 2;
    spare.position.set(-0.21, 1.24, rear + tire * 0.54);
    box(trim, [0.16, 0.36, 0.22], [-0.21, 1.24, rear + 0.035], black, 0.021);
  }

  const seats = group(interior, 'seats'),
    seatX = w * 0.229;
  const cushionY = sill + (off || suv ? 0.27 : 0.19),
    seatHeight = Math.min(0.6, roof - cushionY - 0.265);
  const seatZ = off ? 0.02 : sport ? 0.17 : 0.025;
  const seatNames = ['driver_seat', 'front_passenger', 'rear_left_passenger', 'rear_right_passenger'];
  for (let i = 0; i < 4; i++) {
    const seat = group(seats, seatNames[i]);
    const z = seatZ + (i >= 2 ? (off || suv ? 1.1 : sport ? 0.79 : 0.89) : 0);
    seat.position.set((i % 2 === 0 ? -1 : 1) * seatX, cushionY, z);
    box(seat, [0.451, 0.135, 0.491], [0, 0, 0], upholstery, 0.055);
    box(seat, [0.337, 0.04, 0.375], [0, 0.061, -0.02], insert, 0.018);
    box(seat, [0.447, seatHeight, 0.141], [0, seatHeight * 0.53, 0.196], upholstery, 0.062).rotation.x =
      0.114;
    box(seat, [0.311, seatHeight * 0.78, 0.042], [0, seatHeight * 0.51, 0.114], insert, 0.018).rotation.x =
      0.114;
    for (const side of [-1, 1]) {
      box(
        seat,
        [0.073, seatHeight * 0.83, sport ? 0.185 : 0.131],
        [side * 0.193, seatHeight * 0.47, 0.115],
        upholstery,
        0.034,
      ).rotation.x = 0.13;
      rod(seat, [side * 0.08, seatHeight, 0.224], [side * 0.08, seatHeight + 0.117, 0.235], 0.012, steel);
    }
    for (let j = 0; j < 4; j++)
      box(
        seat,
        [0.28, 0.009, 0.012],
        [0, 0.115 + j * seatHeight * 0.146, 0.083 + j * 0.009],
        upholstery,
        0.003,
      );
    box(seat, [0.28, 0.175, 0.133], [0, seatHeight + 0.113, 0.234], upholstery, 0.052);
    if (i >= 2 && !off && !suv) {
      seat.scale.y = sport ? 0.68 : 0.78;
      seat.position.y -= sport ? 0.065 : 0.035;
    }
    batch(seat);
  }
  const dashZ = cf + (sport ? 0.295 : 0.236),
    dashY = belt - 0.058;
  box(cabin, [w - 0.173, 0.218, 0.394], [0, dashY, dashZ], dash, 0.054);
  box(cabin, [w - 0.192, 0.063, 0.031], [0, dashY - 0.006, dashZ + 0.195], off ? insert : black, 0.012);
  const ledMat = material('ambient_light', '#abc8a1', 0.32);
  ledMat.emissive.set('#a5d2aa');
  ledMat.emissiveIntensity = 0.7;
  const cabinLed = box(
    interior,
    [w - 0.215, 0.009, 0.011],
    [0, dashY - 0.053, dashZ + 0.214],
    ledMat,
    0.004,
    'cabin_led',
  );
  for (const x of [-hw + 0.198, hw - 0.198, 0.282]) {
    box(cabin, [0.125, 0.082, 0.021], [x, dashY + 0.003, dashZ + 0.207], dark, 0.014);
    for (let j = 0; j < 3; j++)
      box(cabin, [0.11, 0.009, 0.014], [x, dashY - 0.025 + j * 0.025, dashZ + 0.223], steel);
  }
  for (const side of [-1, 1])
    for (const zz of [seatZ, seatZ + 0.91]) {
      box(cabin, [0.055, 0.29, 0.72], [side * (hw - 0.086), belt - 0.189, zz], upholstery, 0.027);
      box(cabin, [0.106, 0.061, 0.417], [side * (hw - 0.139), belt - 0.223, zz + 0.005], dash, 0.022);
      box(cabin, [0.019, 0.027, 0.105], [side * (hw - 0.122), belt - 0.103, zz - 0.16], steel, 0.006);
    }
  const cluster = group(interior, 'dashboard_cluster');
  cluster.position.set(-seatX, dashY + 0.1, dashZ + 0.181);
  cluster.rotation.x = -0.16;
  box(cluster, [0.392, 0.194, 0.083], [0, 0.004, 0], black, 0.037);
  const needles: THREE.Group[] = [];
  for (let i = 0; i < 2; i++) {
    const x = i === 0 ? -0.094 : 0.094;
    disc(cluster, 0.084, 0.019, [x, 0, 0.051], steel, 'z', 32);
    const map = meterTexture(i === 1),
      gauge = new THREE.MeshStandardMaterial({
        map,
        emissiveMap: map,
        emissive: '#d8e9d9',
        emissiveIntensity: 0.46,
        roughness: 0.4,
      });
    mesh(cluster, new THREE.CircleGeometry(0.078, 36), gauge, [x, 0, 0.064], i ? 'rpm_dial' : 'speed_dial');
    const needle = group(cluster, i ? 'rpm_needle' : 'speed_needle');
    needle.position.set(x, 0, 0.068);
    box(needle, [0.0037, 0.062, 0.002], [0, 0.022, 0], material('needle_orange', '#ff8a43', 0.45));
    disc(needle, 0.008, 0.004, [0, 0, 0.003], black, 'z', 12);
    needles.push(needle);
  }
  const column = group(interior, 'steering_column');
  column.position.set(-seatX, dashY - 0.006, dashZ + 0.422);
  column.rotation.x = -0.31;
  rod(column, [0, 0, -0.237], [0, 0, 0], 0.043, black);
  const steeringWheel = group(column, 'steering_wheel');
  mesh(steeringWheel, new THREE.TorusGeometry(sport ? 0.161 : 0.172, 0.019, 8, 40), black, [0, 0, 0]);
  for (const a of [-PI / 2.32, PI / 2.32, PI]) {
    beam(steeringWheel, [0, 0, 0.003], [Math.sin(a) * 0.158, Math.cos(a) * 0.158, 0], 0.033, 0.022, steel);
  }
  box(steeringWheel, [0.125, 0.093, 0.052], [0, 0, 0.018], dash, 0.031);
  box(steeringWheel, [0.041, 0.011, 0.005], [0, 0.006, 0.047], steel, 0.003);
  batch(steeringWheel);
  const consoleY = cushionY + 0.032;
  box(cabin, [0.243, consoleY - sill, 0.914], [0, (consoleY + sill) / 2, seatZ - 0.08], black, 0.045);
  box(cabin, [0.183, 0.011, 0.207], [0, consoleY + 0.009, seatZ - 0.239], steel, 0.015);
  const gearShifter = group(interior, 'gear_shifter');
  gearShifter.position.set(0, consoleY + 0.015, seatZ - 0.239);
  rod(gearShifter, [0, 0, 0], [0, 0.138, 0], 0.014, steel);
  box(gearShifter, [0.057, 0.059, 0.079], [0, 0.153, 0], black, 0.023);
  box(cabin, [0.213, 0.079, 0.272], [0, consoleY + 0.037, seatZ + 0.197], upholstery, 0.031);
  const pedals = group(interior, 'pedals');
  const pedalParts = [group(pedals, 'throttle'), group(pedals, 'brake')];
  pedalParts.forEach((p, i) => {
    p.position.set(-seatX + (i === 0 ? 0.127 : -0.017), sill + 0.367, dashZ + 0.135);
    p.rotation.x = -0.15;
    rod(p, [0, 0, 0], [0, -0.16, 0.035], 0.014, steel);
    box(p, [i === 0 ? 0.055 : 0.095, 0.098, 0.027], [0, -0.17, 0.045], dark, 0.009);
    for (let j = 0; j < 3; j++)
      box(p, [i === 0 ? 0.042 : 0.077, 0.008, 0.005], [0, -0.2 + j * 0.024, 0.061], steel);
    batch(p);
  });
  const screenFrame = group(interior, 'infotainment_console');
  screenFrame.position.set(0.036, dashY + 0.114, dashZ + 0.229);
  screenFrame.rotation.x = -0.128;
  box(screenFrame, [0.319, 0.191, 0.027], [0, 0, 0], black, 0.009);
  const navMap = navigationTexture();
  const infotainmentAnchor = mesh(
    screenFrame,
    new THREE.PlaneGeometry(0.304, 0.171),
    new THREE.MeshStandardMaterial({
      map: navMap,
      emissiveMap: navMap,
      emissive: '#ffffff',
      emissiveIntensity: 0.5,
      roughness: 0.38,
    }),
    [0, 0, 0.015],
    'infotainment_screen',
  );
  infotainmentAnchor.userData = {
    anchor: true,
    aspect: '16:9',
    widthMeters: 0.304,
    heightMeters: 0.171,
    normal: '+Z',
  };
  const mount = group(interior, 'phone_mount');
  mount.position.set(-seatX - 0.236, dashY + 0.113, dashZ + 0.196);
  rod(mount, [0, -0.057, -0.027], [0, 0.032, 0.048], 0.013, black);
  disc(mount, 0.036, 0.018, [0, 0.032, 0.054], black, 'z');
  const phoneMountAnchor = new THREE.Object3D();
  phoneMountAnchor.name = 'phone_snap_anchor';
  phoneMountAnchor.position.set(0, 0.032, 0.065);
  mount.add(phoneMountAnchor);
  box(cabin, [0.251, 0.071, 0.041], [0, roof - 0.165, tf + 0.123], black, 0.015);
  box(cabin, [0.221, 0.05, 0.007], [0, roof - 0.163, tf + 0.148], steel, 0.01);
  rod(cabin, [0, roof - 0.051, tf + 0.08], [0, roof - 0.144, tf + 0.121], 0.013, black);
  if (!off) {
    // Shape the ends as one continuous surface, including the lamp housings.
    // Evaluating the warp in root space keeps the trim fitted to the pressed metal.
    root.updateMatrixWorld(true);
    const p = new THREE.Vector3(),
      inv = new THREE.Matrix4();
    for (const assembly of [exterior, lights])
      assembly.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const attr = o.geometry.getAttribute('position');
        inv.copy(o.matrixWorld).invert();
        let changed = false;
        for (let i = 0; i < attr.count; i++) {
          p.fromBufferAttribute(attr, i).applyMatrix4(o.matrixWorld);
          const nose = 1 - THREE.MathUtils.smoothstep(p.z, front + 0.01, front + 0.92),
            tail = THREE.MathUtils.smoothstep(p.z, rear - 0.65, rear);
          if (nose === 0 && tail === 0) continue;
          const edge = Math.min(1.15, Math.abs(p.x) / hw);
          p.z += (nose * (sport ? 0.39 : 0.23) - tail * 0.142) * edge ** 2.8;
          p.x *= 1 - nose * 0.055 - tail * 0.024;
          p.y -= nose * edge ** 1.4 * (sport ? 0.032 : 0.018);
          p.applyMatrix4(inv);
          attr.setXYZ(i, p.x, p.y, p.z);
          changed = true;
        }
        if (changed) {
          attr.needsUpdate = true;
          o.geometry.computeVertexNormals();
          o.geometry.computeBoundingBox();
          o.geometry.computeBoundingSphere();
        }
      });
  }
  batch(frames);
  batch(headlights);
  batch(tails);
  batch(brakeLights);
  batch(cabin);
  batch(trim);
  batch(exterior);

  const cameraAnchors = {
    chase: new THREE.Vector3(0, roof + 1.25, rear + 4.4),
    driverEye: new THREE.Vector3(-seatX, roof - 0.227, seatZ + 0.221),
    passengerEye: new THREE.Vector3(seatX, roof - 0.227, seatZ + 0.221),
    infotainmentFocus: infotainmentAnchor.getWorldPosition(new THREE.Vector3()),
  };
  Object.defineProperty(root.userData, 'parts', {
    enumerable: false,
    value: {
      exterior,
      windows,
      headlights,
      taillights: tails,
      brake_lights: brakeLights,
      turn_signals: signalParts,
      brake_calipers: calipers,
      throttle: pedalParts[0],
      brake: pedalParts[1],
      dashboard_cluster: cluster,
      speed_needle: needles[0],
      rpm_needle: needles[1],
      cabin_led: cabinLed,
      seats,
    },
  });
  let spin = 0;
  const updateVisuals = (state: VehicleTelemetryVisuals, elapsedTime: number) => {
    spin = (spin + state.wheelSpinDelta) % (PI * 2);
    const steer = clamp(state.steeringAngle, -0.72, 0.72);
    for (const corner of corners) {
      wheels[corner].rotation.x = spin;
      wheels[corner].rotation.y = corner[0] === 'f' ? steer : 0;
      calipers[corner].rotation.y = corner[0] === 'f' ? steer : 0;
      const enabled =
        state.turnSignal === 'hazard' || state.turnSignal === (corner[1] === 'l' ? 'left' : 'right');
      signalMats[corner].emissiveIntensity = enabled && Math.floor(elapsedTime * 2.7) % 2 === 0 ? 2.2 : 0.035;
    }
    steeringWheel.rotation.z = steer * 13.2;
    const gear = clamp(Math.round(state.gear), -1, 6);
    gearShifter.rotation.x = gear === 0 ? 0 : gear < 0 ? -0.22 : gear % 2 ? -0.19 : 0.19;
    gearShifter.rotation.z = gear < 0 ? 0.28 : gear === 0 ? 0 : 0.15 - Math.floor((gear - 1) / 2) * 0.15;
    pedalParts[0].rotation.x = -0.15 + clamp(state.throttle, 0, 1) * 0.34;
    pedalParts[1].rotation.x = -0.15 + clamp(state.brake, 0, 1) * 0.27;
    needles[0].rotation.z = PI * 0.75 - clamp(Math.abs(state.speedKmh) / 240, 0, 1) * PI * 1.5;
    needles[1].rotation.z = PI * 0.75 - clamp(state.rpm / 8000, 0, 1) * PI * 1.5;
    headMat.emissiveIntensity = state.headlights ? 2.65 : 0.1;
    tailMat.emissiveIntensity = state.headlights ? 0.67 : 0.075;
    brakeMat.emissiveIntensity = 0.045 + clamp(state.brake, 0, 1) * 3.1;
    ledMat.color.set(state.cabinLedColor);
    ledMat.emissive.set(state.cabinLedColor);
  };
  updateVisuals(
    {
      speedKmh: 0,
      rpm: 800,
      gear: 0,
      steeringAngle: 0,
      wheelSpinDelta: 0,
      throttle: 0,
      brake: 0,
      headlights: false,
      turnSignal: 'none',
      cabinLedColor: '#b3d7aa',
    },
    0,
  );
  root.updateMatrixWorld(true);
  return {
    root,
    wheels,
    steeringWheel,
    gearShifter,
    phoneMountAnchor,
    infotainmentAnchor,
    cameraAnchors,
    setPaintColor: (hex) => {
      paint.color.set(hex);
    },
    updateVisuals,
  };
}

/**
 * Adapter connecting `createVehicleAsset` to the frozen `src/contracts.ts`
 * `BuiltVehicleAsset` contract without altering internal geometry or PBR materials.
 */
export function createPlayerVehicle(
  archetype: VehicleArchetypeId,
  paintHex?: string,
  _avatarConfig?: AvatarConfig,
): MasterBuiltVehicleAsset {
  const built = createVehicleAsset(archetype, paintHex);

  const chase = new THREE.Object3D();
  chase.name = 'CameraAnchor_Chase';
  chase.position.copy(built.cameraAnchors.chase);

  const driverEye = new THREE.Object3D();
  driverEye.name = 'CameraAnchor_DriverEye';
  driverEye.position.copy(built.cameraAnchors.driverEye);

  const passengerEye = new THREE.Object3D();
  passengerEye.name = 'CameraAnchor_PassengerEye';
  passengerEye.position.copy(built.cameraAnchors.passengerEye);

  const infotainmentFocus = new THREE.Object3D();
  infotainmentFocus.name = 'CameraAnchor_InfotainmentFocus';
  // Offset slightly back (+Z) from the screen face so camera looks cleanly at infotainmentAnchor
  infotainmentFocus.position.copy(built.cameraAnchors.infotainmentFocus).add(new THREE.Vector3(0, 0.04, 0.46));

  built.root.add(chase, driverEye, passengerEye, infotainmentFocus);

  return {
    archetype,
    root: built.root,
    wheels: built.wheels,
    steeringWheel: built.steeringWheel,
    gearShifter: built.gearShifter,
    phoneMountAnchor: built.phoneMountAnchor,
    infotainmentAnchor: built.infotainmentAnchor,
    cameraAnchors: {
      chase,
      driverEye,
      passengerEye,
      infotainmentFocus,
    },
    setPaintColor: built.setPaintColor,
    updateVisuals: (state: VehicleTelemetry, elapsedTime: number) => {
      built.updateVisuals(
        {
          speedKmh: state.speedKmh,
          rpm: state.rpm,
          gear: state.gear,
          steeringAngle: state.steeringAngle,
          wheelSpinDelta: state.wheelSpinDelta,
          throttle: state.throttle,
          brake: state.brake,
          headlights: state.headlights,
          turnSignal: state.turnSignal === 'off' ? 'none' : state.turnSignal,
          cabinLedColor: state.cabinLedColor,
        },
        elapsedTime,
      );
    },
    dispose: () => {
      const geos = new Set<THREE.BufferGeometry>();
      const mats = new Set<THREE.Material>();
      const maps = new Set<THREE.Texture>();
      built.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        geos.add(obj.geometry);
        for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) mats.add(m);
      });
      mats.forEach((m) => {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) maps.add(v);
        m.dispose();
      });
      maps.forEach((t) => t.dispose());
      geos.forEach((g) => g.dispose());
      built.root.removeFromParent();
    },
  };
}

/**
 * Loads a pre-baked player vehicle `.glb` from `/models/vehicles/<archetype>.glb`
 * with cached geometries and cloned mutable materials, falling back automatically
 * to the procedural `createPlayerVehicle` generator if loading fails.
 */
export async function loadPlayerVehicleGLB(
  archetype: VehicleArchetypeId,
  paintHex?: string,
  _avatarConfig?: AvatarConfig,
): Promise<MasterBuiltVehicleAsset> {
  const url = PLAYER_VEHICLE_GLB_URLS[archetype];
  try {
    const template = await loadCachedGLB(url);
    const mutableNames = new Set([
      'metallic_paint',
      'ambient_light',
      'projector_glass',
      'red_tail_lens',
      'brake_lens',
      'amber_fl',
      'amber_fr',
      'amber_rl',
      'amber_rr',
    ]);
    const { root, materialsByName, clonedMaterials } = cloneGLBScene(template, mutableNames);

    const wheelsGroup = root.getObjectByName('wheels') ?? root;
    const findWheel = (name: string, fallbackPos: [number, number, number]) => {
      const found = wheelsGroup.getObjectByName(name);
      if (found) return found;
      const node = new THREE.Object3D();
      node.name = name;
      node.position.set(...fallbackPos);
      root.add(node);
      return node;
    };

    const s = specs[archetype];
    const axle = s.wheelbase * 0.5;
    const hw = s.w * 0.5;
    const wheels = {
      fl: findWheel('fl', [-hw + 0.12, s.r, -axle]),
      fr: findWheel('fr', [hw - 0.12, s.r, -axle]),
      rl: findWheel('rl', [-hw + 0.12, s.r, axle]),
      rr: findWheel('rr', [hw - 0.12, s.r, axle]),
    };
    for (const corner of corners) {
      wheels[corner].rotation.order = 'YXZ';
    }

    const steeringWheel =
      root.getObjectByName('steeringWheel') ??
      root.getObjectByName('steering_wheel') ??
      new THREE.Object3D();
    const gearShifter =
      root.getObjectByName('gearShifter') ??
      root.getObjectByName('gear_shifter') ??
      new THREE.Object3D();
    const phoneMountAnchor =
      root.getObjectByName('phoneSnapAnchor') ??
      root.getObjectByName('phone_snap_anchor') ??
      new THREE.Object3D();
    const infotainmentAnchor =
      root.getObjectByName('infotainmentScreen') ??
      root.getObjectByName('infotainment_screen') ??
      new THREE.Object3D();

    infotainmentAnchor.userData = {
      ...infotainmentAnchor.userData,
      anchor: true,
      aspect: '16:9',
      widthMeters: 0.304,
      heightMeters: 0.171,
      normal: '+Z',
    };

    const speedNeedle = root.getObjectByName('speedNeedle');
    const rpmNeedle = root.getObjectByName('rpmNeedle');
    const throttlePedal = root.getObjectByName('throttle');
    const brakePedal = root.getObjectByName('brake');
    const calipers: Record<Corner, THREE.Object3D | undefined> = {
      fl: root.getObjectByName('caliperFL'),
      fr: root.getObjectByName('caliperFR'),
      rl: root.getObjectByName('caliperRL'),
      rr: root.getObjectByName('caliperRR'),
    };
    for (const corner of corners) {
      const cal = calipers[corner];
      if (cal) cal.rotation.order = 'YXZ';
    }

    const paintMat = materialsByName.get('metallic_paint') as THREE.MeshStandardMaterial | undefined;
    if (paintHex && paintMat) paintMat.color.set(paintHex);

    const headMat = materialsByName.get('projector_glass') as THREE.MeshStandardMaterial | undefined;
    const tailMat = materialsByName.get('red_tail_lens') as THREE.MeshStandardMaterial | undefined;
    const brakeMat = materialsByName.get('brake_lens') as THREE.MeshStandardMaterial | undefined;
    const ledMat = materialsByName.get('ambient_light') as THREE.MeshStandardMaterial | undefined;
    const signalMats: Record<Corner, THREE.MeshStandardMaterial | undefined> = {
      fl: materialsByName.get('amber_fl') as THREE.MeshStandardMaterial | undefined,
      fr: materialsByName.get('amber_fr') as THREE.MeshStandardMaterial | undefined,
      rl: materialsByName.get('amber_rl') as THREE.MeshStandardMaterial | undefined,
      rr: materialsByName.get('amber_rr') as THREE.MeshStandardMaterial | undefined,
    };

    const seatX = s.w * 0.229;
    const seatZ = archetype === 'offroad' ? 0.02 : archetype === 'sports' ? 0.17 : 0.025;
    const rear = s.l / 2;

    const chase = new THREE.Object3D();
    chase.name = 'CameraAnchor_Chase';
    chase.position.set(0, s.roof + 1.25, rear + 4.4);

    const driverEye = new THREE.Object3D();
    driverEye.name = 'CameraAnchor_DriverEye';
    driverEye.position.set(-seatX, s.roof - 0.227, seatZ + 0.221);

    const passengerEye = new THREE.Object3D();
    passengerEye.name = 'CameraAnchor_PassengerEye';
    passengerEye.position.set(seatX, s.roof - 0.227, seatZ + 0.221);

    root.updateMatrixWorld(true);
    const infoWorldPos = new THREE.Vector3();
    infotainmentAnchor.getWorldPosition(infoWorldPos);
    const infotainmentFocus = new THREE.Object3D();
    infotainmentFocus.name = 'CameraAnchor_InfotainmentFocus';
    infotainmentFocus.position.copy(infoWorldPos).add(new THREE.Vector3(0, 0.04, 0.46));

    root.add(chase, driverEye, passengerEye, infotainmentFocus);

    let spin = 0;
    const updateVisuals = (state: VehicleTelemetry, elapsedTime: number) => {
      spin = (spin + state.wheelSpinDelta) % (PI * 2);
      const steer = clamp(state.steeringAngle, -0.72, 0.72);
      const blinkOn = Math.floor(elapsedTime * 2.7) % 2 === 0;
      const signal = state.turnSignal === 'off' ? 'none' : state.turnSignal;

      for (const corner of corners) {
        wheels[corner].rotation.x = spin;
        wheels[corner].rotation.y = corner[0] === 'f' ? steer : 0;
        const cal = calipers[corner];
        if (cal) cal.rotation.y = corner[0] === 'f' ? steer : 0;

        const sigMat = signalMats[corner];
        if (sigMat) {
          const enabled =
            signal === 'hazard' || signal === (corner[1] === 'l' ? 'left' : 'right');
          sigMat.emissiveIntensity = enabled && blinkOn ? 2.2 : 0.035;
        }
      }

      steeringWheel.rotation.z = steer * 13.2;
      const gear = clamp(Math.round(state.gear), -1, 6);
      gearShifter.rotation.x = gear === 0 ? 0 : gear < 0 ? -0.22 : gear % 2 ? -0.19 : 0.19;
      gearShifter.rotation.z = gear < 0 ? 0.28 : gear === 0 ? 0 : 0.15 - Math.floor((gear - 1) / 2) * 0.15;

      if (throttlePedal) throttlePedal.rotation.x = -0.15 + clamp(state.throttle, 0, 1) * 0.34;
      if (brakePedal) brakePedal.rotation.x = -0.15 + clamp(state.brake, 0, 1) * 0.27;
      if (speedNeedle) speedNeedle.rotation.z = PI * 0.75 - clamp(Math.abs(state.speedKmh) / 240, 0, 1) * PI * 1.5;
      if (rpmNeedle) rpmNeedle.rotation.z = PI * 0.75 - clamp(state.rpm / 8000, 0, 1) * PI * 1.5;

      if (headMat) headMat.emissiveIntensity = state.headlights ? 2.65 : 0.1;
      if (tailMat) tailMat.emissiveIntensity = state.headlights ? 0.67 : 0.075;
      if (brakeMat) brakeMat.emissiveIntensity = 0.045 + clamp(state.brake, 0, 1) * 3.1;
      if (ledMat) {
        ledMat.color.set(state.cabinLedColor);
        ledMat.emissive.set(state.cabinLedColor);
      }
    };

    return {
      archetype,
      root,
      wheels,
      steeringWheel,
      gearShifter,
      phoneMountAnchor,
      infotainmentAnchor,
      cameraAnchors: {
        chase,
        driverEye,
        passengerEye,
        infotainmentFocus,
      },
      setPaintColor: (hex: string) => {
        paintMat?.color.set(hex);
      },
      updateVisuals,
      dispose: () => {
        clonedMaterials.forEach((m) => m.dispose());
        root.removeFromParent();
      },
    };
  } catch {
    return createPlayerVehicle(archetype, paintHex, _avatarConfig);
  }
}

/**
 * Exports `vehicle.root` as a binary `.glb` ArrayBuffer using Three.js `GLTFExporter`.
 */
export async function exportVehicleToGLB(asset: MasterBuiltVehicleAsset): Promise<ArrayBuffer> {
  const exporter = new GLTFExporter();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      asset.root,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(result);
        } else {
          const json = JSON.stringify(result);
          resolve(new TextEncoder().encode(json).buffer);
        }
      },
      (error) => reject(error),
      { binary: true },
    );
  });
}
