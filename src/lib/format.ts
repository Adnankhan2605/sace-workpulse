import {
  toSafeDate,
  toSafeDateKey,
  toSafeDateOrNow,
  toSafeIsoString,
  toSafeIsoStringOrNow,
} from "./date-utils";

export { toSafeDate, toSafeDateKey, toSafeDateOrNow, toSafeIsoString, toSafeIsoStringOrNow };

export const fmtTime = (iso?: unknown) => {
  const d = toSafeDate(iso);
  return d
    ? d.toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })
    : "—";
};

export const fmtDate = (value?: unknown) => {
  const d = toSafeDate(value);
  return d
    ? d.toLocaleDateString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "—";
};

export const fmtDateTime = (iso?: unknown) => {
  const d = toSafeDate(iso);
  return d ? `${fmtDate(d)} · ${fmtTime(d)}` : "—";
};

export interface PunchRecordLike {
  punchIn?: string | null;
  punchOut?: string | null;
  punch_in_time?: string | null;
  punch_out_time?: string | null;
  hours?: number | null;
}

export const hoursLabel = (h: number) => {
  if (!h || isNaN(h) || h <= 0) return "0h 0m";
  const totalMins = Math.round(h * 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `${hours}h ${mins}m`;
};

/**
 * Computes exact elapsed decimal hours between punchIn and punchOut with full minute precision.
 * Prioritizes actual timestamps whenever both exist, preventing stale or rounded 8h defaults.
 */
export function getRecordActualHours(
  record?: PunchRecordLike | null,
  nowMs: number = Date.now(),
): number {
  if (!record) return 0;

  const punchInIso = record.punchIn ?? record.punch_in_time ?? null;
  const punchOutIso = record.punchOut ?? record.punch_out_time ?? null;

  const tInDate = toSafeDate(punchInIso);
  if (tInDate) {
    const tIn = tInDate.getTime();
    const tOutDate = toSafeDate(punchOutIso);
    if (tOutDate) {
      const tOut = tOutDate.getTime();
      if (tOut >= tIn) {
        return (tOut - tIn) / 3600000;
      }
    } else if (!punchOutIso && nowMs >= tIn) {
      // Currently working
      return (nowMs - tIn) / 3600000;
    }
  }

  return typeof record.hours === "number" && !isNaN(record.hours) ? record.hours : 0;
}

export const monthKey = (d: Date) => {
  const safe = toSafeDateOrNow(d);
  return `${safe.getFullYear()}-${String(safe.getMonth() + 1).padStart(2, "0")}`;
};

export const titleCase = (s: string) =>
  s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const elapsed = (fromIso: unknown, toMs: number) => {
  const d = toSafeDate(fromIso);
  const ms = d ? Math.max(0, toMs - d.getTime()) : 0;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

export const fmtRelativeTime = (iso?: unknown) => {
  const d = toSafeDate(iso);
  if (!d) return "—";
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 0 || diffMs < 45000) return "Just now";
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return fmtDate(d);
};
