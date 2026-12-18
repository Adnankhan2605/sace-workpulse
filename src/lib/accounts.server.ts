import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { assertPersistentStorageReady, db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import {
  getAdminPermsFromState,
  hashPassword,
  stripCredentialsFromUsers,
  toPublicUser,
} from "./auth.server.ts";
import { assertModuleAccess, hasModuleAccess } from "./permissions.server.ts";
import { assertRateLimit } from "./rate-limit.server.ts";
import { publishBroadcast } from "./realtime.server.ts";
import {
  canRoleHaveReportingAdmins,
  getReportingAuthorityForAdmin,
  getUserReportingAdminIds,
  isUserReportingToAdmin,
} from "./reporting.ts";
import {
  CreateAccountSchema,
  DeleteAccountSchema,
  SaveAccountSchema,
  SaveAdminPermsSchema,
  normalizeAccountPayloadKeys,
  type CreateAccountInput,
  type SaveAccountInput,
} from "./accounts.schemas.ts";
import type { AppState, ReportingAdminAuthority, Role, User } from "./types.ts";

const PORTAL_STATE_ID = "current_state";

interface CallerContext {
  userId: string;
  role: Role;
}

async function syncUsersToPortalState(): Promise<void> {
  const [allUsers, stateRows] = await Promise.all([
    db.select().from(schema.users),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);
  const current = stateRows[0]?.data as AppState | undefined;
  if (!current) return;
  const publicUsers = stripCredentialsFromUsers(allUsers.map(toPublicUser));
  await db
    .update(schema.portalState)
    .set({
      data: {
        ...current,
        users: publicUsers,
      },
      updatedAt: new Date(),
    })
    .where(eq(schema.portalState.id, PORTAL_STATE_ID));
}

export async function listUsersRecord(caller: CallerContext): Promise<User[]> {
  const [
    { loadAuthoritativeUsersFromPostgres },
    { computeLivePresenceByUserId, loadAuthoritativeAttendanceFromPostgres },
  ] = await Promise.all([import("./auth.server.ts"), import("./portal-state.server.ts")]);

  const [publicUsers, allAttendance, stateRows] = await Promise.all([
    loadAuthoritativeUsersFromPostgres().then(stripCredentialsFromUsers),
    loadAuthoritativeAttendanceFromPostgres().catch(() => []),
    db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1)
      .catch(() => []),
  ]);

  const rawState = stateRows[0]?.data as Partial<AppState> | undefined;
  const livePresenceByUserId = computeLivePresenceByUserId(
    publicUsers,
    allAttendance,
    rawState?.userPresence,
  );

  const withPresence = publicUsers.map((u) => ({
    ...u,
    livePresence: livePresenceByUserId[u.id],
  }));

  if (caller.role === "super_admin" || caller.role === "admin") {
    return withPresence;
  }
  return withPresence.map((u) => {
    if (u.id === caller.userId) return u;
    return {
      ...u,
      casualBalance: 0,
      sickBalance: 0,
    };
  });
}

export async function createAccountRecord(
  caller: CallerContext,
  rawInput: CreateAccountInput | unknown,
): Promise<{ ok: true; user: User }> {
  const data = CreateAccountSchema.parse(normalizeAccountPayloadKeys(rawInput));
  await assertModuleAccess(caller.userId, caller.role, "user_management", "edit");

  const isSuperAdmin = caller.role === "super_admin";
  if (!isSuperAdmin) {
    if (caller.role === "admin") {
      const hasUserMgmtEdit = await hasModuleAccess(
        caller.userId,
        caller.role,
        "user_management",
        "edit",
      );
      const adminPerms = await getAdminPermsFromState();
      if (!hasUserMgmtEdit && !adminPerms.includes("manage_users")) {
        throw new Error("Forbidden: You do not have permission to create team accounts.");
      }
    }
    if (data.role !== "member") {
      throw new Error("Forbidden: Only a Super Admin can create Admin or Super Admin accounts.");
    }
  }

  assertRateLimit(`accounts:${caller.userId}`, { limit: 30, windowMs: 60_000 });
  await assertPersistentStorageReady();

  const email = data.email.trim().toLowerCase();
  const existingEmail = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.email}) = ${email}`)
    .limit(1);
  if (existingEmail.length > 0) {
    throw new Error("An account with this email already exists.");
  }

  const base = (email.split("@")[0] ?? "user").replace(/[^a-z0-9._-]/g, "") || "user";
  let username = base;
  for (let i = 1; i < 50; i += 1) {
    const taken = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(sql`lower(${schema.users.username}) = ${username}`)
      .limit(1);
    if (taken.length === 0) break;
    username = `${base}${i}`;
  }

  let id = `u-${crypto.randomUUID().slice(0, 12)}`;
  const supportsReporting = canRoleHaveReportingAdmins(data.role);

  let requestedReportingIds: string[] = [];
  if (supportsReporting) {
    if (Array.isArray(data.reportingAdminIds)) {
      requestedReportingIds = data.reportingAdminIds;
    } else if (data.reportingAdminId?.trim()) {
      requestedReportingIds = [data.reportingAdminId.trim()];
    } else if (caller.role === "admin" && data.role === "member") {
      requestedReportingIds = [caller.userId];
    }
  }

  const dedupedRawReportingIds = Array.from(
    new Set(requestedReportingIds.map((x) => x.trim()).filter((x) => x.length > 0 && x !== id)),
  );
  let validReportingAdminIds: string[] = [];
  if (dedupedRawReportingIds.length > 0) {
    const candidateAdmins = await db
      .select({ id: schema.users.id, role: schema.users.role })
      .from(schema.users);
    const validAdminSet = new Set(
      candidateAdmins
        .filter((u) => u.role === "admin" || u.role === "super_admin")
        .map((u) => u.id),
    );
    validReportingAdminIds = dedupedRawReportingIds.filter((aid) => validAdminSet.has(aid));
  }

  const defaultAuth: ReportingAdminAuthority =
    data.reportingAdminAuthority === "monitor_only" ? "monitor_only" : "assign_and_monitor";
  const reportingAdminAuthorities: Record<string, ReportingAdminAuthority> = {};
  for (const adminId of validReportingAdminIds) {
    const incomingVal = data.reportingAdminAuthorities?.[adminId];
    reportingAdminAuthorities[adminId] =
      incomingVal === "monitor_only" || incomingVal === "assign_and_monitor"
        ? incomingVal
        : defaultAuth;
  }

  const reportingAdminId = validReportingAdminIds[0] ?? null;
  const reportingAdminAuthority: ReportingAdminAuthority =
    validReportingAdminIds.length > 0
      ? (reportingAdminAuthorities[validReportingAdminIds[0]!] ?? defaultAuth)
      : defaultAuth;

  const { hasSupabaseAdminConfig } = await import("@/integrations/supabase/client.server");
  if (hasSupabaseAdminConfig()) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const created = await supabaseAdmin.auth.admin.createUser({
        email,
        password: data.password,
        email_confirm: true,
      });
      if (!created.error && created.data.user) {
        id = created.data.user.id;
        await supabaseAdmin.from("profiles").insert({
          id,
          email,
          username,
          full_name: data.fullName.trim(),
          designation: data.designation.trim() || "Team Member",
          department: data.department.trim() || "General",
          reporting_admin_id: reportingAdminId,
          avatar_color: data.avatarColor,
          active: true,
        } as never);
        await supabaseAdmin.from("user_roles").insert({ user_id: id, role: data.role });
      }
    } catch (supaErr) {
      console.warn("[Workpulse Accounts] Non-fatal Supabase sync error on create:", supaErr);
    }
  }

  const companySettingsRows = await db
    .select({
      geoFencingEnabled: schema.companySettings.geoFencingEnabled,
      fixedShiftEnabled: schema.companySettings.fixedShiftEnabled,
    })
    .from(schema.companySettings)
    .where(eq(schema.companySettings.id, "default"))
    .limit(1)
    .catch(() => []);
  const defaultGeoFencing = companySettingsRows[0]?.geoFencingEnabled ?? true;
  const defaultFixedShift = companySettingsRows[0]?.fixedShiftEnabled ?? false;

  const skipSchedule = Boolean(data.skipSchedule);
  const fixedShiftEnabled = skipSchedule
    ? defaultFixedShift
    : (data.fixedShiftEnabled ?? data.fixedShift ?? defaultFixedShift);
  const casualBalance = skipSchedule ? 12 : (data.casualBalance ?? 12);
  const sickBalance = skipSchedule ? 12 : (data.sickBalance ?? 12);
  const shiftStartTime = skipSchedule || !fixedShiftEnabled ? null : (data.shiftStartTime ?? null);
  const shiftEndTime = skipSchedule || !fixedShiftEnabled ? null : (data.shiftEndTime ?? null);
  const weekOffs = skipSchedule
    ? null
    : Array.isArray(data.weekOffs)
      ? Array.from(new Set(data.weekOffs))
      : null;
  const workMode = skipSchedule ? "WFO" : (data.workMode ?? "WFO");
  const geoFencingEnabled = skipSchedule
    ? defaultGeoFencing
    : (data.geoFencingEnabled ?? data.geoFenceMandatory ?? defaultGeoFencing);

  const departmentHeadId =
    data.departmentHeadId && data.departmentHeadId.trim() && data.departmentHeadId.trim() !== id
      ? data.departmentHeadId.trim()
      : null;
  const isDepartmentHead = Boolean(data.isDepartmentHead);

  await db.insert(schema.users).values({
    id,
    fullName: data.fullName.trim(),
    username,
    email,
    password: hashPassword(data.password),
    designation: (data.designation ?? "").trim() || "Team Member",
    department: (data.department ?? "").trim() || "General",
    role: data.role,
    reportingAdminId,
    reportingAdminIds: validReportingAdminIds,
    reportingAdminAuthority,
    reportingAdminAuthorities,
    departmentHeadId,
    isDepartmentHead,
    active: true,
    dailyVision: null,
    avatarColor:
      data.avatarColor || (data.role === "member" ? "var(--brand-gold)" : "var(--brand-purple)"),
    avatarUrl: null,
    casualBalance,
    sickBalance,
    shiftStartTime,
    shiftEndTime,
    fixedShift: fixedShiftEnabled,
    fixedShiftEnabled,
    weekOffs,
    workMode,
    geoFenceMandatory: geoFencingEnabled,
    geoFencingEnabled,
  });

  const persistedRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .limit(1);

  const persisted = persistedRows[0];
  if (!persisted) {
    throw new Error("Account insertion could not be verified in the database.");
  }

  await syncUsersToPortalState();
  const createdPublicUser = toPublicUser(persisted);
  publishBroadcast("user:created", { user: createdPublicUser });
  publishBroadcast("portal:updated", {
    actorId: caller.userId,
    areas: ["users", "leaderboard"],
  });

  return {
    ok: true as const,
    user: createdPublicUser,
  };
}

export async function saveAccountRecord(
  caller: CallerContext,
  rawInput: SaveAccountInput | unknown,
): Promise<{ ok: true; user?: User }> {
  const data = SaveAccountSchema.parse(normalizeAccountPayloadKeys(rawInput));

  assertRateLimit(`accounts:${caller.userId}`, { limit: 60, windowMs: 60_000 });
  await assertPersistentStorageReady();

  const isSuperAdmin = caller.role === "super_admin";
  const isAdmin = caller.role === "admin";
  const isSelf = data.userId === caller.userId;

  const hasPolicyChange =
    data.shiftStartTime !== undefined ||
    data.shiftEndTime !== undefined ||
    data.fixedShift !== undefined ||
    data.fixedShiftEnabled !== undefined ||
    data.weekOffs !== undefined ||
    data.workMode !== undefined ||
    data.geoFenceMandatory !== undefined ||
    data.geoFencingEnabled !== undefined;

  const onlyDailyVisionChange =
    isSelf &&
    data.dailyVision !== undefined &&
    data.fullName === undefined &&
    data.email === undefined &&
    data.designation === undefined &&
    data.department === undefined &&
    data.avatarUrl === undefined &&
    data.active === undefined &&
    data.password === undefined &&
    data.role === undefined &&
    data.reportingAdminId === undefined &&
    data.reportingAdminIds === undefined &&
    data.reportingAdminAuthority === undefined &&
    data.reportingAdminAuthorities === undefined &&
    data.casualBalance === undefined &&
    data.sickBalance === undefined &&
    !hasPolicyChange;

  const onlyLeaveBalanceChange =
    data.fullName === undefined &&
    data.email === undefined &&
    data.designation === undefined &&
    data.department === undefined &&
    data.dailyVision === undefined &&
    data.avatarUrl === undefined &&
    data.active === undefined &&
    data.password === undefined &&
    data.role === undefined &&
    data.reportingAdminId === undefined &&
    data.reportingAdminIds === undefined &&
    data.reportingAdminAuthority === undefined &&
    data.reportingAdminAuthorities === undefined &&
    data.shiftStartTime === undefined &&
    data.shiftEndTime === undefined &&
    data.fixedShift === undefined &&
    data.fixedShiftEnabled === undefined &&
    data.weekOffs === undefined &&
    data.workMode === undefined &&
    data.geoFenceMandatory === undefined &&
    data.geoFencingEnabled === undefined &&
    (data.casualBalance !== undefined || data.sickBalance !== undefined);

  if (onlyDailyVisionChange) {
    const canDashboardEdit = await hasModuleAccess(caller.userId, caller.role, "dashboard", "edit");
    const canSettingsEdit = await hasModuleAccess(
      caller.userId,
      caller.role,
      "settings_integrations",
      "edit",
    );
    if (!canDashboardEdit && !canSettingsEdit) {
      throw new Error(
        "Forbidden: View-Only access for Dashboard & Daily Vision. Editing is disabled for your account.",
      );
    }
  } else if (isSelf) {
    // Authenticated users are always permitted to update their own profile identity & password
  } else if (onlyLeaveBalanceChange) {
    const canLeaveEdit = await hasModuleAccess(caller.userId, caller.role, "leave", "edit");
    const canUserEdit = await hasModuleAccess(
      caller.userId,
      caller.role,
      "user_management",
      "edit",
    );
    if (!canLeaveEdit && !canUserEdit) {
      throw new Error(
        "Forbidden: View-Only access for Leave Management. Balance updates are disabled.",
      );
    }
  } else {
    await assertModuleAccess(caller.userId, caller.role, "user_management", "edit");
  }

  const canManageUsersOverride =
    !isSelf && (await hasModuleAccess(caller.userId, caller.role, "user_management", "edit"));

  if (!isSuperAdmin && !isSelf && !isAdmin && !canManageUsersOverride) {
    throw new Error("Forbidden: You can only edit your own profile.");
  }

  const targetRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, data.userId))
    .limit(1);
  const targetUser = targetRows[0];
  if (!targetUser) {
    throw new Error("Account not found.");
  }

  if (data.email !== undefined) {
    const normalizedEmail = data.email.trim().toLowerCase();
    if (normalizedEmail !== targetUser.email.toLowerCase()) {
      const conflict = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${normalizedEmail}`)
        .limit(1);
      if (conflict.length > 0 && conflict[0]?.id !== targetUser.id) {
        throw new Error("An account with this email already exists.");
      }
    }
  }

  if (!isSuperAdmin) {
    if (data.role !== undefined && data.role !== targetUser.role) {
      throw new Error("Forbidden: Only a Super Admin can change user roles.");
    }

    if (!isSelf) {
      const adminPerms = isAdmin ? await getAdminPermsFromState() : [];
      const canManageUsers =
        (isAdmin && (adminPerms.includes("manage_users") || canManageUsersOverride)) ||
        canManageUsersOverride;
      const canApproveLeave = isAdmin && adminPerms.includes("approve_leave");

      const targetPublic = toPublicUser(targetUser);
      const reportsToCaller = isUserReportingToAdmin(targetPublic, caller.userId);

      const onlyBalanceOrPolicyChange =
        data.fullName === undefined &&
        data.email === undefined &&
        data.designation === undefined &&
        data.department === undefined &&
        data.dailyVision === undefined &&
        data.avatarUrl === undefined &&
        data.active === undefined &&
        data.password === undefined &&
        data.reportingAdminId === undefined &&
        data.reportingAdminIds === undefined &&
        data.reportingAdminAuthority === undefined &&
        data.reportingAdminAuthorities === undefined;

      // Admins with user_management permission can edit any Team Member profile,
      // team assignment, multiple reporting admins, and assign-vs-monitor authorities.
      const isAuthorizedMemberProfileEdit =
        canManageUsers &&
        targetUser.role === "member" &&
        data.dailyVision === undefined &&
        data.avatarUrl === undefined;

      if (
        !(
          isAdmin &&
          onlyBalanceOrPolicyChange &&
          (canApproveLeave || canManageUsers || reportsToCaller)
        ) &&
        !isAuthorizedMemberProfileEdit
      ) {
        throw new Error("Forbidden: Insufficient permissions to modify this account.");
      }
    } else {
      if (data.active !== undefined) {
        throw new Error("Forbidden: Only a Super Admin or Admin can change account active status.");
      }
      if (
        data.reportingAdminId !== undefined ||
        data.reportingAdminIds !== undefined ||
        data.reportingAdminAuthority !== undefined ||
        data.reportingAdminAuthorities !== undefined
      ) {
        throw new Error("Forbidden: You cannot modify your own reporting line or authority.");
      }
      if (data.casualBalance !== undefined || data.sickBalance !== undefined) {
        throw new Error(
          "Forbidden: You cannot modify your own leave balances or attendance policy.",
        );
      }
      if (hasPolicyChange) {
        const canSelfEditPolicy =
          isAdmin &&
          (await hasModuleAccess(caller.userId, caller.role, "settings_integrations", "edit"));
        if (!canSelfEditPolicy) {
          throw new Error(
            "Forbidden: You cannot modify your own leave balances or attendance policy.",
          );
        }
      }
    }
  }

  const dbPatch: Partial<typeof schema.users.$inferInsert> = {};
  if (data.fullName !== undefined) dbPatch.fullName = data.fullName.trim();
  if (data.email !== undefined) dbPatch.email = data.email.trim().toLowerCase();
  if (data.designation !== undefined) dbPatch.designation = data.designation.trim();
  if (data.department !== undefined) dbPatch.department = data.department.trim();
  if (data.dailyVision !== undefined) dbPatch.dailyVision = data.dailyVision;
  if (data.avatarUrl !== undefined) dbPatch.avatarUrl = data.avatarUrl;

  const targetPublicForReporting = toPublicUser(targetUser);
  const effectiveNextRole: Role =
    data.role !== undefined && isSuperAdmin ? data.role : (targetUser.role as Role) || "member";
  const hasReportingUpdate =
    data.reportingAdminIds !== undefined ||
    data.reportingAdminId !== undefined ||
    data.reportingAdminAuthorities !== undefined ||
    data.reportingAdminAuthority !== undefined ||
    (data.role !== undefined && isSuperAdmin && data.role === "super_admin");

  if (hasReportingUpdate) {
    let nextIds = getUserReportingAdminIds(targetPublicForReporting);
    if (!canRoleHaveReportingAdmins(effectiveNextRole)) {
      nextIds = [];
    } else if (data.reportingAdminIds !== undefined) {
      nextIds = Array.from(
        new Set(
          data.reportingAdminIds
            .map((x) => x.trim())
            .filter((x) => x.length > 0 && x !== targetUser.id),
        ),
      );
    } else if (data.reportingAdminId !== undefined) {
      const single = data.reportingAdminId?.trim() || "";
      nextIds = single && single !== targetUser.id ? [single] : [];
    }

    if (nextIds.length > 0) {
      const candidateAdmins = await db
        .select({ id: schema.users.id, role: schema.users.role })
        .from(schema.users);
      const validAdminSet = new Set(
        candidateAdmins
          .filter((u) => (u.role === "admin" || u.role === "super_admin") && u.id !== targetUser.id)
          .map((u) => u.id),
      );
      nextIds = nextIds.filter((aid) => validAdminSet.has(aid));
    }

    const fallbackAuthority: ReportingAdminAuthority =
      data.reportingAdminAuthority ??
      targetPublicForReporting.reportingAdminAuthority ??
      "assign_and_monitor";
    const nextAuthorities: Record<string, ReportingAdminAuthority> = {};
    for (const adminId of nextIds) {
      const fromMap = data.reportingAdminAuthorities?.[adminId];
      if (fromMap === "monitor_only" || fromMap === "assign_and_monitor") {
        nextAuthorities[adminId] = fromMap;
      } else if (
        data.reportingAdminAuthority !== undefined &&
        data.reportingAdminAuthorities === undefined
      ) {
        nextAuthorities[adminId] = data.reportingAdminAuthority;
      } else {
        nextAuthorities[adminId] = getReportingAuthorityForAdmin(targetPublicForReporting, adminId);
      }
    }

    dbPatch.reportingAdminIds = nextIds;
    dbPatch.reportingAdminId = nextIds[0] ?? null;
    dbPatch.reportingAdminAuthorities = nextAuthorities;
    dbPatch.reportingAdminAuthority =
      nextIds.length > 0
        ? nextIds.every((id) => nextAuthorities[id] === "monitor_only")
          ? "monitor_only"
          : (nextAuthorities[nextIds[0]!] ?? fallbackAuthority)
        : fallbackAuthority;
  }

  if (data.departmentHeadId !== undefined) {
    const cleanHeadId = data.departmentHeadId?.trim() || null;
    dbPatch.departmentHeadId = cleanHeadId && cleanHeadId !== data.userId ? cleanHeadId : null;
  }
  if (data.isDepartmentHead !== undefined) {
    dbPatch.isDepartmentHead = Boolean(data.isDepartmentHead);
  }
  if (data.casualBalance !== undefined) dbPatch.casualBalance = data.casualBalance;
  if (data.sickBalance !== undefined) dbPatch.sickBalance = data.sickBalance;
  if (data.shiftStartTime !== undefined) dbPatch.shiftStartTime = data.shiftStartTime;
  if (data.shiftEndTime !== undefined) dbPatch.shiftEndTime = data.shiftEndTime;
  if (data.fixedShiftEnabled !== undefined || data.fixedShift !== undefined) {
    const nextFixed = Boolean(data.fixedShiftEnabled ?? data.fixedShift);
    dbPatch.fixedShift = nextFixed;
    dbPatch.fixedShiftEnabled = nextFixed;
    if (nextFixed === false && data.shiftStartTime === undefined) {
      dbPatch.shiftStartTime = null;
    }
    if (nextFixed === false && data.shiftEndTime === undefined) {
      dbPatch.shiftEndTime = null;
    }
  }
  if (data.weekOffs !== undefined) {
    dbPatch.weekOffs = Array.isArray(data.weekOffs) ? Array.from(new Set(data.weekOffs)) : null;
  }
  if (data.workMode !== undefined) dbPatch.workMode = data.workMode;
  if (data.geoFencingEnabled !== undefined || data.geoFenceMandatory !== undefined) {
    const nextGeo = Boolean(data.geoFencingEnabled ?? data.geoFenceMandatory);
    dbPatch.geoFenceMandatory = nextGeo;
    dbPatch.geoFencingEnabled = nextGeo;
  }
  if (data.active !== undefined) dbPatch.active = data.active;
  if (data.role !== undefined && isSuperAdmin) dbPatch.role = data.role;
  if (data.password !== undefined) dbPatch.password = hashPassword(data.password);

  if (Object.keys(dbPatch).length > 0) {
    await db.update(schema.users).set(dbPatch).where(eq(schema.users.id, data.userId));
    await syncUsersToPortalState();
  }

  const { hasSupabaseAdminConfig } = await import("@/integrations/supabase/client.server");
  if (hasSupabaseAdminConfig()) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const patch: Record<string, unknown> = {};
      if (data.fullName !== undefined) patch["full_name"] = data.fullName.trim();
      if (data.email !== undefined) patch["email"] = data.email.trim().toLowerCase();
      if (data.designation !== undefined) patch["designation"] = data.designation.trim();
      if (data.department !== undefined) patch["department"] = data.department.trim();
      if (data.dailyVision !== undefined) patch["daily_vision"] = data.dailyVision;
      if (data.avatarUrl !== undefined) patch["avatar_url"] = data.avatarUrl;
      if (data.reportingAdminId !== undefined) patch["reporting_admin_id"] = data.reportingAdminId;
      if (data.casualBalance !== undefined) patch["casual_balance"] = data.casualBalance;
      if (data.sickBalance !== undefined) patch["sick_balance"] = data.sickBalance;
      if (data.active !== undefined) patch["active"] = data.active;

      if (Object.keys(patch).length > 0) {
        patch["updated_at"] = new Date().toISOString();
        await supabaseAdmin
          .from("profiles")
          .update(patch as never)
          .eq("id", data.userId);
      }
      if (data.role && isSuperAdmin) {
        await supabaseAdmin.from("user_roles").delete().eq("user_id", data.userId);
        await supabaseAdmin.from("user_roles").insert({ user_id: data.userId, role: data.role });
      }
      if (data.password) {
        await supabaseAdmin.auth.admin.updateUserById(data.userId, {
          password: data.password,
          ...(data.email !== undefined ? { email: data.email.trim().toLowerCase() } : {}),
        });
      }
    } catch (supaErr) {
      console.warn("[Workpulse Accounts] Non-fatal Supabase sync error on save:", supaErr);
    }
  }

  const refreshed = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, data.userId))
    .limit(1);

  const updatedPublicUser = refreshed[0] ? toPublicUser(refreshed[0]) : undefined;
  if (updatedPublicUser) {
    publishBroadcast("user:updated", { user: updatedPublicUser });
    publishBroadcast("portal:updated", {
      actorId: caller.userId,
      areas: ["users", "leaderboard"],
    });
  }

  return {
    ok: true as const,
    ...(updatedPublicUser ? { user: updatedPublicUser } : {}),
  };
}

export async function deleteAccountRecord(
  caller: CallerContext,
  rawInput: { userId: string } | unknown,
): Promise<{ ok: true; deletedUserId: string }> {
  const data = DeleteAccountSchema.parse(rawInput);
  await assertModuleAccess(caller.userId, caller.role, "user_management", "edit");

  if (
    data.userId === caller.userId ||
    data.userId === "u-hakeem" ||
    data.userId === "u-superadmin"
  ) {
    throw new Error("Forbidden: You cannot delete your own or the primary Super Admin account.");
  }

  await assertPersistentStorageReady();

  const targetRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, data.userId))
    .limit(1);
  const targetUser = targetRows[0];
  if (!targetUser) {
    throw new Error("Account not found.");
  }

  if (caller.role === "admin") {
    const adminPerms = await getAdminPermsFromState();
    const canEditUserModule = await hasModuleAccess(
      caller.userId,
      caller.role,
      "user_management",
      "edit",
    );
    if (!adminPerms.includes("manage_users") && !canEditUserModule) {
      throw new Error("Forbidden: You do not have permission to delete team accounts.");
    }
    if (targetUser.role !== "member") {
      throw new Error("Forbidden: Admins can only delete Team Member accounts.");
    }
  } else if (caller.role !== "super_admin" && targetUser.role !== "member") {
    throw new Error("Forbidden: Only a Super Admin can delete Admin or Super Admin accounts.");
  }

  await db.delete(schema.users).where(eq(schema.users.id, data.userId));
  const remainingUsers = await db.select().from(schema.users);
  for (const row of remainingUsers) {
    const pub = toPublicUser(row);
    const currentIds = getUserReportingAdminIds(pub);
    if (currentIds.includes(data.userId) || row.reportingAdminId === data.userId) {
      const nextIds = currentIds.filter((x) => x !== data.userId);
      const nextAuthorities: Record<string, ReportingAdminAuthority> = {};
      for (const id of nextIds) {
        nextAuthorities[id] = getReportingAuthorityForAdmin(pub, id);
      }
      await db
        .update(schema.users)
        .set({
          reportingAdminId: nextIds[0] ?? null,
          reportingAdminIds: nextIds,
          reportingAdminAuthorities: nextAuthorities,
        })
        .where(eq(schema.users.id, row.id));
    }
  }

  await syncUsersToPortalState();
  publishBroadcast("user:deleted", { userId: data.userId });

  const { hasSupabaseAdminConfig } = await import("@/integrations/supabase/client.server");
  if (hasSupabaseAdminConfig()) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("user_roles").delete().eq("user_id", data.userId);
      await supabaseAdmin.from("profiles").delete().eq("id", data.userId);
      await supabaseAdmin.auth.admin.deleteUser(data.userId);
    } catch {
      /* ignore if missing in Supabase Auth */
    }
  }

  return { ok: true as const, deletedUserId: data.userId };
}

export async function saveAdminPermsRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true }> {
  const data = SaveAdminPermsSchema.parse(rawInput);

  if (caller.role !== "super_admin") {
    throw new Error("Forbidden: Only a Super Admin can change admin permissions.");
  }

  const sanitizedPerms = data.perms.filter((p) => p !== "manage_admins");

  const rows = await db
    .select()
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);

  if (rows[0]?.data) {
    const current = rows[0].data as AppState;
    await db
      .update(schema.portalState)
      .set({
        data: { ...current, adminPerms: sanitizedPerms },
        updatedAt: new Date(),
      })
      .where(eq(schema.portalState.id, PORTAL_STATE_ID));
  }

  const { hasSupabaseAdminConfig } = await import("@/integrations/supabase/client.server");
  if (hasSupabaseAdminConfig()) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin
      .from("app_settings")
      .upsert({ key: "admin_perms", value: sanitizedPerms }, { onConflict: "key" });
  }

  return { ok: true as const };
}
