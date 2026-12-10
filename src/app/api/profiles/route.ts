import { db } from "@/db";
import { driverProfiles } from "@/db/schema";
import { desc } from "drizzle-orm";
import { profileSummary, validateProfile, type DriverProfile } from "@/lib/profiles";

export const dynamic = "force-dynamic";

/** Driver profiles — named slots with a derived summary card. */
export async function GET() {
  const rows = await db.select().from(driverProfiles).orderBy(desc(driverProfiles.updatedAt));

  const profiles = rows.map((row) => {
    const base = validateProfile({ ...row, name: row.name });
    const profile: DriverProfile = {
      id: row.id,
      ...base,
      updatedAt: row.updatedAt.toISOString(),
    };
    return { ...profile, summary: profileSummary(profile) };
  });

  return Response.json(
    { ok: true, profiles },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
