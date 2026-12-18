import crypto from "node:crypto";
import { deleteCookie, getCookie, getRequest, setCookie } from "@tanstack/react-start/server";
import { eq, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, hasPostgresConfig } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import {
  DEFAULT_ADMIN_MODULE_PERMISSIONS,
  DEFAULT_MEMBER_MODULE_PERMISSIONS,
  MODULE_KEYS,
} from "./permissions.ts";
import { checkRateLimit, getClientIpFromRequest } from "./rate-limit.server.ts";
import { PASSWORD_POLICY_ERROR, isStrongPassword } from "./security.ts";
import { DEFAULT_ADMIN_PERMS, createEmptyPortalState, dateKey } from "./seed.ts";
import { formatDateKeyInZone, resolvePortalTimeZone } from "./geofence.ts";
import type {
  ActivePunchIn,
  AppState,
  AttendanceRecord,
  PendingPreviousEod,
  Perm,
  ReportingAdminAuthority,
  Role,
  User,
  WorkMode,
} from "./types.ts";

export const SESSION_COOKIE_NAME = "sace_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const PORTAL_STATE_ID = "current_state";
const SESSION_SECRET_ROW_ID = "__session_secret__";

const SUPER_ADMIN_EMAIL = "superadmin@sace.com";
const SUPER_ADMIN_USERNAME = "superadmin@sace.com";

declare global {
  var _ephemeralSessionSecret: string | undefined;
  var _portalSessionSecretPromise: Promise<string> | undefined;
  var _portalInitPromise: Promise<void> | undefined;
  var _workpulseLastActiveTouchMap: Map<string, { atMs: number; iso: string }> | undefined;
  var _workpulseSessionUserCache: Map<string, { atMs: number; user: User; role: Role }> | undefined;
}

function resolveConfiguredSessionSecret(): string | null {
  const candidates = [process.env["AUTH_SESSION_SECRET"], process.env["JWT_SECRET"]];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && trimmed.length >= 32) {
      return trimmed;
    }
  }
  return null;
}

function getSessionSecret(): string {
  const configured = resolveConfiguredSessionSecret();
  if (configured) {
    return configured;
  }
  if (!global._ephemeralSessionSecret) {
    if (process.env["NODE_ENV"] === "production") {
      console.warn(
        "[SACE Auth] AUTH_SESSION_SECRET / JWT_SECRET is not set (>= 32 chars). Using ephemeral in-memory secret.",
      );
    }
    global._ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return global._ephemeralSessionSecret;
}

export async function ensureSessionSecretLoaded(): Promise<string> {
  const configured = resolveConfiguredSessionSecret();
  if (configured) {
    return configured;
  }
  if (global._ephemeralSessionSecret) {
    return global._ephemeralSessionSecret;
  }
  if (!hasPostgresConfig()) {
    return getSessionSecret();
  }
  if (!global._portalSessionSecretPromise) {
    global._portalSessionSecretPromise = (async () => {
      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS "portal_state" (
            "id" text PRIMARY KEY NOT NULL,
            "data" jsonb NOT NULL,
            "updated_at" timestamp with time zone DEFAULT now()
          )
        `);
        const existingRows = await db
          .select({ data: schema.portalState.data })
          .from(schema.portalState)
          .where(eq(schema.portalState.id, SESSION_SECRET_ROW_ID))
          .limit(1);
        const existingSecret = (existingRows[0]?.data as { secret?: unknown } | undefined)?.secret;
        if (typeof existingSecret === "string" && existingSecret.length >= 32) {
          global._ephemeralSessionSecret = existingSecret;
          return existingSecret;
        }

        const generated = crypto.randomBytes(32).toString("hex");
        await db
          .insert(schema.portalState)
          .values({ id: SESSION_SECRET_ROW_ID, data: { secret: generated } })
          .onConflictDoNothing({ target: schema.portalState.id });

        const confirmRows = await db
          .select({ data: schema.portalState.data })
          .from(schema.portalState)
          .where(eq(schema.portalState.id, SESSION_SECRET_ROW_ID))
          .limit(1);
        const finalSecret = (confirmRows[0]?.data as { secret?: unknown } | undefined)?.secret;
        const resolved =
          typeof finalSecret === "string" && finalSecret.length >= 32 ? finalSecret : generated;
        global._ephemeralSessionSecret = resolved;
        return resolved;
      } catch (err) {
        console.warn("[SACE Auth] Could not persist session secret in PostgreSQL:", err);
        global._portalSessionSecretPromise = undefined;
        return getSessionSecret();
      }
    })();
  }
  return global._portalSessionSecretPromise;
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plain, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordHash(
  plain: string,
  stored: string,
): {
  valid: boolean;
  needsRehash: boolean;
} {
  if (!plain || !stored) return { valid: false, needsRehash: false };

  if (stored.startsWith("scrypt$")) {
    const parts = stored.split("$");
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return { valid: false, needsRehash: false };
    const actualBuf = crypto.scryptSync(plain, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (actualBuf.length !== expectedBuf.length) {
      return { valid: false, needsRehash: false };
    }
    return {
      valid: crypto.timingSafeEqual(actualBuf, expectedBuf),
      needsRehash: false,
    };
  }

  // Legacy plaintext migration support (rejects empty stored passwords)
  if (stored.trim().length === 0) return { valid: false, needsRehash: false };
  const a = Buffer.from(plain, "utf8");
  const b = Buffer.from(stored, "utf8");
  if (a.length !== b.length) return { valid: false, needsRehash: false };
  return {
    valid: crypto.timingSafeEqual(a, b),
    needsRehash: true,
  };
}

export function createSignedToken(userId: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const nonce = crypto.randomBytes(12).toString("hex");
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp, nonce })).toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySignedToken(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, providedSig] = parts;
  if (!payload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url");

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sub?: unknown;
      exp?: unknown;
    };
    if (typeof decoded.sub !== "string" || typeof decoded.exp !== "number") return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded.sub;
  } catch {
    return null;
  }
}

function isHttpsFromRequest(req?: Request | null): boolean {
  const proto = (req?.headers?.get("x-forwarded-proto") ?? "").toLowerCase();
  const forwarded = (req?.headers?.get("forwarded") ?? "").toLowerCase();
  const ssl = (req?.headers?.get("x-forwarded-ssl") ?? "").toLowerCase();
  const cfVisitor = (req?.headers?.get("cf-visitor") ?? "").toLowerCase();
  const origin = (req?.headers?.get("origin") ?? "").toLowerCase();
  const referer = (req?.headers?.get("referer") ?? "").toLowerCase();
  const urlLower = (req?.url ?? "").toLowerCase();
  return Boolean(
    proto.includes("https") ||
    forwarded.includes("proto=https") ||
    ssl === "on" ||
    cfVisitor.includes("https") ||
    urlLower.startsWith("https://") ||
    origin.startsWith("https://") ||
    referer.startsWith("https://"),
  );
}

function isHttpsRequest(): boolean {
  try {
    return isHttpsFromRequest(getRequest());
  } catch {
    return false;
  }
}

export function buildSessionSetCookieHeader(token: string, req?: Request | null): string {
  const isHttps = isHttpsFromRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${SESSION_TTL_SECONDS}`,
    "HttpOnly",
    isHttps ? "SameSite=None" : "SameSite=Lax",
  ];
  if (isHttps) {
    parts.push("Secure", "Partitioned");
  }
  return parts.join("; ");
}

export function buildClearSessionCookieHeader(req?: Request | null): string {
  const isHttps = isHttpsFromRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
    isHttps ? "SameSite=None" : "SameSite=Lax",
  ];
  if (isHttps) {
    parts.push("Secure", "Partitioned");
  }
  return parts.join("; ");
}

export function setSessionCookie(userId: string, existingToken?: string): void {
  const token = existingToken ?? createSignedToken(userId);
  const isHttps = isHttpsRequest();
  setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: isHttps ? "none" : "lax",
    secure: isHttps,
    ...(isHttps ? { partitioned: true } : {}),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(): void {
  const isHttps = isHttpsRequest();
  deleteCookie(SESSION_COOKIE_NAME, {
    path: "/",
    sameSite: isHttps ? "none" : "lax",
    secure: isHttps,
  });
}

export function toPublicUser(row: typeof schema.users.$inferSelect): User {
  const rawMode = (row.workMode ?? "WFO").trim();
  const workMode = rawMode === "WFH" || rawMode === "Hybrid" ? rawMode : "WFO";
  const reportingAdminAuthority: ReportingAdminAuthority =
    row.reportingAdminAuthority === "monitor_only" ? "monitor_only" : "assign_and_monitor";
  const seenAdminIds = new Set<string>();
  const reportingAdminIds: string[] = [];
  if (Array.isArray(row.reportingAdminIds)) {
    for (const rawId of row.reportingAdminIds) {
      if (typeof rawId === "string") {
        const id = rawId.trim();
        if (id && id !== row.id && !seenAdminIds.has(id)) {
          seenAdminIds.add(id);
          reportingAdminIds.push(id);
        }
      }
    }
  }
  if (typeof row.reportingAdminId === "string") {
    const legacyId = row.reportingAdminId.trim();
    if (legacyId && legacyId !== row.id && !seenAdminIds.has(legacyId)) {
      seenAdminIds.add(legacyId);
      reportingAdminIds.push(legacyId);
    }
  }
  const reportingAdminAuthorities: Record<string, ReportingAdminAuthority> = {};
  const rawMap =
    row.reportingAdminAuthorities &&
    typeof row.reportingAdminAuthorities === "object" &&
    !Array.isArray(row.reportingAdminAuthorities)
      ? row.reportingAdminAuthorities
      : {};
  for (const adminId of reportingAdminIds) {
    const val = rawMap[adminId];
    reportingAdminAuthorities[adminId] =
      val === "monitor_only" || val === "assign_and_monitor" ? val : reportingAdminAuthority;
  }
  return {
    id: row.id,
    fullName: row.fullName,
    username: row.username,
    email: row.email,
    designation: row.designation,
    department: row.department,
    role: (row.role as Role) || "member",
    reportingAdminId: reportingAdminIds[0] ?? null,
    reportingAdminIds,
    reportingAdminAuthority,
    reportingAdminAuthorities,
    active: row.active,
    dailyVision: row.dailyVision,
    avatarColor: row.avatarColor,
    avatarUrl: row.avatarUrl,
    casualBalance: row.casualBalance ?? 12,
    sickBalance: row.sickBalance ?? 12,
    shiftStartTime: row.shiftStartTime ?? null,
    shiftEndTime: row.shiftEndTime ?? null,
    fixedShift:
      typeof row.fixedShiftEnabled === "boolean" ? row.fixedShiftEnabled : row.fixedShift !== false,
    fixedShiftEnabled:
      typeof row.fixedShiftEnabled === "boolean" ? row.fixedShiftEnabled : row.fixedShift !== false,
    weekOffs: Array.isArray(row.weekOffs) ? row.weekOffs : null,
    workMode,
    geoFenceMandatory:
      typeof row.geoFencingEnabled === "boolean"
        ? row.geoFencingEnabled
        : (row.geoFenceMandatory ?? true),
    geoFencingEnabled:
      typeof row.geoFencingEnabled === "boolean"
        ? row.geoFencingEnabled
        : (row.geoFenceMandatory ?? true),
    departmentHeadId: row.departmentHeadId ?? null,
    isDepartmentHead: Boolean(row.isDepartmentHead),
    lastLoginAt: row.lastLoginAt ?? null,
    lastActiveAt: row.lastActiveAt ?? null,
  };
}

export function stripCredentialsFromUsers(list: User[]): User[] {
  return list.map((u) => {
    const copy = { ...u } as User & { password?: unknown };
    delete copy.password;
    return copy;
  });
}

async function ensurePostgresTablesExist(): Promise<void> {
  if (!hasPostgresConfig()) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "portal_state" (
      "id" text PRIMARY KEY NOT NULL,
      "data" jsonb NOT NULL,
      "updated_at" timestamp with time zone DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "users" (
      "id" text PRIMARY KEY NOT NULL,
      "full_name" text NOT NULL,
      "username" text NOT NULL UNIQUE,
      "email" text NOT NULL UNIQUE,
      "password" text NOT NULL,
      "designation" text NOT NULL,
      "department" text NOT NULL,
      "role" text DEFAULT 'member' NOT NULL,
      "reporting_admin_id" text,
      "reporting_admin_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "reporting_admin_authority" text DEFAULT 'assign_and_monitor' NOT NULL,
      "reporting_admin_authorities" jsonb DEFAULT '{}'::jsonb NOT NULL,
      "active" boolean DEFAULT true NOT NULL,
      "daily_vision" text,
      "avatar_color" text DEFAULT '#8B5CF6' NOT NULL,
      "avatar_url" text,
      "casual_balance" integer DEFAULT 12 NOT NULL,
      "sick_balance" integer DEFAULT 12 NOT NULL,
      "shift_start_time" text,
      "shift_end_time" text,
      "fixed_shift" boolean DEFAULT true NOT NULL,
      "week_offs" jsonb,
      "work_mode" text DEFAULT 'WFO' NOT NULL,
      "geo_fence_mandatory" boolean DEFAULT true NOT NULL,
      "department_head_id" text,
      "is_department_head" boolean DEFAULT false NOT NULL,
      "created_at" timestamp with time zone DEFAULT now()
    )
  `);
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reporting_admin_authority" text DEFAULT 'assign_and_monitor' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reporting_admin_ids" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reporting_admin_authorities" jsonb DEFAULT '{}'::jsonb NOT NULL`,
  );
  await db.execute(sql`
    UPDATE "users"
    SET
      "reporting_admin_ids" = jsonb_build_array("reporting_admin_id"),
      "reporting_admin_authorities" = CASE
        WHEN "reporting_admin_authorities" IS NULL OR "reporting_admin_authorities" = '{}'::jsonb
        THEN jsonb_build_object("reporting_admin_id", COALESCE("reporting_admin_authority", 'assign_and_monitor'))
        ELSE "reporting_admin_authorities"
      END
    WHERE "reporting_admin_id" IS NOT NULL
      AND btrim("reporting_admin_id") <> ''
      AND jsonb_array_length(COALESCE("reporting_admin_ids", '[]'::jsonb)) = 0
  `);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "shift_start_time" text`);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "shift_end_time" text`);
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "fixed_shift" boolean DEFAULT true NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "week_offs" jsonb`);
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "work_mode" text DEFAULT 'WFO' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "geo_fence_mandatory" boolean DEFAULT true NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "geo_fencing_enabled" boolean`);
  await db.execute(sql`
    UPDATE "users"
    SET "geo_fencing_enabled" = COALESCE("geo_fence_mandatory", true)
    WHERE "geo_fencing_enabled" IS NULL
  `);
  await db.execute(sql`ALTER TABLE "users" ALTER COLUMN "geo_fencing_enabled" SET DEFAULT true`);
  await db.execute(sql`ALTER TABLE "users" ALTER COLUMN "geo_fencing_enabled" SET NOT NULL`);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "fixed_shift_enabled" boolean`);
  await db.execute(sql`
    UPDATE "users"
    SET "fixed_shift_enabled" = COALESCE("fixed_shift", false)
    WHERE "fixed_shift_enabled" IS NULL
  `);
  await db.execute(sql`ALTER TABLE "users" ALTER COLUMN "fixed_shift_enabled" SET DEFAULT false`);
  await db.execute(sql`ALTER TABLE "users" ALTER COLUMN "fixed_shift_enabled" SET NOT NULL`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "company_settings" (
      "id" text PRIMARY KEY NOT NULL,
      "geo_fencing_enabled" boolean DEFAULT true NOT NULL,
      "fixed_shift_enabled" boolean DEFAULT false NOT NULL,
      "office_radius_meters" integer DEFAULT 100 NOT NULL,
      "shift_start_time" text DEFAULT '09:30' NOT NULL,
      "shift_end_time" text DEFAULT '18:30' NOT NULL,
      "portal_time_zone" text DEFAULT 'Asia/Kolkata' NOT NULL,
      "late_carryover_enabled" boolean DEFAULT true NOT NULL,
      "auto_logout_enabled" boolean DEFAULT true NOT NULL,
      "auto_logout_grace_minutes" integer DEFAULT 30 NOT NULL,
      "updated_at" timestamp with time zone DEFAULT now(),
      "updated_by" text
    )
  `);
  await db.execute(
    sql`ALTER TABLE "company_settings" ADD COLUMN IF NOT EXISTS "geo_fencing_enabled" boolean DEFAULT true NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "company_settings" ADD COLUMN IF NOT EXISTS "fixed_shift_enabled" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(sql`
    INSERT INTO "company_settings" (
      "id",
      "geo_fencing_enabled",
      "fixed_shift_enabled",
      "office_radius_meters",
      "shift_start_time",
      "shift_end_time",
      "portal_time_zone",
      "late_carryover_enabled",
      "auto_logout_enabled",
      "auto_logout_grace_minutes"
    )
    SELECT
      'default',
      COALESCE((data->'officeGeofence'->>'geoFencingEnabled')::boolean, (data->'officeGeofence'->>'enabled')::boolean, true),
      COALESCE((data->'officeGeofence'->>'fixedShiftEnabled')::boolean, false),
      COALESCE((data->'officeGeofence'->>'radiusMeters')::integer, 100),
      COALESCE(NULLIF(data->'officeGeofence'->>'shiftStartTime', ''), '09:30'),
      COALESCE(NULLIF(data->'officeGeofence'->>'shiftEndTime', ''), '18:30'),
      COALESCE(NULLIF(data->'officeGeofence'->>'portalTimeZone', ''), 'Asia/Kolkata'),
      COALESCE((data->'officeGeofence'->>'lateCarryoverEnabled')::boolean, true),
      COALESCE((data->'officeGeofence'->>'autoLogoutEnabled')::boolean, true),
      COALESCE((data->'officeGeofence'->>'autoLogoutGraceMinutes')::integer, 30)
    FROM "portal_state"
    WHERE "id" = 'current_state'
    ON CONFLICT ("id") DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO "company_settings" ("id", "geo_fencing_enabled", "fixed_shift_enabled")
    VALUES ('default', true, false)
    ON CONFLICT ("id") DO NOTHING
  `);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "department_head_id" text`);
  await db.execute(
    sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_department_head" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_login_at" text`);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_active_at" text`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "conversations" (
      "id" text PRIMARY KEY NOT NULL,
      "name" text NOT NULL,
      "kind" text DEFAULT 'direct' NOT NULL,
      "participant_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "topic" text,
      "created_by" text,
      "created_at" text,
      "updated_at" text
    )
  `);
  await db.execute(sql`ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "topic" text`);
  await db.execute(sql`ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "created_by" text`);
  await db.execute(sql`ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "created_at" text`);
  await db.execute(sql`ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "updated_at" text`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "messages" (
      "id" text PRIMARY KEY NOT NULL,
      "company_id" text DEFAULT 'sace' NOT NULL,
      "conversation_id" text DEFAULT '' NOT NULL,
      "sender_id" text NOT NULL,
      "recipient_id" text DEFAULT '' NOT NULL,
      "channel_id" text,
      "body" text NOT NULL,
      "at" text NOT NULL,
      "read_by" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "attachment" jsonb,
      "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "is_read" boolean DEFAULT false NOT NULL,
      "created_at" timestamp with time zone DEFAULT now()
    )
  `);
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'sace' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "conversation_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "recipient_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "channel_id" text`);
  await db.execute(sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "attachment" jsonb`);
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "is_read" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now()`,
  );
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "user_smtp_configs" (
      "user_id" text PRIMARY KEY NOT NULL,
      "provider_label" text DEFAULT 'Custom SMTP' NOT NULL,
      "host" text DEFAULT '' NOT NULL,
      "port" integer DEFAULT 587 NOT NULL,
      "encryption" text DEFAULT 'starttls' NOT NULL,
      "username" text DEFAULT '' NOT NULL,
      "encrypted_password" text DEFAULT '' NOT NULL,
      "from_name" text DEFAULT '' NOT NULL,
      "from_email" text DEFAULT '' NOT NULL,
      "reply_to" text,
      "enabled" boolean DEFAULT true NOT NULL,
      "last_verified_at" text,
      "last_test_status" text,
      "last_test_error" text,
      "teams_webhook_encrypted" text,
      "teams_enabled" boolean DEFAULT false NOT NULL,
      "teams_last_verified_at" text,
      "teams_last_test_status" text,
      "teams_last_test_error" text,
      "whatsapp_mode" text DEFAULT 'cloud_api' NOT NULL,
      "whatsapp_phone_number_id" text DEFAULT '' NOT NULL,
      "whatsapp_recipient_phone" text DEFAULT '' NOT NULL,
      "whatsapp_secret_encrypted" text,
      "whatsapp_enabled" boolean DEFAULT false NOT NULL,
      "whatsapp_last_verified_at" text,
      "whatsapp_last_test_status" text,
      "whatsapp_last_test_error" text,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "teams_webhook_encrypted" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "teams_enabled" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "teams_last_verified_at" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "teams_last_test_status" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "teams_last_test_error" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_mode" text DEFAULT 'cloud_api' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_phone_number_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_recipient_phone" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_secret_encrypted" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_enabled" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_last_verified_at" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_last_test_status" text`,
  );
  await db.execute(
    sql`ALTER TABLE "user_smtp_configs" ADD COLUMN IF NOT EXISTS "whatsapp_last_test_error" text`,
  );
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "companies" (
      "id" text PRIMARY KEY NOT NULL,
      "name" text NOT NULL,
      "code" text DEFAULT '' NOT NULL,
      "vertical" text DEFAULT '' NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "lead_user_id" text,
      "member_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "active" boolean DEFAULT true NOT NULL,
      "created_by" text NOT NULL,
      "created_at" text NOT NULL,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "initiatives" (
      "id" text PRIMARY KEY NOT NULL,
      "title" text NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "company_id" text,
      "battalion_id" text,
      "lead_user_id" text,
      "status" text DEFAULT 'on_track' NOT NULL,
      "progress" integer DEFAULT 0 NOT NULL,
      "due_date" text,
      "created_by" text NOT NULL,
      "created_at" text NOT NULL,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "role_permissions" (
      "role" text NOT NULL,
      "module_key" text NOT NULL,
      "can_view" boolean DEFAULT true NOT NULL,
      "can_edit" boolean DEFAULT true NOT NULL,
      "updated_at" text NOT NULL,
      "updated_by" text,
      PRIMARY KEY ("role", "module_key")
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "user_permission_overrides" (
      "user_id" text NOT NULL,
      "module_key" text NOT NULL,
      "can_view" boolean DEFAULT true NOT NULL,
      "can_edit" boolean DEFAULT true NOT NULL,
      "updated_at" text NOT NULL,
      "updated_by" text,
      PRIMARY KEY ("user_id", "module_key")
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "notes" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "title" text DEFAULT '' NOT NULL,
      "content" text NOT NULL,
      "ink_id" text DEFAULT 'purple' NOT NULL,
      "paper_id" text DEFAULT 'butter' NOT NULL,
      "sound_enabled" boolean DEFAULT true NOT NULL,
      "reminder_at" text,
      "reminder_triggered" boolean DEFAULT false NOT NULL,
      "reminder_dismissed" boolean DEFAULT false NOT NULL,
      "created_at" text NOT NULL,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(
    sql`ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "title" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "ink_id" text DEFAULT 'purple' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "paper_id" text DEFAULT 'butter' NOT NULL`,
  );
  await db.execute(sql`
    ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "sound_enabled" boolean DEFAULT true NOT NULL
  `);
  await db.execute(sql`ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "reminder_at" text`);
  await db.execute(sql`
    ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "reminder_triggered" boolean DEFAULT false NOT NULL
  `);
  await db.execute(sql`
    ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "reminder_dismissed" boolean DEFAULT false NOT NULL
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "tasks" (
      "id" text PRIMARY KEY NOT NULL,
      "title" text NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "assignee_id" text NOT NULL,
      "assigned_by_id" text NOT NULL,
      "priority" text DEFAULT 'medium' NOT NULL,
      "status" text DEFAULT 'assigned' NOT NULL,
      "cadence" text DEFAULT 'today' NOT NULL,
      "start_date" text DEFAULT '' NOT NULL,
      "due_date" text NOT NULL,
      "required_proof" text DEFAULT 'any' NOT NULL,
      "proofs" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "comments" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "created_at" timestamp with time zone DEFAULT now(),
      "completed_at" text,
      "approved_by" text,
      "approved_at" text,
      "weekly_action" text,
      "planned_date" text
    )
  `);
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "description" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "assignee_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "assigned_by_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "priority" text DEFAULT 'medium' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'assigned' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "cadence" text DEFAULT 'today' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "start_date" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "due_date" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "required_proof" text DEFAULT 'any' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "proofs" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "comments" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now()`,
  );
  await db.execute(sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "completed_at" text`);
  await db.execute(sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "approved_by" text`);
  await db.execute(sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "approved_at" text`);
  await db.execute(sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "weekly_action" text`);
  await db.execute(sql`ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "planned_date" text`);
  await db.execute(sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'tasks' AND column_name = 'proof_url'
      ) THEN
        EXECUTE '
          UPDATE "tasks"
          SET "proofs" = jsonb_build_array(
            jsonb_build_object(
              ''id'', ''p-legacy-'' || "id",
              ''type'', CASE WHEN "proof_url" LIKE ''data:image/%'' THEN ''image'' ELSE ''link'' END,
              ''value'', "proof_url",
              ''url'', "proof_url",
              ''fileName'', '''',
              ''note'', '''',
              ''submittedAt'', COALESCE("completed_at", now()::text),
              ''status'', ''pending''
            )
          )
          WHERE "proof_url" IS NOT NULL
            AND btrim("proof_url") <> ''''
            AND jsonb_array_length(COALESCE("proofs", ''[]''::jsonb)) = 0
        ';
      END IF;
    END $$;
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "vault_items" (
      "id" text PRIMARY KEY NOT NULL,
      "company_id" text DEFAULT 'sace' NOT NULL,
      "title" text NOT NULL,
      "category" text DEFAULT 'Passwords' NOT NULL,
      "username" text,
      "secret_value" text,
      "url" text,
      "notes" text,
      "passcode" text,
      "shared_with_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "creator_id" text DEFAULT '' NOT NULL,
      "created_by" text DEFAULT '' NOT NULL,
      "recipient_id" text,
      "visibility" text DEFAULT 'close' NOT NULL,
      "password_protected" boolean DEFAULT true NOT NULL,
      "encrypted_payload" text DEFAULT '' NOT NULL,
      "iv" text DEFAULT '' NOT NULL,
      "salt" text DEFAULT '' NOT NULL,
      "checked_by_recipient" boolean DEFAULT false NOT NULL,
      "created_at" text NOT NULL,
      "unlocked_at" text
    )
  `);
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'sace' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "username" text`);
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "secret_value" text`);
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "url" text`);
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "notes" text`);
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "passcode" text`);
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "shared_with_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "creator_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "created_by" text DEFAULT '' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "recipient_id" text`);
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'close' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "password_protected" boolean DEFAULT true NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "encrypted_payload" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "iv" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "salt" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "checked_by_recipient" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "unlocked_at" text`);
  await db.execute(sql`
    UPDATE "vault_items"
    SET "created_by" = "creator_id"
    WHERE ("created_by" IS NULL OR btrim("created_by") = '')
      AND "creator_id" IS NOT NULL
      AND btrim("creator_id") <> ''
  `);
  await db.execute(sql`
    UPDATE "vault_items"
    SET "creator_id" = "created_by"
    WHERE ("creator_id" IS NULL OR btrim("creator_id") = '')
      AND "created_by" IS NOT NULL
      AND btrim("created_by") <> ''
  `);
  await db.execute(sql`
    UPDATE "vault_items"
    SET "shared_with_user_ids" = jsonb_build_array("recipient_id")
    WHERE "recipient_id" IS NOT NULL
      AND btrim("recipient_id") <> ''
      AND jsonb_array_length(COALESCE("shared_with_user_ids", '[]'::jsonb)) = 0
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "leads" (
      "id" text PRIMARY KEY NOT NULL,
      "company_id" text DEFAULT 'sace' NOT NULL,
      "name" text NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "email" text,
      "phone" text,
      "company_name" text,
      "source" text DEFAULT '' NOT NULL,
      "status" text DEFAULT 'New' NOT NULL,
      "value" numeric DEFAULT '0' NOT NULL,
      "assigned_to" text,
      "notes" text,
      "created_by" text DEFAULT '' NOT NULL,
      "uploaded_by_id" text DEFAULT '' NOT NULL,
      "uploaded_at" text NOT NULL,
      "visibility" text DEFAULT 'public' NOT NULL,
      "locked" boolean DEFAULT false NOT NULL,
      "records" integer DEFAULT 0 NOT NULL,
      "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "created_at" timestamp with time zone DEFAULT now()
    )
  `);
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'sace' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "description" text DEFAULT '' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "email" text`);
  await db.execute(sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "phone" text`);
  await db.execute(sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "company_name" text`);
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "source" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'New' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "value" numeric DEFAULT '0' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "assigned_to" text`);
  await db.execute(sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "notes" text`);
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "created_by" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "uploaded_by_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "uploaded_at" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'public' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "locked" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "records" integer DEFAULT 0 NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "tags" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now()`,
  );
  await db.execute(sql`
    UPDATE "leads"
    SET "created_by" = "uploaded_by_id"
    WHERE ("created_by" IS NULL OR btrim("created_by") = '')
      AND "uploaded_by_id" IS NOT NULL
      AND btrim("uploaded_by_id") <> ''
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "tickets" (
      "id" text PRIMARY KEY NOT NULL,
      "company_id" text DEFAULT 'sace' NOT NULL,
      "code" text DEFAULT '' NOT NULL,
      "subject" text NOT NULL,
      "category" text DEFAULT 'platform' NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "priority" text DEFAULT 'medium' NOT NULL,
      "status" text DEFAULT 'open' NOT NULL,
      "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "created_by" text DEFAULT '' NOT NULL,
      "created_by_id" text DEFAULT '' NOT NULL,
      "assigned_to" text,
      "owner_id" text,
      "created_at" text NOT NULL,
      "updated_at" timestamp with time zone DEFAULT now(),
      "comments" jsonb DEFAULT '[]'::jsonb NOT NULL
    )
  `);
  await db.execute(
    sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'sace' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "created_by" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "created_by_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "assigned_to" text`);
  await db.execute(sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "owner_id" text`);
  await db.execute(
    sql`ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now()`,
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "support_tickets" (
      "id" text PRIMARY KEY NOT NULL,
      "company_id" text DEFAULT 'sace' NOT NULL,
      "code" text DEFAULT '' NOT NULL,
      "subject" text NOT NULL,
      "category" text DEFAULT 'platform' NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "priority" text DEFAULT 'Medium' NOT NULL,
      "status" text DEFAULT 'Open' NOT NULL,
      "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "created_by" text DEFAULT '' NOT NULL,
      "created_by_id" text DEFAULT '' NOT NULL,
      "assigned_to" text,
      "owner_id" text,
      "created_at" text NOT NULL,
      "updated_at" timestamp with time zone DEFAULT now(),
      "comments" jsonb DEFAULT '[]'::jsonb NOT NULL
    )
  `);
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'sace' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "code" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'platform' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "description" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "priority" text DEFAULT 'Medium' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'Open' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "created_by" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "created_by_id" text DEFAULT '' NOT NULL`,
  );
  await db.execute(sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "assigned_to" text`);
  await db.execute(sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "owner_id" text`);
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "created_at" text DEFAULT '' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now()`,
  );
  await db.execute(
    sql`ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "comments" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  await db.execute(sql`
    INSERT INTO "support_tickets" (
      "id",
      "company_id",
      "code",
      "subject",
      "category",
      "description",
      "priority",
      "status",
      "attachments",
      "created_by",
      "created_by_id",
      "assigned_to",
      "owner_id",
      "created_at",
      "comments"
    )
    SELECT
      "id",
      COALESCE(NULLIF("company_id", ''), 'sace'),
      "code",
      "subject",
      "category",
      "description",
      "priority",
      "status",
      COALESCE("attachments", '[]'::jsonb),
      COALESCE(NULLIF("created_by", ''), "created_by_id"),
      "created_by_id",
      COALESCE("assigned_to", "owner_id"),
      "owner_id",
      "created_at",
      COALESCE("comments", '[]'::jsonb)
    FROM "tickets"
    ON CONFLICT ("id") DO NOTHING
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "attendance" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "date" text NOT NULL,
      "punch_in" text,
      "punch_out" text,
      "hours" numeric(5, 2) DEFAULT '0' NOT NULL,
      "status" text,
      "punch_in_latitude" numeric(10, 6),
      "punch_in_longitude" numeric(10, 6),
      "punch_in_distance_meters" numeric(10, 2),
      "geofence_status" text,
      "matched_office_id" text,
      "matched_office_name" text,
      "late_minutes" integer,
      "required_logout_at" text,
      "auto_logged_out" boolean,
      "auto_logout_at" text
    )
  `);
  await db.execute(sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "status" text`);
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "punch_in_latitude" numeric(10, 6)`,
  );
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "punch_in_longitude" numeric(10, 6)`,
  );
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "punch_in_distance_meters" numeric(10, 2)`,
  );
  await db.execute(sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "geofence_status" text`);
  await db.execute(sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "matched_office_id" text`);
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "matched_office_name" text`,
  );
  await db.execute(sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "late_minutes" integer`);
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "required_logout_at" text`,
  );
  await db.execute(
    sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "auto_logged_out" boolean`,
  );
  await db.execute(sql`ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "auto_logout_at" text`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "eod_reports" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "date" text NOT NULL,
      "worked" text DEFAULT '' NOT NULL,
      "completed" text DEFAULT '' NOT NULL,
      "blockers" text DEFAULT '' NOT NULL,
      "hours" numeric(5, 2) DEFAULT '0' NOT NULL,
      "task_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "submitted_at" text NOT NULL,
      "status" text DEFAULT 'submitted' NOT NULL,
      "auto_logged_out" boolean DEFAULT false NOT NULL
    )
  `);
  await db.execute(
    sql`ALTER TABLE "eod_reports" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'submitted' NOT NULL`,
  );
  await db.execute(
    sql`ALTER TABLE "eod_reports" ADD COLUMN IF NOT EXISTS "auto_logged_out" boolean DEFAULT false NOT NULL`,
  );
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "awards" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "type" text NOT NULL,
      "period" text NOT NULL,
      "reason" text NOT NULL,
      "nominated_by_id" text NOT NULL,
      "quote" text,
      "featured" boolean DEFAULT false NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "personal_todos" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "text" text NOT NULL,
      "completed" boolean DEFAULT false NOT NULL,
      "priority" text DEFAULT 'medium' NOT NULL,
      "created_at" text NOT NULL,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "notifications" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL,
      "title" text NOT NULL,
      "body" text NOT NULL,
      "at" text NOT NULL,
      "read" boolean DEFAULT false NOT NULL,
      "href" text
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "meetings" (
      "id" text PRIMARY KEY NOT NULL,
      "name" text NOT NULL,
      "topic" text NOT NULL,
      "time_slot" text NOT NULL,
      "place" text NOT NULL,
      "meeting_link" text DEFAULT '' NOT NULL,
      "scheduled_at" text NOT NULL,
      "scheduled_date" text NOT NULL,
      "scheduled_time" text NOT NULL,
      "organizer_id" text NOT NULL,
      "invited_member_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "reminder_15m_sent" boolean DEFAULT false NOT NULL,
      "reminder_15m_sent_at" text,
      "created_at" text NOT NULL,
      "updated_at" text NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "meeting_invites" (
      "id" text PRIMARY KEY NOT NULL,
      "meeting_id" text NOT NULL,
      "user_id" text NOT NULL,
      "invite_notified" boolean DEFAULT false NOT NULL,
      "invite_notified_at" text,
      "reminder_15m_sent" boolean DEFAULT false NOT NULL,
      "reminder_15m_sent_at" text,
      "created_at" text NOT NULL
    )
  `);
}

async function runStartupMigration(): Promise<void> {
  const { assertPersistentStorageReady } = await import("../db/index.ts");
  await assertPersistentStorageReady();
  await ensurePostgresTablesExist();

  const seedPassword = (process.env["SEED_DEFAULT_PASSWORD"] ?? "").trim();
  const initialSuperAdminHash = hashPassword(seedPassword || "SacePortal@2026!");

  // Strictly non-destructive: insert default Super Admin only if email does not exist yet
  await db
    .insert(schema.users)
    .values({
      id: "u-superadmin",
      fullName: "Super Admin",
      username: SUPER_ADMIN_USERNAME,
      email: SUPER_ADMIN_EMAIL,
      password: initialSuperAdminHash,
      designation: "Super Admin",
      department: "Executive",
      role: "super_admin",
      reportingAdminId: null,
      active: true,
      dailyVision: null,
      avatarColor: "#6b21a8",
      avatarUrl: null,
      casualBalance: 20,
      sickBalance: 12,
    })
    .onConflictDoNothing({ target: schema.users.email });

  // Ensure initial empty portal_state row exists if brand new (never overwrite existing state)
  await db
    .insert(schema.portalState)
    .values({ id: PORTAL_STATE_ID, data: createEmptyPortalState() })
    .onConflictDoNothing({ target: schema.portalState.id });

  // Seed default role permissions non-destructively (never overwrite customized rows)
  const nowIso = new Date().toISOString();
  const defaultRoleRows = [
    ...MODULE_KEYS.map((moduleKey) => ({
      role: "admin",
      moduleKey,
      canView: DEFAULT_ADMIN_MODULE_PERMISSIONS[moduleKey].view,
      canEdit: DEFAULT_ADMIN_MODULE_PERMISSIONS[moduleKey].edit,
      updatedAt: nowIso,
      updatedBy: "system",
    })),
    ...MODULE_KEYS.map((moduleKey) => ({
      role: "member",
      moduleKey,
      canView: DEFAULT_MEMBER_MODULE_PERMISSIONS[moduleKey].view,
      canEdit: DEFAULT_MEMBER_MODULE_PERMISSIONS[moduleKey].edit,
      updatedAt: nowIso,
      updatedBy: "system",
    })),
  ];

  await db
    .insert(schema.rolePermissions)
    .values(defaultRoleRows)
    .onConflictDoNothing({
      target: [schema.rolePermissions.role, schema.rolePermissions.moduleKey],
    });

  const { migratePortalMessagesToTables } = await import("./messages.server.ts");
  await migratePortalMessagesToTables();

  const { migratePortalTasksToTable, migratePortalEntitiesToTables } =
    await import("./portal-state.server.ts");
  await migratePortalTasksToTable();
  await migratePortalEntitiesToTables();

  await loadAuthoritativeUsersFromPostgres();
}

function isHiddenSystemAccount(user: {
  id?: string | null;
  email?: string | null;
  username?: string | null;
}): boolean {
  const email = (user.email ?? "").trim().toLowerCase();
  const username = (user.username ?? "").trim().toLowerCase();
  return (
    user.id === "u-superadmin" || email === SUPER_ADMIN_EMAIL || username === SUPER_ADMIN_USERNAME
  );
}

export async function loadAuthoritativeUsersFromPostgres(
  fallbackPortalUsers?: User[],
): Promise<User[]> {
  let userRows = await db.select().from(schema.users);
  let portalUsers = fallbackPortalUsers;

  if (!Array.isArray(portalUsers)) {
    try {
      const stateRows = await db
        .select({ data: schema.portalState.data })
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1);
      const stateData = stateRows[0]?.data as Partial<AppState> | undefined;
      portalUsers = Array.isArray(stateData?.users) ? stateData.users : [];
    } catch {
      portalUsers = [];
    }
  }

  const existingById = new Map(userRows.map((u) => [u.id, u]));
  const existingByEmail = new Map(userRows.map((u) => [u.email.trim().toLowerCase(), u]));

  const seedPassword = (process.env["SEED_DEFAULT_PASSWORD"] ?? "").trim() || "SacePortal@2026!";
  let defaultHash: string | null = null;
  let didMutate = false;

  for (const rawU of portalUsers) {
    if (!rawU || typeof rawU !== "object") continue;
    const id = typeof rawU.id === "string" ? rawU.id.trim() : "";
    const email = typeof rawU.email === "string" ? rawU.email.trim().toLowerCase() : "";
    if (!id || !email) continue;
    if (isHiddenSystemAccount({ id, email })) continue;

    const matched = existingById.get(id) ?? existingByEmail.get(email);
    if (!matched) {
      if (!defaultHash) {
        defaultHash = hashPassword(seedPassword);
      }
      const rawPassword =
        typeof (rawU as User & { password?: string }).password === "string" &&
        (rawU as User & { password?: string }).password!.trim().length > 0
          ? (rawU as User & { password?: string }).password!.startsWith("scrypt$")
            ? (rawU as User & { password?: string }).password!
            : hashPassword((rawU as User & { password?: string }).password!)
          : defaultHash;
      const normalizedRole: Role =
        rawU.role === "super_admin" || rawU.role === "admin" ? rawU.role : "member";
      const reportingIds = Array.isArray(rawU.reportingAdminIds)
        ? rawU.reportingAdminIds.filter((x): x is string => typeof x === "string" && x.length > 0)
        : rawU.reportingAdminId
          ? [rawU.reportingAdminId]
          : [];
      const username =
        (typeof rawU.username === "string" && rawU.username.trim()) || email.split("@")[0] || id;
      try {
        await db
          .insert(schema.users)
          .values({
            id,
            fullName: (rawU.fullName || username).trim(),
            username,
            email,
            password: rawPassword,
            designation: (rawU.designation || "Team Member").trim(),
            department: (rawU.department || "General").trim() || "General",
            role: normalizedRole,
            reportingAdminId: reportingIds[0] ?? null,
            reportingAdminIds: reportingIds,
            reportingAdminAuthority:
              rawU.reportingAdminAuthority === "monitor_only"
                ? "monitor_only"
                : "assign_and_monitor",
            reportingAdminAuthorities:
              rawU.reportingAdminAuthorities && typeof rawU.reportingAdminAuthorities === "object"
                ? rawU.reportingAdminAuthorities
                : {},
            active: rawU.active !== false,
            dailyVision: rawU.dailyVision ?? null,
            avatarColor: rawU.avatarColor || "#5B00A3",
            avatarUrl: rawU.avatarUrl ?? null,
            casualBalance: typeof rawU.casualBalance === "number" ? rawU.casualBalance : 12,
            sickBalance: typeof rawU.sickBalance === "number" ? rawU.sickBalance : 12,
            shiftStartTime: rawU.shiftStartTime ?? null,
            shiftEndTime: rawU.shiftEndTime ?? null,
            fixedShift:
              typeof rawU.fixedShiftEnabled === "boolean"
                ? rawU.fixedShiftEnabled
                : rawU.fixedShift !== false,
            fixedShiftEnabled:
              typeof rawU.fixedShiftEnabled === "boolean"
                ? rawU.fixedShiftEnabled
                : rawU.fixedShift !== false,
            weekOffs: Array.isArray(rawU.weekOffs) ? rawU.weekOffs : null,
            workMode: rawU.workMode ?? "WFO",
            geoFenceMandatory:
              typeof rawU.geoFencingEnabled === "boolean"
                ? rawU.geoFencingEnabled
                : rawU.geoFenceMandatory !== false,
            geoFencingEnabled:
              typeof rawU.geoFencingEnabled === "boolean"
                ? rawU.geoFencingEnabled
                : rawU.geoFenceMandatory !== false,
            departmentHeadId: rawU.departmentHeadId ?? null,
            isDepartmentHead: Boolean(rawU.isDepartmentHead),
            lastLoginAt: rawU.lastLoginAt ?? null,
            lastActiveAt: rawU.lastActiveAt ?? null,
          })
          .onConflictDoNothing();
        didMutate = true;
      } catch (err) {
        console.warn("[SACE Auth] Backfill user from portal_state warning:", err);
      }
    } else {
      const portalDept = (rawU.department ?? "").trim();
      const dbDept = (matched.department ?? "").trim();
      if (portalDept && portalDept !== "General" && (!dbDept || dbDept === "General")) {
        try {
          await db
            .update(schema.users)
            .set({ department: portalDept })
            .where(eq(schema.users.id, matched.id));
          didMutate = true;
        } catch {
          /* ignore non-fatal department backfill error */
        }
      }
    }
  }

  if (didMutate) {
    userRows = await db.select().from(schema.users);
  }

  return userRows.filter((u) => !isHiddenSystemAccount(u)).map(toPublicUser);
}

export async function initializeDatabaseOnStartup(): Promise<void> {
  if (!hasPostgresConfig()) {
    console.info(
      "[SACE Startup] Waiting for DATABASE_URL in Workspace Secrets; startup table initialization skipped.",
    );
    return;
  }
  if (!global._portalInitPromise) {
    global._portalInitPromise = runStartupMigration().catch((err) => {
      global._portalInitPromise = undefined;
      console.error("[SACE Startup] Non-fatal PostgreSQL initialization error:", err);
    });
  }
  await global._portalInitPromise;
  await ensureSessionSecretLoaded();
}

export const ensureSeededAndMigrated = initializeDatabaseOnStartup;

export async function getAdminPermsFromState(): Promise<Perm[]> {
  const rows = await db
    .select({ data: schema.portalState.data })
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);
  const state = rows[0]?.data as Partial<AppState> | undefined;
  return Array.isArray(state?.adminPerms) ? state.adminPerms : DEFAULT_ADMIN_PERMS;
}

async function syncSingleUserTimestampsToPortalState(
  userId: string,
  patch: { lastLoginAt?: string; lastActiveAt?: string },
): Promise<void> {
  try {
    const stateRows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const current = stateRows[0]?.data as AppState | undefined;
    if (!current || !Array.isArray(current.users)) return;
    let changed = false;
    const nextUsers = current.users.map((u) => {
      if (u.id !== userId) return u;
      changed = true;
      return {
        ...u,
        ...(patch.lastLoginAt !== undefined ? { lastLoginAt: patch.lastLoginAt } : {}),
        ...(patch.lastActiveAt !== undefined ? { lastActiveAt: patch.lastActiveAt } : {}),
      };
    });
    if (!changed) return;
    await db
      .update(schema.portalState)
      .set({
        data: { ...current, users: nextUsers },
        updatedAt: new Date(),
      })
      .where(eq(schema.portalState.id, PORTAL_STATE_ID));
  } catch (err) {
    console.warn("[SACE Auth] Non-fatal portal_state user timestamp sync error:", err);
  }
}

export async function touchUserLastActive(userId: string, force = false): Promise<string> {
  if (!hasPostgresConfig() || !userId) {
    return new Date().toISOString();
  }
  if (!global._workpulseLastActiveTouchMap) {
    global._workpulseLastActiveTouchMap = new Map();
  }
  const nowMs = Date.now();
  const prev = global._workpulseLastActiveTouchMap.get(userId);
  if (!force && prev && nowMs - prev.atMs < 30_000) {
    return prev.iso;
  }

  const nowIso = new Date(nowMs).toISOString();
  const wasInactiveLong = !prev || nowMs - prev.atMs >= 120_000;
  global._workpulseLastActiveTouchMap.set(userId, { atMs: nowMs, iso: nowIso });

  try {
    const [updated] = await db
      .update(schema.users)
      .set({ lastActiveAt: nowIso })
      .where(eq(schema.users.id, userId))
      .returning();

    if (updated && (force || wasInactiveLong)) {
      await syncSingleUserTimestampsToPortalState(userId, { lastActiveAt: nowIso });
      const { publishBroadcast } = await import("./realtime.server.ts");
      publishBroadcast("user:updated", { user: toPublicUser(updated) });
    }
  } catch (err) {
    console.warn("[SACE Auth] touchUserLastActive failed:", err);
  }
  return nowIso;
}

const EMPTY_PENDING_PREVIOUS_EOD: PendingPreviousEod = {
  required: false,
  missingDate: null,
  punchInTime: null,
  punchOutTime: null,
  autoLoggedOut: false,
  hours: 0,
};

export async function getAttendanceStatusForUser(
  userId: string,
  workModeHint?: WorkMode,
  roleHint?: Role,
): Promise<{
  activePunchIn: ActivePunchIn | null;
  todayRecord: AttendanceRecord | null;
  attendance: AttendanceRecord | null;
  pendingPreviousEod: PendingPreviousEod;
}> {
  if (!hasPostgresConfig() || !userId) {
    return {
      activePunchIn: null,
      todayRecord: null,
      attendance: null,
      pendingPreviousEod: EMPTY_PENDING_PREVIOUS_EOD,
    };
  }
  try {
    const rows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const state = rows[0]?.data as Partial<AppState> | undefined;
    const {
      loadAuthoritativeAttendanceFromPostgres,
      loadAuthoritativeEodReportsFromPostgres,
      computePendingPreviousEodForUser,
      upsertAttendanceToPostgresTable,
    } = await import("./portal-state.server.ts");
    const [attendance, eodReports] = await Promise.all([
      loadAuthoritativeAttendanceFromPostgres(state?.attendance),
      loadAuthoritativeEodReportsFromPostgres(state?.eodReports),
    ]);
    const portalTz = resolvePortalTimeZone(state?.officeGeofence?.portalTimeZone);
    const todayInPortalTz = formatDateKeyInZone(new Date(), portalTz);
    const todayIst = formatDateKeyInZone(new Date(), "Asia/Kolkata");

    let resolvedWorkMode: WorkMode = workModeHint ?? "WFO";
    let resolvedRole: Role = roleHint ?? "member";
    let resolvedFixedShift = false;
    {
      const userRows = await db
        .select({
          workMode: schema.users.workMode,
          role: schema.users.role,
          fixedShift: schema.users.fixedShift,
          fixedShiftEnabled: schema.users.fixedShiftEnabled,
        })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (userRows[0]) {
        resolvedFixedShift =
          typeof userRows[0].fixedShiftEnabled === "boolean"
            ? userRows[0].fixedShiftEnabled
            : userRows[0].fixedShift !== false;
        if (!workModeHint) {
          const rawMode = (userRows[0].workMode ?? "WFO").trim();
          resolvedWorkMode = rawMode === "WFH" || rawMode === "Hybrid" ? rawMode : "WFO";
        }
        if (!roleHint) {
          const rawRole = userRows[0].role;
          resolvedRole = rawRole === "super_admin" || rawRole === "admin" ? rawRole : "member";
        }
      }
    }

    const userRecords = attendance.filter((rec) => rec && rec.userId === userId);

    // Auto-close any open shift from a prior day (date < todayIst) so it is properly
    // flagged as an auto-logged-out prior shift rather than masquerading as today's active shift.
    const priorOpenToClose: AttendanceRecord[] = [];
    for (let i = 0; i < userRecords.length; i += 1) {
      const rec = userRecords[i]!;
      const pIn = rec.punchIn ?? rec.punch_in_time ?? null;
      const pOut = rec.punchOut ?? rec.punch_out_time ?? null;
      if (!pIn || pOut || rec.status === "week_off") continue;
      const pInIstKey = formatDateKeyInZone(new Date(pIn), "Asia/Kolkata");
      const effDate = rec.date && /^\d{4}-\d{2}-\d{2}$/.test(rec.date) ? rec.date : pInIstKey;
      if (effDate && effDate < todayIst && pInIstKey < todayIst) {
        const fallbackOut = rec.requiredLogoutAt || rec.autoLogoutAt || new Date().toISOString();
        const inMs = Date.parse(pIn);
        const outMs = Date.parse(fallbackOut);
        const calcHours =
          Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs
            ? Math.min(14, Math.max(0.5, Math.round(((outMs - inMs) / 3_600_000) * 100) / 100))
            : rec.hours || 9;
        const closedPrior: AttendanceRecord = {
          ...rec,
          date: effDate,
          punchIn: pIn,
          punchOut: fallbackOut,
          punch_in_time: pIn,
          punch_out_time: fallbackOut,
          hours: calcHours,
          status: resolvedFixedShift ? "present" : calcHours >= 9 ? "present" : "in_progress",
          ...(resolvedFixedShift ? {} : { lateMinutes: 0, requiredLogoutAt: null }),
          autoLoggedOut: true,
          autoLogoutAt: fallbackOut,
        };
        userRecords[i] = closedPrior;
        priorOpenToClose.push(closedPrior);
      }
    }
    if (priorOpenToClose.length > 0) {
      await upsertAttendanceToPostgresTable(priorOpenToClose).catch(() => {});
    }

    const pendingPreviousEod = computePendingPreviousEodForUser({
      userId,
      role: resolvedRole,
      attendance: userRecords,
      eodReports,
      todayIst,
    });

    const todayOpenRecord =
      userRecords.find((rec) => {
        const pIn = rec.punchIn ?? rec.punch_in_time ?? null;
        const pOut = rec.punchOut ?? rec.punch_out_time ?? null;
        const pInIstKey = pIn ? formatDateKeyInZone(new Date(pIn), "Asia/Kolkata") : null;
        return (
          (rec.date === todayIst || rec.date === todayInPortalTz || pInIstKey === todayIst) &&
          Boolean(pIn) &&
          !pOut &&
          rec.status !== "week_off"
        );
      }) ?? null;

    const openRec: AttendanceRecord | null = todayOpenRecord;

    const todayAnyRecord =
      openRec ??
      userRecords.find((rec) => {
        const pIn = rec.punchIn ?? rec.punch_in_time ?? null;
        const pInIstKey = pIn ? formatDateKeyInZone(new Date(pIn), "Asia/Kolkata") : null;
        return rec.date === todayIst || rec.date === todayInPortalTz || pInIstKey === todayIst;
      }) ??
      null;

    const normalizedTodayRecord = todayAnyRecord
      ? {
          ...todayAnyRecord,
          punchIn: todayAnyRecord.punchIn ?? todayAnyRecord.punch_in_time ?? null,
          punchOut: todayAnyRecord.punchOut ?? todayAnyRecord.punch_out_time ?? null,
          punch_in_time: todayAnyRecord.punchIn ?? todayAnyRecord.punch_in_time ?? null,
          punch_out_time: todayAnyRecord.punchOut ?? todayAnyRecord.punch_out_time ?? null,
          punch_in_at: todayAnyRecord.punchIn ?? todayAnyRecord.punch_in_time ?? null,
          punch_out_at: todayAnyRecord.punchOut ?? todayAnyRecord.punch_out_time ?? null,
        }
      : null;

    if (!openRec || !(openRec.punchIn ?? openRec.punch_in_time)) {
      return {
        activePunchIn: null,
        todayRecord: normalizedTodayRecord,
        attendance: normalizedTodayRecord,
        pendingPreviousEod,
      };
    }

    const effectivePunchIn = (openRec.punchIn ?? openRec.punch_in_time)!;
    const effectiveLateMinutes = !resolvedFixedShift
      ? 0
      : typeof openRec.lateMinutes === "number"
        ? openRec.lateMinutes
        : 0;
    const effectiveRequiredLogoutAt = !resolvedFixedShift
      ? null
      : (openRec.requiredLogoutAt ?? null);
    const normalizedOpenRec: AttendanceRecord = {
      ...openRec,
      punchIn: effectivePunchIn,
      punchOut: null,
      punch_in_time: effectivePunchIn,
      punch_out_time: null,
      punch_in_at: effectivePunchIn,
      punch_out_at: null,
      lateMinutes: effectiveLateMinutes,
      requiredLogoutAt: effectiveRequiredLogoutAt,
      ...(resolvedFixedShift ? {} : { status: "in_progress" }),
    };
    const punchInMs = new Date(effectivePunchIn).getTime();
    const elapsedMs = Number.isFinite(punchInMs) ? Math.max(0, Date.now() - punchInMs) : 0;

    const activePunchIn: ActivePunchIn = {
      id: normalizedOpenRec.id,
      date: normalizedOpenRec.date,
      punchIn: effectivePunchIn,
      elapsedMs,
      workMode: resolvedWorkMode,
      matchedOfficeName: normalizedOpenRec.matchedOfficeName ?? null,
      geofenceStatus: normalizedOpenRec.geofenceStatus ?? null,
      lateMinutes: effectiveLateMinutes,
      requiredLogoutAt: effectiveRequiredLogoutAt,
      record: normalizedOpenRec,
      punch_in_time: effectivePunchIn,
      punch_in_at: effectivePunchIn,
      elapsed_seconds: Math.floor(elapsedMs / 1000),
      work_mode: resolvedWorkMode,
      office_name: normalizedOpenRec.matchedOfficeName ?? null,
      late_minutes: effectiveLateMinutes,
      required_logout_at: effectiveRequiredLogoutAt,
    };

    return {
      activePunchIn,
      todayRecord: normalizedOpenRec,
      attendance: normalizedOpenRec,
      pendingPreviousEod,
    };
  } catch (err) {
    console.warn("[SACE Auth] getAttendanceStatusForUser failed:", err);
    return {
      activePunchIn: null,
      todayRecord: null,
      attendance: null,
      pendingPreviousEod: EMPTY_PENDING_PREVIOUS_EOD,
    };
  }
}

export async function resolveAuthenticatedUserFromRequest(req?: Request | null): Promise<{
  userId: string;
  role: Role;
  user: User;
} | null> {
  const sessionHeader = req?.headers?.get("x-sace-session")?.trim() ?? "";
  const authHeaderRaw = req?.headers?.get("authorization")?.trim() ?? "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeaderRaw);
  const bearerToken = bearerMatch?.[1]?.trim() ?? "";
  let streamQueryToken = "";
  if (req?.url) {
    try {
      const parsedUrl = new URL(req.url);
      if (parsedUrl.pathname === "/api/realtime/stream") {
        streamQueryToken = parsedUrl.searchParams.get("token")?.trim() ?? "";
      }
    } catch {
      /* ignore URL parse error */
    }
  }
  const cookieHeader = req?.headers?.get("cookie") ?? "";
  let cookieToken = "";
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0 && part.slice(0, idx).trim() === SESSION_COOKIE_NAME) {
        try {
          cookieToken = decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          cookieToken = part.slice(idx + 1).trim();
        }
        break;
      }
    }
  }

  let startCookie = "";
  try {
    startCookie = getCookie(SESSION_COOKIE_NAME) ?? "";
  } catch {
    // Outside TanStack request context
  }

  if (!hasPostgresConfig()) {
    return null;
  }

  // 1. Check Authorization Bearer signed token, x-sace-session signed header, signed HttpOnly portal session cookie, or SSE stream token.
  // Iterate through all distinct non-empty candidates so a stale cookie never blocks a valid header token.
  const candidateTokens = Array.from(
    new Set(
      [bearerToken, sessionHeader, cookieToken, startCookie, streamQueryToken].filter(Boolean),
    ),
  );
  if (candidateTokens.length > 0) {
    await ensureSessionSecretLoaded();
    if (!global._workpulseSessionUserCache) {
      global._workpulseSessionUserCache = new Map();
    }
    const cache = global._workpulseSessionUserCache;
    for (const token of candidateTokens) {
      const sub = verifySignedToken(token);
      if (!sub) continue;
      const nowMs = Date.now();
      const cached = cache.get(sub);
      if (cached && nowMs - cached.atMs < 3_000) {
        return {
          userId: sub,
          role: cached.role,
          user: cached.user,
        };
      }
      try {
        const rows = await db.select().from(schema.users).where(eq(schema.users.id, sub)).limit(1);
        const userRow = rows[0];
        if (userRow && userRow.active) {
          const publicUser = toPublicUser(userRow);
          const role = (userRow.role as Role) || "member";
          cache.set(sub, { atMs: Date.now(), user: publicUser, role });
          return {
            userId: userRow.id,
            role,
            user: publicUser,
          };
        }
        cache.delete(sub);
      } catch (err) {
        console.error("[SACE Auth] Session user lookup failed:", err);
        if (cached && nowMs - cached.atMs < 60_000) {
          return {
            userId: sub,
            role: cached.role,
            user: cached.user,
          };
        }
        return null;
      }
    }
  }

  // 2. Optionally verify Bearer JWT via Supabase if configured
  const supaUrl = process.env["SUPABASE_URL"];
  const supaKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (supaUrl && supaKey) {
    const authHeader = req?.headers?.get("authorization") ?? "";
    if (authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice("Bearer ".length).trim();
      if (token && token.split(".").length === 3) {
        try {
          const { createClient } = await import("@supabase/supabase-js");
          const supabase = createClient(supaUrl, supaKey, {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { headers: { Authorization: `Bearer ${token}` } },
          });
          const { data, error } = await supabase.auth.getUser(token);
          if (!error && data?.user?.id) {
            const rows = await db
              .select()
              .from(schema.users)
              .where(eq(schema.users.id, data.user.id))
              .limit(1);
            const userRow = rows[0];
            if (userRow && userRow.active) {
              return {
                userId: userRow.id,
                role: (userRow.role as Role) || "member",
                user: toPublicUser(userRow),
              };
            }
          }
        } catch (err) {
          console.error("[SACE Auth] Bearer session lookup failed:", err);
          return null;
        }
      }
    }
  }

  return null;
}

export async function resolveAuthenticatedUser(): Promise<{
  userId: string;
  role: Role;
  user: User;
} | null> {
  return resolveAuthenticatedUserFromRequest(getRequest());
}

export function createMediaAccessToken(fileId: string): string {
  return crypto
    .createHmac("sha256", getSessionSecret())
    .update(`msg-file:${fileId}`)
    .digest("base64url");
}

export function verifyMediaAccessToken(fileId: string, token: string): boolean {
  if (!fileId || !token) return false;
  const expected = createMediaAccessToken(fileId);
  const a = Buffer.from(token, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const LoginInputSchema = z.object({
  identifier: z.string().trim().min(1, "Enter your username or email.").max(160),
  password: z.string().min(1, "Enter your password.").max(128),
});

export type PortalLoginResult =
  | { ok: true; status: 200; user: User; sessionToken: string }
  | { ok: false; status: 400 | 401 | 403 | 429 | 500 | 503; error: string };

export async function authenticatePortalLogin(
  rawInput: unknown,
  req?: Request | null,
): Promise<PortalLoginResult> {
  const parsed = LoginInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message ?? "Enter your username or email and password.",
    };
  }

  if (!hasPostgresConfig()) {
    return {
      ok: false,
      status: 503,
      error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
    };
  }

  const rawIdentifier = parsed.data.identifier.trim();
  const cleanIdentifier = rawIdentifier.toLowerCase();
  const clientIp = getClientIpFromRequest(req);
  const rateCheck = checkRateLimit(`login:${clientIp}:${cleanIdentifier}`, {
    limit: 8,
    windowMs: 5 * 60 * 1000,
    message: "Too many failed sign-in attempts. Please wait 5 minutes before retrying.",
  });
  if (!rateCheck.allowed) {
    return {
      ok: false,
      status: 429,
      error: rateCheck.message,
    };
  }

  try {
    await initializeDatabaseOnStartup();

    const rows = await db
      .select()
      .from(schema.users)
      .where(
        or(
          sql`lower(${schema.users.email}) = ${cleanIdentifier}`,
          sql`lower(${schema.users.username}) = ${cleanIdentifier}`,
          eq(schema.users.id, rawIdentifier),
        ),
      )
      .limit(1);

    const userRow = rows[0];
    if (!userRow) {
      return { ok: false, status: 401, error: "Invalid username/email or password." };
    }

    if (!userRow.active) {
      return { ok: false, status: 403, error: "This account is inactive. Contact your admin." };
    }

    const { valid, needsRehash } = verifyPasswordHash(parsed.data.password, userRow.password);
    if (!valid) {
      return { ok: false, status: 401, error: "Invalid username/email or password." };
    }

    const nowIso = new Date().toISOString();
    const updatePatch: Partial<typeof schema.users.$inferInsert> = {
      lastLoginAt: nowIso,
      lastActiveAt: nowIso,
    };
    if (needsRehash) {
      updatePatch.password = hashPassword(parsed.data.password);
    }

    const [updatedUserRow] = await db
      .update(schema.users)
      .set(updatePatch)
      .where(eq(schema.users.id, userRow.id))
      .returning();

    const effectiveRow = updatedUserRow ?? {
      ...userRow,
      lastLoginAt: nowIso,
      lastActiveAt: nowIso,
    };
    const publicUser = toPublicUser(effectiveRow);

    if (!global._workpulseLastActiveTouchMap) {
      global._workpulseLastActiveTouchMap = new Map();
    }
    global._workpulseLastActiveTouchMap.set(userRow.id, { atMs: Date.now(), iso: nowIso });

    await syncSingleUserTimestampsToPortalState(userRow.id, {
      lastLoginAt: nowIso,
      lastActiveAt: nowIso,
    });
    try {
      const { publishBroadcast } = await import("./realtime.server.ts");
      publishBroadcast("user:updated", { user: publicUser });
    } catch {
      /* ignore realtime broadcast errors on login */
    }

    await ensureSessionSecretLoaded();
    const sessionToken = createSignedToken(userRow.id);
    return {
      ok: true,
      status: 200,
      user: publicUser,
      sessionToken,
    };
  } catch (err) {
    console.error("[SACE Auth] Sign-in error:", err);
    return {
      ok: false,
      status: 500,
      error: "Unable to sign in right now. Please try again in a moment.",
    };
  }
}

export async function getAuthBootstrapStatus(): Promise<{
  ok: true;
  databaseConfigured: boolean;
  needsAdminSetup: boolean;
}> {
  if (!hasPostgresConfig()) {
    return { ok: true, databaseConfigured: false, needsAdminSetup: false };
  }
  try {
    await initializeDatabaseOnStartup();
    const countRows = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(schema.users)
      .where(ne(schema.users.id, "u-superadmin"));
    const nonSystemCount = Number(countRows[0]?.cnt ?? 0);
    return {
      ok: true,
      databaseConfigured: true,
      needsAdminSetup: nonSystemCount === 0,
    };
  } catch (err) {
    console.error("[SACE Auth] Bootstrap status check failed:", err);
    return { ok: true, databaseConfigured: true, needsAdminSetup: false };
  }
}

export const SetupInitialAdminSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name.").max(100),
  email: z.string().trim().email("Enter a valid email address.").max(160),
  password: z
    .string()
    .min(12, PASSWORD_POLICY_ERROR)
    .max(128)
    .refine(isStrongPassword, { message: PASSWORD_POLICY_ERROR }),
  designation: z.string().trim().max(100).optional(),
  department: z.string().trim().max(100).optional(),
});

export type SetupInitialAdminResult =
  | { ok: true; status: 201; user: User; sessionToken: string }
  | { ok: false; status: 400 | 403 | 409 | 429 | 500 | 503; error: string };

export async function setupInitialSuperAdminRecord(
  rawInput: unknown,
  req?: Request | null,
): Promise<SetupInitialAdminResult> {
  if (!hasPostgresConfig()) {
    return {
      ok: false,
      status: 503,
      error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
    };
  }

  const clientIp = getClientIpFromRequest(req);
  const rateCheck = checkRateLimit(`setup-admin:${clientIp}`, {
    limit: 10,
    windowMs: 15 * 60 * 1000,
    message: "Too many setup attempts. Please wait a few minutes before retrying.",
  });
  if (!rateCheck.allowed) {
    return { ok: false, status: 429, error: rateCheck.message };
  }

  const parsed = SetupInitialAdminSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message ?? "Please complete all required fields.",
    };
  }

  try {
    await initializeDatabaseOnStartup();
    const email = parsed.data.email.trim().toLowerCase();
    const base = (email.split("@")[0] ?? "admin").replace(/[^a-z0-9._-]/g, "") || "admin";

    const createdUser = await db.transaction(async (tx) => {
      const countRows = await tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(schema.users)
        .where(ne(schema.users.id, "u-superadmin"));
      if (Number(countRows[0]?.cnt ?? 0) > 0) {
        return { conflict: "already_claimed" as const };
      }

      const existingEmail = await tx
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${email}`)
        .limit(1);
      if (existingEmail.length > 0) {
        return { conflict: "email_exists" as const };
      }

      let username = base;
      for (let i = 1; i < 50; i += 1) {
        const taken = await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(sql`lower(${schema.users.username}) = ${username}`)
          .limit(1);
        if (taken.length === 0) break;
        username = `${base}${i}`;
      }

      const newId = `u-${crypto.randomUUID().slice(0, 12)}`;
      const [inserted] = await tx
        .insert(schema.users)
        .values({
          id: newId,
          fullName: parsed.data.fullName.trim(),
          username,
          email,
          password: hashPassword(parsed.data.password),
          designation: (parsed.data.designation ?? "").trim() || "Super Admin",
          department: (parsed.data.department ?? "").trim() || "Executive",
          role: "super_admin",
          reportingAdminId: null,
          active: true,
          dailyVision: null,
          avatarColor: "#6b21a8",
          avatarUrl: null,
          casualBalance: 20,
          sickBalance: 12,
        })
        .returning();

      return { conflict: null, row: inserted };
    });

    if (createdUser.conflict === "already_claimed") {
      return {
        ok: false,
        status: 403,
        error: "Initial Super Admin setup is already completed. Please sign in with your account.",
      };
    }
    if (createdUser.conflict === "email_exists" || !createdUser.row) {
      return {
        ok: false,
        status: 409,
        error: "An account with this email already exists. Please sign in instead.",
      };
    }

    await ensureSessionSecretLoaded();
    const sessionToken = createSignedToken(createdUser.row.id);
    return {
      ok: true,
      status: 201,
      user: toPublicUser(createdUser.row),
      sessionToken,
    };
  } catch (err) {
    console.error("[SACE Auth] Initial Super Admin setup failed:", err);
    return {
      ok: false,
      status: 500,
      error: "Unable to create the initial Super Admin account right now.",
    };
  }
}
