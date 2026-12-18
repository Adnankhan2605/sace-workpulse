export type Role = "super_admin" | "admin" | "member";

export type WorkMode = "WFO" | "WFH" | "Hybrid";

export const WORK_MODE_VALUES = ["WFO", "WFH", "Hybrid"] as const;

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export type ReportingAdminAuthority = "assign_and_monitor" | "monitor_only";

export const REPORTING_ADMIN_AUTHORITY_VALUES = ["assign_and_monitor", "monitor_only"] as const;

export interface User {
  id: string;
  fullName: string;
  username: string;
  email: string;
  designation: string;
  department: string;
  role: Role;
  reportingAdminId: string | null;
  reportingAdminIds?: string[];
  reportingAdminAuthority?: ReportingAdminAuthority;
  reportingAdminAuthorities?: Record<string, ReportingAdminAuthority>;
  active: boolean;
  dailyVision: string | null;
  avatarColor: string;
  /** Optional profile photo (data URL or remote URL). */
  avatarUrl?: string | null;
  casualBalance: number;
  sickBalance: number;
  /** Optional/nullable work schedule & attendance policy fields. */
  shiftStartTime?: string | null;
  shiftEndTime?: string | null;
  fixedShift?: boolean;
  fixedShiftEnabled?: boolean;
  weekOffs?: string[] | null;
  workMode?: WorkMode;
  geoFenceMandatory?: boolean;
  geoFencingEnabled?: boolean;
  departmentHeadId?: string | null;
  isDepartmentHead?: boolean;
  lastLoginAt?: string | null;
  lastActiveAt?: string | null;
  livePresence?: UserLivePresenceSummary;
}

export interface UserLivePresenceSummary {
  isActive: boolean;
  isPunchedIn: boolean;
  hasRecentHeartbeat: boolean;
  statusLabel: string;
  hasCustomStatus: boolean;
  lastActiveAt: string | null;
}

export interface LeaderboardEntry {
  userId: string;
  fullName: string;
  username: string;
  designation: string;
  department: string;
  role: Role;
  avatarColor: string;
  avatarUrl?: string | null;
  departmentHeadId?: string | null;
  isDepartmentHead?: boolean;
  daysPresent: number;
  tasksDone: number;
  totalTasks: number;
  waitingApprovalCount?: number;
  totalActiveHours?: number;
  awardsCount: number;
  score: number;
}

export type AttendanceStatus =
  | "present"
  | "in_progress"
  | "late"
  | "absent"
  | "week_off"
  | "casual_leave"
  | "sick_leave"
  | "holiday";

export interface CompanyHoliday {
  id: string;
  name: string;
  date: string; // yyyy-MM-dd
  description?: string;
  mandatory?: boolean;
  createdAt?: string;
  createdBy?: string;
}

export type GeofenceStatus = "Inside Office" | "Out of Bounds" | "Bypassed";

export interface OfficeLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  enabled: boolean;
}

export interface OfficeGeofenceConfig {
  enabled: boolean;
  geoFencingEnabled?: boolean;
  fixedShiftEnabled?: boolean;
  officeName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  offices?: OfficeLocation[];
  shiftStartTime?: string; // "HH:mm"
  shiftEndTime?: string; // "HH:mm"
  lateCarryoverEnabled?: boolean;
  autoLogoutEnabled?: boolean;
  autoLogoutGraceMinutes?: number;
  portalTimeZone?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface CompanySettingsConfig {
  geoFencingEnabled: boolean;
  fixedShiftEnabled: boolean;
  officeRadiusMeters?: number;
  shiftStartTime?: string;
  shiftEndTime?: string;
  portalTimeZone?: string;
  lateCarryoverEnabled?: boolean;
  autoLogoutEnabled?: boolean;
  autoLogoutGraceMinutes?: number;
  updatedAt?: string;
  updatedBy?: string | null;
}

export interface AttendanceRecord {
  id: string;
  userId: string;
  date: string; // yyyy-MM-dd
  punchIn: string | null; // ISO
  punchOut: string | null;
  punch_in_time?: string | null;
  punch_out_time?: string | null;
  punch_in_at?: string | null;
  punch_out_at?: string | null;
  hours: number;
  status?: AttendanceStatus;
  punchInLatitude?: number | null;
  punchInLongitude?: number | null;
  punchInDistanceMeters?: number | null;
  geofenceStatus?: GeofenceStatus;
  matchedOfficeId?: string;
  matchedOfficeName?: string;
  lateMinutes?: number;
  requiredLogoutAt?: string | null;
  autoLoggedOut?: boolean;
  autoLogoutAt?: string | null;
}

export interface ActivePunchIn {
  id: string;
  date: string;
  punchIn: string;
  elapsedMs: number;
  workMode: WorkMode;
  matchedOfficeName: string | null;
  geofenceStatus: GeofenceStatus | null;
  lateMinutes: number;
  requiredLogoutAt: string | null;
  record: AttendanceRecord;
  punch_in_time?: string;
  punch_in_at?: string;
  elapsed_seconds?: number;
  work_mode?: WorkMode;
  office_name?: string | null;
  late_minutes?: number;
  required_logout_at?: string | null;
}

export type TaskStatus =
  | "pending"
  | "assigned"
  | "in_progress"
  | "waiting_for_approval"
  | "submitted"
  | "revision_requested"
  | "rejected"
  | "approved"
  | "completed";

export type Priority = "low" | "medium" | "high" | "urgent";
export type ProofType = "image" | "file" | "link" | "any";

export type TaskProofStatus = "pending" | "approved" | "rejected" | "revision_requested";

export interface TaskProof {
  id: string;
  type: "image" | "file" | "link" | "text";
  value: string;
  url?: string;
  fileName?: string;
  note: string;
  submittedAt: string;
  status?: TaskProofStatus;
}

export interface TaskComment {
  id: string;
  authorId: string;
  body: string;
  at: string;
}

export type TaskCadence = "today" | "weekly" | "monthly" | "quarterly";

export type TaskWeeklyAction = "done" | "resumed" | "rework";

export interface Task {
  id: string;
  title: string;
  description: string;
  assigneeId: string;
  assignedById: string;
  priority: Priority;
  status: TaskStatus;
  cadence: TaskCadence;
  startDate: string;
  dueDate: string;
  requiredProof: ProofType;
  proofs: TaskProof[];
  comments: TaskComment[];
  completedAt?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  weeklyAction?: TaskWeeklyAction | null;
  plannedDate?: string | null;
}

export function normalizeTaskStatusKey(status?: string | null): string {
  return String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

export function isTaskCompletedStatus(status?: string | null): boolean {
  const norm = normalizeTaskStatusKey(status);
  return norm === "completed" || norm === "approved";
}

export function isTaskWaitingForApprovalStatus(status?: string | null): boolean {
  const norm = normalizeTaskStatusKey(status);
  return norm === "waiting_for_approval" || norm === "waiting_approval" || norm === "submitted";
}

export function isTaskPendingStatus(status?: string | null): boolean {
  const norm = normalizeTaskStatusKey(status);
  return norm === "pending" || norm === "assigned";
}

export function hasValidTaskProof(proofs?: ReadonlyArray<Partial<TaskProof>> | null): boolean {
  if (!Array.isArray(proofs) || proofs.length === 0) return false;
  return proofs.some((p) => {
    if (!p || typeof p !== "object") return false;
    const val = typeof p.value === "string" ? p.value.trim() : "";
    const url = typeof p.url === "string" ? p.url.trim() : "";
    const note = typeof p.note === "string" ? p.note.trim() : "";
    return Boolean(val || url || note);
  });
}

export function formatTaskStatusLabel(status?: string | null): string {
  const norm = normalizeTaskStatusKey(status);
  if (norm === "completed" || norm === "approved") return "Completed";
  if (norm === "waiting_for_approval" || norm === "waiting_approval" || norm === "submitted") {
    return "Waiting for Approval";
  }
  if (norm === "pending" || norm === "assigned") return "Pending";
  if (norm === "in_progress") return "In Progress";
  if (norm === "revision_requested") return "Changes Requested";
  if (norm === "rejected") return "Rejected";
  if (norm === "overdue") return "Overdue";
  return norm
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export interface EodReport {
  id: string;
  userId: string;
  date: string; // yyyy-MM-dd
  worked: string; // what they worked on
  completed: string; // what they finished
  blockers: string;
  hours: number;
  taskIds: string[];
  submittedAt: string;
  status?: "submitted" | "still_working";
  autoLoggedOut?: boolean;
}

export interface PendingPreviousEod {
  required: boolean;
  missingDate: string | null;
  punchInTime: string | null;
  punchOutTime?: string | null;
  autoLoggedOut: boolean;
  hours?: number;
}

export type LeaveType = "casual" | "sick";
export type LeaveStatus = "pending" | "approved" | "rejected";

export interface LeaveRequest {
  id: string;
  userId: string;
  type: LeaveType;
  startDate: string;
  endDate: string;
  halfDay: boolean;
  reason: string;
  status: LeaveStatus;
  adminComment: string;
  emergencyContact?: string | undefined;
  createdAt: string;
}

export interface LeadDataset {
  id: string;
  name: string;
  description: string;
  source: string;
  uploadedById: string;
  uploadedAt: string;
  visibility: "public" | "private";
  locked: boolean;
  records: number;
  tags: string[];
}

export type MessageAttachmentKind = "image" | "video" | "audio" | "pdf" | "document" | "other";

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  kind: MessageAttachmentKind;
  ext?: string | undefined;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  at: string;
  readBy: string[];
  attachment?: MessageAttachment | null;
}

export interface Conversation {
  id: string;
  name: string;
  kind: "direct" | "group" | "announcement";
  participantIds: string[];
  topic?: string | null;
  createdBy?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export type TicketStatus =
  "created" | "open" | "in_progress" | "waiting_employee" | "completed" | "closed";

export type TicketCategory = "platform" | "hr" | "work" | "it" | "payroll" | "other";

export interface TicketComment {
  id: string;
  authorId: string;
  body: string;
  at: string;
  internal: boolean;
}

export interface Ticket {
  id: string;
  code: string;
  subject: string;
  category: TicketCategory;
  description: string;
  priority: Priority;
  status: TicketStatus;
  createdById: string;
  ownerId: string | null;
  createdAt: string;
  comments: TicketComment[];
}

export type AwardType =
  | "Employee of the Month"
  | "Star Employee"
  | "Most Improved"
  | "Team Player"
  | "Best Attendance"
  | "Highest Task Completion"
  | "Client Champion"
  | "Innovation Award";

export interface RecognitionAward {
  id: string;
  userId: string;
  type: AwardType | string;
  period: string;
  reason: string;
  nominatedById: string;
  quote?: string | undefined;
  featured: boolean;
}

export type NotificationEventType =
  | "punch_in"
  | "punch_out"
  | "task_created"
  | "task_submitted"
  | "eod_submitted"
  | "message"
  | "reminder"
  | "meeting_invite"
  | "meeting_reminder"
  | "auto_logout"
  | "other";

export interface AppNotification {
  id: string;
  userId: string;
  title: string;
  body: string;
  at: string;
  read: boolean;
  href?: string | undefined;
  eventType?: NotificationEventType | undefined;
}

export interface AuditLog {
  id: string;
  actorId: string;
  action: string;
  detail: string;
  at: string;
}

export type Perm =
  | "manage_users"
  | "manage_admins"
  | "approve_leave"
  | "upload_leads"
  | "view_all_tickets"
  | "view_reports"
  | "view_all_eod"
  | "manage_recognition"
  | "manage_holidays"
  | "system_settings";

export interface MonthlyReview {
  id: string;
  userId: string;
  monthKey: string; // e.g. "2026-11"
  submittedAt: string;
  tasksCompletedSummary: string;
  hits: string;
  misses: string;
  futureTargets: string;
  employeeRequirements: string;
}

export type VaultCategory = "Passwords" | "Secrets" | "Credentials" | "Small Text";
export type VaultVisibility = "close" | "open";

export interface VaultItem {
  id: string;
  title: string;
  category: VaultCategory;
  creatorId: string;
  recipientId: string | null;
  sharedWithUserIds?: string[];
  passcode?: string | null;
  username?: string;
  secretValue?: string;
  url?: string;
  notes?: string;
  visibility: VaultVisibility;
  passwordProtected: boolean;
  encryptedPayload: string;
  iv: string;
  salt: string;
  checkedByRecipient: boolean;
  createdAt: string;
  unlockedAt?: string | null;
}

export interface UserPresence {
  userId: string;
  status: string;
  isCustomStatus: boolean;
  availableFor: string;
  isCustomAvailability: boolean;
  availableFrom: string | null;
  availableUntil: string | null;
  updatedAt: string;
}

export interface Battalion {
  id: string;
  name: string;
  description: string;
  createdBy: string;
  memberIds: string[];
  createdAt: string;
}

export interface BattalionMember {
  id: string;
  fullName: string;
  username: string;
  designation: string;
  department: string;
  role: Role;
  avatarColor: string;
  avatarUrl?: string | null;
  presence: UserPresence | null;
}

export interface PopulatedBattalion {
  id: string;
  name: string;
  description: string;
  createdBy: string;
  memberIds: string[];
  createdAt: string;
  members: BattalionMember[];
}

export interface MomActionItem {
  id: string;
  task: string;
  owner: string;
  deadline: string;
  status: "Open" | "In Progress" | "Completed";
}

export interface MomOverlayElement {
  id: string;
  kind: "stamp" | "signature";
  assetId: string;
  label: string;
  url: string;
  xPct: number;
  yPct: number;
  widthPct: number;
  rotation: number;
  opacity: number;
}

export interface MomBrandAsset {
  id: string;
  kind: "letterhead" | "stamp" | "signature";
  name: string;
  url: string;
  mimeType: string;
  uploadedBy: string;
  uploadedAt: string;
  letterheadMode?: "header" | "fullpage";
  isDefault?: boolean;
}

export interface MomDocument {
  id: string;
  title: string;
  meetingDate: string;
  meetingTime?: string;
  location?: string;
  department?: string;
  sourceType: "recording" | "upload" | "manual";
  sourceFileName?: string;
  detectedLanguage?: string;
  participants: string[];
  contentHtml: string;
  actionItems: MomActionItem[];
  verbatimTranscript?: string;
  letterheadEnabled: boolean;
  letterheadAssetId: string | null;
  letterheadMode?: "header" | "fullpage";
  overlays: MomOverlayElement[];
  visibility: "private" | "team" | "selected";
  sharedWithIds: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingInviteRecord {
  id: string;
  meetingId: string;
  userId: string;
  inviteNotified: boolean;
  inviteNotifiedAt: string | null;
  reminder15mSent: boolean;
  reminder15mSentAt: string | null;
  createdAt: string;
}

export interface ScheduledMeeting {
  id: string;
  name: string;
  topic: string;
  timeSlot: string;
  place: string;
  meetingLink: string;
  scheduledAt: string;
  scheduledDate: string;
  scheduledTime: string;
  organizerId: string;
  invitedMemberIds: string[];
  reminder15mSent: boolean;
  reminder15mSentAt: string | null;
  createdAt: string;
  updatedAt: string;
  invites?: MeetingInviteRecord[];
}

export type BrandFontFamily =
  "Inter" | "Roboto" | "Open Sans" | "Poppins" | "Lato" | "Nunito" | "Raleway" | "Montserrat";

export interface PortalBrandingConfig {
  logoUrl: string | null;
  organisationName: string;
  tagline: string;
  primaryColor: string;
  accentColor: string;
  fontFamily: BrandFontFamily;
  updatedAt?: string;
  updatedBy?: string;
}

export interface AppState {
  users: User[];
  attendance: AttendanceRecord[];
  tasks: Task[];
  leaves: LeaveRequest[];
  leads: LeadDataset[];
  conversations: Conversation[];
  messages: Message[];
  tickets: Ticket[];
  awards: RecognitionAward[];
  notifications: AppNotification[];
  audit: AuditLog[];
  eodReports: EodReport[];
  holidays: CompanyHoliday[];
  monthlyReviews: MonthlyReview[];
  vaultItems: VaultItem[];
  officeGeofence?: OfficeGeofenceConfig;
  companySettings?: CompanySettingsConfig;
  branding?: PortalBrandingConfig;
  userPresence?: Record<string, UserPresence>;
  livePresenceByUserId?: Record<string, UserLivePresenceSummary>;
  leaderboard?: LeaderboardEntry[];
  battalions?: Battalion[];
  momDocuments?: MomDocument[];
  momBrandAssets?: MomBrandAsset[];
  ticketSeq: number;
  sessionUserId: string | null;
  /** Super Admin controls exactly what Admins can see and do. */
  adminPerms: Perm[];
}
