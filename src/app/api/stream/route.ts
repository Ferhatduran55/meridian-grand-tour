import { getLobbyState, type ViewOrigin } from "@/lib/lobby";
import { bus } from "@/lib/bus";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Server-Sent Events transport — the authoritative tick stream.
 *
 * Clients hold one long-lived connection and receive:
 *   · `state`  — the full lobby snapshot (2 Hz), computed with spatial
 *                interest management against the caller's origin
 *   · `notice` — immediate broker events (ride requests, seat changes,
 *                media casts) so the phone can chime the instant they land
 *
 * Heartbeat comments every 15 s keep proxies from dropping the socket.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const view: ViewOrigin =
    Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : null;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const snapshot = async () => {
        try {
          send("state", await getLobbyState(view));
        } catch {
          /* transient database error — the next tick retries */
        }
      };

      void snapshot();
      unsubscribe = bus.subscribe((message) => send(message.event, message.data));

      const tick = setInterval(() => void snapshot(), 2500);
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          closed = true;
        }
      }, 15000);

      const teardown = () => {
        if (closed) return;
        closed = true;
        clearInterval(tick);
        clearInterval(heartbeat);
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          /* already closed by the client */
        }
      };

      request.signal.addEventListener("abort", teardown);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
