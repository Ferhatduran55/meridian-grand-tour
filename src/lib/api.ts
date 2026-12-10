/**
 * Query helpers for the inspector routes.
 *
 * The trap these avoid: `Number(null)` is `0`, not `NaN`, so the obvious
 * `Number.isFinite(Number(param)) ? … : fallback` silently returns zero for
 * every omitted parameter instead of the documented default.
 */

export function queryNumber(url: URL, key: string, fallback: number): number {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** Like queryNumber, but only ever positive — for spacings and radii. */
export function queryPositive(url: URL, key: string, fallback: number): number {
  const value = queryNumber(url, key, fallback);
  return value > 0 ? value : fallback;
}

export function queryFlag(url: URL, key: string, fallback = false): boolean {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  return raw !== "0" && raw.toLowerCase() !== "false";
}

export function queryString(url: URL, key: string, fallback: string): string {
  const raw = url.searchParams.get(key);
  return raw === null || raw.trim() === "" ? fallback : raw;
}
