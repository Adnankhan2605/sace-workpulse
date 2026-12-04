import crypto from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { ensureSeededAndMigrated, stripCredentialsFromUsers, toPublicUser } from "./auth.server.ts";
import { DEFAULT_PORTAL_TIMEZONE, resolvePortalTimeZone } from "./geofence.ts";
import { assertModuleAccess } from "./permissions.server.ts";
import { publishBroadcast, publishToUsers } from "./realtime.server.ts";
import { createEmptyPortalState } from "./seed.ts";
import type {
  AppNotification,
  AppState,
  AuditLog,
  MeetingInviteRecord,
  Role,
  ScheduledMeeting,
} from "./types.ts";

const PORTAL_STATE_ID = "current_state";

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const ScheduleMeetingInputSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().min(1, "Meeting Name is required.").max(200),
    topic: z.string().trim().min(1, "Topic is required.").max(500),
    timeSlot: z.string().trim().min(1, "Meeting time / duration is required.").max(160),
    place: z.string().trim().min(1, "Place is required.").max(240),
    meetingLink: z.string().trim().max(1000).optional().default(""),
    invitedMemberIds: z
      .array(z.string().trim().min(1))
      .min(1, "Please select at least one team member to invite.")
      .max(500),
    scheduledAt: z.string().trim().min(1, "Schedule Date and Time is required."),
    scheduledDate: z.string().trim().optional(),
    scheduledTime: z.string().trim().optional(),
  })
  .superRefine((val, ctx) => {
    const link = (val.meetingLink ?? "").trim();
    const isOnlinePlace = /\bonline\b|\bvirtual\b|\bzoom\b|\bmeet\b|\bteams\b/i.test(val.place);
    if (isOnlinePlace && !link) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["meetingLink"],
        message: "Meeting Link is required when the meeting place is Online.",
      });
    }
    if (link && !isValidHttpUrl(link)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["meetingLink"],
        message: "Please enter a valid URL starting with https:// or http://",
      });
    }
    const parsedMs = new Date(val.scheduledAt).getTime();
    if (!Number.isFinite(parsedMs)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scheduledAt"],
        message: "Please provide a valid Schedule Date and Time.",
      });
    }
  });

function mapInviteRow(row: typeof schema.meetingInvites.$inferSelect): MeetingInviteRecord {
  return {
    id: row.id,
    meetingId: row.meetingId,
    userId: row.userId,
    inviteNotified: Boolean(row.inviteNotified),
    inviteNotifiedAt: row.inviteNotifiedAt ?? null,
    reminder15mSent: Boolean(row.reminder15mSent),
    reminder15mSentAt: row.reminder15mSentAt ?? null,
    createdAt: row.createdAt,
  };
}

function mapMeetingRow(
  row: typeof schema.meetings.$inferSelect,
  invites: MeetingInviteRecord[] = [],
): ScheduledMeeting {
  const invitedFromInvites = invites.map((i) => i.userId);
  const invitedMemberIds = Array.from(
    new Set([
      ...(Array.isArray(row.invitedMemberIds) ? row.invitedMemberIds : []),
      ...invitedFromInvites,
    ]),
  );
  return {
    id: row.id,
    name: row.name,
    topic: row.topic,
    timeSlot: row.timeSlot,
    place: row.place,
    meetingLink: row.meetingLink ?? "",
    scheduledAt: row.scheduledAt,
    scheduledDate: row.scheduledDate,
    scheduledTime: row.scheduledTime,
    organizerId: row.organizerId,
    invitedMemberIds,
    reminder15mSent: Boolean(row.reminder15mSent),
    reminder15mSentAt: row.reminder15mSentAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    invites,
  };
}

async function resolveWorkspaceTimezone(): Promise<string> {
  try {
    const rows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const state = rows[0]?.data as Partial<AppState> | undefined;
    return resolvePortalTimeZone(state?.officeGeofence?.portalTimeZone);
  } catch {
    return DEFAULT_PORTAL_TIMEZONE;
  }
}

function formatScheduledDateTimeLabel(
  scheduledAtIso: string,
  scheduledDate: string,
  scheduledTime: string,
  timeZone: string,
): string {
  const ms = new Date(scheduledAtIso).getTime();
  if (Number.isFinite(ms)) {
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(new Date(ms));
    } catch {
      // Fallback to scheduledDate + scheduledTime
    }
  }
  return `${scheduledDate} at ${scheduledTime}`;
}

async function persistTargetedNotificationsAndAudit(
  newNotifications: AppNotification[],
  auditEntry?: AuditLog,
): Promise<void> {
  if (newNotifications.length === 0 && !auditEntry) return;

  if (newNotifications.length > 0) {
    await db
      .insert(schema.notifications)
      .values(
        newNotifications.map((n) => ({
          id: n.id,
          userId: n.userId,
          title: n.title,
          body: n.body,
          at: n.at,
          read: n.read,
          href: n.href ?? "/meetings",
        })),
      )
      .onConflictDoNothing();
  }

  try {
    const [stateRows, userRows] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
    ]);
    const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const publicUsers = stripCredentialsFromUsers(userRows.map(toPublicUser));

    const existingNotifIds = new Set((existing.notifications ?? []).map((n) => n.id));
    const uniqueToPrepend = newNotifications.filter((n) => !existingNotifIds.has(n.id));
    const mergedNotifications = [...uniqueToPrepend, ...(existing.notifications ?? [])].slice(
      0,
      10_000,
    );

    const mergedAudit = auditEntry
      ? [auditEntry, ...(existing.audit ?? [])].slice(0, 5000)
      : (existing.audit ?? []);

    const nextState: AppState = {
      ...existing,
      users: publicUsers,
      notifications: mergedNotifications,
      audit: mergedAudit,
      sessionUserId: null,
    };

    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: nextState })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: nextState, updatedAt: new Date() },
      });
  } catch (err) {
    console.error("[Workpulse Meetings] Failed syncing notifications to portal_state:", err);
  }

  for (const notif of newNotifications) {
    try {
      publishToUsers([notif.userId], "notification:new", { notification: notif });
    } catch {
      // Ignore non-fatal SSE error
    }
  }
}

export async function listScheduledMeetingsForUser(
  callerId: string,
  role: Role,
): Promise<ScheduledMeeting[]> {
  await ensureSeededAndMigrated();
  await assertModuleAccess(callerId, role, "mom", "view");

  // Run idempotent 15-minute reminder check whenever meetings are queried
  await sweepMeeting15MinReminders().catch(() => {});

  const [meetingRows, inviteRows] = await Promise.all([
    db.select().from(schema.meetings).orderBy(desc(schema.meetings.scheduledAt)),
    db.select().from(schema.meetingInvites),
  ]);

  const invitesByMeetingId = new Map<string, MeetingInviteRecord[]>();
  for (const row of inviteRows) {
    const mapped = mapInviteRow(row);
    const list = invitesByMeetingId.get(row.meetingId) ?? [];
    list.push(mapped);
    invitesByMeetingId.set(row.meetingId, list);
  }

  const allMeetings = meetingRows.map((row) =>
    mapMeetingRow(row, invitesByMeetingId.get(row.id) ?? []),
  );

  const isPrivileged = role === "super_admin" || role === "admin";
  return allMeetings
    .filter(
      (m) => isPrivileged || m.organizerId === callerId || m.invitedMemberIds.includes(callerId),
    )
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
}

export async function createScheduledMeetingForUser(
  callerId: string,
  role: Role,
  rawInput: unknown,
): Promise<{
  ok: true;
  meeting: ScheduledMeeting;
  notifiedUserIds: string[];
}> {
  await ensureSeededAndMigrated();
  await assertModuleAccess(callerId, role, "mom", "edit");

  const parsed = ScheduleMeetingInputSchema.parse(rawInput);
  const scheduledDateObj = new Date(parsed.scheduledAt);
  const scheduledIso = scheduledDateObj.toISOString();

  const workspaceTz = await resolveWorkspaceTimezone();
  const fallbackDate = scheduledIso.slice(0, 10);
  const fallbackTime = scheduledIso.slice(11, 16);
  const scheduledDate =
    parsed.scheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.scheduledDate)
      ? parsed.scheduledDate
      : fallbackDate;
  const scheduledTime =
    parsed.scheduledTime && /^\d{2}:\d{2}/.test(parsed.scheduledTime)
      ? parsed.scheduledTime.slice(0, 5)
      : fallbackTime;

  const uniqueInvitedIds = Array.from(
    new Set(parsed.invitedMemberIds.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueInvitedIds.length === 0) {
    throw new Error("Please select at least one team member to invite.");
  }

  // Verify invited user IDs exist in PostgreSQL users table
  const userRows = await db.select().from(schema.users);
  const validUserById = new Map(userRows.map((u) => [u.id, u]));
  const verifiedInvitedIds = uniqueInvitedIds.filter((id) => validUserById.has(id));
  if (verifiedInvitedIds.length === 0) {
    throw new Error("None of the selected team members could be found.");
  }

  const nowIso = new Date().toISOString();
  const meetingId = parsed.id?.trim() || `mtg-${crypto.randomUUID().slice(0, 12)}`;

  const [insertedMeeting] = await db
    .insert(schema.meetings)
    .values({
      id: meetingId,
      name: parsed.name,
      topic: parsed.topic,
      timeSlot: parsed.timeSlot,
      place: parsed.place,
      meetingLink: parsed.meetingLink ?? "",
      scheduledAt: scheduledIso,
      scheduledDate,
      scheduledTime,
      organizerId: callerId,
      invitedMemberIds: verifiedInvitedIds,
      reminder15mSent: false,
      reminder15mSentAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning();

  if (!insertedMeeting) {
    throw new Error("Failed to persist scheduled meeting in PostgreSQL.");
  }

  const inviteValues = verifiedInvitedIds.map((uid) => ({
    id: `${meetingId}:${uid}`,
    meetingId,
    userId: uid,
    inviteNotified: true,
    inviteNotifiedAt: nowIso,
    reminder15mSent: false,
    reminder15mSentAt: null,
    createdAt: nowIso,
  }));

  const insertedInvites = await db
    .insert(schema.meetingInvites)
    .values(inviteValues)
    .onConflictDoUpdate({
      target: schema.meetingInvites.id,
      set: {
        inviteNotified: true,
        inviteNotifiedAt: nowIso,
      },
    })
    .returning();

  const organizerName = validUserById.get(callerId)?.fullName ?? "A team member";
  const formattedWhen = formatScheduledDateTimeLabel(
    scheduledIso,
    scheduledDate,
    scheduledTime,
    workspaceTz,
  );

  // Generate immediate notifications ONLY for the invited members
  const inviteNotifications: AppNotification[] = verifiedInvitedIds.map((invitedUserId) => ({
    id: `mtg-inv-${meetingId}-${invitedUserId}`,
    userId: invitedUserId,
    title: `Meeting Scheduled: ${insertedMeeting.name}`,
    body: `A meeting "${insertedMeeting.name}" (Topic: ${insertedMeeting.topic}) is scheduled for ${formattedWhen} (${insertedMeeting.timeSlot}) at ${insertedMeeting.place}. Organized by ${organizerName}.`,
    at: nowIso,
    read: false,
    href: "/meetings",
    eventType: "meeting_invite",
  }));

  const auditEntry: AuditLog = {
    id: crypto.randomUUID().slice(0, 12),
    actorId: callerId,
    action: "Meeting scheduled",
    detail: `Scheduled "${insertedMeeting.name}" (${insertedMeeting.topic}) for ${formattedWhen} with ${verifiedInvitedIds.length} invited member(s).`,
    at: nowIso,
  };

  await persistTargetedNotificationsAndAudit(inviteNotifications, auditEntry);

  const savedMeeting = mapMeetingRow(insertedMeeting, insertedInvites.map(mapInviteRow));

  // Notify invited members via targeted real-time event and refresh meetings views
  for (const notif of inviteNotifications) {
    try {
      publishToUsers([notif.userId], "meeting:invited", {
        meeting: savedMeeting,
        notification: notif,
      });
    } catch {
      // Ignore SSE errors
    }
  }
  publishBroadcast("portal:updated", { actorId: callerId, areas: ["mom", "meetings"] });

  return {
    ok: true,
    meeting: savedMeeting,
    notifiedUserIds: verifiedInvitedIds,
  };
}

export async function deleteScheduledMeetingForUser(
  callerId: string,
  role: Role,
  meetingId: string,
): Promise<{ ok: true }> {
  await ensureSeededAndMigrated();
  await assertModuleAccess(callerId, role, "mom", "edit");

  const existingRows = await db
    .select()
    .from(schema.meetings)
    .where(eq(schema.meetings.id, meetingId))
    .limit(1);
  const target = existingRows[0];
  if (!target) {
    throw new Error("Scheduled meeting not found.");
  }

  if (target.organizerId !== callerId && role !== "super_admin" && role !== "admin") {
    throw new Error("Forbidden: Only the organizer or an admin can delete this meeting.");
  }

  await db.delete(schema.meetingInvites).where(eq(schema.meetingInvites.meetingId, meetingId));
  await db.delete(schema.meetings).where(eq(schema.meetings.id, meetingId));

  publishBroadcast("portal:updated", { actorId: callerId, areas: ["mom", "meetings"] });
  return { ok: true };
}

/**
 * Idempotent 15-Minute Pre-Meeting Reminder Sweep:
 * - Checks scheduled meetings whose start time is within the 15-minute pre-meeting window
 *   on the day of the meeting (`0 < scheduledMs - nowMs <= 15 * 60_000`, with a 15-min grace
 *   window after start time if the server just booted).
 * - Atomically marks `meeting_invites.reminder_15m_sent = true` per invited user per meeting
 *   so each invited member receives the reminder notification and chime strictly ONCE.
 * - Never sends reminders to non-invited users.
 */
export async function sweepMeeting15MinReminders(): Promise<{
  checkedCount: number;
  triggeredCount: number;
  remindedUserIds: string[];
}> {
  await ensureSeededAndMigrated();

  const pendingMeetings = await db
    .select()
    .from(schema.meetings)
    .where(eq(schema.meetings.reminder15mSent, false));

  if (pendingMeetings.length === 0) {
    return { checkedCount: 0, triggeredCount: 0, remindedUserIds: [] };
  }

  const nowMs = Date.now();
  const FIFTEEN_MINUTES_MS = 15 * 60_000;
  const GRACE_PAST_START_MS = 15 * 60_000;

  const dueMeetings = pendingMeetings.filter((m) => {
    const startMs = new Date(m.scheduledAt).getTime();
    if (!Number.isFinite(startMs)) return false;
    const diffMs = startMs - nowMs;
    return diffMs <= FIFTEEN_MINUTES_MS && diffMs >= -GRACE_PAST_START_MS;
  });

  if (dueMeetings.length === 0) {
    return { checkedCount: pendingMeetings.length, triggeredCount: 0, remindedUserIds: [] };
  }

  const workspaceTz = await resolveWorkspaceTimezone();
  const dueMeetingIds = dueMeetings.map((m) => m.id);
  const inviteRows = await db
    .select()
    .from(schema.meetingInvites)
    .where(inArray(schema.meetingInvites.meetingId, dueMeetingIds));

  const nowIso = new Date().toISOString();
  const notificationsToDispatch: AppNotification[] = [];
  const remindedUserIds: string[] = [];
  const meetingById = new Map(dueMeetings.map((m) => [m.id, m]));

  for (const meeting of dueMeetings) {
    const meetingInviteRows = inviteRows.filter((r) => r.meetingId === meeting.id);

    // Ensure invite rows exist for all invitedMemberIds
    const existingInviteUserIds = new Set(meetingInviteRows.map((r) => r.userId));
    const missingUserIds = (
      Array.isArray(meeting.invitedMemberIds) ? meeting.invitedMemberIds : []
    ).filter((uid) => !existingInviteUserIds.has(uid));

    if (missingUserIds.length > 0) {
      const backfilled = await db
        .insert(schema.meetingInvites)
        .values(
          missingUserIds.map((uid) => ({
            id: `${meeting.id}:${uid}`,
            meetingId: meeting.id,
            userId: uid,
            inviteNotified: true,
            inviteNotifiedAt: meeting.createdAt,
            reminder15mSent: false,
            reminder15mSentAt: null,
            createdAt: meeting.createdAt,
          })),
        )
        .onConflictDoNothing()
        .returning();
      meetingInviteRows.push(...backfilled);
    }

    const formattedWhen = formatScheduledDateTimeLabel(
      meeting.scheduledAt,
      meeting.scheduledDate,
      meeting.scheduledTime,
      workspaceTz,
    );

    for (const inv of meetingInviteRows) {
      if (inv.reminder15mSent) continue;

      // Atomic conditional update so concurrent sweeps never fire twice for the same user + meeting
      const claimed = await db
        .update(schema.meetingInvites)
        .set({
          reminder15mSent: true,
          reminder15mSentAt: nowIso,
        })
        .where(
          and(
            eq(schema.meetingInvites.id, inv.id),
            eq(schema.meetingInvites.reminder15mSent, false),
          ),
        )
        .returning();

      if (claimed.length === 0) continue;

      const notif: AppNotification = {
        id: `mtg-15m-${meeting.id}-${inv.userId}`,
        userId: inv.userId,
        title: `Reminder: "${meeting.name}" starts in 15 minutes`,
        body: `Your scheduled meeting "${meeting.name}" (Topic: ${meeting.topic}) starts at ${formattedWhen} (${meeting.timeSlot}) · Place: ${meeting.place}${meeting.meetingLink ? ` · Link: ${meeting.meetingLink}` : ""}.`,
        at: nowIso,
        read: false,
        href: "/meetings",
        eventType: "meeting_reminder",
      };

      notificationsToDispatch.push(notif);
      remindedUserIds.push(inv.userId);
    }

    await db
      .update(schema.meetings)
      .set({
        reminder15mSent: true,
        reminder15mSentAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(schema.meetings.id, meeting.id));
  }

  if (notificationsToDispatch.length > 0) {
    await persistTargetedNotificationsAndAudit(notificationsToDispatch);

    for (const notif of notificationsToDispatch) {
      const mId = notif.id.replace(/^mtg-15m-/, "").split("-")[0];
      const meetingRow =
        dueMeetings.find((m) => notif.id.startsWith(`mtg-15m-${m.id}-`)) ??
        (mId ? meetingById.get(mId) : undefined);
      try {
        publishToUsers([notif.userId], "meeting:reminder", {
          meeting: meetingRow ? mapMeetingRow(meetingRow) : null,
          notification: notif,
        });
      } catch {
        // Ignore SSE errors
      }
    }
  }

  return {
    checkedCount: pendingMeetings.length,
    triggeredCount: notificationsToDispatch.length,
    remindedUserIds,
  };
}
