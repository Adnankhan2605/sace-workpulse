import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { assertPersistentStorageReady, db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { toSafeDateOrNow, toSafeIsoString, toSafeIsoStringOrNow } from "./date-utils.ts";
import { assertModuleAccess } from "./permissions.server.ts";
import { assertRateLimit } from "./rate-limit.server.ts";
import { publishBroadcast, publishToUsers } from "./realtime.server.ts";
import type {
  AppNotification,
  AppState,
  Conversation,
  Message,
  MessageAttachment,
  Role,
} from "./types.ts";

const PORTAL_STATE_ID = "current_state";

interface CallerContext {
  userId: string;
  role: Role;
}

const AttachmentSchema = z
  .object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(240),
    mimeType: z.string().min(1).max(160),
    size: z.number().nonnegative().max(100_000_000),
    url: z.string().min(1).max(2000),
    kind: z.enum(["image", "video", "audio", "pdf", "document", "other"]),
    ext: z.string().max(32).optional(),
  })
  .nullable()
  .optional();

export const SendMessageSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  conversationId: z.string().trim().min(1).max(64),
  body: z.string().max(8000).default(""),
  attachment: AttachmentSchema,
});

export const StartDirectChatSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
});

export const CreateGroupChannelSchema = z.object({
  name: z.string().trim().min(1).max(80),
  topic: z.string().trim().max(240).optional().default(""),
  participantIds: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
});

export const CreateAnnouncementSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(8000),
});

export const AddChannelMemberSchema = z.object({
  conversationId: z.string().trim().min(1).max(64),
  userId: z.string().trim().min(1).max(64),
});

export const MarkMessagesReadSchema = z.object({
  conversationId: z.string().trim().min(1).max(64).optional(),
  markAll: z.boolean().optional().default(false),
});

function newMsgId(): string {
  return crypto.randomUUID().slice(0, 12);
}

function toConversation(row: typeof schema.conversations.$inferSelect): Conversation {
  const participantIds = Array.isArray(row.participantIds)
    ? Array.from(new Set(row.participantIds.filter((x): x is string => typeof x === "string")))
    : [];
  const kind = row.kind === "group" || row.kind === "announcement" ? row.kind : ("direct" as const);
  return {
    id: row.id,
    name: row.name,
    kind,
    participantIds,
    topic: row.topic ?? null,
    createdBy: row.createdBy ?? null,
    createdAt: toSafeIsoString(row.createdAt),
    updatedAt: toSafeIsoString(row.updatedAt),
  };
}

function toMessage(row: typeof schema.messages.$inferSelect): Message {
  const readBy = Array.isArray(row.readBy)
    ? Array.from(new Set(row.readBy.filter((x): x is string => typeof x === "string")))
    : [];
  const attachment =
    row.attachment && typeof row.attachment === "object"
      ? (row.attachment as MessageAttachment)
      : null;
  const normalizedAt =
    toSafeIsoString(row.at) ?? toSafeIsoString(row.createdAt) ?? new Date().toISOString();
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    body: row.body,
    at: normalizedAt,
    readBy,
    ...(attachment ? { attachment } : {}),
  };
}

async function appendNotificationsToPortalState(notifications: AppNotification[]): Promise<void> {
  if (notifications.length === 0) return;
  try {
    const rows = await db
      .select()
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const current = rows[0]?.data as AppState | undefined;
    if (!current) return;

    const existingIds = new Set((current.notifications ?? []).map((n) => n.id));
    const uniqueIncoming = notifications.filter((n) => !existingIds.has(n.id));
    if (uniqueIncoming.length === 0) return;

    await db
      .update(schema.portalState)
      .set({
        data: {
          ...current,
          notifications: [...uniqueIncoming, ...(current.notifications ?? [])].slice(0, 5000),
        },
        updatedAt: new Date(),
      })
      .where(eq(schema.portalState.id, PORTAL_STATE_ID));

    for (const n of uniqueIncoming) {
      publishToUsers([n.userId], "notification:new", { notification: n });
    }
  } catch (err) {
    console.error("[Workpulse Messages] Failed to append notifications:", err);
  }
}

export async function migratePortalMessagesToTables(): Promise<void> {
  try {
    const [stateRows, userRows, existingConvs] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select({ id: schema.users.id, active: schema.users.active }).from(schema.users),
      db.select({ id: schema.conversations.id }).from(schema.conversations).limit(1),
    ]);

    const current = stateRows[0]?.data as Partial<AppState> | undefined;
    const nowIso = new Date().toISOString();
    const activeUserIds = userRows.filter((u) => u.active !== false).map((u) => u.id);
    const allUserIds = userRows.map((u) => u.id);

    const legacyConvs = Array.isArray(current?.conversations) ? current.conversations : [];
    const legacyMsgs = Array.isArray(current?.messages) ? current.messages : [];

    for (const c of legacyConvs) {
      if (!c?.id || !c?.name) continue;
      const participants = Array.from(
        new Set(
          Array.isArray(c.participantIds)
            ? c.participantIds.filter((x): x is string => typeof x === "string" && x.length > 0)
            : [],
        ),
      );
      await db
        .insert(schema.conversations)
        .values({
          id: c.id,
          name: c.name,
          kind: c.kind === "group" || c.kind === "announcement" ? c.kind : "direct",
          participantIds: participants,
          topic: c.topic ?? null,
          createdBy: c.createdBy ?? null,
          createdAt: c.createdAt ?? nowIso,
          updatedAt: c.updatedAt ?? nowIso,
        })
        .onConflictDoNothing({ target: schema.conversations.id });
    }

    for (const m of legacyMsgs) {
      if (!m?.id || !m?.conversationId || !m?.senderId) continue;
      const readBy = Array.from(
        new Set(
          Array.isArray(m.readBy)
            ? m.readBy.filter((x): x is string => typeof x === "string" && x.length > 0)
            : [m.senderId],
        ),
      );
      const resolvedAt = toSafeIsoStringOrNow(m.at || nowIso);
      await db
        .insert(schema.messages)
        .values({
          id: m.id,
          conversationId: m.conversationId,
          senderId: m.senderId,
          body: m.body ?? "",
          at: resolvedAt,
          createdAt: toSafeDateOrNow(resolvedAt),
          readBy,
          attachment: m.attachment ?? null,
        })
        .onConflictDoNothing({ target: schema.messages.id });
    }

    // Guarantee core default channels exist once users exist
    if (existingConvs.length === 0 && legacyConvs.length === 0 && allUserIds.length > 0) {
      const seedUser = activeUserIds[0] ?? allUserIds[0]!;
      await db
        .insert(schema.conversations)
        .values([
          {
            id: "c-announcements",
            name: "Company Announcements",
            kind: "announcement",
            participantIds: allUserIds,
            topic: "Official organization broadcasts & notices",
            createdBy: seedUser,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          {
            id: "c-general",
            name: "general-chat",
            kind: "group",
            participantIds: allUserIds,
            topic: "General team communication",
            createdBy: seedUser,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ])
        .onConflictDoNothing({ target: schema.conversations.id });

      await db
        .insert(schema.messages)
        .values({
          id: `msg-welcome-${seedUser}`,
          conversationId: "c-announcements",
          senderId: seedUser,
          body: "Welcome to Workpulse Inbox & Messaging! Keep track of all departmental channels and direct messages right here.",
          at: nowIso,
          createdAt: toSafeDateOrNow(nowIso),
          readBy: [seedUser],
          attachment: null,
        })
        .onConflictDoNothing({ target: schema.messages.id });
    }
  } catch (err) {
    console.error("[Workpulse Messages] Startup migration error:", err);
  }
}

export async function listConversationsAndMessagesForUser(
  userId: string,
): Promise<{ conversations: Conversation[]; messages: Message[] }> {
  const [convRows, msgRows] = await Promise.all([
    db.select().from(schema.conversations),
    db.select().from(schema.messages),
  ]);

  const allConvs = convRows.map(toConversation);
  const allowedConvIds = new Set<string>();
  const scopedConvs = allConvs.filter((c) => {
    const allowed = c.kind === "announcement" || c.participantIds.includes(userId);
    if (allowed) allowedConvIds.add(c.id);
    return allowed;
  });

  const scopedMsgs = msgRows
    .map(toMessage)
    .filter((m) => allowedConvIds.has(m.conversationId))
    .sort((a, b) => a.at.localeCompare(b.at));

  return { conversations: scopedConvs, messages: scopedMsgs };
}

export const loadChatForUser = listConversationsAndMessagesForUser;

export async function sendMessageRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; message: Message; conversation: Conversation }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "edit");
  assertRateLimit(`send-msg:${caller.userId}`, { limit: 120, windowMs: 60_000 });
  await assertPersistentStorageReady();

  const data = SendMessageSchema.parse(rawInput);
  const body = data.body.trim();
  const attachment = data.attachment ?? null;
  if (!body && !attachment) {
    throw new Error("Message cannot be empty.");
  }

  const convRows = await db
    .select()
    .from(schema.conversations)
    .where(eq(schema.conversations.id, data.conversationId))
    .limit(1);
  const convRow = convRows[0];
  if (!convRow) {
    throw new Error("Conversation not found.");
  }

  const conv = toConversation(convRow);
  const canAccess = conv.kind === "announcement" || conv.participantIds.includes(caller.userId);
  if (!canAccess) {
    throw new Error("Forbidden: You are not a participant in this conversation.");
  }

  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const messageId = data.id?.trim() || newMsgId();
  const directRecipient =
    conv.kind === "direct"
      ? (conv.participantIds.find((pid) => pid !== caller.userId) ?? caller.userId)
      : "";
  const channelIdVal = conv.kind === "group" || conv.kind === "announcement" ? conv.id : conv.id;

  const [insertedRow] = await db
    .insert(schema.messages)
    .values({
      id: messageId,
      companyId: "sace",
      conversationId: conv.id,
      senderId: caller.userId,
      recipientId: directRecipient,
      channelId: channelIdVal,
      body,
      at: nowIso,
      createdAt: nowDate,
      readBy: [caller.userId],
      isRead: false,
      attachment: attachment ?? null,
      attachments: attachment ? [attachment] : [],
    })
    .onConflictDoUpdate({
      target: schema.messages.id,
      set: {
        body,
        at: nowIso,
        attachment: attachment ?? null,
        attachments: attachment ? [attachment] : [],
      },
    })
    .returning();

  const message: Message = insertedRow
    ? toMessage(insertedRow)
    : {
        id: messageId,
        conversationId: conv.id,
        senderId: caller.userId,
        body,
        at: nowIso,
        readBy: [caller.userId],
        ...(attachment ? { attachment } : {}),
      };

  await db
    .update(schema.conversations)
    .set({ updatedAt: nowIso })
    .where(eq(schema.conversations.id, conv.id));

  const updatedConv: Conversation = { ...conv, updatedAt: nowIso };

  // Emit real-time event immediately to all recipients & sender tabs
  if (conv.kind === "announcement") {
    publishBroadcast("message:new", { message, conversation: updatedConv });
  } else {
    publishToUsers(conv.participantIds, "message:new", { message, conversation: updatedConv });
  }

  // Persist & push notifications
  const [senderRow, allActiveUsers] = await Promise.all([
    db
      .select({ fullName: schema.users.fullName })
      .from(schema.users)
      .where(eq(schema.users.id, caller.userId))
      .limit(1),
    conv.kind === "announcement"
      ? db.select({ id: schema.users.id, active: schema.users.active }).from(schema.users)
      : Promise.resolve([]),
  ]);
  const senderName = senderRow[0]?.fullName ?? "Teammate";
  const previewText = body
    ? body.length > 60
      ? `${body.substring(0, 57)}…`
      : body
    : attachment
      ? `📎 ${attachment.name}`
      : "New message";

  const recipientIds =
    conv.kind === "announcement"
      ? allActiveUsers.filter((u) => u.active && u.id !== caller.userId).map((u) => u.id)
      : conv.participantIds.filter((pid) => pid !== caller.userId);

  const notifications: AppNotification[] = recipientIds.map((pid) => ({
    id: newMsgId(),
    userId: pid,
    title:
      conv.kind === "direct" ? `New message from ${senderName}` : `New message in #${conv.name}`,
    body: previewText,
    at: nowIso,
    read: false,
    href: "/messages",
  }));

  await appendNotificationsToPortalState(notifications);

  return { ok: true as const, message, conversation: updatedConv };
}

export async function startDirectConversationRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; conversation: Conversation; existed: boolean }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "edit");
  await assertPersistentStorageReady();

  const data = StartDirectChatSchema.parse(rawInput);
  if (data.targetUserId === caller.userId) {
    throw new Error("Select another teammate to start a direct chat.");
  }

  const targetRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, data.targetUserId))
    .limit(1);
  const targetUser = targetRows[0];
  if (!targetUser) {
    throw new Error("Target user not found.");
  }

  const allConvs = (await db.select().from(schema.conversations)).map(toConversation);
  const existing = allConvs.find(
    (c) =>
      c.kind === "direct" &&
      c.participantIds.length === 2 &&
      c.participantIds.includes(caller.userId) &&
      c.participantIds.includes(data.targetUserId),
  );
  if (existing) {
    return { ok: true as const, conversation: existing, existed: true };
  }

  const nowIso = new Date().toISOString();
  const conversation: Conversation = {
    id: newMsgId(),
    name: targetUser.fullName,
    kind: "direct",
    participantIds: [caller.userId, data.targetUserId],
    topic: null,
    createdBy: caller.userId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await db.insert(schema.conversations).values({
    id: conversation.id,
    name: conversation.name,
    kind: conversation.kind,
    participantIds: conversation.participantIds,
    topic: null,
    createdBy: conversation.createdBy ?? null,
    createdAt: conversation.createdAt ?? nowIso,
    updatedAt: conversation.updatedAt ?? nowIso,
  });

  publishToUsers(conversation.participantIds, "conversation:upsert", { conversation });

  return { ok: true as const, conversation, existed: false };
}

export async function createGroupChannelRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; conversation: Conversation; message: Message }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "edit");
  await assertPersistentStorageReady();

  const data = CreateGroupChannelSchema.parse(rawInput);
  const channelCleanName = data.name.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-");
  if (!channelCleanName) {
    throw new Error("Enter a channel name.");
  }

  const participants = Array.from(new Set([caller.userId, ...data.participantIds]));
  const nowIso = new Date().toISOString();
  const convId = newMsgId();

  const callerRows = await db
    .select({ fullName: schema.users.fullName })
    .from(schema.users)
    .where(eq(schema.users.id, caller.userId))
    .limit(1);
  const callerName = callerRows[0]?.fullName ?? "Teammate";

  const conversation: Conversation = {
    id: convId,
    name: channelCleanName,
    kind: "group",
    participantIds: participants,
    topic: data.topic || null,
    createdBy: caller.userId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const welcomeMessage: Message = {
    id: newMsgId(),
    conversationId: convId,
    senderId: caller.userId,
    body: data.topic.trim()
      ? `🎉 Channel created. Topic: ${data.topic.trim()}`
      : `🎉 Channel #${channelCleanName} created by ${callerName}. Welcome!`,
    at: nowIso,
    readBy: [caller.userId],
  };

  await db.insert(schema.conversations).values({
    id: conversation.id,
    name: conversation.name,
    kind: conversation.kind,
    participantIds: conversation.participantIds,
    topic: conversation.topic ?? null,
    createdBy: conversation.createdBy ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(schema.messages).values({
    id: welcomeMessage.id,
    conversationId: welcomeMessage.conversationId,
    senderId: welcomeMessage.senderId,
    body: welcomeMessage.body,
    at: welcomeMessage.at,
    createdAt: toSafeDateOrNow(nowIso),
    readBy: welcomeMessage.readBy,
    attachment: null,
  });

  publishToUsers(participants, "conversation:upsert", { conversation });
  publishToUsers(participants, "message:new", { message: welcomeMessage, conversation });

  const notifications: AppNotification[] = participants
    .filter((pid) => pid !== caller.userId)
    .map((pid) => ({
      id: newMsgId(),
      userId: pid,
      title: `Invited to #${channelCleanName}`,
      body: `${callerName} added you to the #${channelCleanName} team channel.`,
      at: nowIso,
      read: false,
      href: "/messages",
    }));
  await appendNotificationsToPortalState(notifications);

  return { ok: true as const, conversation, message: welcomeMessage };
}

export async function createAnnouncementRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; conversation: Conversation; message: Message }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "edit");
  if (caller.role === "member") {
    throw new Error("Forbidden: Only Admins and Super Admins can publish announcements.");
  }
  await assertPersistentStorageReady();

  const data = CreateAnnouncementSchema.parse(rawInput);
  const allUsers = await db
    .select({ id: schema.users.id, active: schema.users.active })
    .from(schema.users);
  const allActiveIds = allUsers.filter((u) => u.active !== false).map((u) => u.id);
  const nowIso = new Date().toISOString();
  const convId = newMsgId();

  const conversation: Conversation = {
    id: convId,
    name: `📢 ${data.title.trim()}`,
    kind: "announcement",
    participantIds: allActiveIds,
    topic: null,
    createdBy: caller.userId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const message: Message = {
    id: newMsgId(),
    conversationId: convId,
    senderId: caller.userId,
    body: data.body.trim(),
    at: nowIso,
    readBy: [caller.userId],
  };

  await db.insert(schema.conversations).values({
    id: conversation.id,
    name: conversation.name,
    kind: conversation.kind,
    participantIds: conversation.participantIds,
    topic: null,
    createdBy: caller.userId,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(schema.messages).values({
    id: message.id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    body: message.body,
    at: message.at,
    createdAt: toSafeDateOrNow(nowIso),
    readBy: message.readBy,
    attachment: null,
  });

  publishBroadcast("conversation:upsert", { conversation });
  publishBroadcast("message:new", { message, conversation });

  const notifications: AppNotification[] = allActiveIds
    .filter((uid) => uid !== caller.userId)
    .map((uid) => ({
      id: newMsgId(),
      userId: uid,
      title: `Announcement: ${data.title.trim()}`,
      body: data.body.trim().substring(0, 80),
      at: nowIso,
      read: false,
      href: "/messages",
    }));
  await appendNotificationsToPortalState(notifications);

  return { ok: true as const, conversation, message };
}

export async function addChannelMemberRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; conversation: Conversation; message: Message }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "edit");
  await assertPersistentStorageReady();

  const data = AddChannelMemberSchema.parse(rawInput);
  const [convRows, targetRows, callerRows] = await Promise.all([
    db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, data.conversationId))
      .limit(1),
    db.select().from(schema.users).where(eq(schema.users.id, data.userId)).limit(1),
    db
      .select({ fullName: schema.users.fullName })
      .from(schema.users)
      .where(eq(schema.users.id, caller.userId))
      .limit(1),
  ]);

  const convRow = convRows[0];
  const targetUser = targetRows[0];
  if (!convRow) throw new Error("Channel not found.");
  if (!targetUser) throw new Error("User not found.");

  const conv = toConversation(convRow);
  if (!conv.participantIds.includes(caller.userId) && caller.role === "member") {
    throw new Error("Forbidden: You are not a member of this channel.");
  }
  if (conv.participantIds.includes(data.userId)) {
    throw new Error(`${targetUser.fullName} is already in this channel`);
  }

  const nowIso = new Date().toISOString();
  const nextParticipants = Array.from(new Set([...conv.participantIds, data.userId]));
  const updatedConv: Conversation = {
    ...conv,
    participantIds: nextParticipants,
    updatedAt: nowIso,
  };

  const callerName = callerRows[0]?.fullName ?? "Teammate";
  const systemMessage: Message = {
    id: newMsgId(),
    conversationId: conv.id,
    senderId: caller.userId,
    body: `${targetUser.fullName} was added to the channel by ${callerName}.`,
    at: nowIso,
    readBy: [caller.userId],
  };

  await db
    .update(schema.conversations)
    .set({ participantIds: nextParticipants, updatedAt: nowIso })
    .where(eq(schema.conversations.id, conv.id));

  await db.insert(schema.messages).values({
    id: systemMessage.id,
    conversationId: systemMessage.conversationId,
    senderId: systemMessage.senderId,
    body: systemMessage.body,
    at: systemMessage.at,
    createdAt: toSafeDateOrNow(nowIso),
    readBy: systemMessage.readBy,
    attachment: null,
  });

  publishToUsers(nextParticipants, "conversation:upsert", { conversation: updatedConv });
  publishToUsers(nextParticipants, "message:new", {
    message: systemMessage,
    conversation: updatedConv,
  });

  await appendNotificationsToPortalState([
    {
      id: newMsgId(),
      userId: data.userId,
      title: `Added to channel #${conv.name}`,
      body: `${callerName} added you to #${conv.name}`,
      at: nowIso,
      read: false,
      href: "/messages",
    },
  ]);

  return { ok: true as const, conversation: updatedConv, message: systemMessage };
}

export async function markMessagesReadRecord(
  caller: CallerContext,
  rawInput: unknown,
): Promise<{ ok: true; updatedMessageIds: string[] }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "view");
  await assertPersistentStorageReady();

  const data = MarkMessagesReadSchema.parse(rawInput);

  const [convRows, msgRows] = await Promise.all([
    db.select().from(schema.conversations),
    data.conversationId && !data.markAll
      ? db
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.conversationId, data.conversationId))
      : db.select().from(schema.messages),
  ]);

  const allowedConvMap = new Map<string, Conversation>();
  for (const row of convRows) {
    const c = toConversation(row);
    if (c.kind === "announcement" || c.participantIds.includes(caller.userId)) {
      allowedConvMap.set(c.id, c);
    }
  }

  const updatedIds: string[] = [];
  const notifyUsers = new Set<string>();

  for (const row of msgRows) {
    const conv = allowedConvMap.get(row.conversationId);
    if (!conv) continue;
    const currentReadBy = Array.isArray(row.readBy) ? row.readBy : [];
    if (currentReadBy.includes(caller.userId)) continue;

    const nextReadBy = Array.from(new Set([...currentReadBy, caller.userId]));
    await db
      .update(schema.messages)
      .set({ readBy: nextReadBy, isRead: true })
      .where(eq(schema.messages.id, row.id));
    updatedIds.push(row.id);
    conv.participantIds.forEach((pid) => notifyUsers.add(pid));
  }

  if (updatedIds.length > 0) {
    publishToUsers(Array.from(notifyUsers), "messages:read", {
      userId: caller.userId,
      conversationId: data.conversationId ?? null,
      messageIds: updatedIds,
    });
  }

  return { ok: true as const, updatedMessageIds: updatedIds };
}

export async function markSingleMessageReadRecord(
  caller: CallerContext,
  messageId: string,
): Promise<{ ok: true; message: Message | null; updatedMessageIds: string[] }> {
  await assertModuleAccess(caller.userId, caller.role, "messages_tickets", "view");
  await assertPersistentStorageReady();

  const cleanId = messageId.trim();
  if (!cleanId) {
    throw new Error("Missing message ID.");
  }

  const rows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, cleanId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    return { ok: true as const, message: null, updatedMessageIds: [] };
  }

  const currentReadBy = Array.isArray(row.readBy) ? row.readBy : [];
  const nextReadBy = Array.from(new Set([...currentReadBy, caller.userId]));
  const [updatedRow] = await db
    .update(schema.messages)
    .set({ readBy: nextReadBy, isRead: true })
    .where(eq(schema.messages.id, cleanId))
    .returning();

  return {
    ok: true as const,
    message: updatedRow ? toMessage(updatedRow) : toMessage(row),
    updatedMessageIds: [cleanId],
  };
}
