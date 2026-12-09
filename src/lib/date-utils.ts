/**
 * Null-safe, type-safe date and ISO string helpers shared across server and client.
 * Prevents `value.toISOString is not a function` and `Invalid time value` errors
 * when handling Drizzle `timestamp` columns (`Date`), ISO strings, epoch numbers,
 * or malformed/empty inputs.
 */

export function toSafeDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function toSafeDateOrNow(value: unknown): Date {
  return toSafeDate(value) ?? new Date();
}

export function toSafeIsoString(value: unknown): string | null;
export function toSafeIsoString(value: unknown, fallback: string): string;
export function toSafeIsoString(value: unknown, fallback?: string): string | null {
  const d = toSafeDate(value);
  if (d) return d.toISOString();
  return fallback !== undefined ? fallback : null;
}

export function toSafeIsoStringOrNow(value: unknown): string {
  return (toSafeDate(value) ?? new Date()).toISOString();
}

export function toSafeDateKey(value: unknown, fallback?: string): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const iso = toSafeIsoString(value);
  if (iso) return iso.slice(0, 10);
  if (fallback !== undefined) return fallback;
  return new Date().toISOString().slice(0, 10);
}
