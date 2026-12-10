import { NextRequest } from "next/server";
import { closeSocket, handleUpstream, openSocket } from "@/lib/socket-server";
import {
  encodeFrame,
  isStale,
  LineFramer,
  parseUpstream,
  type DownstreamFrame,
} from "@/lib/socket";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * The tick socket.
 *
 * A POST whose request body is the client→server channel and whose response
 * is the server→client channel. Both directions are newline-delimited JSON,
 * and both carry per-connection sequence numbers so a gap is detectable.
 *
 * This is a genuine long-lived duplex stream — the client can push frames
 * while the server is still writing — rather than a poll, and it is scoped
 * to one player, interest-filtered, and torn down on abort.
 */
export async function POST(request: NextRequest) {
  const encoder = new TextEncoder();
  const id = `sock_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const framer = new LineFramer();

  const teardown = (reason: string) => {
    if (closed) return;
    closed = true;
    closeSocket(id, reason);
    try {
      controller?.close();
    } catch {
      /* already closed */
    }
  };

  const connection = openSocket({
    id,
    send: (frame: DownstreamFrame) => {
      if (closed || !controller) return;
      try {
        controller.enqueue(encoder.encode(encodeFrame(frame)));
      } catch {
        teardown("write failed");
      }
    },
    close: teardown,
  });

  // The response is the downstream channel.
  const responseStream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      // Send the protocol banner immediately so the client can verify the
      // handshake before it starts trusting sequence numbers.
      try {
        streamController.enqueue(
          encoder.encode(
            encodeFrame({
              t: "hello",
              seq: 0,
              serverTime: Date.now(),
              heartbeatMs: 12_000,
              interestRadiusKm: 45,
            }),
          ),
        );
      } catch {
        teardown("banner failed");
      }
    },
    cancel() {
      teardown("response cancelled");
    },
  });

  // Consume the request body: this is the upstream channel. Reading it while
  // the response is open is what makes the connection duplex.
  void (async () => {
    try {
      const reader = request.body!.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = framer.push(value);
        for (const line of lines) {
          const parsed = parseUpstream(line);
          if (!parsed.ok) {
            connection.send({ t: "bye", seq: 0, reason: `rejected: ${parsed.error}` });
            teardown(`rejected: ${parsed.error}`);
            return;
          }
          if (isStale(parsed.frame.at)) {
            connection.send({ t: "bye", seq: 0, reason: "frame rejected: stale timestamp" });
            teardown("stale frame");
            return;
          }
          const replies = await handleUpstream(connection, parsed.frame);
          for (const reply of replies) connection.send(reply);
          if (replies.some((reply) => reply.t === "bye")) {
            teardown("server closed");
            return;
          }
        }
      }
    } catch {
      /* the client went away */
    } finally {
      teardown("upstream ended");
    }
  })();

  request.signal.addEventListener("abort", () => teardown("aborted"));

  return new Response(responseStream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
      "x-socket-id": id,
    },
  });
}
