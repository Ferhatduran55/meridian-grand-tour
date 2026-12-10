import { getRoomMedia, getRoomsBroadcasting } from "@/lib/lobby";

export const dynamic = "force-dynamic";

/**
 * Drift-corrected CarSync media state.
 * A joining passenger computes: elapsed = playing ? (now - mediaUpdatedAt)/1000 + baseSeconds : baseSeconds
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const roomId = url.searchParams.get("roomId");

  if (roomId) {
    const room = await getRoomMedia(roomId);
    if (!room) return Response.json({ ok: false, error: "Room not found" }, { status: 404 });
    return Response.json({
      ok: true,
      media: {
        roomId: room.id,
        videoId: room.mediaVideoId,
        title: room.mediaTitle,
        playing: room.mediaPlaying,
        baseSeconds: room.mediaBaseSeconds,
        serverTimestamp: Date.now(),
        stateTimestamp: room.mediaUpdatedAt.getTime(),
      },
    });
  }

  const broadcasting = await getRoomsBroadcasting();
  return Response.json({
    ok: true,
    rooms: broadcasting.map((r) => ({
      roomId: r.id,
      code: r.code,
      name: r.name,
      videoId: r.mediaVideoId,
      title: r.mediaTitle,
      playing: r.mediaPlaying,
      baseSeconds: r.mediaBaseSeconds,
      stateTimestamp: r.mediaUpdatedAt.getTime(),
      serverTimestamp: Date.now(),
    })),
  });
}
