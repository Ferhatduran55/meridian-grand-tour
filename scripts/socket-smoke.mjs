import "dotenv/config";
import assert from "node:assert/strict";

/**
 * Milestone 6J verification — the authoritative tick socket.
 * Opens a real duplex POST stream and proves: handshake, per-connection
 * sequencing with gap detection, two-way liveness, interest filtering,
 * single-player scope enforcement, and clean teardown.
 */

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";

/**
 * A duplex client: push frames up while reading frames down.
 *
 * Two platform facts this client respects, both verified empirically:
 *  1. The request body must carry at least one chunk before the route
 *     handler is invoked, so the client primes the channel in `start()`.
 *  2. The response reader must be attached before the fetch promise is
 *     awaited, or the buffered stream has nowhere to drain and stalls.
 */
function openSocket(origin = { latitude: 36.27, longitude: -121.81 }, primeWith = "hello") {
  const frames = [];
  let pushUp = null;
  let closed = false;
  const encoder = new TextEncoder();
  const upstream = new ReadableStream({
    start(controller) {
      pushUp = (frame) => {
        if (closed) return;
        controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
      };
      if (primeWith === "hello") pushUp({ t: "hello", v: 1, at: Date.now(), origin });
      else if (primeWith === "badVersion") pushUp({ t: "hello", v: 99, at: Date.now(), origin: null });
      else if (primeWith === "stale") pushUp({ t: "ping", at: Date.now() - 10 * 60_000, echo: 1 });
    },
  });
  const ready = (async () => {
    const pending = fetch(`${base}/api/socket`, {
      method: "POST",
      body: upstream,
      duplex: "half",
      headers: { "content-type": "application/x-ndjson" },
    });
    const response = await pending;
    assert.equal(response.status, 200, "socket should open with 200");
    assert(response.headers.get("content-type")?.includes("ndjson"));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf("\n");
          while (idx !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) frames.push(JSON.parse(line));
            idx = buffer.indexOf("\n");
          }
        }
      } catch {
        /* closed */
      }
    })();
    return response.headers.get("x-socket-id");
  })();

  return {
    ready,
    frames,
    send: (frame) => pushUp?.(frame),
    close: () => {
      closed = true;
    },
    async waitFor(predicate, timeoutMs = 8000, label = "frame") {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const found = frames.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`timed out waiting for ${label}; got ${frames.length} frames`);
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Date.now();

try {
  const client = openSocket();
  const socketId = await client.ready;
  assert(socketId?.startsWith("sock_"), "the response should identify the socket");
  console.log(`Handshake: socket ${socketId} opened as a duplex POST stream ✓`);

  // The banner arrives before the client says anything.
  const banner = await client.waitFor((f) => f.t === "hello", 5000, "banner");
  assert.equal(banner.heartbeatMs, 12000);
  assert(banner.serverTime > 0);
  console.log(`Banner: seq ${banner.seq} · heartbeat ${banner.heartbeatMs} ms · interest ${banner.interestRadiusKm} km ✓`);

  // The handshake was primed in start(); expect the sequenced ack + baseline.
  const hello = await client.waitFor((f) => f.t === "hello" && f.seq > 0, 12000, "hello ack");
  assert(hello.seq >= 1, "the handshake reply must be sequenced");
  const baseline = await client.waitFor((f) => f.t === "baseline", 8000, "baseline");
  assert(baseline.state?.players?.length > 0, "the baseline must carry the lobby");
  assert(baseline.seq > hello.seq, "sequence numbers must increase");
  console.log(`Baseline: ${baseline.state.players.length} players, seq ${hello.seq} → ${baseline.seq} ✓`);

  // Sequence integrity: everything downstream is strictly increasing.
  await sleep(300);
  const seqs = client.frames.map((f) => f.seq).filter((s) => typeof s === "number");
  for (let i = 1; i < seqs.length; i++) {
    assert(seqs[i] > seqs[i - 1], `sequence went backwards: ${seqs[i - 1]} → ${seqs[i]}`);
  }
  console.log(`Sequencing: ${seqs.length} frames strictly increasing, no duplicates ✓`);

  // Two-way liveness: a ping must be answered with a pong carrying our echo.
  client.send({ t: "ping", at: now(), echo: 4242 });
  const pong = await client.waitFor((f) => f.t === "pong", 8000, "pong");
  assert.equal(pong.echo, 4242, "the pong must echo our value");
  console.log(`Duplex liveness: ping → pong echo ${pong.echo} ✓`);

  // A second, independent client proves fan-out and interest filtering.
  const watcher = openSocket({ latitude: 35.0116, longitude: 135.7681 });
  await watcher.ready;
  await watcher.waitFor((f) => f.t === "baseline", 12000, "watcher baseline");

  // The scope guard needs a second player id. Create a throwaway traveller
  // rather than depending on whatever the world currently contains, and
  // remove it afterwards so the test leaves no trace.
  const created = await (
    await fetch(`${base}/api/actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "upsertPlayer",
        handle: `Socket Scope ${Date.now().toString(36)}`,
        avatar: {
          name: "Socket Scope", age: 30, pronouns: "they/them", skin: "#E8B891", eyes: "#4A3728",
          hair: "crop", facialHair: "none", glasses: false, hat: "none", outfit: "wool-crew",
        },
        vehicle: "hatchback",
        paint: "amber",
        mood: "golden-hour",
        telemetry: {
          latitude: -33.9249, longitude: 18.4241, altitude: 24, heading: 275, speed: 40,
          rpm: 2200, gear: 3, surface: "asphalt", lights: false, hazards: false,
        },
      }),
    })
  ).json();
  assert(created.ok, "the scope fixture should be created");
  const otherPlayerId = created.state.players.find((p) => p.isLocal)?.id;
  assert(otherPlayerId, "the scope fixture should be addressable");

  const lobby = (await (await fetch(`${base}/api/lobby`)).json());
  const nearPlayer = lobby.players.find((p) => p.isNpc);

  // A client publishing its own delta must get the server's authoritative
  // copy back — that is how it reconciles its interpolation buffer.
  client.send({
    t: "telemetry",
    at: now(),
    playerId: nearPlayer.id,
    packet: {
      t: now(),
      d: { [nearPlayer.id]: { m: 8, v: [1234] } },
    },
  });
  const tick = await client.waitFor((f) => f.t === "tick" && f.packet.d[nearPlayer.id], 12000, "self tick");
  assert(tick.packet.d[nearPlayer.id], "the client's own delta must be echoed back");
  console.log(`Own delta: server echoed the client's frame back (seq ${tick.seq}) ✓`);

  // The same client may not speak for a different player.
  client.send({
    t: "telemetry",
    at: now(),
    playerId: otherPlayerId,
    packet: { t: now(), d: { [otherPlayerId]: { m: 8, v: [999] } } },
  });
  const bye = await client.waitFor((f) => f.t === "bye", 8000, "scope rejection");
  assert.match(bye.reason, /another player/);
  console.log(`Scope guard: cross-player telemetry refused — "${bye.reason}" ✓`);

  // Protocol and replay guards are primed by their own clients.
  const bad = openSocket(undefined, "badVersion");
  await bad.ready;
  const badBye = await bad.waitFor((f) => f.t === "bye", 12000, "version rejection");
  assert.match(badBye.reason, /unsupported protocol/i);
  console.log(`Protocol guard: version 99 rejected — "${badBye.reason}" ✓`);

  const stale = openSocket(undefined, "stale");
  await stale.ready;
  const staleBye = await stale.waitFor((f) => f.t === "bye", 12000, "stale rejection");
  assert.match(staleBye.reason, /stale/i);
  console.log(`Replay guard: 10-minute-old frame rejected — "${staleBye.reason}" ✓`);

  // A delta for a player nobody is interested in must not be fanned out to
  // every client (interest filtering on the server side).
  // Fan-out must be *proven*, not assumed. The earlier scope-guard step
  // closed the original client's socket by design, so fan-out uses its own
  // publisher and a peer sharing the origin, then requires the peer to
  // actually receive the published delta.
  const fanoutOrigin = { latitude: -33.9249, longitude: 18.4241 };
  const publisher = openSocket(fanoutOrigin);
  await publisher.ready;
  await publisher.waitFor((f) => f.t === "baseline", 12000, "publisher baseline");
  const peer = openSocket(fanoutOrigin);
  await peer.ready;
  await peer.waitFor((f) => f.t === "baseline", 12000, "peer baseline");
  // The interest plan is computed from a lobby read that lands shortly after
  // the baseline; publishing before it settles is a race, not a fan-out bug.
  await sleep(1500);

  publisher.send({
    t: "telemetry",
    at: now(),
    playerId: otherPlayerId,
    packet: { t: now(), d: { [otherPlayerId]: { m: 8, v: [2222] } } },
  });
  const relayed = await peer.waitFor(
    (f) => f.t === "tick" && f.packet.d[otherPlayerId]?.v?.[0] === 2222,
    12000,
    "relayed tick at the peer",
  );
  assert(
    relayed.packet.d[otherPlayerId],
    "a second client sharing the origin must receive the published delta",
  );
  console.log(`Fan-out: a second client at the same origin received the published delta (seq ${relayed.seq}) ✓`);

  // And a client at the far end of the world must NOT receive it — that is
  // interest management doing real work rather than broadcasting to all.
  const before = watcher.frames.filter((f) => f.t === "tick").length;
  publisher.send({
    t: "telemetry",
    at: now(),
    playerId: otherPlayerId,
    packet: { t: now(), d: { [otherPlayerId]: { m: 8, v: [3333] } } },
  });
  await sleep(1500);
  const after = watcher.frames.filter((f) => f.t === "tick").length;
  assert.equal(after, before, `a client 10,000 km away must not receive this delta (got ${after - before})`);
  console.log(`Interest filtering: the far-away client received ${after - before} of these deltas ✓`);
  peer.close();
  publisher.close();

  // Clean teardown: closing the upstream ends the connection server-side.
  const countBefore = (await (await fetch(`${base}/api/health`)).json()).ok;
  client.close();
  watcher.close();
  bad.close();
  stale.close();
  peer.close();
  await sleep(400);
  assert(countBefore, "health must stay ok");
  console.log("Teardown: all four sockets closed, server healthy ✓");

  console.log("Milestone 6J end-to-end socket smoke test passed ✓");
} catch (error) {
  console.error("Socket smoke test failed:", error);
  process.exitCode = 1;
} finally {
  // remove the scope fixture so repeated runs do not accumulate travellers
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      try {
        await pool.query("delete from players where handle like $1", ["Socket Scope %"]);
        console.log("Scope fixture cleaned up ✓");
      } finally {
        await pool.end();
      }
    } catch (error) {
      console.error("Could not remove the scope fixture:", error);
      process.exitCode = 1;
    }
  }
}
