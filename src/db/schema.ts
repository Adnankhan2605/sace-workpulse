import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const portalState = pgTable("portal_state", {
  id: text("id").primaryKey(),
  data: jsonb("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  fullName: text("full_name").notNull(),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  designation: text("designation").notNull(),
  department: text("department").notNull(),
  role: text("role").notNull().default("member"),
  reportingAdminId: text("reporting_admin_id"),
  reportingAdminIds: jsonb("reporting_admin_ids").$type<string[]>().notNull().default([]),
  reportingAdminAuthority: text("reporting_admin_authority")
    .notNull()
    .default("assign_and_monitor"),
  reportingAdminAuthorities: jsonb("reporting_admin_authorities")
    .$type<Record<string, "assign_and_monitor" | "monitor_only">>()
    .notNull()
    .default({}),
  active: boolean("active").notNull().default(true),
  dailyVision: text("daily_vision"),
  avatarColor: text("avatar_color").notNull().default("#8B5CF6"),
  avatarUrl: text("avatar_url"),
  casualBalance: integer("casual_balance").notNull().default(12),
  sickBalance: integer("sick_balance").notNull().default(12),
  shiftStartTime: text("shift_start_time"),
  shiftEndTime: text("shift_end_time"),
  fixedShift: boolean("fixed_shift").notNull().default(true),
  fixedShiftEnabled: boolean("fixed_shift_enabled").notNull().default(false),
  weekOffs: jsonb("week_offs").$type<string[] | null>(),
  workMode: text("work_mode").notNull().default("WFO"),
  geoFenceMandatory: boolean("geo_fence_mandatory").notNull().default(true),
  geoFencingEnabled: boolean("geo_fencing_enabled").notNull().default(true),
  departmentHeadId: text("department_head_id"),
  isDepartmentHead: boolean("is_department_head").notNull().default(false),
  lastLoginAt: text("last_login_at"),
  lastActiveAt: text("last_active_at"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const tasks = pgTable("tasks", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  assigneeId: text("assignee_id").notNull(),
  assignedById: text("assigned_by_id").notNull(),
  priority: text("priority").notNull().default("medium"),
  status: text("status").notNull().default("assigned"),
  cadence: text("cadence").notNull().default("today"),
  startDate: text("start_date").notNull(),
  dueDate: text("due_date").notNull(),
  requiredProof: text("required_proof").notNull().default("any"),
  proofs: jsonb("proofs").notNull().default([]),
  comments: jsonb("comments").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  completedAt: text("completed_at"),
  approvedBy: text("approved_by"),
  approvedAt: text("approved_at"),
  weeklyAction: text("weekly_action"),
  plannedDate: text("planned_date"),
});

export const attendance = pgTable("attendance", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  date: text("date").notNull(),
  punchIn: text("punch_in"),
  punchOut: text("punch_out"),
  hours: numeric("hours", { precision: 5, scale: 2 }).notNull().default("0"),
  status: text("status"),
  punchInLatitude: numeric("punch_in_latitude", { precision: 10, scale: 6 }),
  punchInLongitude: numeric("punch_in_longitude", { precision: 10, scale: 6 }),
  punchInDistanceMeters: numeric("punch_in_distance_meters", { precision: 10, scale: 2 }),
  geofenceStatus: text("geofence_status"),
  matchedOfficeId: text("matched_office_id"),
  matchedOfficeName: text("matched_office_name"),
  lateMinutes: integer("late_minutes"),
  requiredLogoutAt: text("required_logout_at"),
  autoLoggedOut: boolean("auto_logged_out"),
  autoLogoutAt: text("auto_logout_at"),
});

export const vaultItems = pgTable("vault_items", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull().default("sace"),
  title: text("title").notNull(),
  category: text("category").notNull().default("Passwords"),
  username: text("username"),
  secretValue: text("secret_value"),
  url: text("url"),
  notes: text("notes"),
  passcode: text("passcode"),
  sharedWithUserIds: jsonb("shared_with_user_ids").$type<string[]>().notNull().default([]),
  creatorId: text("creator_id").notNull().default(""),
  createdBy: text("created_by").notNull().default(""),
  recipientId: text("recipient_id"),
  visibility: text("visibility").notNull().default("close"),
  passwordProtected: boolean("password_protected").notNull().default(true),
  encryptedPayload: text("encrypted_payload").notNull().default(""),
  iv: text("iv").notNull().default(""),
  salt: text("salt").notNull().default(""),
  checkedByRecipient: boolean("checked_by_recipient").notNull().default(false),
  createdAt: text("created_at").notNull(),
  unlockedAt: text("unlocked_at"),
});

export const eodReports = pgTable("eod_reports", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  date: text("date").notNull(),
  worked: text("worked").notNull(),
  completed: text("completed").notNull(),
  blockers: text("blockers").notNull().default(""),
  hours: numeric("hours", { precision: 5, scale: 2 }).notNull().default("0"),
  taskIds: jsonb("task_ids").notNull().default([]),
  submittedAt: text("submitted_at").notNull(),
  status: text("status").notNull().default("submitted"),
  autoLoggedOut: boolean("auto_logged_out").notNull().default(false),
});

export const leaves = pgTable("leaves", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  type: text("type").notNull().default("casual"),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  halfDay: boolean("half_day").notNull().default(false),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  adminComment: text("admin_comment").notNull().default(""),
  emergencyContact: text("emergency_contact"),
  createdAt: text("created_at").notNull(),
});

export const tickets = pgTable("tickets", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull().default("sace"),
  code: text("code").notNull().default(""),
  subject: text("subject").notNull(),
  category: text("category").notNull().default("platform"),
  description: text("description").notNull().default(""),
  priority: text("priority").notNull().default("medium"),
  status: text("status").notNull().default("open"),
  attachments: jsonb("attachments").notNull().default([]),
  createdBy: text("created_by").notNull().default(""),
  createdById: text("created_by_id").notNull().default(""),
  assignedTo: text("assigned_to"),
  ownerId: text("owner_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  comments: jsonb("comments").notNull().default([]),
});

export const supportTickets = pgTable("support_tickets", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull().default("sace"),
  code: text("code").notNull().default(""),
  subject: text("subject").notNull(),
  category: text("category").notNull().default("platform"),
  description: text("description").notNull().default(""),
  priority: text("priority").notNull().default("Medium"),
  status: text("status").notNull().default("Open"),
  attachments: jsonb("attachments").notNull().default([]),
  createdBy: text("created_by").notNull().default(""),
  createdById: text("created_by_id").notNull().default(""),
  assignedTo: text("assigned_to"),
  ownerId: text("owner_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  comments: jsonb("comments").notNull().default([]),
});

export const conversations = pgTable("conversations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("direct"),
  participantIds: jsonb("participant_ids").$type<string[]>().notNull().default([]),
  topic: text("topic"),
  createdBy: text("created_by"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});

export const messages = pgTable("messages", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull().default("sace"),
  conversationId: text("conversation_id").notNull().default(""),
  senderId: text("sender_id").notNull(),
  recipientId: text("recipient_id").notNull().default(""),
  channelId: text("channel_id"),
  body: text("body").notNull(),
  at: text("at").notNull(),
  readBy: jsonb("read_by").$type<string[]>().notNull().default([]),
  attachment: jsonb("attachment"),
  attachments: jsonb("attachments").notNull().default([]),
  isRead: boolean("is_read").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const leads = pgTable("leads", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull().default("sace"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  email: text("email"),
  phone: text("phone"),
  companyName: text("company_name"),
  source: text("source").notNull().default(""),
  status: text("status").notNull().default("New"),
  value: numeric("value").notNull().default("0"),
  assignedTo: text("assigned_to"),
  notes: text("notes"),
  createdBy: text("created_by").notNull().default(""),
  uploadedById: text("uploaded_by_id").notNull().default(""),
  uploadedAt: text("uploaded_at").notNull(),
  visibility: text("visibility").notNull().default("public"),
  locked: boolean("locked").notNull().default(false),
  records: integer("records").notNull().default(0),
  tags: jsonb("tags").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  at: text("at").notNull(),
  read: boolean("read").notNull().default(false),
  href: text("href"),
});

export const awards = pgTable("awards", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  type: text("type").notNull(),
  period: text("period").notNull(),
  reason: text("reason").notNull(),
  nominatedById: text("nominated_by_id").notNull(),
  quote: text("quote"),
  featured: boolean("featured").notNull().default(false),
});

export const userPresence = pgTable("user_presence", {
  userId: text("user_id").primaryKey(),
  status: text("status").notNull().default("On Desk"),
  isCustomStatus: boolean("is_custom_status").notNull().default(false),
  availableFor: text("available_for").notNull().default("1o1"),
  isCustomAvailability: boolean("is_custom_availability").notNull().default(false),
  availableFrom: text("available_from"),
  availableUntil: text("available_until"),
  updatedAt: text("updated_at").notNull(),
});

export const battalions = pgTable("battalions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  createdBy: text("created_by").notNull(),
  memberIds: jsonb("member_ids").$type<string[]>().notNull().default([]),
  createdAt: text("created_at").notNull(),
});

export const userSmtpConfigs = pgTable("user_smtp_configs", {
  userId: text("user_id").primaryKey(),
  providerLabel: text("provider_label").notNull().default("Custom SMTP"),
  host: text("host").notNull().default(""),
  port: integer("port").notNull().default(587),
  encryption: text("encryption").notNull().default("starttls"),
  username: text("username").notNull().default(""),
  encryptedPassword: text("encrypted_password").notNull().default(""),
  fromName: text("from_name").notNull().default(""),
  fromEmail: text("from_email").notNull().default(""),
  replyTo: text("reply_to"),
  enabled: boolean("enabled").notNull().default(true),
  lastVerifiedAt: text("last_verified_at"),
  lastTestStatus: text("last_test_status"),
  lastTestError: text("last_test_error"),
  teamsWebhookEncrypted: text("teams_webhook_encrypted"),
  teamsEnabled: boolean("teams_enabled").notNull().default(false),
  teamsLastVerifiedAt: text("teams_last_verified_at"),
  teamsLastTestStatus: text("teams_last_test_status"),
  teamsLastTestError: text("teams_last_test_error"),
  whatsappMode: text("whatsapp_mode").notNull().default("cloud_api"),
  whatsappPhoneNumberId: text("whatsapp_phone_number_id").notNull().default(""),
  whatsappRecipientPhone: text("whatsapp_recipient_phone").notNull().default(""),
  whatsappSecretEncrypted: text("whatsapp_secret_encrypted"),
  whatsappEnabled: boolean("whatsapp_enabled").notNull().default(false),
  whatsappLastVerifiedAt: text("whatsapp_last_verified_at"),
  whatsappLastTestStatus: text("whatsapp_last_test_status"),
  whatsappLastTestError: text("whatsapp_last_test_error"),
  updatedAt: text("updated_at").notNull(),
});

export const companies = pgTable("companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull().default(""),
  vertical: text("vertical").notNull().default(""),
  description: text("description").notNull().default(""),
  leadUserId: text("lead_user_id"),
  memberIds: jsonb("member_ids").$type<string[]>().notNull().default([]),
  active: boolean("active").notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const initiatives = pgTable("initiatives", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  companyId: text("company_id"),
  battalionId: text("battalion_id"),
  leadUserId: text("lead_user_id"),
  status: text("status").notNull().default("on_track"),
  progress: integer("progress").notNull().default(0),
  dueDate: text("due_date"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    role: text("role").notNull(),
    moduleKey: text("module_key").notNull(),
    canView: boolean("can_view").notNull().default(true),
    canEdit: boolean("can_edit").notNull().default(true),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by"),
  },
  (table) => [primaryKey({ columns: [table.role, table.moduleKey] })],
);

export const userPermissionOverrides = pgTable(
  "user_permission_overrides",
  {
    userId: text("user_id").notNull(),
    moduleKey: text("module_key").notNull(),
    canView: boolean("can_view").notNull().default(true),
    canEdit: boolean("can_edit").notNull().default(true),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.moduleKey] })],
);

export const notes = pgTable("notes", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  title: text("title").notNull().default(""),
  content: text("content").notNull(),
  inkId: text("ink_id").notNull().default("purple"),
  paperId: text("paper_id").notNull().default("butter"),
  soundEnabled: boolean("sound_enabled").notNull().default(true),
  reminderAt: text("reminder_at"),
  reminderTriggered: boolean("reminder_triggered").notNull().default(false),
  reminderDismissed: boolean("reminder_dismissed").notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const personalTodos = pgTable("personal_todos", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  text: text("text").notNull(),
  completed: boolean("completed").notNull().default(false),
  priority: text("priority").notNull().default("medium"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const meetings = pgTable("meetings", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  topic: text("topic").notNull(),
  timeSlot: text("time_slot").notNull(),
  place: text("place").notNull(),
  meetingLink: text("meeting_link").notNull().default(""),
  scheduledAt: text("scheduled_at").notNull(),
  scheduledDate: text("scheduled_date").notNull(),
  scheduledTime: text("scheduled_time").notNull(),
  organizerId: text("organizer_id").notNull(),
  invitedMemberIds: jsonb("invited_member_ids").$type<string[]>().notNull().default([]),
  reminder15mSent: boolean("reminder_15m_sent").notNull().default(false),
  reminder15mSentAt: text("reminder_15m_sent_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const meetingInvites = pgTable("meeting_invites", {
  id: text("id").primaryKey(),
  meetingId: text("meeting_id").notNull(),
  userId: text("user_id").notNull(),
  inviteNotified: boolean("invite_notified").notNull().default(false),
  inviteNotifiedAt: text("invite_notified_at"),
  reminder15mSent: boolean("reminder_15m_sent").notNull().default(false),
  reminder15mSentAt: text("reminder_15m_sent_at"),
  createdAt: text("created_at").notNull(),
});

export const companySettings = pgTable("company_settings", {
  id: text("id").primaryKey(),
  geoFencingEnabled: boolean("geo_fencing_enabled").notNull().default(true),
  fixedShiftEnabled: boolean("fixed_shift_enabled").notNull().default(false),
  officeRadiusMeters: integer("office_radius_meters").notNull().default(100),
  shiftStartTime: text("shift_start_time").notNull().default("09:30"),
  shiftEndTime: text("shift_end_time").notNull().default("18:30"),
  portalTimeZone: text("portal_time_zone").notNull().default("Asia/Kolkata"),
  lateCarryoverEnabled: boolean("late_carryover_enabled").notNull().default(true),
  autoLogoutEnabled: boolean("auto_logout_enabled").notNull().default(true),
  autoLogoutGraceMinutes: integer("auto_logout_grace_minutes").notNull().default(30),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  updatedBy: text("updated_by"),
});
