import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requirePortalAuth } from "./portal-auth.middleware.ts";
import { isSafeBrandLogoSrc, isSafeImageSrc, sanitizeExternalUrl } from "./security.ts";
import {
  BRAND_FONT_OPTIONS,
  DEFAULT_PORTAL_BRANDING,
  normalizeHexColor,
  sanitizeSvgMarkup,
} from "./branding.ts";
import {
  DEFAULT_OFFICE_GEOFENCE,
  calculateShiftScheduleForPunchIn,
  evaluateGeofence,
  getConfiguredOffices,
} from "./geofence.ts";
import {
  getUserReportingAdminIds,
  isMonitorOnlyForViewer,
  isUserReportingToAdmin,
} from "./reporting.ts";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "./eod-helpers.ts";
import type {
  AppNotification,
  AppState,
  AttendanceRecord,
  AuditLog,
  CompanyHoliday,
  Conversation,
  EodReport,
  LeadDataset,
  LeaveRequest,
  Message,
  MonthlyReview,
  OfficeGeofenceConfig,
  Perm,
  PortalBrandingConfig,
  RecognitionAward,
  Task,
  Ticket,
  User,
  VaultItem,
} from "./types.ts";

const PORTAL_STATE_ID = "current_state";

const TaskProofSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(["image", "file", "link", "text"]),
  value: z
    .string()
    .min(1)
    .max(750_000)
    .refine(
      (val) => {
        if (val.startsWith("data:")) return isSafeImageSrc(val);
        return true;
      },
      { message: "Invalid proof image encoding or unsupported data URI." },
    ),
  note: z.string().max(1000),
  submittedAt: z.string().max(64),
});

const SaveStateSchema = z.object({
  state: z.object({
    attendance: z.array(z.custom<AttendanceRecord>()).max(10_000),
    tasks: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          title: z.string().min(1).max(240),
          description: z.string().max(4000),
          assigneeId: z.string().min(1).max(64),
          assignedById: z.string().min(1).max(64),
          priority: z.enum(["low", "medium", "high", "urgent"]),
          status: z.enum([
            "assigned",
            "in_progress",
            "submitted",
            "revision_requested",
            "rejected",
            "approved",
            "completed",
          ]),
          cadence: z.enum(["today", "weekly", "monthly", "quarterly"]),
          startDate: z.string().max(32),
          dueDate: z.string().max(32),
          requiredProof: z.enum(["image", "file", "link", "any"]),
          proofs: z
            .array(TaskProofSchema)
            .max(20)
            .superRefine((proofs, ctx) => {
              for (const p of proofs) {
                if (p.type === "link" && !sanitizeExternalUrl(p.value)) {
                  ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: "Link proofs must use a valid http:// or https:// URL.",
                  });
                }
              }
            }),
          comments: z.array(z.any()).max(200),
          completedAt: z.string().max(64).nullable().optional(),
          weeklyAction: z.enum(["done", "resumed", "rework"]).nullable().optional(),
          plannedDate: z.string().max(32).nullable().optional(),
        }),
      )
      .max(5000),
    leaves: z.array(z.custom<LeaveRequest>()).max(5000),
    leads: z.array(z.custom<LeadDataset>()).max(2000),
    conversations: z.array(z.custom<Conversation>()).max(1000),
    messages: z.array(z.custom<Message>()).max(20_000),
    tickets: z.array(z.custom<Ticket>()).max(5000),
    awards: z.array(z.custom<RecognitionAward>()).max(2000),
    notifications: z.array(z.custom<AppNotification>()).max(10_000),
    audit: z.array(z.custom<AuditLog>()).max(10_000),
    eodReports: z.array(z.custom<EodReport>()).max(10_000),
    holidays: z.array(z.custom<CompanyHoliday>()).max(500),
    monthlyReviews: z.array(z.custom<MonthlyReview>()).max(5000),
    vaultItems: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          title: z.string().min(1).max(160),
          category: z.enum(["Passwords", "Secrets", "Credentials", "Small Text"]),
          creatorId: z.string().min(1).max(64),
          recipientId: z.string().max(64).nullable(),
          visibility: z.enum(["close", "open"]),
          passwordProtected: z.boolean(),
          encryptedPayload: z.string().min(1).max(64_000),
          iv: z.string().min(8).max(256),
          salt: z.string().min(8).max(256),
          checkedByRecipient: z.boolean(),
          createdAt: z.string().max(64),
          unlockedAt: z.string().max(64).nullable().optional(),
        }),
      )
      .max(2000),
    ticketSeq: z.number().int().min(1).max(1_000_000),
  }),
});

import type { ModulePermissionsMap } from "./permissions.ts";

function scopeStateForCaller(
  fullState: AppState,
  allUsers: User[],
  callerId: string,
  callerRole: User["role"],
  perms?: ModulePermissionsMap,
): AppState {
  const isSuperAdmin = callerRole === "super_admin";
  const isAdmin = callerRole === "admin";
  const isPrivileged = isSuperAdmin || isAdmin;

  const teamIds = new Set<string>([callerId]);
  if (isSuperAdmin) {
    for (const u of allUsers) teamIds.add(u.id);
  } else if (isAdmin) {
    for (const u of allUsers) {
      if (isUserReportingToAdmin(u, callerId) || u.id === callerId) {
        teamIds.add(u.id);
      }
    }
  }

  // Strip sensitive personal fields on non-team / peer user records for regular members
  const scopedUsers: User[] = allUsers.map((u) => {
    if (isSuperAdmin || u.id === callerId || (isAdmin && teamIds.has(u.id))) {
      return {
        ...u,
        dailyVision:
          u.id === callerId || isSuperAdmin || (isAdmin && teamIds.has(u.id))
            ? u.dailyVision
            : null,
      };
    }
    return {
      ...u,
      dailyVision: null,
      casualBalance: 0,
      sickBalance: 0,
    };
  });

  const dedupeConversations = (list: Conversation[]): Conversation[] => {
    const map = new Map<string, Conversation>();
    for (const c of list) {
      if (!c?.id) continue;
      const prev = map.get(c.id);
      if (!prev) {
        map.set(c.id, {
          ...c,
          participantIds: Array.from(new Set(c.participantIds ?? [])),
        });
      } else {
        map.set(c.id, {
          ...prev,
          ...c,
          participantIds: Array.from(
            new Set([...(prev.participantIds ?? []), ...(c.participantIds ?? [])]),
          ),
        });
      }
    }
    return Array.from(map.values());
  };

  const dedupeMessages = (list: Message[]): Message[] => {
    const map = new Map<string, Message>();
    for (const m of list) {
      if (!m?.id) continue;
      const prev = map.get(m.id);
      if (!prev) {
        map.set(m.id, m);
      } else {
        map.set(m.id, {
          ...prev,
          ...m,
          readBy: Array.from(new Set([...(prev.readBy ?? []), ...(m.readBy ?? [])])),
        });
      }
    }
    return Array.from(map.values());
  };

  const allowedConvIds = new Set<string>();
  const scopedConversations = dedupeConversations(fullState.conversations ?? []).filter((c) => {
    const allowed = c.kind === "announcement" || c.participantIds?.includes(callerId);
    if (allowed) allowedConvIds.add(c.id);
    return allowed;
  });

  const scopedMessages = dedupeMessages(fullState.messages ?? []).filter((m) =>
    allowedConvIds.has(m.conversationId),
  );

  const scopedVaults: VaultItem[] = (fullState.vaultItems ?? [])
    .filter((v) => v.creatorId === callerId || v.recipientId === callerId)
    .map((v) => ({
      id: v.id,
      title: v.title,
      category: v.category,
      creatorId: v.creatorId,
      recipientId: v.recipientId,
      visibility: v.visibility,
      passwordProtected: v.passwordProtected,
      encryptedPayload: v.encryptedPayload,
      iv: v.iv,
      salt: v.salt,
      checkedByRecipient: v.checkedByRecipient,
      createdAt: v.createdAt,
      unlockedAt: v.unlockedAt ?? null,
    }));

  const scopedTickets: Ticket[] = (fullState.tickets ?? [])
    .filter((t) => isPrivileged || t.createdById === callerId)
    .map((t) => ({
      ...t,
      comments: isPrivileged ? t.comments : (t.comments ?? []).filter((c) => !c.internal),
    }));

  const canViewAttendance = perms ? perms.attendance.view : true;
  const canViewTasks = perms ? perms.tasks.view : true;
  const canViewLeaves = perms ? perms.leave.view : true;
  const canViewLeads = perms ? perms.dashboard.view : true;
  const canViewMessages = perms ? perms.messages_tickets.view : true;
  const canViewAudit = perms ? perms.audit.view : isSuperAdmin;
  const canViewEod = perms ? perms.eod.view : true;
  const canViewVault = perms ? perms.vault.view : true;

  return {
    users: scopedUsers,
    attendance: canViewAttendance
      ? (fullState.attendance ?? []).filter((a) => teamIds.has(a.userId))
      : [],
    tasks: canViewTasks
      ? (fullState.tasks ?? []).filter(
          (t) => isSuperAdmin || teamIds.has(t.assigneeId) || t.assignedById === callerId,
        )
      : [],
    leaves: canViewLeaves ? (fullState.leaves ?? []).filter((l) => teamIds.has(l.userId)) : [],
    leads: canViewLeads
      ? (fullState.leads ?? []).filter((l) => isPrivileged || l.visibility === "public")
      : [],
    conversations: canViewMessages ? scopedConversations : [],
    messages: canViewMessages ? scopedMessages : [],
    tickets: canViewMessages ? scopedTickets : [],
    awards: canViewLeads ? (fullState.awards ?? []) : [],
    notifications: (fullState.notifications ?? []).filter((n) => n.userId === callerId),
    audit: canViewAudit
      ? isSuperAdmin || perms?.audit.view
        ? (fullState.audit ?? [])
        : (fullState.audit ?? []).filter((a) => teamIds.has(a.actorId))
      : [],
    eodReports: canViewEod ? (fullState.eodReports ?? []).filter((r) => teamIds.has(r.userId)) : [],
    holidays: canViewLeaves ? (fullState.holidays ?? []) : [],
    monthlyReviews: canViewTasks
      ? (fullState.monthlyReviews ?? []).filter((r) => teamIds.has(r.userId))
      : [],
    vaultItems: canViewVault ? scopedVaults : [],
    officeGeofence: fullState.officeGeofence ?? { ...DEFAULT_OFFICE_GEOFENCE },
    branding: fullState.branding ?? { ...DEFAULT_PORTAL_BRANDING },
    userPresence: fullState.userPresence ?? {},
    battalions: fullState.battalions ?? [],
    ticketSeq: fullState.ticketSeq ?? 1000,
    sessionUserId: callerId,
    adminPerms: fullState.adminPerms ?? [],
  };
}

export const getScopedPortalState = createServerFn({ method: "GET" })
  .middleware([requirePortalAuth])
  .handler(async ({ context }) => {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");
    const { initializeDatabaseOnStartup, toPublicUser } = await import("./auth.server.ts");
    const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
    const { listConversationsAndMessagesForUser } = await import("./messages.server.ts");
    const { createEmptyPortalState } = await import("./seed.ts");

    await initializeDatabaseOnStartup();

    const [stateRows, userRows, perms, chatData] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
      getEffectivePermissionsForUser(context.userId, context.role),
      listConversationsAndMessagesForUser(context.userId),
    ]);

    const rawState = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const mergedRawState: AppState = {
      ...rawState,
      conversations: chatData.conversations,
      messages: chatData.messages,
    };
    const publicUsers = userRows.map(toPublicUser);

    return {
      ok: true as const,
      data: scopeStateForCaller(mergedRawState, publicUsers, context.userId, context.role, perms),
      source: "postgresql",
    };
  });

export const saveScopedPortalState = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => SaveStateSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { assertRateLimit } = await import("./rate-limit.server.ts");
    assertRateLimit(`save-state:${context.userId}`, { limit: 90, windowMs: 60_000 });

    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");
    const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
    const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
    const { createEmptyPortalState } = await import("./seed.ts");

    const [stateRows, userRows, perms] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
      getEffectivePermissionsForUser(context.userId, context.role),
    ]);

    const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const publicUsers = userRows.map(toPublicUser);
    const isSuperAdmin = context.role === "super_admin";
    const isAdmin = context.role === "admin";
    const isPrivileged = isSuperAdmin || isAdmin;
    const callerId = context.userId;

    const incoming = data.state;

    if (!isSuperAdmin) {
      const existingScoped = scopeStateForCaller(
        existing,
        publicUsers,
        callerId,
        context.role,
        perms,
      );
      const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

      if (
        !perms.tasks.edit &&
        (changed(existingScoped.tasks, incoming.tasks) ||
          changed(existingScoped.monthlyReviews, incoming.monthlyReviews))
      ) {
        throw new Error("Forbidden: View-Only access for Tasks & Planner.");
      }
      if (!perms.attendance.edit && changed(existingScoped.attendance, incoming.attendance)) {
        throw new Error("Forbidden: View-Only access for Attendance & Punch In/Out.");
      }
      if (!perms.eod.edit && changed(existingScoped.eodReports, incoming.eodReports)) {
        throw new Error("Forbidden: View-Only access for EOD Reports.");
      }
      if (
        !perms.leave.edit &&
        (changed(existingScoped.leaves, incoming.leaves) ||
          changed(existingScoped.holidays, incoming.holidays))
      ) {
        throw new Error("Forbidden: View-Only access for Leave Management.");
      }
      if (!perms.messages_tickets.edit && changed(existingScoped.tickets, incoming.tickets)) {
        throw new Error("Forbidden: View-Only access for Messages & Support Tickets.");
      }
      if (!perms.vault.edit && changed(existingScoped.vaultItems, incoming.vaultItems)) {
        throw new Error("Forbidden: View-Only access for Vault / Credentials.");
      }
      if (
        !perms.dashboard.edit &&
        (changed(existingScoped.leads, incoming.leads) ||
          changed(existingScoped.awards, incoming.awards))
      ) {
        throw new Error("Forbidden: View-Only access for Dashboard & Daily Vision.");
      }
    }

    if (isAdmin && !isSuperAdmin) {
      const prevTaskById = new Map((existing.tasks ?? []).map((t) => [t.id, t]));
      const publicUserById = new Map(publicUsers.map((u) => [u.id, u]));
      for (const nextT of incoming.tasks) {
        const prevT = prevTaskById.get(nextT.id);
        const isCreatingOrReassigning = !prevT || prevT.assigneeId !== nextT.assigneeId;
        if (isCreatingOrReassigning && nextT.assigneeId !== callerId) {
          const assignee = publicUserById.get(nextT.assigneeId);
          if (isMonitorOnlyForViewer(assignee, { id: callerId, role: context.role })) {
            throw new Error(
              `Forbidden: Monitor-Only mode is enabled for ${assignee?.fullName ?? "this user"}. You can monitor their work, but cannot assign tasks to them.`,
            );
          }
        }
      }
    }

    // 1. Vault items: caller may only insert/update/delete items they created or mark received items checked
    const incomingVaultMap = new Map(incoming.vaultItems.map((v) => [v.id, v]));
    const mergedVaults: VaultItem[] = [];
    const handledVaultIds = new Set<string>();

    for (const prevV of existing.vaultItems ?? []) {
      const nextV = incomingVaultMap.get(prevV.id);
      if (prevV.creatorId === callerId) {
        // Creator controls existence/updates of their own items
        if (nextV) {
          handledVaultIds.add(prevV.id);
          mergedVaults.push({
            ...nextV,
            creatorId: callerId,
            unlockedAt: nextV.unlockedAt ?? null,
          });
        }
      } else if (prevV.recipientId === callerId) {
        // Recipient may only update checkedByRecipient / unlockedAt (not ciphertext)
        handledVaultIds.add(prevV.id);
        mergedVaults.push({
          ...prevV,
          checkedByRecipient: nextV?.checkedByRecipient ?? prevV.checkedByRecipient,
          unlockedAt: nextV?.unlockedAt ?? prevV.unlockedAt ?? null,
        });
      } else {
        // Unrelated user's vault stays untouched on server
        handledVaultIds.add(prevV.id);
        mergedVaults.push(prevV);
      }
    }
    for (const nextV of incoming.vaultItems) {
      if (!handledVaultIds.has(nextV.id) && nextV.creatorId === callerId) {
        mergedVaults.push({
          ...nextV,
          creatorId: callerId,
          unlockedAt: nextV.unlockedAt ?? null,
        });
      }
    }

    // 2. Tasks: members cannot self-approve or modify other users' tasks
    const incomingTaskMap = new Map(incoming.tasks.map((t) => [t.id, t]));
    const mergedTasks: Task[] = [];
    const handledTaskIds = new Set<string>();

    for (const prevT of existing.tasks ?? []) {
      const nextT = incomingTaskMap.get(prevT.id);
      if (isPrivileged) {
        if (nextT) {
          handledTaskIds.add(prevT.id);
          mergedTasks.push(nextT as Task);
        }
      } else if (prevT.assigneeId === callerId || prevT.assignedById === callerId) {
        handledTaskIds.add(prevT.id);
        if (nextT) {
          const forbiddenSelfReview =
            (nextT.status === "approved" || nextT.status === "rejected") &&
            prevT.status !== nextT.status;
          mergedTasks.push({
            ...(nextT as Task),
            assigneeId: prevT.assigneeId,
            assignedById: prevT.assignedById,
            status: forbiddenSelfReview ? prevT.status : nextT.status,
          });
        }
      } else {
        handledTaskIds.add(prevT.id);
        mergedTasks.push(prevT);
      }
    }
    for (const nextT of incoming.tasks) {
      if (!handledTaskIds.has(nextT.id)) {
        if (isPrivileged || nextT.assigneeId === callerId) {
          mergedTasks.push({
            ...(nextT as Task),
            assignedById: isPrivileged ? nextT.assignedById : callerId,
            status:
              !isPrivileged && (nextT.status === "approved" || nextT.status === "rejected")
                ? "assigned"
                : nextT.status,
          });
        }
      }
    }

    // 3. Leaves: members cannot self-approve/reject
    const incomingLeaveMap = new Map(incoming.leaves.map((l) => [l.id, l]));
    const mergedLeaves: LeaveRequest[] = [];
    const handledLeaveIds = new Set<string>();
    for (const prevL of existing.leaves ?? []) {
      const nextL = incomingLeaveMap.get(prevL.id);
      if (isPrivileged) {
        if (nextL) {
          handledLeaveIds.add(prevL.id);
          mergedLeaves.push(nextL);
        }
      } else if (prevL.userId === callerId) {
        handledLeaveIds.add(prevL.id);
        mergedLeaves.push(nextL ? { ...nextL, userId: callerId, status: prevL.status } : prevL);
      } else {
        handledLeaveIds.add(prevL.id);
        mergedLeaves.push(prevL);
      }
    }
    for (const nextL of incoming.leaves) {
      if (!handledLeaveIds.has(nextL.id) && (isPrivileged || nextL.userId === callerId)) {
        mergedLeaves.push({
          ...nextL,
          userId: isPrivileged ? nextL.userId : callerId,
          status: isPrivileged ? nextL.status : "pending",
        });
      }
    }

    // 4. Attendance / EOD / Reviews: members only mutate their own records
    const mergeUserOwned = <T extends { id: string; userId: string }>(
      prevList: T[],
      nextList: T[],
    ): T[] => {
      if (isPrivileged) return nextList;
      const nextMap = new Map(nextList.map((x) => [x.id, x]));
      const out: T[] = [];
      const seen = new Set<string>();
      for (const prev of prevList) {
        if (prev.userId === callerId) {
          const updated = nextMap.get(prev.id);
          if (updated) {
            seen.add(prev.id);
            out.push({ ...updated, userId: callerId });
          }
        } else {
          seen.add(prev.id);
          out.push(prev);
        }
      }
      for (const item of nextList) {
        if (!seen.has(item.id) && item.userId === callerId) {
          out.push({ ...item, userId: callerId });
        }
      }
      return out;
    };

    // 5. Conversations & Messages are stored permanently in dedicated PG tables via /api/messages & /api/conversations.
    // Preserve existing legacy fields untouched here so concurrent state saves never erase chat history.
    const mergedConvs: Conversation[] = existing.conversations ?? [];
    const mergedMessages: Message[] = existing.messages ?? [];

    // 6. Tickets: preserve hidden internal comments & other users' tickets for members
    const mergedTickets: Ticket[] = isPrivileged
      ? incoming.tickets
      : [
          ...(existing.tickets ?? []).filter((t) => t.createdById !== callerId),
          ...incoming.tickets
            .filter((t) => t.createdById === callerId)
            .map((t) => {
              const prev = (existing.tickets ?? []).find((x) => x.id === t.id);
              const existingInternals = (prev?.comments ?? []).filter((c) => c.internal);
              const publicComments = (t.comments ?? []).filter((c) => !c.internal);
              return {
                ...t,
                createdById: callerId,
                comments: [...publicComments, ...existingInternals],
              };
            }),
        ];

    // 7. Notifications: caller can modify their own notifications and append new outgoing ones
    const existingNotifIds = new Set((existing.notifications ?? []).map((n) => n.id));
    const incomingNotifMap = new Map(incoming.notifications.map((n) => [n.id, n]));
    const mergedNotifications: AppNotification[] = [];
    for (const prevN of existing.notifications ?? []) {
      if (prevN.userId === callerId) {
        const updated = incomingNotifMap.get(prevN.id);
        if (updated) mergedNotifications.push(updated);
      } else {
        mergedNotifications.push(prevN);
      }
    }
    const newNotificationsForPush: AppNotification[] = [];
    for (const nextN of incoming.notifications) {
      if (!existingNotifIds.has(nextN.id)) {
        mergedNotifications.push(nextN);
        newNotificationsForPush.push(nextN);
      }
    }

    // 8. Audit: append-only for non-super-admins
    const existingAuditIds = new Set((existing.audit ?? []).map((a) => a.id));
    const newAuditEntries = incoming.audit.filter(
      (a) => !existingAuditIds.has(a.id) && a.actorId === callerId,
    );
    const mergedAudit: AuditLog[] = isSuperAdmin
      ? incoming.audit
      : [...newAuditEntries, ...(existing.audit ?? [])].slice(0, 5000);

    const adminPerms: Perm[] = existing.adminPerms ?? [];
    const activeGeofence: OfficeGeofenceConfig = existing.officeGeofence ?? {
      ...DEFAULT_OFFICE_GEOFENCE,
    };

    // Protect attendance punchIn and geofence audit metadata from client-side tampering
    const mergedAttendance: AttendanceRecord[] = (() => {
      if (isPrivileged) return incoming.attendance;
      const prevMap = new Map((existing.attendance ?? []).map((a) => [a.id, a]));
      const nextMap = new Map(incoming.attendance.map((a) => [a.id, a]));
      const out: AttendanceRecord[] = [];
      const seen = new Set<string>();

      for (const prev of existing.attendance ?? []) {
        seen.add(prev.id);
        if (prev.userId !== callerId) {
          out.push(prev);
          continue;
        }
        const updated = nextMap.get(prev.id);
        if (!updated) continue;
        out.push({
          ...updated,
          userId: callerId,
          // Preserve server-verified punchIn and geofence fields once recorded
          punchIn: prev.punchIn ?? (activeGeofence.enabled ? null : updated.punchIn),
          punchInLatitude: prev.punchInLatitude ?? null,
          punchInLongitude: prev.punchInLongitude ?? null,
          punchInDistanceMeters: prev.punchInDistanceMeters ?? null,
          ...(prev.geofenceStatus ? { geofenceStatus: prev.geofenceStatus } : {}),
        });
      }

      for (const item of incoming.attendance) {
        if (seen.has(item.id) || item.userId !== callerId) continue;
        // When geofencing is enabled, new punchIn records must go through punchInWithGeofence
        if (activeGeofence.enabled && item.punchIn) continue;
        const prevSame = prevMap.get(item.id);
        if (!prevSame) {
          out.push({ ...item, userId: callerId });
        }
      }
      return out;
    })();

    const mergedEodReports = mergeUserOwned(existing.eodReports ?? [], incoming.eodReports);

    // Server-side enforcement: non-super-admin users must complete today's task proof/update
    // (or have zero tasks assigned) AND write today's daily EOD report before punching out.
    if (!isSuperAdmin) {
      const prevAttById = new Map((existing.attendance ?? []).map((a) => [a.id, a]));
      for (const nextAtt of mergedAttendance) {
        if (nextAtt.userId !== callerId) continue;
        const prevAtt = prevAttById.get(nextAtt.id);
        const isSelfPunchOut =
          Boolean(nextAtt.punchIn) &&
          !prevAtt?.punchOut &&
          Boolean(nextAtt.punchOut) &&
          nextAtt.status !== "week_off";
        if (!isSelfPunchOut) continue;

        const hasEodReport = mergedEodReports.some(
          (r) =>
            r.userId === callerId &&
            r.date === nextAtt.date &&
            r.worked.trim().length > 0 &&
            r.completed.trim().length > 0,
        );
        const completedToday = getTodaysCompletedTasks(mergedTasks, callerId, nextAtt.date);
        const assignedToday = getTodaysAssignedTasks(mergedTasks, callerId, nextAtt.date);
        const hasTaskCompletionOrNoneAssigned =
          completedToday.length > 0 || assignedToday.length === 0;

        if (!hasEodReport || !hasTaskCompletionOrNoneAssigned) {
          throw new Error(
            "Forbidden: Submit today's task proof/update and write your daily EOD report before punching out.",
          );
        }
      }
    }

    const nextState: AppState = {
      users: stripCredentialsFromUsers(publicUsers),
      attendance: mergedAttendance,
      tasks: mergedTasks,
      leaves: mergedLeaves,
      leads: isPrivileged ? incoming.leads : (existing.leads ?? []),
      conversations: mergedConvs,
      messages: mergedMessages,
      tickets: mergedTickets,
      awards: isPrivileged ? incoming.awards : (existing.awards ?? []),
      notifications: mergedNotifications,
      audit: mergedAudit,
      eodReports: mergedEodReports,
      holidays: isPrivileged ? incoming.holidays : (existing.holidays ?? []),
      monthlyReviews: mergeUserOwned(existing.monthlyReviews ?? [], incoming.monthlyReviews),
      vaultItems: mergedVaults,
      officeGeofence: activeGeofence,
      branding: existing.branding ?? { ...DEFAULT_PORTAL_BRANDING },
      userPresence: existing.userPresence ?? {},
      battalions: existing.battalions ?? [],
      momDocuments: existing.momDocuments ?? [],
      momBrandAssets: existing.momBrandAssets ?? [],
      ticketSeq: Math.max(existing.ticketSeq ?? 1000, incoming.ticketSeq),
      sessionUserId: null, // Never persist active session ID in shared DB blob
      adminPerms,
    };

    await db
      .insert(schema.portalState)
      .values({
        id: PORTAL_STATE_ID,
        data: nextState,
      })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: {
          data: nextState,
          updatedAt: new Date(),
        },
      });

    if (newNotificationsForPush.length > 0) {
      const { publishToUsers } = await import("./realtime.server.ts");
      for (const n of newNotificationsForPush) {
        publishToUsers([n.userId], "notification:new", { notification: n });
      }
    }

    // Broadcast scoped real-time update events only when actual records changed
    try {
      const changedAreas: string[] = [];
      const orgWideAreas: string[] = [];
      const affectedUserIds = new Set<string>();

      const collectChangedOwners = <T extends { id: string }>(
        area: string,
        prevList: T[],
        nextList: T[],
        extractUsers: (item: T) => Array<string | null | undefined>,
      ) => {
        const prevMap = new Map(prevList.map((item) => [item.id, JSON.stringify(item)]));
        const nextMap = new Map(nextList.map((item) => [item.id, JSON.stringify(item)]));
        let changed = false;
        for (const item of nextList) {
          if (prevMap.get(item.id) !== nextMap.get(item.id)) {
            changed = true;
            for (const uid of extractUsers(item)) {
              if (uid) affectedUserIds.add(uid);
            }
          }
        }
        for (const prevItem of prevList) {
          if (!nextMap.has(prevItem.id)) {
            changed = true;
            for (const uid of extractUsers(prevItem)) {
              if (uid) affectedUserIds.add(uid);
            }
          }
        }
        if (changed) changedAreas.push(area);
      };

      collectChangedOwners("tasks", existing.tasks ?? [], nextState.tasks, (t) => [
        t.assigneeId,
        t.assignedById,
      ]);
      collectChangedOwners("attendance", existing.attendance ?? [], nextState.attendance, (a) => [
        a.userId,
      ]);
      collectChangedOwners("leaves", existing.leaves ?? [], nextState.leaves, (l) => [l.userId]);
      collectChangedOwners("tickets", existing.tickets ?? [], nextState.tickets, (t) => [
        t.createdById,
        t.ownerId,
      ]);
      collectChangedOwners("eod", existing.eodReports ?? [], nextState.eodReports, (e) => [
        e.userId,
      ]);
      collectChangedOwners(
        "reviews",
        existing.monthlyReviews ?? [],
        nextState.monthlyReviews,
        (r) => [r.userId],
      );
      collectChangedOwners("vault", existing.vaultItems ?? [], nextState.vaultItems, (v) => [
        v.creatorId,
        v.recipientId,
      ]);

      if (JSON.stringify(existing.holidays ?? []) !== JSON.stringify(nextState.holidays ?? [])) {
        orgWideAreas.push("holidays");
      }
      if (JSON.stringify(existing.leads ?? []) !== JSON.stringify(nextState.leads ?? [])) {
        orgWideAreas.push("leads");
      }
      if (JSON.stringify(existing.awards ?? []) !== JSON.stringify(nextState.awards ?? [])) {
        orgWideAreas.push("awards");
      }

      if (orgWideAreas.length > 0 || changedAreas.length > 0) {
        const { publishBroadcast, publishToUsers } = await import("./realtime.server.ts");
        if (orgWideAreas.length > 0) {
          publishBroadcast("portal:updated", {
            actorId: callerId,
            areas: [...orgWideAreas, ...changedAreas],
          });
        } else {
          const publicUserMap = new Map(publicUsers.map((u) => [u.id, u]));
          const targets = new Set<string>();
          const includesTeamMonitorArea =
            changedAreas.includes("attendance") ||
            changedAreas.includes("tasks") ||
            changedAreas.includes("eod");
          for (const u of publicUsers) {
            if (!u.active || u.id === callerId) continue;
            if (u.role === "super_admin" || (includesTeamMonitorArea && u.role === "admin")) {
              targets.add(u.id);
            }
          }
          for (const uid of affectedUserIds) {
            const targetUser = publicUserMap.get(uid);
            if (targetUser?.active && uid !== callerId) {
              targets.add(uid);
            }
            for (const adminId of getUserReportingAdminIds(targetUser)) {
              const mgr = publicUserMap.get(adminId);
              if (mgr?.active && adminId !== callerId) {
                targets.add(adminId);
              }
            }
          }
          if (targets.size > 0) {
            publishToUsers(Array.from(targets), "portal:updated", {
              actorId: callerId,
              areas: changedAreas,
            });
          }
        }
      }
    } catch (realtimeErr) {
      console.error("[Workpulse Realtime] Broadcast skipped:", realtimeErr);
    }

    try {
      const { touchUserLastActive } = await import("./auth.server.ts");
      await touchUserLastActive(callerId);
    } catch {
      /* non-fatal activity update */
    }

    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const req = getRequest();
      const proto = req?.headers?.get("x-forwarded-proto") ?? "https";
      const host = req?.headers?.get("x-forwarded-host") ?? req?.headers?.get("host") ?? "";
      const baseUrl =
        req?.headers?.get("origin") || (host ? `${proto.split(",")[0]}://${host}` : "");

      const {
        notifyLeadership,
        notifyOnLeaveChanges,
        notifySuperAdminsOnPunchIn,
        notifySuperAdminsOnPunchOutAndCheckDailyEod,
      } = await import("./portal-notifications.server.ts");

      const publicUsersById = new Map(publicUsers.map((u) => [u.id, u]));
      const callerUser = publicUsersById.get(callerId);

      // 1. Punch In notifications
      const prevAttById = new Map((existing.attendance ?? []).map((a) => [a.id, a]));
      for (const nextAtt of mergedAttendance) {
        const prevAtt = prevAttById.get(nextAtt.id);
        if (!prevAtt?.punchIn && nextAtt.punchIn) {
          await notifySuperAdminsOnPunchIn({ userId: nextAtt.userId, record: nextAtt });
        }
      }

      // 2. Punch Out + Daily EOD digest notifications
      await notifySuperAdminsOnPunchOutAndCheckDailyEod({
        prevAttendance: existing.attendance ?? [],
        nextAttendance: mergedAttendance,
        prevEodReports: existing.eodReports ?? [],
        nextEodReports: nextState.eodReports,
        users: publicUsers,
      });

      // 3. Task Submitted / Proof Added notifications
      const prevTaskById = new Map((existing.tasks ?? []).map((t) => [t.id, t]));
      for (const nextTask of mergedTasks) {
        const prevTask = prevTaskById.get(nextTask.id);
        const addedProof = (nextTask.proofs?.length ?? 0) > (prevTask?.proofs?.length ?? 0);
        const movedToSubmittedOrDone =
          prevTask?.status !== nextTask.status &&
          (nextTask.status === "submitted" || nextTask.status === "completed");
        if (!addedProof && !movedToSubmittedOrDone) continue;

        const actor = callerUser ??
          publicUsersById.get(nextTask.assigneeId) ?? {
            id: callerId,
            fullName: callerId,
            email: "",
            department: "Team",
            designation: "Team Member",
            role: context.role,
          };
        await notifyLeadership({
          actorUser: actor,
          eventType: "task_submitted",
          title: `Task Submitted: ${nextTask.title}`,
          message: `${actor.fullName} submitted task: ${nextTask.title}`,
          link: "/tasks",
          teamsText: `**${actor.fullName}** (${actor.department}) submitted task: **${nextTask.title}**`,
        });
      }

      // 4. Daily EOD Report Submitted notifications
      const prevEodById = new Map((existing.eodReports ?? []).map((e) => [e.id, e]));
      for (const eod of nextState.eodReports) {
        const prevEod = prevEodById.get(eod.id);
        if (prevEod && prevEod.submittedAt === eod.submittedAt) continue;
        const actor = publicUsersById.get(eod.userId) ??
          callerUser ?? {
            id: eod.userId,
            fullName: eod.userId,
            email: "",
            department: "Team",
            designation: "Team Member",
            role: context.role,
          };
        await notifyLeadership({
          actorUser: actor,
          eventType: "eod_submitted",
          title: `EOD Report: ${actor.fullName}`,
          message: `${actor.fullName} submitted today's EOD report`,
          link: "/eod",
          teamsText: `**${actor.fullName}** (${actor.department}) submitted today's EOD report (${eod.date})\n\n• **Worked On:** ${eod.worked || "—"}\n• **Completed:** ${eod.completed || "—"}`,
        });
      }

      // 5. Leave notifications
      await notifyOnLeaveChanges({
        prevLeaves: existing.leaves ?? [],
        nextLeaves: mergedLeaves,
        users: publicUsers,
        baseUrl,
      });
    } catch (notifyErr) {
      console.error("[SACE Notify] State save alert dispatch failed:", notifyErr);
    }

    return { ok: true as const, timestamp: new Date().toISOString() };
  });

const OfficeLocationSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  radiusMeters: z.number().finite().min(10).max(50_000),
  enabled: z.boolean(),
});

const OfficeGeofenceSchema = z.object({
  enabled: z.boolean(),
  officeName: z.string().trim().min(1).max(120),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  radiusMeters: z.number().finite().min(10).max(50_000),
  offices: z.array(OfficeLocationSchema).min(1).max(50).optional(),
  shiftStartTime: z
    .string()
    .regex(/^\d{1,2}:\d{2}$/, "Shift login time must be HH:MM")
    .optional(),
  shiftEndTime: z
    .string()
    .regex(/^\d{1,2}:\d{2}$/, "Shift logout time must be HH:MM")
    .optional(),
  lateCarryoverEnabled: z.boolean().optional(),
});

export const saveOfficeGeofenceConfig = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => OfficeGeofenceSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { assertRateLimit } = await import("./rate-limit.server.ts");
    assertRateLimit(`geofence-config:${context.userId}`, { limit: 30, windowMs: 60_000 });

    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");
    const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
    const { createEmptyPortalState } = await import("./seed.ts");

    const [stateRows, userRows] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
    ]);

    const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const { assertModuleAccess } = await import("./permissions.server.ts");
    await assertModuleAccess(context.userId, context.role, "settings_integrations", "edit");

    const canConfigure =
      context.role === "super_admin" ||
      context.role === "admin" ||
      (existing.adminPerms ?? []).includes("system_settings");

    if (!canConfigure) {
      throw new Error("Forbidden: Admin access required to modify office geofence settings.");
    }

    const now = new Date().toISOString();
    const normalizedOffices = (
      data.offices && data.offices.length > 0
        ? data.offices
        : [
            {
              id: "office-hq",
              name: data.officeName,
              latitude: data.latitude,
              longitude: data.longitude,
              radiusMeters: data.radiusMeters,
              enabled: true,
            },
          ]
    ).map((o) => ({
      id: o.id.trim(),
      name: o.name.trim(),
      latitude: Number(o.latitude.toFixed(6)),
      longitude: Number(o.longitude.toFixed(6)),
      radiusMeters: Math.round(o.radiusMeters),
      enabled: o.enabled,
    }));

    const primaryOffice = normalizedOffices[0]!;
    const shiftStartTime =
      data.shiftStartTime ?? existing.officeGeofence?.shiftStartTime ?? "09:30";
    const shiftEndTime = data.shiftEndTime ?? existing.officeGeofence?.shiftEndTime ?? "18:30";
    const lateCarryoverEnabled =
      data.lateCarryoverEnabled ?? existing.officeGeofence?.lateCarryoverEnabled ?? true;

    const updatedConfig: OfficeGeofenceConfig = {
      enabled: data.enabled,
      officeName: primaryOffice.name,
      latitude: primaryOffice.latitude,
      longitude: primaryOffice.longitude,
      radiusMeters: primaryOffice.radiusMeters,
      offices: normalizedOffices,
      shiftStartTime,
      shiftEndTime,
      lateCarryoverEnabled,
      updatedAt: now,
      updatedBy: context.userId,
    };

    const auditEntry: AuditLog = {
      id: `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      actorId: context.userId,
      action: "office_geofence_updated",
      detail: `Configured ${normalizedOffices.length} office location(s) (primary "${updatedConfig.officeName}"), shift ${shiftStartTime}–${shiftEndTime} (late carry-over: ${lateCarryoverEnabled ? "On" : "Off"}), geofence ${updatedConfig.enabled ? "Enabled" : "Disabled"}.`,
      at: now,
    };

    const nextState: AppState = {
      ...existing,
      users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
      officeGeofence: updatedConfig,
      audit: [auditEntry, ...(existing.audit ?? [])].slice(0, 5000),
      sessionUserId: null,
    };

    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: nextState })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: nextState, updatedAt: new Date() },
      });

    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["settings"],
    });

    return { ok: true as const, config: updatedConfig };
  });

const PunchInGeofenceSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(100_000).optional(),
  source: z.enum(["dashboard", "header", "attendance"]).optional(),
});

export const punchInWithGeofence = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => PunchInGeofenceSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { assertModuleAccess } = await import("./permissions.server.ts");
    await assertModuleAccess(context.userId, context.role, "attendance", "edit");

    const { assertRateLimit } = await import("./rate-limit.server.ts");
    assertRateLimit(`punch-in:${context.userId}`, { limit: 20, windowMs: 60_000 });

    const cryptoMod = await import("node:crypto");
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");
    const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
    const { createEmptyPortalState, dateKey } = await import("./seed.ts");

    const [stateRows, userRows] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
    ]);

    const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const rawConfig: OfficeGeofenceConfig = existing.officeGeofence ?? {
      ...DEFAULT_OFFICE_GEOFENCE,
    };
    const callingUser = userRows.find((u) => u.id === context.userId);
    const userRequiresGeofence =
      callingUser?.geoFenceMandatory !== false && callingUser?.workMode !== "WFH";
    const config: OfficeGeofenceConfig = {
      ...DEFAULT_OFFICE_GEOFENCE,
      ...rawConfig,
      enabled: Boolean(rawConfig.enabled) && userRequiresGeofence,
      shiftStartTime:
        callingUser?.shiftStartTime ||
        rawConfig.shiftStartTime ||
        DEFAULT_OFFICE_GEOFENCE.shiftStartTime ||
        "09:30",
      shiftEndTime:
        callingUser?.shiftEndTime ||
        rawConfig.shiftEndTime ||
        DEFAULT_OFFICE_GEOFENCE.shiftEndTime ||
        "18:30",
      offices: getConfiguredOffices(rawConfig),
    };

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const todayKey = dateKey(nowDate);
    const lat = Number(data.latitude.toFixed(6));
    const lon = Number(data.longitude.toFixed(6));

    const evaluation = evaluateGeofence(lat, lon, config);

    const existingAttendance = [...(existing.attendance ?? [])];
    const existingIdx = existingAttendance.findIndex(
      (a) => a.userId === context.userId && a.date === todayKey,
    );
    if (existingIdx >= 0 && existingAttendance[existingIdx]?.punchIn) {
      const existingRec = existingAttendance[existingIdx]!;
      return {
        ok: true as const,
        alreadyPunchedIn: true,
        allowed: true,
        status: existingRec.geofenceStatus ?? evaluation.status,
        distanceMeters: existingRec.punchInDistanceMeters ?? evaluation.distanceMeters,
        radiusMeters: evaluation.radiusMeters,
        officeName: existingRec.matchedOfficeName ?? evaluation.officeName,
        lateMinutes: existingRec.lateMinutes ?? 0,
        requiredLogoutAt: existingRec.requiredLogoutAt ?? null,
        record: existingRec,
      };
    }

    const auditLog: AuditLog = {
      id: cryptoMod.randomUUID().slice(0, 12),
      actorId: context.userId,
      action: evaluation.allowed ? "punch_in_geofence_verified" : "punch_in_geofence_blocked",
      detail: `Punch-in ${evaluation.allowed ? "approved" : "blocked"} (${evaluation.status}) at (${lat}, ${lon}) · ${evaluation.distanceMeters}m from ${evaluation.officeName} (limit ${evaluation.radiusMeters}m, source: ${data.source ?? "dashboard"})`,
      at: nowIso,
    };

    if (!evaluation.allowed) {
      // Persist out-of-bounds audit attempt without recording punch-in
      const blockedState: AppState = {
        ...existing,
        users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
        audit: [auditLog, ...(existing.audit ?? [])].slice(0, 5000),
        sessionUserId: null,
      };
      await db
        .insert(schema.portalState)
        .values({ id: PORTAL_STATE_ID, data: blockedState })
        .onConflictDoUpdate({
          target: schema.portalState.id,
          set: { data: blockedState, updatedAt: new Date() },
        });

      return {
        ok: false as const,
        allowed: false,
        status: evaluation.status,
        distanceMeters: evaluation.distanceMeters,
        radiusMeters: evaluation.radiusMeters,
        officeName: evaluation.officeName,
        lateMinutes: 0,
        requiredLogoutAt: null,
        error: `Access Denied: You are outside all configured office boundaries (${evaluation.distanceMeters}m from nearest office ${evaluation.officeName}).`,
      };
    }

    const shiftSchedule = calculateShiftScheduleForPunchIn(nowDate, config);

    let savedRecord: AttendanceRecord;
    if (existingIdx >= 0) {
      const prev = existingAttendance[existingIdx]!;
      savedRecord = {
        ...prev,
        punchIn: nowIso,
        punchOut: null,
        hours: 0,
        status: "present",
        punchInLatitude: lat,
        punchInLongitude: lon,
        punchInDistanceMeters: evaluation.distanceMeters,
        geofenceStatus: evaluation.status,
        matchedOfficeId: evaluation.officeId,
        matchedOfficeName: evaluation.officeName,
        lateMinutes: shiftSchedule.lateMinutes,
        requiredLogoutAt: shiftSchedule.requiredLogoutAt,
      };
      existingAttendance[existingIdx] = savedRecord;
    } else {
      savedRecord = {
        id: cryptoMod.randomUUID().slice(0, 12),
        userId: context.userId,
        date: todayKey,
        punchIn: nowIso,
        punchOut: null,
        hours: 0,
        status: "present",
        punchInLatitude: lat,
        punchInLongitude: lon,
        punchInDistanceMeters: evaluation.distanceMeters,
        geofenceStatus: evaluation.status,
        matchedOfficeId: evaluation.officeId,
        matchedOfficeName: evaluation.officeName,
        lateMinutes: shiftSchedule.lateMinutes,
        requiredLogoutAt: shiftSchedule.requiredLogoutAt,
      };
      existingAttendance.push(savedRecord);
    }

    const nextState: AppState = {
      ...existing,
      users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
      attendance: existingAttendance,
      audit: [auditLog, ...(existing.audit ?? [])].slice(0, 5000),
      sessionUserId: null,
    };

    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: nextState })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: nextState, updatedAt: new Date() },
      });

    try {
      const { touchUserLastActive } = await import("./auth.server.ts");
      await touchUserLastActive(context.userId, true);
    } catch {
      /* non-fatal activity update */
    }

    try {
      const { notifySuperAdminsOnPunchIn } = await import("./portal-notifications.server.ts");
      await notifySuperAdminsOnPunchIn({ userId: context.userId, record: savedRecord });
    } catch (notifyErr) {
      console.error("[SACE Notify] Punch-in alert dispatch failed:", notifyErr);
    }

    try {
      const { publishToUsers } = await import("./realtime.server.ts");
      const activeUsers = userRows.map(toPublicUser).filter((u) => u.active);
      const actor = activeUsers.find((u) => u.id === context.userId);
      const targets = new Set<string>();
      for (const u of activeUsers) {
        if ((u.role === "super_admin" || u.role === "admin") && u.id !== context.userId) {
          targets.add(u.id);
        }
      }
      for (const mgrId of getUserReportingAdminIds(actor)) {
        if (mgrId !== context.userId) targets.add(mgrId);
      }
      if (targets.size > 0) {
        publishToUsers(Array.from(targets), "portal:updated", {
          actorId: context.userId,
          areas: ["attendance"],
        });
      }
    } catch {
      /* ignore realtime errors */
    }

    return {
      ok: true as const,
      alreadyPunchedIn: false,
      allowed: true,
      status: evaluation.status,
      distanceMeters: evaluation.distanceMeters,
      radiusMeters: evaluation.radiusMeters,
      officeName: evaluation.officeName,
      lateMinutes: shiftSchedule.lateMinutes,
      requiredLogoutAt: shiftSchedule.requiredLogoutAt,
      record: savedRecord,
    };
  });

export const checkPostgresHealth = createServerFn({ method: "GET" })
  .middleware([requirePortalAuth])
  .handler(async () => {
    const { getDatabasePersistenceHealth } = await import("../db/index.ts");
    const health = await getDatabasePersistenceHealth();
    return {
      ...health,
      engine: "PostgreSQL",
    };
  });

const PortalBrandingSchema = z.object({
  logoUrl: z
    .string()
    .max(750_000)
    .refine((val) => isSafeBrandLogoSrc(val), { message: "Invalid brand logo URL or format." })
    .nullable(),
  organisationName: z.string().trim().min(1, "Organisation name is required.").max(120),
  tagline: z.string().trim().max(180).default(""),
  primaryColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Primary colour must be a valid 6-digit hex code."),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Accent colour must be a valid 6-digit hex code."),
  fontFamily: z.enum(BRAND_FONT_OPTIONS),
});

export const getPublicPortalBranding = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const { eq } = await import("drizzle-orm");
    const { db, hasPostgresConfig } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");

    if (!hasPostgresConfig()) {
      return {
        ok: true as const,
        branding: { ...DEFAULT_PORTAL_BRANDING },
      };
    }

    const rows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);

    const stateData = rows[0]?.data as Partial<AppState> | undefined;
    const b = stateData?.branding;
    return {
      ok: true as const,
      branding: {
        ...DEFAULT_PORTAL_BRANDING,
        ...(b ?? {}),
      } satisfies PortalBrandingConfig,
    };
  } catch {
    return {
      ok: true as const,
      branding: { ...DEFAULT_PORTAL_BRANDING },
    };
  }
});

export const savePortalBrandingConfig = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => PortalBrandingSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { assertRateLimit } = await import("./rate-limit.server.ts");
    assertRateLimit(`branding-config:${context.userId}`, { limit: 30, windowMs: 60_000 });

    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");
    const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
    const { createEmptyPortalState } = await import("./seed.ts");

    const [stateRows, userRows] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
    ]);

    const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const { assertModuleAccess } = await import("./permissions.server.ts");
    await assertModuleAccess(context.userId, context.role, "settings_integrations", "edit");

    const canConfigure =
      context.role === "super_admin" ||
      context.role === "admin" ||
      (existing.adminPerms ?? []).includes("system_settings");

    if (!canConfigure) {
      throw new Error("Forbidden: Admin access required to modify portal branding.");
    }

    let safeLogoUrl: string | null = data.logoUrl;
    if (typeof safeLogoUrl === "string" && safeLogoUrl.startsWith("data:image/svg+xml;base64,")) {
      const b64 = safeLogoUrl.slice("data:image/svg+xml;base64,".length);
      const decodedSvg = Buffer.from(b64, "base64").toString("utf8");
      const cleanedSvg = sanitizeSvgMarkup(decodedSvg);
      safeLogoUrl = `data:image/svg+xml;base64,${Buffer.from(cleanedSvg, "utf8").toString("base64")}`;
    }

    const now = new Date().toISOString();
    const updatedBranding: PortalBrandingConfig = {
      logoUrl: safeLogoUrl,
      organisationName: data.organisationName.trim(),
      tagline: data.tagline.trim(),
      primaryColor: normalizeHexColor(data.primaryColor, DEFAULT_PORTAL_BRANDING.primaryColor),
      accentColor: normalizeHexColor(data.accentColor, DEFAULT_PORTAL_BRANDING.accentColor),
      fontFamily: data.fontFamily,
      updatedAt: now,
      updatedBy: context.userId,
    };

    const auditEntry: AuditLog = {
      id: `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      actorId: context.userId,
      action: "portal_branding_updated",
      detail: `Updated portal branding ("${updatedBranding.organisationName}", primary ${updatedBranding.primaryColor}, accent ${updatedBranding.accentColor}, font ${updatedBranding.fontFamily}).`,
      at: now,
    };

    const nextState: AppState = {
      ...existing,
      users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
      branding: updatedBranding,
      audit: [auditEntry, ...(existing.audit ?? [])].slice(0, 5000),
      sessionUserId: null,
    };

    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: nextState })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: nextState, updatedAt: new Date() },
      });

    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["branding"],
    });

    return { ok: true as const, branding: updatedBranding };
  });
