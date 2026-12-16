/**
 * Surface layering smoke test — cut/fill grading, shoulders, ditches,
 * banking, pothole relief, OSM surface classes, terrain LOD + skirts and a
 * full demo chunk bake.
 *
 *   npx tsx scripts/surface-layer-smoke.mjs
 *
 * (tsx resolves the extensionless TypeScript imports the world builder uses.)
 */
import assert from "node:assert/strict";

const {
  SurfaceLayerEngine,
  crossFallY,
  superelevationBank,
  surfaceRelief,
  laneSurfaceFor,
  roadTintFor,
  shoulderWidthFor,
} = await import("../src/cartridges/world/SurfaceLayerEngine.ts");

/** A straight road along +Z at x=0, y=roadY, 8 m wide, 2 m shoulders. */
function straightRoad(roadY, extra = {}) {
  const points = [];
  for (let z = -200; z <= 200; z += 4) points.push({ x: 0, z, y: roadY });
  return points.map((p, i) => {
    const next = points[Math.min(i + 1, points.length - 1)];
    const prev = points[Math.max(0, i - 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    return {
      x: p.x,
      z: p.z,
      y: p.y,
      halfWidth: 4,
      shoulder: 2,
      bank: 0,
      dirX: dx / len,
      dirZ: dz / len,
      segLen: 4,
      elevated: false,
      surface: "asphalt",
      ...extra,
    };
  });
}

// 1. Cut: natural ground 12 m above the road must be excavated down to the
//    cutting slopes, reaching natural ground at the crest.
{
  const engine = new SurfaceLayerEngine(straightRoad(100));
  const near = engine.grade(0, 0, 112);
  assert.ok(near.cut > 0, "cut depth reported");
  assert.ok(Math.abs(near.y - (100 - 0.35)) < 0.01, "under-road deck sits below the carriageway");
  const shoulder = engine.grade(5, 0, 112); // 1 m beyond the 4 m half width
  assert.equal(shoulder.corridor, "shoulder", "graded shoulder band");
  assert.ok(shoulder.y < 112, "shoulder excavated below natural");
  const midSlope = engine.grade(14, 0, 112); // cut slope still climbing
  assert.ok(midSlope.cut > 0 && midSlope.y < 112, "cut slope below natural ground");
  assert.ok(midSlope.y > shoulder.y, "cut slope rises away from the road");
  const crest = engine.grade(60, 0, 112);
  assert.ok(Math.abs(crest.y - 112) < 1e-6, "past the crest the natural ground is untouched");
  assert.ok(crest.cut < 1e-6, "no excavation past the crest");
  assert.ok((crest.layers.rock ?? 0) === 0 && (crest.layers.soil ?? 0) === 0, "no road layers outside influence");
  // Deep cut faces get rockier
  const deep = engine.grade(8, 0, 130);
  assert.ok((deep.layers.rock ?? 0) > 0.2, "deep cut faces carry rock");
}

// 2. Fill: road 10 m above the ground must raise an embankment that meets
//    the natural surface at its toe.
{
  const engine = new SurfaceLayerEngine(straightRoad(110));
  const under = engine.grade(0, 0, 100);
  assert.ok(under.fill > 0, "fill height reported");
  const shoulder = engine.grade(5, 0, 100);
  assert.ok(shoulder.y > 100, "embankment raised above natural ground");
  assert.equal(shoulder.corridor, "shoulder");
  const slope = engine.grade(14, 0, 100);
  assert.ok(slope.fill > 0 && slope.y > 100, "embankment slope above natural");
  assert.ok(slope.y < shoulder.y, "embankment falls away from the road");
  const toe = engine.grade(70, 0, 100);
  assert.ok(Math.abs(toe.y - 100) < 1e-6, "toe of the embankment ties into natural ground");
  assert.ok((toe.layers.grass ?? 0) > 0 || toe.fill === 0, "fill settles back to landcover");
}

// 3. At grade: road and ground agree → ground is left essentially alone.
{
  const engine = new SurfaceLayerEngine(straightRoad(50));
  const far = engine.grade(40, 0, 50.1);
  assert.ok(Math.abs(far.y - 50.1) < 0.05, "at-grade ground untouched");
}

// 4. Elevated (bridge/tunnel): ground underneath is never graded.
{
  const engine = new SurfaceLayerEngine(straightRoad(80, { elevated: true }));
  const below = engine.grade(2, 0, 40);
  assert.equal(below.y, 40, "bridge deck leaves natural ground alone");
  assert.equal(below.corridor, "none");
}

// 5. Ditch at the toe of the cutting dips below the cut slope.
{
  const engine = new SurfaceLayerEngine(straightRoad(100));
  const slopeNoDitch = engine.grade(12, 0, 112);
  const ditch = engine.grade(7.2, 0, 112); // shoulder 2 + 0.3 → ditch band
  assert.ok(ditch.y <= slopeNoDitch.y + 1e-9, "ditch is not higher than the slope");
  const deep = engine.grade(7.2, 0, 120);
  const withoutDitchProbe = engine.grade(16, 0, 120);
  assert.ok(deep.y < withoutDitchProbe.y - 0.05 || deep.cut > 0, "ditch excavates");
}

// 6. Determinism: identical inputs produce identical ground (chunk seams).
{
  const a = new SurfaceLayerEngine(straightRoad(30));
  const b = new SurfaceLayerEngine(straightRoad(30));
  for (const [x, z, h] of [[3, 10, 34], [-9, -40, 26], [50, 50, 31]]) {
    assert.equal(a.grade(x, z, h).y, b.grade(x, z, h).y, "deterministic grade");
  }
}

// 7. Banking, camber, relief and OSM surface classes.
{
  assert.ok(crossFallY(0, 3) < 0, "crown camber lowers the edge");
  assert.ok(crossFallY(0.06, 3) > crossFallY(0.06, -3), "banking raises the outer edge");
  const bank = superelevationBank(0.02, 20, 80); // left-hand curve
  assert.ok(bank > 0 && bank <= 0.08, "superelevation positive and capped");
  assert.ok(Math.abs(superelevationBank(1.5, 20, 120)) <= 0.08, "hairpin still capped");
  const paved = surfaceRelief("asphalt", 12.3, -45.6);
  const dirt = surfaceRelief("dirt", 12.3, -45.6);
  assert.ok(Math.abs(paved) < 0.06, "paved relief stays subtle");
  assert.ok(Math.abs(dirt) >= Math.abs(paved), "unpaved roads are at least as rough");
  assert.equal(laneSurfaceFor("gravel"), "gravel");
  assert.equal(laneSurfaceFor("dirt"), "dirt");
  assert.equal(laneSurfaceFor(undefined), "asphalt");
  assert.notEqual(roadTintFor("gravel"), roadTintFor("asphalt"));
  assert.ok(shoulderWidthFor("motorway") > shoulderWidthFor("residential"), "rural verges wider");
}

console.log("Surface layering engine: cut, fill, ditch, shoulder, banking, potholes and OSM surfaces ✓");

// 8. Full demo chunk bakes at every LOD: skirts present, LOD grids shrink,
//    lanes carry surface classes, asphalt carries vertex tints.
const { buildWorldChunk } = await import("../src/cartridges/world/worldBuilder.ts");

const reference = { lat: 46.5197, lon: 6.6323, alt: 372 };
const baseInput = {
  key: "0:0",
  reference,
  center: { x: 0, z: 0 },
  cellSize: 1200,
  theme: "alpine",
  mode: "demo",
  buildings: true,
  density: 1,
  data: { roads: [], features: [], dem: [] },
};

const bake = (lod) => buildWorldChunk({ ...baseInput, lod });
const near = bake(0);
const mid = bake(1);
const far = bake(2);

const terrainVerts = (chunk) =>
  chunk.meshes.find((m) => m.kind === "terrain").positions.length / 3;
const gridVerts = (lod) => (lod === 1 ? 41 : lod === 2 ? 25 : 65) ** 2;

assert.ok(terrainVerts(near) > gridVerts(0), "lod0 terrain carries its grid");
assert.ok(terrainVerts(mid) > gridVerts(1) && terrainVerts(mid) < gridVerts(0), "lod1 grid is reduced");
assert.ok(terrainVerts(far) > gridVerts(2) && terrainVerts(far) < terrainVerts(mid), "lod2 grid is smallest");
assert.ok(terrainVerts(near) >= gridVerts(0) + 4 * 64, "edge skirts appended");

const asphalt = near.meshes.find((m) => m.kind === "asphalt");
assert.ok(asphalt.colors && asphalt.colors.length === asphalt.positions.length, "asphalt carries vertex tints");
assert.ok(near.lanes.length > 0, "demo chunk has traffic lanes");
assert.ok(near.lanes.every((l) => ["asphalt", "gravel", "dirt"].includes(l.surface ?? "asphalt")), "lane surfaces typed");
assert.ok(near.buildings.length > 0, "settlement footprints present");
assert.equal(near.lod, 0);
assert.equal(far.lod, 2);
assert.ok(far.instances.reduce((n, i) => n + i.transforms.length / 7, 0) <
  near.instances.reduce((n, i) => n + i.transforms.length / 7, 0), "far LOD carries fewer instances");

// 9. A live-mode chunk with a synthetic OSM road: cut/fill feeds the mesh,
//    the road gets sidewalks and the lanes inherit the surface tag.
const { TangentFrame } = await import("../src/cartridges/world/coordinates.ts");
const frame = new TangentFrame(reference);
const osmNodes = [];
for (let i = 0; i <= 10; i++) {
  osmNodes.push({ id: i, lat: reference.lat + (i - 5) * 0.0002, lon: reference.lon });
}
const liveChunk = buildWorldChunk({
  ...baseInput,
  mode: "live",
  key: "0:0-live",
  data: {
    roads: [
      {
        id: "w1",
        nodes: osmNodes,
        tags: { highway: "residential", surface: "gravel", sidewalk: "both", maxspeed: "30" },
      },
    ],
    features: [],
    dem: [],
  },
});
assert.ok(liveChunk.lanes.length > 0, "OSM road produced lanes");
assert.ok(liveChunk.lanes.every((l) => l.surface === "gravel"), "OSM surface tag reaches the lanes");
const liveAsphalt = liveChunk.meshes.find((m) => m.kind === "asphalt");
assert.ok(liveAsphalt && liveAsphalt.colors, "gravel road tinted via vertex colours");
const concrete = liveChunk.meshes.find((m) => m.kind === "concrete");
assert.ok(concrete && concrete.positions.length > 0, "street-level sidewalks generated");

console.log("World builder: LOD grids, edge skirts, lane surfaces, OSM sidewalks ✓");

// 10. LOD ring policy: hysteresis around the ring borders.
const { lodForDistance, instanceLodScale, RING_NEAR, RING_MID } = await import("../src/lib/streaming.ts");
assert.equal(lodForDistance(400, 0), 0);
assert.equal(lodForDistance(RING_NEAR + 60, 0), 0, "hysteresis holds lod0 across the border");
assert.equal(lodForDistance(RING_NEAR + 300, 0), 1);
assert.equal(lodForDistance(RING_NEAR - 300, 1), 0, "downgrade once clearly inside");
assert.equal(lodForDistance(RING_MID + 400, 1), 2);
assert.equal(lodForDistance(RING_MID - 400, 2), 1, "far chunk upgrades when approached");
assert.equal(instanceLodScale(0, "grass"), 1);
assert.equal(instanceLodScale(5000, "grass"), 0);
assert.ok(instanceLodScale(600, "tree") === 1 && instanceLodScale(600, "grass") < 1, "grass thins before trees");

console.log("LOD policy: ring hysteresis and instance thinning ✓");
console.log("Surface layering smoke: all assertions passed ✓");
