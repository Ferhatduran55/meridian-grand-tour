import assert from "node:assert/strict";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";

async function get(path) {
  const response = await fetch(`${base}${path}`);
  return { response, body: response.headers.get("content-type")?.includes("application/json") ? await response.json() : null };
}

try {
  const geodata = await import("../src/lib/sim/world-data.ts");
  assert.deepEqual(geodata.boundsForRadius({ latitude: 0, longitude: 0 }, 1000), [
    { south: -1000 / 111320, west: -1000 / 111320, north: 1000 / 111320, east: 1000 / 111320 },
  ]);
  assert.deepEqual(geodata.boundsForRadius({ latitude: 0, longitude: 179.999 }, 1000).length, 2);
  assert.equal(geodata.terrariumElevation(128, 0, 0), 0);
  assert.equal(geodata.terrariumElevation(128, 100, 0), 100);
  assert.deepEqual(geodata.mercatorTile({ latitude: 0, longitude: 0 }, 1), { x: 1, y: 1, z: 1 });
  const wrappedTiles = geodata.mercatorTilesForBounds(
    geodata.boundsForRadius({ latitude: 0, longitude: 179.999 }, 1000),
    10,
  );
  assert(wrappedTiles.some((tile) => tile.x === 0));
  assert(wrappedTiles.some((tile) => tile.x === 1023));
  assert.equal(new Set(wrappedTiles.map((tile) => `${tile.z}/${tile.x}/${tile.y}`)).size, wrappedTiles.length);
  assert.throws(() => geodata.mercatorTilesForBounds([], 10), RangeError);
  console.log("Geospatial math: bounds, antimeridian tile coverage, Terrarium decode and XYZ projection ✓");

  for (const path of [
    "/api/world-data/roads?lon=-121.8",
    "/api/world-data/roads?lat=91&lon=0",
    "/api/world-data/roads?lat=35&lon=0&radius=9000",
  ]) {
    const result = await get(path);
    assert.equal(result.response.status, 400, `${path} should be rejected`);
    assert.equal(result.body.ok, false);
  }
  console.log("OSM input validation: missing coordinates, invalid latitude and excessive radius rejected ✓");

  for (const path of [
    "/api/world-data/dem?z=2&x=4&y=1",
    "/api/world-data/dem?z=17&x=0&y=0",
    "/api/world-data/dem?z=2&x=1.5&y=1",
    "/api/world-data/dem?z=2&x=1",
    "/api/world-data/dem?z=&x=0&y=0",
  ]) {
    const result = await get(path);
    assert.equal(result.response.status, 400, `${path} should be rejected`);
    assert.equal(result.body.ok, false);
  }
  console.log("DEM input validation: out-of-range tile, unsupported zoom and fractional index rejected ✓");

  const latitude = 36.2704;
  const longitude = -121.8081;
  const zoom = 10;
  const tileCount = 2 ** zoom;
  const x = Math.floor(((longitude + 180) / 360) * tileCount);
  const latitudeRadians = (latitude * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latitudeRadians) + 1 / Math.cos(latitudeRadians)) / Math.PI) / 2) * tileCount,
  );
  const dem = await fetch(`${base}/api/world-data/dem?z=${zoom}&x=${x}&y=${y}`);
  assert.equal(dem.status, 200, `DEM tile returned HTTP ${dem.status}`);
  assert.equal(dem.headers.get("content-type"), "image/png");
  assert.match(dem.headers.get("x-world-data-attribution") ?? "", /Mapzen terrain/);
  const png = new Uint8Array(await dem.arrayBuffer());
  assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "DEM tile must be a PNG");
  console.log(`DEM tile: zoom ${zoom} XYZ ${x}/${y}, valid Terrarium PNG and attribution ✓`);

  const roads = await get(`/api/world-data/roads?lat=${latitude}&lon=${longitude}&radius=1000`);
  assert.equal(roads.response.status, 200, JSON.stringify(roads.body));
  assert.equal(roads.body.source, "OpenStreetMap");
  assert.equal(roads.body.attribution, "© OpenStreetMap contributors");
  assert(roads.body.roads.length > 0, "The selected area should contain OSM roads");
  assert(
    roads.body.roads.every((road) => road.geometry.length >= 2 && road.geometry.every((point) =>
      Number.isFinite(point.latitude) && Number.isFinite(point.longitude),
    )),
    "Road geometry must contain valid geodetic coordinates",
  );
  assert(roads.body.buildings.every((building) => building.geometry.length >= 3));
  assert(roads.body.osmTimestamp, "The response should retain the source data timestamp");
  console.log(`OSM data: ${roads.body.roads.length} roads, ${roads.body.buildings.length} buildings, source timestamp and attribution ✓`);

  console.log("World-data provider smoke test passed ✓");
} catch (error) {
  console.error("World-data provider smoke test failed:", error);
  process.exitCode = 1;
}
