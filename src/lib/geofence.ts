import type {
  AttendanceRecord,
  GeofenceStatus,
  OfficeGeofenceConfig,
  OfficeLocation,
} from "./types";

export const DEFAULT_PORTAL_TIMEZONE = "Asia/Kolkata";

export const PORTAL_TIMEZONE_OPTIONS = [
  { value: "Asia/Kolkata", label: "India Standard Time (IST · Asia/Kolkata)" },
  { value: "Australia/Adelaide", label: "Adelaide (ACDT/ACST · Australia/Adelaide)" },
  { value: "Asia/Dubai", label: "Dubai (GST · Asia/Dubai)" },
  { value: "Asia/Singapore", label: "Singapore (SGT · Asia/Singapore)" },
  { value: "Europe/London", label: "London (GMT/BST · Europe/London)" },
  { value: "America/New_York", label: "New York (EST/EDT · America/New_York)" },
  { value: "UTC", label: "Coordinated Universal Time (UTC)" },
] as const;

export const DEFAULT_OFFICE_GEOFENCE: OfficeGeofenceConfig = {
  enabled: true,
  geoFencingEnabled: true,
  fixedShiftEnabled: false,
  officeName: "SACE Headquarters",
  latitude: 17.385044,
  longitude: 78.486671,
  radiusMeters: 100,
  offices: [
    {
      id: "office-hq",
      name: "SACE Headquarters",
      latitude: 17.385044,
      longitude: 78.486671,
      radiusMeters: 100,
      enabled: true,
    },
  ],
  shiftStartTime: "09:30",
  shiftEndTime: "18:30",
  lateCarryoverEnabled: true,
  autoLogoutEnabled: true,
  autoLogoutGraceMinutes: 30,
  portalTimeZone: DEFAULT_PORTAL_TIMEZONE,
};

export function isFixedShiftEnabled(
  user?: { fixedShiftEnabled?: boolean | null; fixedShift?: boolean | null } | null,
  companyConfig?: { fixedShiftEnabled?: boolean | null } | null,
): boolean {
  if (user && typeof user.fixedShiftEnabled === "boolean") {
    return user.fixedShiftEnabled;
  }
  if (user && typeof user.fixedShift === "boolean") {
    return user.fixedShift;
  }
  if (companyConfig && typeof companyConfig.fixedShiftEnabled === "boolean") {
    return companyConfig.fixedShiftEnabled;
  }
  return false;
}

export function isGeoFencingEnabled(
  user?: {
    geoFencingEnabled?: boolean | null;
    geoFenceMandatory?: boolean | null;
    workMode?: string | null;
  } | null,
  companyConfig?: { geoFencingEnabled?: boolean | null; enabled?: boolean | null } | null,
): boolean {
  if (user?.workMode === "WFH") return false;
  if (user && typeof user.geoFencingEnabled === "boolean") {
    return user.geoFencingEnabled;
  }
  if (user && typeof user.geoFenceMandatory === "boolean") {
    return user.geoFenceMandatory;
  }
  if (companyConfig && typeof companyConfig.geoFencingEnabled === "boolean") {
    return companyConfig.geoFencingEnabled;
  }
  if (companyConfig && typeof companyConfig.enabled === "boolean") {
    return companyConfig.enabled;
  }
  return true;
}

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes exact great-circle distance in meters between two WGS-84 coordinates
 * using the Haversine formula.
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c);
}

export function getConfiguredOffices(config?: OfficeGeofenceConfig | null): OfficeLocation[] {
  const cfg = config ?? DEFAULT_OFFICE_GEOFENCE;
  if (Array.isArray(cfg.offices) && cfg.offices.length > 0) {
    return cfg.offices;
  }
  return [
    {
      id: "office-hq",
      name: cfg.officeName || DEFAULT_OFFICE_GEOFENCE.officeName,
      latitude: Number.isFinite(cfg.latitude) ? cfg.latitude : DEFAULT_OFFICE_GEOFENCE.latitude,
      longitude: Number.isFinite(cfg.longitude) ? cfg.longitude : DEFAULT_OFFICE_GEOFENCE.longitude,
      radiusMeters: Number.isFinite(cfg.radiusMeters)
        ? cfg.radiusMeters
        : DEFAULT_OFFICE_GEOFENCE.radiusMeters,
      enabled: true,
    },
  ];
}

export interface GeofenceEvaluation {
  distanceMeters: number;
  radiusMeters: number;
  allowed: boolean;
  status: GeofenceStatus;
  officeId: string;
  officeName: string;
}

/**
 * Evaluates user coordinates against all enabled office locations.
 * Approves punch-in if the employee is inside ANY enabled office radius,
 * returning the closest matching office (or the nearest office if out of bounds).
 */
export function evaluateGeofence(
  userLat: number,
  userLon: number,
  config: OfficeGeofenceConfig,
): GeofenceEvaluation {
  const offices = getConfiguredOffices(config);
  const enabledOffices = offices.filter((o) => o.enabled);
  const candidates = enabledOffices.length > 0 ? enabledOffices : offices;

  const evaluated = candidates.map((office) => {
    const distanceMeters = calculateHaversineDistanceMeters(
      userLat,
      userLon,
      office.latitude,
      office.longitude,
    );
    return {
      office,
      distanceMeters,
      inside: distanceMeters <= office.radiusMeters,
    };
  });

  evaluated.sort((a, b) => a.distanceMeters - b.distanceMeters);
  const nearest = evaluated[0] ?? {
    office: {
      id: "office-hq",
      name: config.officeName || "SACE Headquarters",
      latitude: config.latitude,
      longitude: config.longitude,
      radiusMeters: config.radiusMeters,
      enabled: true,
    },
    distanceMeters: calculateHaversineDistanceMeters(
      userLat,
      userLon,
      config.latitude,
      config.longitude,
    ),
    inside: false,
  };

  if (!config.enabled || enabledOffices.length === 0) {
    return {
      distanceMeters: nearest.distanceMeters,
      radiusMeters: nearest.office.radiusMeters,
      allowed: true,
      status: "Bypassed",
      officeId: nearest.office.id,
      officeName: nearest.office.name,
    };
  }

  const matched = evaluated.find((item) => item.inside);
  if (matched) {
    return {
      distanceMeters: matched.distanceMeters,
      radiusMeters: matched.office.radiusMeters,
      allowed: true,
      status: "Inside Office",
      officeId: matched.office.id,
      officeName: matched.office.name,
    };
  }

  return {
    distanceMeters: nearest.distanceMeters,
    radiusMeters: nearest.office.radiusMeters,
    allowed: false,
    status: "Out of Bounds",
    officeId: nearest.office.id,
    officeName: nearest.office.name,
  };
}

export function parseShiftTimeHHMM(
  hhmm: string | undefined,
  fallback: { hours: number; minutes: number },
): { hours: number; minutes: number } {
  if (!hhmm || typeof hhmm !== "string") return fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return fallback;
  }
  return { hours, minutes };
}

export function resolvePortalTimeZone(tz?: string | null): string {
  const candidate = (tz ?? "").trim() || DEFAULT_PORTAL_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_PORTAL_TIMEZONE;
  }
}

export function getZonedDateParts(
  date: Date,
  timeZone: string = DEFAULT_PORTAL_TIMEZONE,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const tz = resolvePortalTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const num = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const rawHour = num("hour");
  return {
    year: num("year"),
    month: num("month"),
    day: num("day"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: num("minute"),
    second: num("second"),
  };
}

export function formatDateKeyInZone(
  date: Date = new Date(),
  timeZone: string = DEFAULT_PORTAL_TIMEZONE,
): string {
  const p = getZonedDateParts(date, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function formatTimeInZone(
  isoOrDate: string | Date | null | undefined,
  timeZone: string = DEFAULT_PORTAL_TIMEZONE,
): string {
  if (!isoOrDate) return "—";
  const dt = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return typeof isoOrDate === "string" ? isoOrDate : "—";
  const tz = resolvePortalTimeZone(timeZone);
  return dt.toLocaleTimeString("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function zonedWallTimeToUtcDate(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  timeZone: string = DEFAULT_PORTAL_TIMEZONE,
): Date {
  const tz = resolvePortalTimeZone(timeZone);
  let guessMs = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
  // Two-pass fixed-point iteration resolves DST transitions cleanly without external libraries
  for (let i = 0; i < 2; i++) {
    const parts = getZonedDateParts(new Date(guessMs), tz);
    const desiredAsUtc = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
    const actualAsUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0,
    );
    const delta = desiredAsUtc - actualAsUtc;
    if (delta === 0) break;
    guessMs += delta;
  }
  return new Date(guessMs);
}

export function getShiftDurationMinutes(
  startHHMM?: string | null,
  endHHMM?: string | null,
): number {
  const start = parseShiftTimeHHMM(startHHMM ?? undefined, { hours: 9, minutes: 30 });
  const end = parseShiftTimeHHMM(endHHMM ?? undefined, { hours: 18, minutes: 30 });
  const startMins = start.hours * 60 + start.minutes;
  let endMins = end.hours * 60 + end.minutes;
  if (endMins <= startMins) {
    endMins += 24 * 60;
  }
  const diff = endMins - startMins;
  return diff >= 60 ? diff : 540; // Default 9h if invalid
}

export interface ShiftScheduleResult {
  shiftStartAt: string | null;
  standardLogoutAt: string;
  requiredLogoutAt: string | null;
  lateMinutes: number;
  isFlexibleShift?: boolean;
}

/**
 * Computes lateness relative to the employee's assigned shift login time (falling back to the portal default)
 * in the portal's configured timezone. When userShift.fixedShift === false, lateness is bypassed cleanly.
 */
export function calculateShiftScheduleForPunchIn(
  punchInDate: Date,
  config?: OfficeGeofenceConfig | null,
  userShift?: {
    shiftStartTime?: string | null;
    shiftEndTime?: string | null;
    fixedShift?: boolean | null;
    fixedShiftEnabled?: boolean | null;
  } | null,
): ShiftScheduleResult {
  const cfg = config ?? DEFAULT_OFFICE_GEOFENCE;
  const fixedShiftActive = isFixedShiftEnabled(userShift, cfg);
  if (!fixedShiftActive) {
    const standardLogout = new Date(punchInDate.getTime() + 9 * 60 * 60_000);
    return {
      shiftStartAt: null,
      standardLogoutAt: standardLogout.toISOString(),
      requiredLogoutAt: null,
      lateMinutes: 0,
      isFlexibleShift: true,
    };
  }

  const tz = resolvePortalTimeZone(cfg.portalTimeZone);
  const effectiveStartTime = userShift?.shiftStartTime || cfg.shiftStartTime;
  const effectiveEndTime = userShift?.shiftEndTime || cfg.shiftEndTime;
  const startParts = parseShiftTimeHHMM(effectiveStartTime, { hours: 9, minutes: 30 });
  const endParts = parseShiftTimeHHMM(effectiveEndTime, { hours: 18, minutes: 30 });
  const punchParts = getZonedDateParts(punchInDate, tz);

  const shiftStart = zonedWallTimeToUtcDate(
    punchParts.year,
    punchParts.month,
    punchParts.day,
    startParts.hours,
    startParts.minutes,
    tz,
  );

  let standardLogout = zonedWallTimeToUtcDate(
    punchParts.year,
    punchParts.month,
    punchParts.day,
    endParts.hours,
    endParts.minutes,
    tz,
  );
  if (standardLogout.getTime() <= shiftStart.getTime()) {
    standardLogout = new Date(standardLogout.getTime() + 24 * 60 * 60_000);
  }

  const diffMs = punchInDate.getTime() - shiftStart.getTime();
  const lateMinutes = diffMs > 60_000 ? Math.floor(diffMs / 60_000) : 0;
  const carryoverActive = cfg.lateCarryoverEnabled !== false;

  const shiftDurationMs = getShiftDurationMinutes(effectiveStartTime, effectiveEndTime) * 60_000;
  const fullShiftFromPunchMs = punchInDate.getTime() + shiftDurationMs;

  const requiredLogoutMs =
    carryoverActive && lateMinutes > 0
      ? Math.max(standardLogout.getTime() + lateMinutes * 60_000, fullShiftFromPunchMs)
      : standardLogout.getTime();

  return {
    shiftStartAt: shiftStart.toISOString(),
    standardLogoutAt: standardLogout.toISOString(),
    requiredLogoutAt: new Date(requiredLogoutMs).toISOString(),
    lateMinutes,
    isFlexibleShift: false,
  };
}

export interface AutoLogoutSchedule {
  shiftDurationMinutes: number;
  graceMinutes: number;
  shiftCompleteAt: string;
  autoLogoutAt: string;
}

/**
 * Computes exact auto-logout deadline = max(punchIn + shiftDuration, requiredLogoutAt) + graceMinutes.
 * Auto-logout never triggers until the employee has served their full shift hours plus grace time.
 */
export function computeAutoLogoutSchedule(
  punchInIso: string | null | undefined,
  config?: OfficeGeofenceConfig | null,
  userShift?: {
    shiftStartTime?: string | null;
    shiftEndTime?: string | null;
    fixedShift?: boolean | null;
    fixedShiftEnabled?: boolean | null;
  },
  requiredLogoutAt?: string | null,
): AutoLogoutSchedule | null {
  if (!punchInIso || typeof punchInIso !== "string" || !punchInIso.includes("T")) return null;
  const punchInMs = new Date(punchInIso).getTime();
  if (Number.isNaN(punchInMs)) return null;

  const cfg = config ?? DEFAULT_OFFICE_GEOFENCE;
  const isFlexible = !isFixedShiftEnabled(userShift, cfg);
  const configuredMinutes = isFlexible
    ? 540
    : getShiftDurationMinutes(
        userShift?.shiftStartTime || cfg.shiftStartTime,
        userShift?.shiftEndTime || cfg.shiftEndTime,
      );
  // Enforce a minimum 9-hour (540-minute) full shift before auto-logout can ever trigger
  const shiftDurationMinutes = Math.max(540, configuredMinutes);
  const shiftEndFromPunchMs = punchInMs + shiftDurationMinutes * 60_000;
  const reqMs = !isFlexible && requiredLogoutAt ? new Date(requiredLogoutAt).getTime() : 0;
  const shiftCompleteMs = Math.max(shiftEndFromPunchMs, Number.isFinite(reqMs) ? reqMs : 0);
  const rawGrace = Number(cfg.autoLogoutGraceMinutes ?? 30);
  const graceMinutes = Number.isFinite(rawGrace)
    ? Math.max(0, Math.min(480, Math.round(rawGrace)))
    : 30;
  const autoLogoutAtMs = shiftCompleteMs + graceMinutes * 60_000;

  return {
    shiftDurationMinutes,
    graceMinutes,
    shiftCompleteAt: new Date(shiftCompleteMs).toISOString(),
    autoLogoutAt: new Date(autoLogoutAtMs).toISOString(),
  };
}

export interface LogoutConstraint {
  lateMinutes: number;
  shiftStartAt: string | null;
  standardLogoutAt: string | null;
  requiredLogoutAt: string | null;
  remainingMs: number;
  blocked: boolean;
  isFlexibleShift?: boolean;
}

export function getEffectiveLogoutConstraint(
  record: AttendanceRecord | undefined,
  config?: OfficeGeofenceConfig | null,
  nowMs = Date.now(),
  userShift?: {
    shiftStartTime?: string | null;
    shiftEndTime?: string | null;
    fixedShift?: boolean | null;
    fixedShiftEnabled?: boolean | null;
  } | null,
): LogoutConstraint {
  const cfg = config ?? DEFAULT_OFFICE_GEOFENCE;
  const isFlexible = !isFixedShiftEnabled(userShift, cfg);
  const rawPunchIn = record?.punchIn ?? record?.punch_in_time ?? record?.punch_in_at ?? null;
  if (!rawPunchIn) {
    return {
      lateMinutes: 0,
      shiftStartAt: null,
      standardLogoutAt: null,
      requiredLogoutAt: null,
      remainingMs: 0,
      blocked: false,
      isFlexibleShift: isFlexible,
    };
  }

  const punchDate = new Date(rawPunchIn);
  if (Number.isNaN(punchDate.getTime())) {
    return {
      lateMinutes: 0,
      shiftStartAt: null,
      standardLogoutAt: null,
      requiredLogoutAt: null,
      remainingMs: 0,
      blocked: false,
      isFlexibleShift: isFlexible,
    };
  }

  if (isFlexible) {
    const targetEndMs = punchDate.getTime() + 9 * 60 * 60_000;
    return {
      lateMinutes: 0,
      shiftStartAt: null,
      standardLogoutAt: new Date(targetEndMs).toISOString(),
      requiredLogoutAt: null,
      remainingMs: Math.max(0, targetEndMs - nowMs),
      blocked: false,
      isFlexibleShift: true,
    };
  }

  const schedule = calculateShiftScheduleForPunchIn(punchDate, cfg, userShift);
  const carryoverActive = cfg.lateCarryoverEnabled !== false;
  const lateMinutes =
    typeof record?.lateMinutes === "number" && Number.isFinite(record.lateMinutes)
      ? Math.max(0, record.lateMinutes)
      : schedule.lateMinutes;
  const standardLogoutMs = schedule.standardLogoutAt
    ? new Date(schedule.standardLogoutAt).getTime()
    : punchDate.getTime() + 9 * 60 * 60_000;
  const requiredIso =
    record?.requiredLogoutAt ??
    (carryoverActive && lateMinutes > 0
      ? new Date(standardLogoutMs + lateMinutes * 60_000).toISOString()
      : schedule.standardLogoutAt);

  const requiredMs = new Date(requiredIso).getTime();
  const remainingMs = Math.max(0, requiredMs - nowMs);

  return {
    lateMinutes,
    shiftStartAt: schedule.shiftStartAt,
    standardLogoutAt: schedule.standardLogoutAt,
    requiredLogoutAt: requiredIso,
    remainingMs,
    // Manual punch-out is strictly never blocked by late arrival or shift target timers
    blocked: false,
    isFlexibleShift: false,
  };
}

export function formatShiftTime12h(hhmm?: string): string {
  const { hours, minutes } = parseShiftTimeHHMM(hhmm, { hours: 9, minutes: 30 });
  const suffix = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

export function formatMinutesDuration(totalMinutes: number): string {
  if (totalMinutes <= 0) return "0m";
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export interface CapturedCoordinates {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
}

/**
 * Requests high-accuracy GPS coordinates via browser Geolocation API with clear
 * user-facing guidance when permission is blocked, unavailable, or times out.
 */
export function requestCurrentPosition(
  options: PositionOptions = { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
): Promise<CapturedCoordinates> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      reject(new Error("Geolocation is not supported by this browser or device."));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(position.coords.accuracy ?? 0),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(
            new Error(
              "Location permission is blocked. Please allow location access in your browser site settings and try again.",
            ),
          );
          return;
        }
        if (err.code === err.POSITION_UNAVAILABLE) {
          reject(
            new Error(
              "Unable to determine your GPS location. Ensure device location services / GPS are enabled.",
            ),
          );
          return;
        }
        if (err.code === err.TIMEOUT) {
          reject(
            new Error(
              "Location request timed out. Move to an area with clearer GPS/Wi-Fi signal and retry.",
            ),
          );
          return;
        }
        reject(new Error(err.message || "Failed to acquire current GPS coordinates."));
      },
      options,
    );
  });
}

export function formatDistanceMeters(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`;
  }
  return `${meters} m`;
}
