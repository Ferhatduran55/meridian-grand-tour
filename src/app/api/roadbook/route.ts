import { db } from "@/db";
import { annotations, players, tripLegs, tripPhotos, waypoints } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import {
  formatRoadbook,
  roadbookEntries,
  roadbookSummary,
  type RoadbookInput,
} from "@/lib/roadbook";
import { queryString } from "@/lib/api";
import { readOrNull } from "@/lib/db-fallback";
import { fallbackRoadbookInput } from "@/lib/world-fallback";

export const dynamic = "force-dynamic";

/**
 * Roadbook export. `?format=text` returns the plain-text roadbook as a
 * download; otherwise the structured summary, entries and text together.
 *
 *   /api/roadbook?playerId=…&format=text
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const playerId = queryString(url, "playerId", "");
  const asText = url.searchParams.get("format") === "text";

  const rows = await readOrNull(() =>
    Promise.all([
      db.select().from(tripLegs).orderBy(desc(tripLegs.startedAt)),
      db.select().from(tripPhotos).orderBy(desc(tripPhotos.createdAt)),
      db.select().from(waypoints),
      db.select().from(players),
      db.select().from(annotations).orderBy(desc(annotations.createdAt)),
    ]),
  );

  // No database: build the same roadbook from the seeded world.
  if (!rows) {
    const input = fallbackRoadbookInput(playerId);
    const text = formatRoadbook(input);
    if (asText) {
      return new Response(text, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": 'attachment; filename="meridian-roadbook.txt"',
        },
      });
    }
    return Response.json(
      {
        ok: true,
        summary: roadbookSummary(input),
        entries: roadbookEntries(input).slice(-40),
        text,
      },
      { headers: { "cache-control": "no-store, max-age=0" } },
    );
  }

  const [legRows, photoRows, pinRows, playerRows, noteRows] = rows;

  const mine = <T extends { playerId: string | null }>(rows: T[]): T[] =>
    playerId ? rows.filter((row) => row.playerId === playerId) : rows;
  const names = new Map(playerRows.map((p) => [p.id, p.handle]));

  const input: RoadbookInput = {
    driver: playerId
      ? (names.get(playerId) ?? "Traveller")
      : playerRows.find((p) => p.isLocal)?.handle ?? "Traveller",
    vehicle: playerRows.find((p) => !playerId || p.id === playerId)?.vehicle ?? "vehicle",
    legs: mine(legRows).map((leg) => ({
      id: leg.id,
      distanceKm: leg.distanceKm,
      topSpeedKmh: leg.topSpeedKmh,
      avgSpeedKmh: leg.avgSpeedKmh,
      movingSeconds: leg.movingSeconds,
      roadName: leg.roadName,
      weather: leg.weather,
      vehicle: leg.vehicle,
      startedAt: leg.startedAt.toISOString(),
      endedAt: leg.endedAt ? leg.endedAt.toISOString() : null,
    })),
    photos: mine(photoRows).map((photo) => ({
      id: photo.id,
      title: photo.title,
      caption: photo.meta ? `${photo.title} · ${photo.mood}` : null,
      createdAt: photo.createdAt.toISOString(),
    })),
    waypoints: pinRows.map((pin) => ({
      id: pin.id,
      label: pin.label,
      note: pin.note,
      latitude: pin.latitude,
      longitude: pin.longitude,
    })),
    notes: mine(noteRows).map((note) => ({
      id: note.id,
      note: note.note,
      author: note.author || names.get(note.playerId ?? "") || "Traveller",
      tags: note.tags ?? [],
      at: note.createdAt.toISOString(),
      targetType: note.targetType,
    })),
  };

  const text = formatRoadbook(input);

  if (asText) {
    return new Response(text, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": 'attachment; filename="meridian-roadbook.txt"',
      },
    });
  }

  return Response.json(
    {
      ok: true,
      summary: roadbookSummary(input),
      // the most recent 40 entries — the export carries the whole log
      entries: roadbookEntries(input).slice(-40),
      text,
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
