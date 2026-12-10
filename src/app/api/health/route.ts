import { isDatabaseAvailable } from "@/db";
import { db } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

/**
 * Health probe.
 *
 * The simulation runs without PostgreSQL: the lobby, trips, profiles,
 * roadbook and reaction feed all fall back to the seeded in-memory world.
 * So a missing database is reported as `mode: "offline"` with a 200 — the
 * service is healthy, only the durable store is absent. A genuinely broken
 * process still fails loudly elsewhere.
 */
export async function GET() {
  let database = false;
  try {
    await db.execute(sql`select 1`);
    database = true;
  } catch {
    database = await isDatabaseAvailable();
  }

  return Response.json(
    {
      ok: true,
      database,
      mode: database ? "database" : "offline",
      ...(database ? {} : { note: "Serving the seeded in-memory world." }),
      uptimeSeconds: Math.round(process.uptime()),
      serverTime: new Date().toISOString(),
    },
    {
      status: 200,
      headers: { "cache-control": "no-store, max-age=0" },
    },
  );
}
