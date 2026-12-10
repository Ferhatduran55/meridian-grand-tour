import { isConnectionError, isDatabaseAvailable, markDatabaseUnavailable } from "@/db";

/**
 * Run a database read, falling back to an in-memory answer when PostgreSQL is
 * unreachable — or when it is reachable but has never been provisioned.
 *
 * Production deployments (Vercel) start with no `DATABASE_URL` and no pushed
 * schema, so an unguarded `db.select()` turns every inspector route into a 500.
 * The lobby already degrades this way (`src/lib/lobby-memory.ts`); these
 * helpers give the remaining routes the same contract.
 */
export async function readWithFallback<T>(
  read: () => Promise<T>,
  fallback: () => T,
): Promise<T> {
  if (!(await isDatabaseAvailable())) return fallback();
  try {
    return await read();
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return fallback();
    }
    throw err;
  }
}

/**
 * Same contract as `readWithFallback`, but returns `null` when the database is
 * unavailable so the caller can branch on it and build its own answer.
 */
export async function readOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  if (!(await isDatabaseAvailable())) return null;
  try {
    return await read();
  } catch (err) {
    if (isConnectionError(err)) {
      markDatabaseUnavailable();
      return null;
    }
    throw err;
  }
}

/** True when the last database round-trip failed or never happened. */
export async function usingDatabase(): Promise<boolean> {
  return isDatabaseAvailable();
}
