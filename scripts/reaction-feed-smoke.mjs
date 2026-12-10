import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const databaseUrl = process.env.DATABASE_URL;
const created = { reactions: [], photo: null, leg: null };
const abort = new AbortController();
const secondAbort = new AbortController();
let consuming = Promise.resolve();
let consumingSecond = Promise.resolve();
const notices = [];
const secondNotices = [];

async function json(path, options) {
  const response = await fetch(`${base}${path}`, options);
  return { status: response.status, body: await response.json() };
}

async function act(body) {
  return json("/api/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function waitForReaction(id, sink = notices, timeoutMs = 6000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = sink.find((notice) => notice.kind === "reaction" && notice.item?.id === id);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  throw new Error(`No live SSE reaction for ${id} within ${timeoutMs}ms`);
}

/** Consume one SSE connection, collecting `notice` frames into its sink. */
function startStream(response, sink) {
  return (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.startsWith("event: notice\n")) continue;
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (data) sink.push(JSON.parse(data.slice(6)));
        }
      }
    } catch (error) {
      if (error.name !== "AbortError") throw error;
    }
  })();
}

function cleanup() {
  if (!databaseUrl) return;
  const uuids = (list) => list.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => `'${id}'`).join(",");
  const statements = [];
  if (created.reactions.length) statements.push(`delete from reactions where id in (${uuids(created.reactions)});`);
  if (created.photo) statements.push(`delete from trip_photos where id = '${created.photo}';`);
  if (created.leg) statements.push(`delete from trip_legs where id = '${created.leg}';`);
  if (statements.length) {
    execFileSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-c", statements.join(" ")], { stdio: "ignore" });
  }
}

try {
  const lobby = (await json("/api/lobby")).body;
  const actor = lobby.players.find((player) => player.isNpc);
  const photo = lobby.photos.find((frame) => /^images\//.test(frame.src));
  assert(actor && photo, "The seeded world must have a traveller and a real photo");

  const initial = await json("/api/reactions?limit=1");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.ok, true);
  assert(initial.body.total >= 1, "A new world should have genuine seeded reactions");
  assert.equal(initial.body.items.length, 1);
  assert.equal(Object.values(initial.body.counts).reduce((sum, count) => sum + count, 0), initial.body.total);
  assert(initial.body.nextCursor, "A one-item page must expose its next cursor");
  const older = await json(`/api/reactions?limit=1&before=${encodeURIComponent(initial.body.nextCursor)}`);
  assert.equal(older.status, 200);
  assert.notEqual(initial.body.items[0].id, older.body.items[0].id, "Keyset paging duplicated an item");
  assert(initial.body.items[0].createdAt >= older.body.items[0].createdAt);
  console.log(`Paging: ${initial.body.total} world reactions, stable cursor, no overlap ✓`);

  for (const path of ["/api/reactions?kind=banana", "/api/reactions?type=waypoint", "/api/reactions?before=not-a-cursor"]) {
    const invalid = await json(path);
    assert.equal(invalid.status, 400, `Expected a 400 for ${path}`);
  }
  console.log("Filters: invalid kind, target and cursor rejected ✓");

  // Two listeners: a reaction is a broadcast, not a reply to its author.
  const stream = await fetch(`${base}/api/stream`, { signal: abort.signal });
  const stream2 = await fetch(`${base}/api/stream`, { signal: secondAbort.signal });
  assert.equal(stream.status, 200);
  assert.equal(stream2.status, 200);
  assert(stream.headers.get("content-type")?.includes("text/event-stream"));
  consuming = startStream(stream, notices);
  consumingSecond = startStream(stream2, secondNotices);

  const first = await act({ type: "react", playerId: actor.id, targetType: "photo", targetId: photo.id, kind: "scenic" });
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  const moment = first.body.reaction;
  assert(moment?.id, "A successful reaction must return its resolved moment");
  created.reactions.push(moment.id);
  assert.equal(moment.actor.handle, actor.handle);
  assert.equal(moment.target.title, photo.title);
  assert.equal(moment.target.imageUrl, `/${photo.src}`);
  assert.equal(moment.target.available, true);
  assert(!JSON.stringify(moment).includes("data:image/"));
  const live = await waitForReaction(moment.id);
  const liveSecond = await waitForReaction(moment.id, secondNotices);
  assert.deepEqual(live.item, moment, "SSE and HTTP must describe exactly the same moment");
  assert.deepEqual(liveSecond.item, live.item, "Both listeners must receive the identical moment");
  assert.equal(secondNotices.filter((n) => n.kind === "reaction" && n.item.id === moment.id).length, 1,
    "A listener received the same reaction twice");
  console.log(`SSE broadcast: ${moment.actor.handle} reacted to “${moment.target.title}”; 2 listeners, 1 identical frame each, no embedded image bytes ✓`);

  const filtered = await json("/api/reactions?kind=scenic&type=photo");
  assert.equal(filtered.status, 200);
  assert(filtered.body.items.some((item) => item.id === moment.id));
  assert(filtered.body.items.every((item) => item.kind === "scenic" && item.target.type === "photo"));
  assert.equal(filtered.body.total, filtered.body.counts.scenic);
  console.log("Filters: kind + target combine correctly, with a matching count ✓");

  const realImage = await fetch(`${base}/api/reaction-image?id=${photo.id}`);
  assert.equal(realImage.status, 200);
  assert(realImage.headers.get("content-type")?.startsWith("image/jpeg"));
  console.log("Photography: seeded JPEG resolves without embedding bytes in the feed ✓");

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9NgAAAABJRU5ErkJggg==";
  const title = `Feed smoke ${crypto.randomUUID()}`;
  const added = await act({ type: "addPhoto", title, src: `data:image/png;base64,${png}`, latitude: 35.0116, longitude: 135.7681, mood: "golden-hour" });
  assert.equal(added.status, 200);
  created.photo = added.body.state?.photos.find((frame) => frame.title === title)?.id;
  assert(created.photo, "The captured photo must persist");
  const second = await act({ type: "react", playerId: actor.id, targetType: "photo", targetId: created.photo, kind: "loved" });
  assert.equal(second.status, 200);
  created.reactions.push(second.body.reaction.id);
  assert.equal(second.body.reaction.target.imageUrl, `/api/reaction-image?id=${created.photo}`);
  assert(!JSON.stringify(second.body).includes(png), "The action response leaked an embedded photograph");
  const streamed = await waitForReaction(second.body.reaction.id);
  assert(!JSON.stringify(streamed).includes("data:image/png;base64,"), "The stream leaked a data URI");
  const servedImage = await fetch(`${base}${second.body.reaction.target.imageUrl}`);
  assert.equal(servedImage.status, 200);
  assert.equal(servedImage.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await servedImage.arrayBuffer()).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  console.log("Captured images: feed and SSE stay small; PNG opens on demand ✓");

  const legName = `Smoke Pass ${crypto.randomUUID()}`;
  const opened = await act({ type: "startLeg", playerId: actor.id, latitude: 35.0116, longitude: 135.7681, roadName: legName, weather: "clear", vehicle: "gt" });
  assert.equal(opened.status, 200);
  const closed = await act({ type: "endLeg", playerId: actor.id, latitude: 35.012, longitude: 135.769, distanceKm: 0.2, topSpeedKmh: 70, avgSpeedKmh: 55, movingSeconds: 15, weather: "clear", samples: [
    { t: 0, latitude: 35.0116, longitude: 135.7681, altitude: 56, heading: 90, speedKmh: 45, gear: 3 },
    { t: 15, latitude: 35.012, longitude: 135.769, altitude: 56, heading: 105, speedKmh: 70, gear: 4 },
  ] });
  assert.equal(closed.status, 200);
  const trips = (await json("/api/trips?limit=12")).body;
  created.leg = trips.legs.find((leg) => leg.roadName === legName)?.id;
  assert(created.leg, "The test leg must persist");
  const legReaction = await act({ type: "react", playerId: actor.id, targetType: "leg", targetId: created.leg, kind: "quick" });
  assert.equal(legReaction.status, 200);
  created.reactions.push(legReaction.body.reaction.id);
  assert.equal(legReaction.body.reaction.target.title, legName);
  assert.equal(legReaction.body.reaction.target.replayAvailable, true);
  const tripReaction = await act({ type: "react", playerId: actor.id, targetType: "trip", targetId: actor.id, kind: "cosy" });
  assert.equal(tripReaction.status, 200);
  created.reactions.push(tripReaction.body.reaction.id);
  assert.equal(tripReaction.body.reaction.target.available, true);
  assert.equal(tripReaction.body.reaction.target.type, "trip");
  console.log("Targets: real replayable legs and traveller roadbooks resolve correctly ✓");

  for (const body of [
    { type: "react", playerId: actor.id, targetType: "photo", targetId: photo.id, kind: "banana" },
    { type: "react", playerId: actor.id, targetType: "photo", targetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "loved" },
  ]) {
    const invalid = await act(body);
    assert.equal(invalid.status, 409);
    assert.equal(invalid.body.ok, false);
  }
  console.log("Writes: unknown reaction and missing target refused ✓");
  console.log("Milestone 4K end-to-end smoke test passed ✓");
} catch (error) {
  console.error("Reaction feed smoke test failed:", error);
  process.exitCode = 1;
} finally {
  abort.abort();
  secondAbort.abort();
  await consuming.catch(() => {});
  await consumingSecond.catch(() => {});
  try {
    cleanup();
    console.log("Test reactions, photo and leg cleaned up ✓");
  } catch (error) {
    console.error("Could not clean up test records:", error);
    process.exitCode = 1;
  }
}
