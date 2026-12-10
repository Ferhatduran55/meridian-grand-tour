import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tripPhotos } from "@/db/schema";
import { isUuid } from "@/lib/reaction-feed";
import { readOrNull, usingDatabase } from "@/lib/db-fallback";
import { getMemoryPhoto } from "@/lib/lobby-memory";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Serve a captured trip card only when its thumbnail is requested.
 * Data URLs never enter the feed JSON or SSE frames.
 */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!isUuid(id)) return Response.json({ error: "Invalid photo id." }, { status: 400 });

  const stored = await readOrNull(async () => {
    const [row] = await db.select({ src: tripPhotos.src }).from(tripPhotos).where(eq(tripPhotos.id, id)).limit(1);
    return row ?? null;
  });
  // No database: the seeded and freshly captured photographs live in memory.
  const photo = stored ?? (await usingDatabase() ? null : getMemoryPhoto(id) ?? null);
  if (!photo) return Response.json({ error: "Photo not found." }, { status: 404 });

  if (/^images\/[a-z0-9_./-]+$/i.test(photo.src) && !photo.src.includes("..")) {
    return Response.redirect(new URL(`/${photo.src}`, request.url), 307);
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/=]+)$/i.exec(photo.src);
  if (!match || match[2].length > 6_000_000) {
    return Response.json({ error: "Image unavailable." }, { status: 404 });
  }
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0 || bytes.length > 4_500_000) {
    return Response.json({ error: "Image unavailable." }, { status: 404 });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": `image/${match[1].toLowerCase()}`,
      "cache-control": "public, max-age=3600",
      "content-length": String(bytes.length),
    },
  });
}
