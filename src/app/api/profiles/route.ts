import { db } from "@/db";
import { driverProfiles } from "@/db/schema";
import { desc } from "drizzle-orm";
import { profileSummary, validateProfile, type DriverProfile } from "@/lib/profiles";
import { readWithFallback } from "@/lib/db-fallback";
import { fallbackProfiles } from "@/lib/world-fallback";

export const dynamic = "force-dynamic";

/** Driver profiles — named slots with a derived summary card. */
export async function GET() {
  const profiles = await readWithFallback(
    async () => {
      const rows = await db.select().from(driverProfiles).orderBy(desc(driverProfiles.updatedAt));
      return rows.map((row) => {
        const base = validateProfile({ ...row, name: row.name });
        const profile: DriverProfile = {
          id: row.id,
          ...base,
          updatedAt: row.updatedAt.toISOString(),
        };
        return { ...profile, summary: profileSummary(profile) };
      });
    },
    () =>
      fallbackProfiles().map((profile) => ({
        ...profile,
        summary: profileSummary(profile),
      })),
  );

  return Response.json(
    { ok: true, profiles },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
