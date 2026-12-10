import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __meridianDbHealth?: { available: boolean; checkedAt: number };
};

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 1500,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);

const DB_HEALTH_TTL_MS = 5000;

export function isConnectionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: string }).code;
  if (code && ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "57P01"].includes(code)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /ECONNREFUSED|connect ECONNREFUSED|timeout|Connection terminated/i.test(msg);
}

/**
 * Checks whether PostgreSQL is reachable, caching the result for 5 seconds
 * so offline mode never stalls SSR or API routes with repeated connection timeouts.
 */
export async function isDatabaseAvailable(): Promise<boolean> {
  const cached = globalForDb.__meridianDbHealth;
  const now = Date.now();
  if (cached && now - cached.checkedAt < DB_HEALTH_TTL_MS) {
    return cached.available;
  }
  try {
    await pool.query("SELECT 1");
    globalForDb.__meridianDbHealth = { available: true, checkedAt: now };
    return true;
  } catch {
    globalForDb.__meridianDbHealth = { available: false, checkedAt: now };
    return false;
  }
}

export function markDatabaseUnavailable(): void {
  globalForDb.__meridianDbHealth = { available: false, checkedAt: Date.now() };
}
