import "dotenv/config";
import assert from "node:assert/strict";

/**
 * Milestone 3N verification — fuel, range and refuelling.
 * Exercises the real HTTP route, which runs exactly the pure model the
 * solver and the cluster use, and asserts the physics of the numbers.
 */

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";

async function get(path) {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json() };
}

try {
  const { status, body } = await get("/api/fuel?vehicle=gt&litres=30&speed=90&throttle=0.5&rpm=3200");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  const failed = Object.entries(body.rules).filter(([, ok]) => !ok).map(([name]) => name);
  assert.deepEqual(failed, [], `rules failed: ${failed.join(", ")}`);
  console.log(`Rules: ${Object.keys(body.rules).length}/${Object.keys(body.rules).length} fuel rules hold ✓`);

  const tank = body.tank;
  assert.equal(tank.litres, 64, "the GT should carry a 64 L tank");
  assert(Math.abs(body.input.litres - 30) < 0.01);
  console.log(`Tank: ${tank.label} · ${body.state.fraction.toFixed(2)} full · ${body.rangeKm} km range · ${body.l100} L/100 at 90 km/h ✓`);

  // Consumption must rise with load, ballast, surface and speed.
  const s = body.samples;
  assert(s.idleFlow > 0, "an idling engine must still burn fuel");
  assert(s.fullLoadFlow > s.cruiseFlow, "full load must cost more than a cruise");
  assert(s.cruiseFlow > s.coastFlow, "coasting must cost less than cruising");
  assert(s.heavyMassFlow > s.cruiseFlow, "ballast must cost fuel");
  assert(s.wetFlow > s.cruiseFlow, "wet tarmac must cost a little more");
  assert(s.offroadFlow > s.cruiseFlow, "gravel must cost more");
  console.log(
    `Consumption: idle ${s.idleFlow.toFixed(1)} L/h · coast ${s.coastFlow.toFixed(1)} · cruise ${s.cruiseFlow.toFixed(1)} · full load ${s.fullLoadFlow.toFixed(1)} ✓`,
  );

  // Range must be honest.
  assert(s.rangeFull > s.rangeHalf, "a fuller tank must go further");
  assert.equal(s.rangeEmpty, 0, "an empty tank has no range");
  assert(s.rangeThirsty < s.rangeFull, "driving thirstily must shorten the estimate");
  assert.equal(s.l100stopped, null, "L/100 km is meaningless below walking pace");
  assert(s.l100at20 !== null && s.l100at90 !== null, "L/100 km should be reported once moving");
  assert(s.l100at20 > s.l100at90, "crawling must cost more per 100 km than cruising");
  console.log(`Range: full ${s.rangeFull} km · half ${s.rangeHalf} km · empty ${s.rangeEmpty} km · thirsty ${s.rangeThirsty} km ✓`);

  // Reserves and refuelling.
  assert(s.reserveState.delivery < 1, "the reserve must cut power");
  assert.equal(s.emptyState.delivery, 0, "an empty tank must deliver nothing");
  assert.equal(s.refuelTwoSeconds, 28, "a 9 L/s pump gives 18 L in two seconds");
  assert.equal(s.refuelFullStop, tank.litres, "refuelling must stop at the brim");
  console.log("Refuelling: 9 L/s, never overfills, reserve fades the power ✓");

  // Forecourts come from the real road network.
  assert(body.stationCount >= 2, "the road network should carry forecourts");
  assert(body.nearest, "a point on the road should have a nearest forecourt");
  assert(body.stations.every((station) => !station.name.match(/^$/)));
  console.log(`Forecourts: ${body.stationCount} along the loop · nearest “${body.nearest.name}” at ${body.nearest.distanceM} m ✓`);

  // Every archetype answers, and an unknown one falls back safely.
  for (const vehicle of ["hatchback", "gt", "offroad", "spaceship"]) {
    const result = await get(`/api/fuel?vehicle=${vehicle}`);
    assert.equal(result.status, 200, `${vehicle} should answer 200`);
    assert.equal(result.body.ok, true);
    assert(Object.values(result.body.rules).every(Boolean), `${vehicle} broke a rule`);
    assert(result.body.tank.litres > 0);
  }
  console.log("Archetypes: hatchback, gt and offroad answer; an unknown vehicle falls back safely ✓");

  // Empty tank: no range, no delivery.
  const dry = await get("/api/fuel?litres=0&throttle=1&rpm=6000");
  assert.equal(dry.body.state.level, "empty");
  assert.equal(dry.body.state.delivery, 0);
  assert.equal(dry.body.state.warning, "Out of fuel");
  console.log("Empty tank: level empty, delivery 0, warning shown ✓");

  console.log("Milestone 3N end-to-end fuel smoke test passed ✓");
} catch (error) {
  console.error("Fuel smoke test failed:", error);
  process.exitCode = 1;
}
