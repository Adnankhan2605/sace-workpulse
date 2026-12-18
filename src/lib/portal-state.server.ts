import { z } from "zod";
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
  formatDateKeyInZone,
  getConfiguredOffices,
  isFixedShiftEnabled,
  isGeoFencingEnabled,
  resolvePortalTimeZone,
} from "./geofence.ts";
import { getUserReportingAdminIds, isMonitorOnlyForViewer } from "./reporting.ts";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "./eod-helpers.ts";
import { isPresenceExpired } from "./battalion.ts";
import {
  toSafeDate,
  toSafeDateKey,
  toSafeDateOrNow,
  toSafeIsoString,
  toSafeIsoStringOrNow,
} from "./date-utils.ts";
import type { ModulePermissionsMap } from "./permissions.ts";
import {
  isTaskCompletedStatus,
  isTaskWaitingForApprovalStatus,
  type AppNotification,
  type AppState,
  type AttendanceRecord,
  type AttendanceStatus,
  type AuditLog,
  type CompanyHoliday,
  type CompanySettingsConfig,
  type Conversation,
  type EodReport,
  type GeofenceStatus,
  type LeadDataset,
  type LeaderboardEntry,
  type LeaveRequest,
  type Message,
  type MonthlyReview,
  type OfficeGeofenceConfig,
  type PendingPreviousEod,
  type Perm,
  type PortalBrandingConfig,
  type RecognitionAward,
  type Task,
  type TaskProof,
  type TaskProofStatus,
  type Ticket,
  type TicketCategory,
  type TicketStatus,
  type User,
  type UserLivePresenceSummary,
  type UserPresence,
  type VaultCategory,
  type VaultItem,
  type VaultVisibility,
} from "./types.ts";

export const PORTAL_STATE_ID = "current_state";

const SAFE_PROOF_DATA_URI_RE =
  /^data:(image\/(png|jpeg|jpg|webp|gif)|application\/(pdf|msword|vnd\.openxmlformats-officedocument\.[a-z0-9.-]+|vnd\.ms-excel|zip|x-zip-compressed|octet-stream)|text\/(plain|csv));base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeProofDataUri(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 8_000_000) return false;
  if (isSafeImageSrc(trimmed)) return true;
  return SAFE_PROOF_DATA_URI_RE.test(trimmed);
}

export const TaskProofSchema = z
  .object({
    id: z.string().min(1).max(128),
    type: z.enum(["image", "file", "link", "text"]).catch("text"),
    value: z.string().max(8_000_000).optional().default(""),
    url: z.string().max(8_000_000).optional(),
    fileName: z.string().max(500).optional(),
    note: z.string().max(4000).optional().default(""),
    submittedAt: z
      .string()
      .max(64)
      .optional()
      .default(() => new Date().toISOString()),
    status: z
      .enum(["pending", "approved", "rejected", "revision_requested"])
      .optional()
      .default("pending"),
  })
  .passthrough()
  .transform((p) => {
    const resolvedVal = (p.value || p.url || "").trim();
    const resolvedUrl = (p.url || p.value || "").trim();
    return {
      id: p.id,
      type: p.type,
      value: resolvedVal,
      url: resolvedUrl,
      ...(p.fileName ? { fileName: p.fileName } : {}),
      note: p.note ?? "",
      submittedAt: p.submittedAt || new Date().toISOString(),
      status: (p.status ?? "pending") as TaskProofStatus,
    };
  })
  .refine(
    (p) => {
      if (!p.value) return false;
      if (p.value.startsWith("data:")) return isSafeProofDataUri(p.value);
      return true;
    },
    { message: "Invalid proof file encoding or unsupported data URI." },
  );

export const TaskItemSchema = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(500),
    description: z.string().max(10_000).optional().default(""),
    assigneeId: z.string().max(128).optional().default(""),
    assignedById: z.string().max(128).optional().default(""),
    creatorId: z.string().max(128).optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).catch("medium"),
    status: z
      .enum([
        "pending",
        "assigned",
        "in_progress",
        "waiting_for_approval",
        "submitted",
        "revision_requested",
        "rejected",
        "approved",
        "completed",
      ])
      .catch("assigned"),
    cadence: z.enum(["today", "weekly", "monthly", "quarterly"]).catch("today"),
    startDate: z.string().max(64).optional().default(""),
    dueDate: z.string().max(64),
    requiredProof: z.enum(["image", "file", "link", "any"]).catch("any"),
    proofs: z
      .array(TaskProofSchema)
      .max(50)
      .optional()
      .default([])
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
    comments: z.array(z.any()).max(500).optional().default([]),
    completedAt: z.string().max(64).nullable().optional(),
    approvedBy: z.string().max(128).nullable().optional(),
    approvedAt: z.string().max(64).nullable().optional(),
    weeklyAction: z.enum(["done", "resumed", "rework"]).nullable().optional(),
    plannedDate: z.string().max(64).nullable().optional(),
  })
  .passthrough();

function normalizeTaskProofList(rawProofs: unknown): TaskProof[] {
  if (!Array.isArray(rawProofs)) return [];
  const out: TaskProof[] = [];
  for (const item of rawProofs) {
    if (!item || typeof item !== "object") continue;
    const p = item as Partial<TaskProof>;
    const rawValue = (
      typeof p.value === "string" ? p.value : typeof p.url === "string" ? p.url : ""
    ).trim();
    if (!rawValue) continue;
    const rawType =
      p.type === "image" || p.type === "file" || p.type === "link" || p.type === "text"
        ? p.type
        : rawValue.startsWith("data:image/")
          ? "image"
          : rawValue.startsWith("data:")
            ? "file"
            : rawValue.startsWith("http://") || rawValue.startsWith("https://")
              ? "link"
              : "text";
    const rawStatus: TaskProofStatus =
      p.status === "approved" ||
      p.status === "rejected" ||
      p.status === "revision_requested" ||
      p.status === "pending"
        ? p.status
        : "pending";
    out.push({
      id: typeof p.id === "string" && p.id.trim() ? p.id.trim() : `p-${out.length + 1}`,
      type: rawType,
      value: rawValue,
      url: typeof p.url === "string" && p.url.trim() ? p.url.trim() : rawValue,
      ...(typeof p.fileName === "string" && p.fileName.trim()
        ? { fileName: p.fileName.trim() }
        : {}),
      note: typeof p.note === "string" ? p.note : "",
      submittedAt:
        typeof p.submittedAt === "string" && p.submittedAt.trim()
          ? p.submittedAt
          : new Date().toISOString(),
      status: rawStatus,
    });
  }
  return out;
}

export function normalizeTaskStatusValue(
  rawStatus: unknown,
  completedAt?: string | null,
): Task["status"] {
  const norm = String(rawStatus ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (norm === "waiting_for_approval" || norm === "waiting_approval" || norm === "submitted") {
    return "waiting_for_approval";
  }
  if (
    norm === "pending" ||
    norm === "assigned" ||
    norm === "in_progress" ||
    norm === "revision_requested" ||
    norm === "rejected" ||
    norm === "approved" ||
    norm === "completed"
  ) {
    return norm;
  }
  if (norm === "done" || norm === "complete") {
    return "completed";
  }
  return completedAt ? "completed" : "assigned";
}

function hasValidServerTaskProof(proofs: unknown): boolean {
  if (!Array.isArray(proofs) || proofs.length === 0) return false;
  return proofs.some((p) => {
    if (!p || typeof p !== "object") return false;
    const item = p as Partial<TaskProof>;
    const val = typeof item.value === "string" ? item.value.trim() : "";
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const note = typeof item.note === "string" ? item.note.trim() : "";
    return Boolean(val || url || note);
  });
}

export function pgRowToTask(row: {
  id: string;
  title: string;
  description: string;
  assigneeId: string;
  assignedById: string;
  priority: string;
  status: string;
  cadence: string;
  startDate: string;
  dueDate: string;
  requiredProof: string;
  proofs: unknown;
  comments: unknown;
  completedAt: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  weeklyAction: string | null;
  plannedDate: string | null;
}): Task {
  const validPriority =
    row.priority === "low" ||
    row.priority === "medium" ||
    row.priority === "high" ||
    row.priority === "urgent"
      ? row.priority
      : "medium";
  const validStatus = normalizeTaskStatusValue(row.status, row.completedAt);
  const validCadence =
    row.cadence === "today" ||
    row.cadence === "weekly" ||
    row.cadence === "monthly" ||
    row.cadence === "quarterly"
      ? row.cadence
      : "today";
  const validProof =
    row.requiredProof === "image" ||
    row.requiredProof === "file" ||
    row.requiredProof === "link" ||
    row.requiredProof === "any"
      ? row.requiredProof
      : "any";
  const validWeeklyAction =
    row.weeklyAction === "done" || row.weeklyAction === "resumed" || row.weeklyAction === "rework"
      ? row.weeklyAction
      : null;

  const isClosed = validStatus === "completed" || validStatus === "approved";

  return {
    id: row.id,
    title: row.title,
    description: row.description ?? "",
    assigneeId: row.assigneeId,
    assignedById: row.assignedById,
    priority: validPriority,
    status: validStatus,
    cadence: validCadence,
    startDate: row.startDate || row.dueDate || "",
    dueDate: row.dueDate,
    requiredProof: validProof,
    proofs: normalizeTaskProofList(row.proofs),
    comments: Array.isArray(row.comments) ? (row.comments as Task["comments"]) : [],
    ...(isClosed && row.completedAt ? { completedAt: row.completedAt } : {}),
    ...(isClosed && row.approvedBy ? { approvedBy: row.approvedBy } : {}),
    ...(isClosed && row.approvedAt ? { approvedAt: row.approvedAt } : {}),
    ...(validWeeklyAction ? { weeklyAction: validWeeklyAction } : {}),
    plannedDate: row.plannedDate ?? row.dueDate,
  };
}

export function taskToPgValues(task: Task) {
  const due = (task.dueDate || task.startDate || new Date().toISOString().slice(0, 10)).trim();
  const start = (task.startDate || due).trim();
  const normalizedStatus = normalizeTaskStatusValue(task.status, task.completedAt);
  const isDoneOrApproved = normalizedStatus === "completed" || normalizedStatus === "approved";
  const resolvedCompletedAt = isDoneOrApproved
    ? task.completedAt || new Date().toISOString()
    : null;
  const resolvedApprovedBy = isDoneOrApproved ? task.approvedBy || null : null;
  const resolvedApprovedAt = isDoneOrApproved ? task.approvedAt || null : null;
  const resolvedWeeklyAction = isDoneOrApproved
    ? (task.weeklyAction ?? "done")
    : (task.weeklyAction ?? null);

  return {
    id: String(task.id).trim(),
    title: String(task.title).trim(),
    description: typeof task.description === "string" ? task.description : "",
    assigneeId: String(task.assigneeId).trim(),
    assignedById: String(task.assignedById).trim(),
    priority: task.priority || "medium",
    status: normalizedStatus,
    cadence: task.cadence || "today",
    startDate: start,
    dueDate: due,
    requiredProof: task.requiredProof || "any",
    proofs: normalizeTaskProofList(task.proofs),
    comments: Array.isArray(task.comments) ? task.comments : [],
    completedAt: resolvedCompletedAt,
    approvedBy: resolvedApprovedBy,
    approvedAt: resolvedApprovedAt,
    weeklyAction: resolvedWeeklyAction,
    plannedDate: task.plannedDate ?? due,
  };
}

export async function upsertTasksToPostgresTable(tasksToSave: Task[]): Promise<void> {
  if (!Array.isArray(tasksToSave) || tasksToSave.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const t of tasksToSave) {
    if (!t || typeof t.id !== "string" || !t.id.trim() || !t.title?.trim()) continue;
    const vals = taskToPgValues(t);
    await db
      .insert(schema.tasks)
      .values(vals)
      .onConflictDoUpdate({
        target: schema.tasks.id,
        set: {
          title: vals.title,
          description: vals.description,
          assigneeId: vals.assigneeId,
          assignedById: vals.assignedById,
          priority: vals.priority,
          status: vals.status,
          cadence: vals.cadence,
          startDate: vals.startDate,
          dueDate: vals.dueDate,
          requiredProof: vals.requiredProof,
          proofs: vals.proofs,
          comments: vals.comments,
          completedAt: vals.completedAt,
          approvedBy: vals.approvedBy,
          approvedAt: vals.approvedAt,
          weeklyAction: vals.weeklyAction,
          plannedDate: vals.plannedDate,
        },
      });
  }
}

export async function loadAuthoritativeTasksFromPostgres(
  legacyPortalStateTasks?: Task[] | null,
): Promise<Task[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.tasks).orderBy(desc(schema.tasks.createdAt));
  const pgTasks = pgRows.map(pgRowToTask);
  const pgIdSet = new Set(pgTasks.map((t) => t.id));

  const missingLegacy: Task[] = [];
  if (Array.isArray(legacyPortalStateTasks)) {
    for (const legacyTask of legacyPortalStateTasks) {
      if (
        legacyTask &&
        typeof legacyTask.id === "string" &&
        legacyTask.id.trim() &&
        typeof legacyTask.title === "string" &&
        legacyTask.title.trim() &&
        !pgIdSet.has(legacyTask.id)
      ) {
        pgIdSet.add(legacyTask.id);
        missingLegacy.push(legacyTask);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      for (const legacyTask of missingLegacy) {
        const vals = taskToPgValues(legacyTask);
        await db.insert(schema.tasks).values(vals).onConflictDoNothing({ target: schema.tasks.id });
      }
    } catch (backfillErr) {
      console.error(
        "[Workpulse Tasks] Legacy backfill into PostgreSQL tasks table error:",
        backfillErr,
      );
    }
    return [...pgTasks, ...missingLegacy];
  }

  return pgTasks;
}

export async function migratePortalTasksToTable(): Promise<void> {
  try {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");

    const stateRows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);

    const current = stateRows[0]?.data as Partial<AppState> | undefined;
    const legacyTasks = Array.isArray(current?.tasks) ? current.tasks : [];
    if (legacyTasks.length === 0) return;

    for (const t of legacyTasks) {
      if (!t || typeof t.id !== "string" || !t.id.trim() || !t.title?.trim()) continue;
      const vals = taskToPgValues(t);
      await db.insert(schema.tasks).values(vals).onConflictDoNothing({ target: schema.tasks.id });
    }
  } catch (err) {
    console.error("[Workpulse Tasks] Startup migration to PostgreSQL tasks table failed:", err);
  }
}

export function pgRowToVaultItem(row: {
  id: string;
  companyId?: string | null;
  title: string;
  category: string;
  username?: string | null;
  secretValue?: string | null;
  url?: string | null;
  notes?: string | null;
  passcode?: string | null;
  sharedWithUserIds?: unknown;
  creatorId?: string | null;
  createdBy?: string | null;
  recipientId: string | null;
  visibility: string;
  passwordProtected: boolean;
  encryptedPayload: string;
  iv: string;
  salt: string;
  checkedByRecipient: boolean;
  createdAt: string;
  unlockedAt: string | null;
}): VaultItem {
  const validCategory: VaultCategory =
    row.category === "Passwords" ||
    row.category === "Secrets" ||
    row.category === "Credentials" ||
    row.category === "Small Text"
      ? row.category
      : "Small Text";
  const validVisibility: VaultVisibility =
    row.visibility === "open" || row.visibility === "all" ? "open" : "close";
  const creator = (row.creatorId || row.createdBy || "").trim();
  const rawShared = Array.isArray(row.sharedWithUserIds)
    ? row.sharedWithUserIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const cleanRecipient = row.recipientId && row.recipientId.trim() ? row.recipientId.trim() : null;
  const sharedWithUserIds = Array.from(
    new Set([...rawShared.map((x) => x.trim()), ...(cleanRecipient ? [cleanRecipient] : [])]),
  );
  return {
    id: row.id,
    title: row.title,
    category: validCategory,
    creatorId: creator,
    recipientId: cleanRecipient ?? sharedWithUserIds[0] ?? null,
    sharedWithUserIds,
    visibility: validVisibility,
    passwordProtected: Boolean(row.passwordProtected),
    encryptedPayload: row.encryptedPayload ?? "",
    iv: row.iv ?? "",
    salt: row.salt ?? "",
    checkedByRecipient: Boolean(row.checkedByRecipient),
    createdAt: toSafeIsoStringOrNow(row.createdAt),
    unlockedAt: row.unlockedAt ? toSafeIsoString(row.unlockedAt) : null,
  };
}

export function vaultItemToPgValues(
  v: VaultItem & {
    companyId?: string;
    username?: string;
    secretValue?: string;
    url?: string;
    notes?: string;
    passcode?: string | null;
    sharedWithUserIds?: string[];
    createdBy?: string;
  },
) {
  const creator = String(v.creatorId || v.createdBy || "").trim();
  const rawShared = Array.isArray(v.sharedWithUserIds)
    ? v.sharedWithUserIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const cleanRecipient =
    v.recipientId && String(v.recipientId).trim() ? String(v.recipientId).trim() : null;
  const sharedWithUserIds = Array.from(
    new Set([...rawShared.map((x) => x.trim()), ...(cleanRecipient ? [cleanRecipient] : [])]),
  ).filter((uid) => uid !== creator);
  return {
    id: String(v.id).trim(),
    companyId: String(v.companyId || "sace").trim(),
    title: String(v.title).trim(),
    category: v.category || "Small Text",
    username: typeof v.username === "string" ? v.username : "",
    secretValue: typeof v.secretValue === "string" ? v.secretValue : "",
    url: typeof v.url === "string" ? v.url : "",
    notes: typeof v.notes === "string" ? v.notes : "",
    passcode: typeof v.passcode === "string" && v.passcode.trim().length > 0 ? v.passcode : null,
    sharedWithUserIds,
    creatorId: creator,
    createdBy: creator,
    recipientId: cleanRecipient ?? sharedWithUserIds[0] ?? null,
    visibility: v.visibility === "open" ? "open" : "close",
    passwordProtected: Boolean(v.passwordProtected),
    encryptedPayload: String(v.encryptedPayload ?? ""),
    iv: String(v.iv ?? ""),
    salt: String(v.salt ?? ""),
    checkedByRecipient: Boolean(v.checkedByRecipient),
    createdAt: toSafeIsoStringOrNow(v.createdAt),
    unlockedAt: v.unlockedAt ? toSafeIsoString(v.unlockedAt) : null,
  };
}

export async function upsertVaultItemsToPostgresTable(items: VaultItem[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const v of items) {
    if (!v || typeof v.id !== "string" || !v.id.trim() || !v.title?.trim()) continue;
    const vals = vaultItemToPgValues(v);
    await db
      .insert(schema.vaultItems)
      .values(vals)
      .onConflictDoNothing({ target: schema.vaultItems.id });
  }
}

export async function loadAuthoritativeVaultItemsFromPostgres(
  legacyItems?: VaultItem[] | null,
): Promise<VaultItem[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db
    .select()
    .from(schema.vaultItems)
    .orderBy(desc(schema.vaultItems.createdAt));
  const pgItems = pgRows.map(pgRowToVaultItem);
  const pgIdSet = new Set(pgItems.map((v) => v.id));

  const missingLegacy: VaultItem[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.title === "string" &&
        item.title.trim() &&
        !pgIdSet.has(item.id)
      ) {
        pgIdSet.add(item.id);
        missingLegacy.push(item);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      await upsertVaultItemsToPostgresTable(missingLegacy);
    } catch (err) {
      console.error("[Workpulse Vault] Legacy backfill error:", err);
    }
    return [...pgItems, ...missingLegacy];
  }
  return pgItems;
}

export function pgRowToLead(row: {
  id: string;
  companyId?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  companyName?: string | null;
  description: string;
  source: string;
  status?: string | null;
  value?: string | number | null;
  assignedTo?: string | null;
  notes?: string | null;
  uploadedById?: string | null;
  createdBy?: string | null;
  uploadedAt?: string | null;
  createdAt?: string | Date | null;
  visibility: string;
  locked: boolean;
  records: number;
  tags: unknown;
}): LeadDataset {
  const safeUploadedAt = toSafeDateKey(row.uploadedAt || row.createdAt);
  return {
    id: row.id,
    name: row.name,
    description: row.description || row.notes || "",
    source: row.source ?? "",
    uploadedById: (row.uploadedById || row.createdBy || "").trim(),
    uploadedAt: safeUploadedAt,
    visibility: row.visibility === "private" ? "private" : "public",
    locked: Boolean(row.locked),
    records: typeof row.records === "number" ? row.records : Number(row.records) || 0,
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string") : [],
  };
}

export function leadToPgValues(
  l: LeadDataset & {
    companyId?: string;
    email?: string;
    phone?: string;
    companyName?: string;
    status?: string;
    value?: number | string;
    assignedTo?: string | null;
    notes?: string;
    createdBy?: string;
    createdAt?: string | Date | null;
  },
) {
  const uploader = String(l.uploadedById || l.createdBy || "").trim();
  const uploadedDate = toSafeDateKey(l.uploadedAt);
  const desc = typeof l.description === "string" ? l.description : (l.notes ?? "");
  return {
    id: String(l.id).trim(),
    companyId: String(l.companyId || "sace").trim(),
    name: String(l.name).trim(),
    email: typeof l.email === "string" ? l.email : "",
    phone: typeof l.phone === "string" ? l.phone : "",
    companyName: typeof l.companyName === "string" ? l.companyName : "",
    description: desc,
    source: typeof l.source === "string" ? l.source : "",
    status: typeof l.status === "string" && l.status.trim() ? l.status.trim() : "New",
    value: String(Number(l.value ?? l.records ?? 0) || 0),
    assignedTo: l.assignedTo ? String(l.assignedTo).trim() : null,
    notes: typeof l.notes === "string" ? l.notes : desc,
    uploadedById: uploader,
    createdBy: uploader,
    uploadedAt: uploadedDate,
    createdAt: toSafeDateOrNow(l.createdAt),
    visibility: l.visibility === "private" ? "private" : "public",
    locked: Boolean(l.locked),
    records: typeof l.records === "number" ? Math.max(0, Math.trunc(l.records)) : 0,
    tags: Array.isArray(l.tags) ? l.tags : [],
  };
}

export async function upsertLeadsToPostgresTable(items: LeadDataset[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const l of items) {
    if (!l || typeof l.id !== "string" || !l.id.trim() || !l.name?.trim()) continue;
    const vals = leadToPgValues(l);
    await db
      .insert(schema.leads)
      .values(vals)
      .onConflictDoUpdate({
        target: schema.leads.id,
        set: {
          companyId: vals.companyId,
          name: vals.name,
          email: vals.email,
          phone: vals.phone,
          companyName: vals.companyName,
          description: vals.description,
          source: vals.source,
          status: vals.status,
          value: vals.value,
          assignedTo: vals.assignedTo,
          notes: vals.notes,
          uploadedById: vals.uploadedById,
          createdBy: vals.createdBy,
          uploadedAt: vals.uploadedAt,
          visibility: vals.visibility,
          locked: vals.locked,
          records: vals.records,
          tags: vals.tags,
        },
      });
  }
}

export async function loadAuthoritativeLeadsFromPostgres(
  legacyItems?: LeadDataset[] | null,
): Promise<LeadDataset[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.leads).orderBy(desc(schema.leads.uploadedAt));
  const pgItems = pgRows.map(pgRowToLead);
  const pgIdSet = new Set(pgItems.map((l) => l.id));

  const missingLegacy: LeadDataset[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.name === "string" &&
        item.name.trim() &&
        !pgIdSet.has(item.id)
      ) {
        pgIdSet.add(item.id);
        missingLegacy.push(item);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      await upsertLeadsToPostgresTable(missingLegacy);
    } catch (err) {
      console.error("[Workpulse Leads] Legacy backfill error:", err);
    }
    return [...pgItems, ...missingLegacy];
  }
  return pgItems;
}

export function pgRowToTicket(row: {
  id: string;
  companyId?: string | null;
  code: string;
  subject: string;
  category: string;
  description: string;
  priority: string;
  status: string;
  attachments?: unknown;
  createdById?: string | null;
  createdBy?: string | null;
  ownerId: string | null;
  assignedTo?: string | null;
  createdAt: string | Date | null;
  updatedAt?: string | Date | null;
  comments: unknown;
}): Ticket {
  const catLower = (row.category || "").toLowerCase();
  const validCategory: TicketCategory =
    catLower === "platform" ||
    catLower === "hr" ||
    catLower === "work" ||
    catLower === "it" ||
    catLower === "payroll" ||
    catLower === "other"
      ? (catLower as TicketCategory)
      : "platform";
  const prioLower = (row.priority || "").toLowerCase();
  const validPriority =
    prioLower === "low" || prioLower === "medium" || prioLower === "high" || prioLower === "urgent"
      ? (prioLower as Ticket["priority"])
      : "medium";
  const statusLower = (row.status || "").toLowerCase();
  const validStatus: TicketStatus =
    statusLower === "created" ||
    statusLower === "open" ||
    statusLower === "in_progress" ||
    statusLower === "waiting_employee" ||
    statusLower === "completed" ||
    statusLower === "closed"
      ? (statusLower as TicketStatus)
      : "open";
  const creator = (row.createdById || row.createdBy || "").trim();
  const owner = row.ownerId ?? row.assignedTo ?? null;
  const rawCreated = typeof row.createdAt === "string" ? row.createdAt.trim() : "";
  const normalizedCreatedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawCreated)
    ? rawCreated
    : (toSafeIsoString(row.createdAt) ??
      toSafeIsoString(row.updatedAt) ??
      new Date().toISOString());
  const normalizedComments: Ticket["comments"] = Array.isArray(row.comments)
    ? row.comments
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
        .map((c) => ({
          id: String(c.id ?? ""),
          authorId: String(c.authorId ?? ""),
          body: String(c.body ?? ""),
          at: toSafeIsoStringOrNow(c.at),
          internal: Boolean(c.internal),
        }))
    : [];
  return {
    id: row.id,
    code: row.code || `TCK-${row.id.slice(-4).toUpperCase()}`,
    subject: row.subject,
    category: validCategory,
    description: row.description ?? "",
    priority: validPriority,
    status: validStatus,
    createdById: creator,
    ownerId: owner,
    createdAt: normalizedCreatedAt,
    comments: normalizedComments,
  };
}

export function ticketToPgValues(
  t: Ticket & {
    companyId?: string;
    attachments?: unknown[];
    createdBy?: string;
    assignedTo?: string | null;
    updatedAt?: string | Date | null;
  },
) {
  const creator = String(t.createdById || t.createdBy || "").trim();
  const owner = t.ownerId
    ? String(t.ownerId).trim()
    : t.assignedTo
      ? String(t.assignedTo).trim()
      : null;
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const rawCreated = typeof t.createdAt === "string" ? t.createdAt.trim() : "";
  const safeCreatedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawCreated)
    ? rawCreated
    : (toSafeIsoString(t.createdAt) ?? nowIso);
  const safeComments = Array.isArray(t.comments)
    ? t.comments.map((c) => ({
        ...c,
        at: toSafeIsoStringOrNow(c?.at),
      }))
    : [];
  return {
    id: String(t.id).trim(),
    companyId: String(t.companyId || "sace").trim(),
    code: String(t.code || `TCK-${Date.now().toString().slice(-4)}`).trim(),
    subject: String(t.subject).trim(),
    category: t.category || "platform",
    description: typeof t.description === "string" ? t.description : "",
    priority: t.priority || "medium",
    status: t.status || "open",
    attachments: Array.isArray(t.attachments) ? t.attachments : [],
    createdById: creator,
    createdBy: creator,
    ownerId: owner,
    assignedTo: owner,
    createdAt: safeCreatedAt,
    updatedAt: toSafeDateOrNow(t.updatedAt ?? nowDate),
    comments: safeComments,
  };
}

export async function upsertTicketsToPostgresTable(items: Ticket[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const t of items) {
    if (!t || typeof t.id !== "string" || !t.id.trim() || !t.subject?.trim()) continue;
    const vals = ticketToPgValues(t);
    const updateSet = {
      companyId: vals.companyId,
      code: vals.code,
      subject: vals.subject,
      category: vals.category,
      description: vals.description,
      priority: vals.priority,
      status: vals.status,
      attachments: vals.attachments,
      createdById: vals.createdById,
      createdBy: vals.createdBy,
      ownerId: vals.ownerId,
      assignedTo: vals.assignedTo,
      createdAt: vals.createdAt,
      updatedAt: vals.updatedAt,
      comments: vals.comments,
    };
    await Promise.all([
      db.insert(schema.supportTickets).values(vals).onConflictDoUpdate({
        target: schema.supportTickets.id,
        set: updateSet,
      }),
      db.insert(schema.tickets).values(vals).onConflictDoUpdate({
        target: schema.tickets.id,
        set: updateSet,
      }),
    ]);
  }
}

export async function loadAuthoritativeTicketsFromPostgres(
  legacyItems?: Ticket[] | null,
): Promise<Ticket[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const supportRows = await db
    .select()
    .from(schema.supportTickets)
    .orderBy(desc(schema.supportTickets.createdAt))
    .catch(() => []);
  const ticketRows = await db
    .select()
    .from(schema.tickets)
    .orderBy(desc(schema.tickets.createdAt))
    .catch(() => []);

  const byId = new Map<string, Ticket>();
  for (const row of supportRows) {
    const t = pgRowToTicket(row);
    byId.set(t.id, t);
  }
  const missingInSupportTable: Ticket[] = [];
  for (const row of ticketRows) {
    const t = pgRowToTicket(row);
    if (!byId.has(t.id)) {
      byId.set(t.id, t);
      missingInSupportTable.push(t);
    }
  }

  const missingLegacy: Ticket[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.subject === "string" &&
        item.subject.trim() &&
        !byId.has(item.id)
      ) {
        byId.set(item.id, item);
        missingLegacy.push(item);
      }
    }
  }

  const toBackfill = [...missingInSupportTable, ...missingLegacy];
  if (toBackfill.length > 0) {
    try {
      await upsertTicketsToPostgresTable(toBackfill);
    } catch (err) {
      console.error("[Workpulse Tickets] Legacy backfill error:", err);
    }
  }
  return Array.from(byId.values());
}

export function pgRowToAttendance(
  row: typeof import("../db/schema.ts").attendance.$inferSelect,
): AttendanceRecord {
  const validStatus: AttendanceStatus | undefined =
    row.status === "present" ||
    row.status === "in_progress" ||
    row.status === "late" ||
    row.status === "absent" ||
    row.status === "week_off" ||
    row.status === "casual_leave" ||
    row.status === "sick_leave" ||
    row.status === "holiday"
      ? row.status
      : undefined;
  const validGeoStatus: GeofenceStatus | undefined =
    row.geofenceStatus === "Inside Office" ||
    row.geofenceStatus === "Out of Bounds" ||
    row.geofenceStatus === "Bypassed"
      ? row.geofenceStatus
      : undefined;

  const rawPunchIn = row.punchIn ?? null;
  const rawPunchOut = row.punchOut ?? null;
  const rawAutoLogoutAt = row.autoLogoutAt ?? null;
  const effectiveOut = rawPunchOut ?? rawAutoLogoutAt ?? null;

  const normalizedDate =
    rawPunchIn && rawPunchIn.includes("T") && !Number.isNaN(Date.parse(rawPunchIn))
      ? formatDateKeyInZone(new Date(rawPunchIn), "Asia/Kolkata")
      : (!row.date || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) &&
          effectiveOut &&
          effectiveOut.includes("T") &&
          !Number.isNaN(Date.parse(effectiveOut))
        ? formatDateKeyInZone(new Date(effectiveOut), "Asia/Kolkata")
        : row.date;

  let computedHours = Number(row.hours ?? 0) || 0;
  if (
    computedHours <= 0 &&
    rawPunchIn &&
    effectiveOut &&
    rawPunchIn.includes("T") &&
    effectiveOut.includes("T")
  ) {
    const inMs = Date.parse(rawPunchIn);
    const outMs = Date.parse(effectiveOut);
    if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs) {
      computedHours = Math.round(((outMs - inMs) / 3_600_000) * 100) / 100;
    }
  }

  const hasActivity =
    Boolean(rawPunchIn) || Boolean(effectiveOut) || Boolean(row.autoLoggedOut) || computedHours > 0;
  let resolvedStatus = validStatus;
  if (hasActivity && (!resolvedStatus || resolvedStatus === "absent")) {
    resolvedStatus =
      computedHours >= 9 || (Boolean(rawPunchIn) && (row.lateMinutes ?? 0) <= 0)
        ? "present"
        : "late";
  } else if (
    hasActivity &&
    (resolvedStatus === "late" || resolvedStatus === "in_progress") &&
    computedHours >= 9
  ) {
    resolvedStatus = "present";
  }

  return {
    id: row.id,
    userId: row.userId,
    date: normalizedDate,
    punchIn: rawPunchIn,
    punchOut: effectiveOut,
    punch_in_time: rawPunchIn,
    punch_out_time: effectiveOut,
    punch_in_at: rawPunchIn,
    punch_out_at: effectiveOut,
    hours: computedHours,
    ...(resolvedStatus ? { status: resolvedStatus } : {}),
    punchInLatitude:
      row.punchInLatitude !== null && row.punchInLatitude !== undefined
        ? Number(row.punchInLatitude)
        : null,
    punchInLongitude:
      row.punchInLongitude !== null && row.punchInLongitude !== undefined
        ? Number(row.punchInLongitude)
        : null,
    punchInDistanceMeters:
      row.punchInDistanceMeters !== null && row.punchInDistanceMeters !== undefined
        ? Number(row.punchInDistanceMeters)
        : null,
    ...(validGeoStatus ? { geofenceStatus: validGeoStatus } : {}),
    ...(row.matchedOfficeId ? { matchedOfficeId: row.matchedOfficeId } : {}),
    ...(row.matchedOfficeName ? { matchedOfficeName: row.matchedOfficeName } : {}),
    ...(typeof row.lateMinutes === "number" ? { lateMinutes: row.lateMinutes } : {}),
    requiredLogoutAt: row.requiredLogoutAt ?? null,
    ...(typeof row.autoLoggedOut === "boolean" ? { autoLoggedOut: row.autoLoggedOut } : {}),
    autoLogoutAt: rawAutoLogoutAt,
  };
}

export function attendanceToPgValues(a: AttendanceRecord) {
  const effectivePunchIn = a.punchIn ?? a.punch_in_time ?? null;
  const effectivePunchOut = a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt ?? null;
  const effectiveDate =
    effectivePunchIn &&
    effectivePunchIn.includes("T") &&
    !Number.isNaN(Date.parse(effectivePunchIn))
      ? formatDateKeyInZone(new Date(effectivePunchIn), "Asia/Kolkata")
      : String(a.date).trim();
  const effectiveHours = Number(a.hours ?? 0) || 0;
  const hasActivity =
    Boolean(effectivePunchIn) ||
    Boolean(effectivePunchOut) ||
    Boolean(a.autoLoggedOut) ||
    effectiveHours > 0;
  let effectiveStatus = a.status ?? null;
  if (hasActivity && (!effectiveStatus || effectiveStatus === "absent")) {
    effectiveStatus =
      effectiveHours >= 9 || (Boolean(effectivePunchIn) && (a.lateMinutes ?? 0) <= 0)
        ? "present"
        : "late";
  } else if (
    hasActivity &&
    (effectiveStatus === "late" || effectiveStatus === "in_progress") &&
    effectiveHours >= 9
  ) {
    effectiveStatus = "present";
  }

  return {
    id: String(a.id).trim(),
    userId: String(a.userId).trim(),
    date: effectiveDate,
    punchIn: effectivePunchIn,
    punchOut: effectivePunchOut,
    hours: String(effectiveHours),
    status: effectiveStatus,
    punchInLatitude:
      typeof a.punchInLatitude === "number" && Number.isFinite(a.punchInLatitude)
        ? String(a.punchInLatitude)
        : null,
    punchInLongitude:
      typeof a.punchInLongitude === "number" && Number.isFinite(a.punchInLongitude)
        ? String(a.punchInLongitude)
        : null,
    punchInDistanceMeters:
      typeof a.punchInDistanceMeters === "number" && Number.isFinite(a.punchInDistanceMeters)
        ? String(a.punchInDistanceMeters)
        : null,
    geofenceStatus: a.geofenceStatus ?? null,
    matchedOfficeId: a.matchedOfficeId ?? null,
    matchedOfficeName: a.matchedOfficeName ?? null,
    lateMinutes: typeof a.lateMinutes === "number" ? Math.round(a.lateMinutes) : null,
    requiredLogoutAt: a.requiredLogoutAt ?? null,
    autoLoggedOut: typeof a.autoLoggedOut === "boolean" ? a.autoLoggedOut : null,
    autoLogoutAt: a.autoLogoutAt ?? null,
  };
}

export async function upsertAttendanceToPostgresTable(items: AttendanceRecord[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const a of items) {
    if (!a || typeof a.id !== "string" || !a.id.trim() || !a.userId?.trim() || !a.date?.trim()) {
      continue;
    }
    const vals = attendanceToPgValues(a);
    await db
      .insert(schema.attendance)
      .values(vals)
      .onConflictDoUpdate({
        target: schema.attendance.id,
        set: {
          userId: vals.userId,
          date: vals.date,
          punchIn: vals.punchIn,
          punchOut: vals.punchOut,
          hours: vals.hours,
          status: vals.status,
          punchInLatitude: vals.punchInLatitude,
          punchInLongitude: vals.punchInLongitude,
          punchInDistanceMeters: vals.punchInDistanceMeters,
          geofenceStatus: vals.geofenceStatus,
          matchedOfficeId: vals.matchedOfficeId,
          matchedOfficeName: vals.matchedOfficeName,
          lateMinutes: vals.lateMinutes,
          requiredLogoutAt: vals.requiredLogoutAt,
          autoLoggedOut: vals.autoLoggedOut,
          autoLogoutAt: vals.autoLogoutAt,
        },
      });
  }
}

function parseShiftDurationHoursFromText(text: string | null | undefined): number {
  if (!text) return 0;
  const match = /\((?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\)/i.exec(text);
  if (match && (match[1] || match[2])) {
    const hrs = Number(match[1] ?? 0) || 0;
    const mins = Number(match[2] ?? 0) || 0;
    const total = Math.round((hrs + mins / 60) * 100) / 100;
    if (total > 0 && total <= 24) return total;
  }
  const decMatch = /\b(\d+(?:\.\d+)?)\s*h\s+logged\b/i.exec(text);
  if (decMatch?.[1]) {
    const val = Number(decMatch[1]);
    if (Number.isFinite(val) && val > 0 && val <= 24) return val;
  }
  return 0;
}

export function reconcileAndRepairAttendanceRecords(params: {
  attendance: AttendanceRecord[];
  eodReports?: EodReport[] | null;
  notifications?: AppNotification[] | null;
  audit?: AuditLog[] | null;
  users?: User[] | null;
}): {
  records: AttendanceRecord[];
  repairedToUpsert: AttendanceRecord[];
} {
  const byUserDate = new Map<string, AttendanceRecord>();
  const repairedToUpsert = new Map<string, AttendanceRecord>();
  const userById = new Map<string, User>((params.users ?? []).map((u) => [u.id, u]));

  const scoreRecord = (rec: AttendanceRecord): number => {
    let score = 0;
    if (rec.punchIn ?? rec.punch_in_time) score += 40;
    if (rec.punchOut ?? rec.punch_out_time ?? rec.autoLogoutAt) score += 30;
    if (rec.autoLoggedOut) score += 15;
    if ((rec.hours ?? 0) > 0) score += 20 + Math.min(12, rec.hours);
    if (rec.status === "present") score += 10;
    else if (rec.status === "in_progress") score += 7;
    else if (rec.status === "late") score += 5;
    else if (rec.status === "absent") score -= 25;
    return score;
  };

  for (const raw of params.attendance ?? []) {
    if (!raw || !raw.id || !raw.userId || !raw.date) continue;
    const isFlexibleUser = !isFixedShiftEnabled(userById.get(raw.userId));
    const pIn = raw.punchIn ?? raw.punch_in_time ?? null;
    const pOut = raw.punchOut ?? raw.punch_out_time ?? raw.autoLogoutAt ?? null;
    const canonicalDate =
      pIn && pIn.includes("T") && !Number.isNaN(Date.parse(pIn))
        ? formatDateKeyInZone(new Date(pIn), "Asia/Kolkata")
        : (!raw.date || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) &&
            pOut &&
            pOut.includes("T") &&
            !Number.isNaN(Date.parse(pOut))
          ? formatDateKeyInZone(new Date(pOut), "Asia/Kolkata")
          : raw.date;

    let computedHours = Number(raw.hours ?? 0) || 0;
    if (computedHours <= 0 && pIn && pOut && pIn.includes("T") && pOut.includes("T")) {
      const inMs = Date.parse(pIn);
      const outMs = Date.parse(pOut);
      if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs) {
        computedHours = Math.round(((outMs - inMs) / 3_600_000) * 100) / 100;
      }
    }

    const hasActivity =
      Boolean(pIn) || Boolean(pOut) || Boolean(raw.autoLoggedOut) || computedHours > 0;
    let resolvedStatus = raw.status;
    if (isFlexibleUser && hasActivity) {
      resolvedStatus = computedHours >= 9 ? "present" : "in_progress";
    } else if (hasActivity && (!resolvedStatus || resolvedStatus === "absent")) {
      resolvedStatus =
        computedHours >= 9 || (Boolean(pIn) && (raw.lateMinutes ?? 0) <= 0) ? "present" : "late";
    } else if (
      hasActivity &&
      (resolvedStatus === "late" || resolvedStatus === "in_progress") &&
      computedHours >= 9
    ) {
      resolvedStatus = "present";
    }

    const normalizedLateMinutes = isFlexibleUser ? 0 : raw.lateMinutes;
    const normalizedRequiredLogoutAt = isFlexibleUser ? null : raw.requiredLogoutAt;

    const normalized: AttendanceRecord = {
      ...raw,
      date: canonicalDate,
      punchIn: pIn,
      punchOut: pOut,
      punch_in_time: pIn,
      punch_out_time: pOut,
      hours: computedHours,
      ...(typeof normalizedLateMinutes === "number" ? { lateMinutes: normalizedLateMinutes } : {}),
      ...(normalizedRequiredLogoutAt !== undefined
        ? { requiredLogoutAt: normalizedRequiredLogoutAt }
        : {}),
      ...(resolvedStatus ? { status: resolvedStatus } : {}),
    };

    if (
      normalized.date !== raw.date ||
      normalized.status !== raw.status ||
      normalized.hours !== (Number(raw.hours ?? 0) || 0) ||
      normalized.punchOut !== (raw.punchOut ?? null) ||
      (isFlexibleUser && ((raw.lateMinutes ?? 0) > 0 || raw.requiredLogoutAt !== null))
    ) {
      repairedToUpsert.set(normalized.id, normalized);
    }

    const key = `${normalized.userId}:${normalized.date}`;
    const existing = byUserDate.get(key);
    if (!existing) {
      byUserDate.set(key, normalized);
    } else {
      const winner = scoreRecord(normalized) >= scoreRecord(existing) ? normalized : existing;
      const loser = winner === normalized ? existing : normalized;
      const mergedPunchIn =
        winner.punchIn ?? winner.punch_in_time ?? loser.punchIn ?? loser.punch_in_time ?? null;
      const mergedPunchOut =
        winner.punchOut ??
        winner.punch_out_time ??
        winner.autoLogoutAt ??
        loser.punchOut ??
        loser.punch_out_time ??
        loser.autoLogoutAt ??
        null;
      const mergedHours = Math.max(winner.hours || 0, loser.hours || 0);
      const mergedAutoLoggedOut = Boolean(winner.autoLoggedOut || loser.autoLoggedOut);
      const mergedAutoLogoutAt = winner.autoLogoutAt ?? loser.autoLogoutAt ?? null;
      const mergedHasActivity =
        Boolean(mergedPunchIn) || Boolean(mergedPunchOut) || mergedAutoLoggedOut || mergedHours > 0;
      const mergedStatus: AttendanceStatus | undefined = mergedHasActivity
        ? isFlexibleUser
          ? mergedHours >= 9
            ? "present"
            : "in_progress"
          : mergedHours >= 9 ||
              winner.status === "present" ||
              loser.status === "present" ||
              (Boolean(mergedPunchIn) && (winner.lateMinutes ?? loser.lateMinutes ?? 0) <= 0)
            ? "present"
            : "late"
        : (winner.status ?? loser.status);

      const merged: AttendanceRecord = {
        ...loser,
        ...winner,
        id: winner.id,
        date: canonicalDate,
        punchIn: mergedPunchIn,
        punchOut: mergedPunchOut,
        punch_in_time: mergedPunchIn,
        punch_out_time: mergedPunchOut,
        hours: mergedHours,
        ...(isFlexibleUser ? { lateMinutes: 0, requiredLogoutAt: null } : {}),
        autoLoggedOut: mergedAutoLoggedOut,
        autoLogoutAt: mergedAutoLogoutAt,
        ...(mergedStatus ? { status: mergedStatus } : {}),
      };
      byUserDate.set(key, merged);
      repairedToUpsert.set(merged.id, merged);
    }
  }

  // Reconcile against EOD reports so any date with an EOD submission or auto-logout EOD has a valid non-absent attendance record
  for (const eod of params.eodReports ?? []) {
    if (!eod || !eod.userId) continue;
    const eodDate =
      eod.date && /^\d{4}-\d{2}-\d{2}$/.test(eod.date)
        ? eod.date
        : eod.submittedAt && !Number.isNaN(Date.parse(eod.submittedAt))
          ? formatDateKeyInZone(new Date(eod.submittedAt), "Asia/Kolkata")
          : null;
    if (!eodDate) continue;

    const key = `${eod.userId}:${eodDate}`;
    const existing = byUserDate.get(key);
    const eodHours = Number(eod.hours ?? 0) > 0 ? Number(eod.hours) : 9;

    if (!existing) {
      const resolvedOut =
        eod.submittedAt &&
        eod.submittedAt.includes("T") &&
        !Number.isNaN(Date.parse(eod.submittedAt)) &&
        formatDateKeyInZone(new Date(eod.submittedAt), "Asia/Kolkata") === eodDate
          ? eod.submittedAt
          : `${eodDate}T18:24:00.000Z`;
      const outDate = toSafeDate(resolvedOut);
      const resolvedIn = toSafeIsoStringOrNow(
        outDate ? outDate.getTime() - eodHours * 3_600_000 : null,
      );
      const synthesized: AttendanceRecord = {
        id: `att-eod-${eod.userId}-${eodDate}`,
        userId: eod.userId,
        date: eodDate,
        punchIn: resolvedIn,
        punchOut: resolvedOut,
        punch_in_time: resolvedIn,
        punch_out_time: resolvedOut,
        hours: eodHours,
        status: eodHours >= 9 ? "present" : "late",
        autoLoggedOut: Boolean(eod.autoLoggedOut),
        autoLogoutAt: eod.autoLoggedOut ? resolvedOut : null,
      };
      byUserDate.set(key, synthesized);
      repairedToUpsert.set(synthesized.id, synthesized);
    } else {
      const existingIn = existing.punchIn ?? existing.punch_in_time ?? null;
      const existingOut =
        existing.punchOut ?? existing.punch_out_time ?? existing.autoLogoutAt ?? null;
      const resolvedHours = Math.max(existing.hours || 0, eodHours);
      const resolvedOut =
        existingOut ??
        (eod.submittedAt &&
        eod.submittedAt.includes("T") &&
        !Number.isNaN(Date.parse(eod.submittedAt)) &&
        formatDateKeyInZone(new Date(eod.submittedAt), "Asia/Kolkata") === eodDate
          ? eod.submittedAt
          : `${eodDate}T18:24:00.000Z`);
      const resolvedOutDate = toSafeDate(resolvedOut);
      const resolvedIn =
        existingIn ??
        toSafeIsoStringOrNow(
          resolvedOutDate ? resolvedOutDate.getTime() - resolvedHours * 3_600_000 : null,
        );
      const isFlexibleUser = !isFixedShiftEnabled(userById.get(eod.userId));
      const resolvedStatus: AttendanceStatus = isFlexibleUser
        ? resolvedHours >= 9 || existing.status === "present"
          ? "present"
          : "in_progress"
        : resolvedHours >= 9 || existing.status === "present"
          ? "present"
          : "late";
      const needsRepair =
        !existingIn ||
        !existingOut ||
        (existing.hours ?? 0) <= 0 ||
        existing.status === "absent" ||
        !existing.status ||
        (existing.status === "late" && resolvedHours >= 9);

      if (needsRepair) {
        const repaired: AttendanceRecord = {
          ...existing,
          date: eodDate,
          punchIn: resolvedIn,
          punchOut: resolvedOut,
          punch_in_time: resolvedIn,
          punch_out_time: resolvedOut,
          hours: resolvedHours,
          status: resolvedStatus,
          autoLoggedOut: Boolean(existing.autoLoggedOut || eod.autoLoggedOut),
          autoLogoutAt: existing.autoLogoutAt ?? (eod.autoLoggedOut ? resolvedOut : null),
        };
        byUserDate.set(key, repaired);
        repairedToUpsert.set(repaired.id, repaired);
      }
    }
  }

  // Reconcile against Auto-Logout notifications and audit entries so any user who triggered
  // an Auto Logged Out alert (e.g., Imtiyaz Ahmed Raza at 11:54 PM, 9h 45m) is guaranteed a valid Present record
  const usersByName = new Map<string, User>();
  for (const u of params.users ?? []) {
    if (u?.fullName) {
      usersByName.set(u.fullName.trim().toLowerCase(), u);
    }
  }

  for (const notif of params.notifications ?? []) {
    if (!notif || !notif.at || Number.isNaN(Date.parse(notif.at))) continue;
    const titleMatch = /^Auto Logged Out:\s*(.+)$/i.exec((notif.title ?? "").trim());
    const bodyMatch = /^(.+?)\s+was auto-logged out at/i.exec((notif.body ?? "").trim());
    const empName = (titleMatch?.[1] ?? bodyMatch?.[1] ?? "").trim().toLowerCase();
    if (!empName) continue;
    const matchedUser = usersByName.get(empName);
    if (!matchedUser) continue;

    const istDate = formatDateKeyInZone(new Date(notif.at), "Asia/Kolkata");
    const parsedHours = parseShiftDurationHoursFromText(notif.body) || 9.75;
    const key = `${matchedUser.id}:${istDate}`;
    const existing = byUserDate.get(key);

    if (
      !existing ||
      !existing.punchIn ||
      (existing.hours ?? 0) <= 0 ||
      existing.status === "absent"
    ) {
      const outIso = existing?.punchOut ?? existing?.autoLogoutAt ?? notif.at;
      const hours = Math.max(existing?.hours ?? 0, parsedHours);
      const outDate = toSafeDate(outIso);
      const inIso =
        existing?.punchIn ??
        toSafeIsoStringOrNow(outDate ? outDate.getTime() - hours * 3_600_000 : null);
      const repaired: AttendanceRecord = {
        ...(existing ?? {}),
        id: existing?.id ?? `att-autologout-${matchedUser.id}-${istDate}`,
        userId: matchedUser.id,
        date: istDate,
        punchIn: inIso,
        punchOut: outIso,
        punch_in_time: inIso,
        punch_out_time: outIso,
        hours,
        status: hours >= 9 ? "present" : "late",
        autoLoggedOut: true,
        autoLogoutAt: outIso,
      };
      byUserDate.set(key, repaired);
      repairedToUpsert.set(repaired.id, repaired);
    }
  }

  for (const aud of params.audit ?? []) {
    if (!aud || !aud.actorId || !aud.at || Number.isNaN(Date.parse(aud.at))) continue;
    if (aud.action !== "auto_logged_out" && aud.action !== "punch_out_recorded") continue;
    const istDate = formatDateKeyInZone(new Date(aud.at), "Asia/Kolkata");
    const parsedHours =
      parseShiftDurationHoursFromText(aud.detail) || (aud.action === "auto_logged_out" ? 9.5 : 9);
    const key = `${aud.actorId}:${istDate}`;
    const existing = byUserDate.get(key);

    if (
      !existing ||
      !existing.punchIn ||
      (existing.hours ?? 0) <= 0 ||
      existing.status === "absent"
    ) {
      const outIso = existing?.punchOut ?? existing?.autoLogoutAt ?? aud.at;
      const hours = Math.max(existing?.hours ?? 0, parsedHours);
      const inIso =
        existing?.punchIn ?? new Date(Date.parse(outIso) - hours * 3_600_000).toISOString();
      const isAuto = Boolean(existing?.autoLoggedOut || aud.action === "auto_logged_out");
      const repaired: AttendanceRecord = {
        ...(existing ?? {}),
        id: existing?.id ?? `att-audit-${aud.actorId}-${istDate}`,
        userId: aud.actorId,
        date: istDate,
        punchIn: inIso,
        punchOut: outIso,
        punch_in_time: inIso,
        punch_out_time: outIso,
        hours,
        status: hours >= 9 ? "present" : "late",
        autoLoggedOut: isAuto,
        autoLogoutAt: isAuto ? outIso : (existing?.autoLogoutAt ?? null),
      };
      byUserDate.set(key, repaired);
      repairedToUpsert.set(repaired.id, repaired);
    }
  }

  return {
    records: Array.from(byUserDate.values()),
    repairedToUpsert: Array.from(repairedToUpsert.values()),
  };
}

export async function loadAuthoritativeAttendanceFromPostgres(
  legacyItems?: AttendanceRecord[] | null,
): Promise<AttendanceRecord[]> {
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.attendance);
  const pgItems = pgRows.map(pgRowToAttendance);
  const combined: AttendanceRecord[] = [...pgItems];

  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        !item ||
        typeof item.id !== "string" ||
        !item.id.trim() ||
        typeof item.userId !== "string" ||
        !item.userId.trim() ||
        typeof item.date !== "string" ||
        !item.date.trim()
      ) {
        continue;
      }
      combined.push(item);
    }
  }

  const { records, repairedToUpsert } = reconcileAndRepairAttendanceRecords({
    attendance: combined,
  });

  if (repairedToUpsert.length > 0) {
    try {
      await upsertAttendanceToPostgresTable(repairedToUpsert);
    } catch (err) {
      console.error("[Workpulse Attendance] Repair/backfill error:", err);
    }
  }
  return records;
}

export function pgRowToEodReport(
  row: typeof import("../db/schema.ts").eodReports.$inferSelect,
): EodReport {
  return {
    id: row.id,
    userId: row.userId,
    date: row.date,
    worked: row.worked ?? "",
    completed: row.completed ?? "",
    blockers: row.blockers ?? "",
    hours: Number(row.hours ?? 0) || 0,
    taskIds: Array.isArray(row.taskIds) ? (row.taskIds as string[]) : [],
    submittedAt: row.submittedAt || new Date().toISOString(),
    status: row.status === "still_working" ? "still_working" : "submitted",
    autoLoggedOut: Boolean(row.autoLoggedOut),
  };
}

export function eodReportToPgValues(eod: EodReport) {
  return {
    id: String(eod.id).trim(),
    userId: String(eod.userId).trim(),
    date: String(eod.date).trim(),
    worked: typeof eod.worked === "string" ? eod.worked : "",
    completed: typeof eod.completed === "string" ? eod.completed : "",
    blockers: typeof eod.blockers === "string" ? eod.blockers : "",
    hours: String(Number(eod.hours ?? 0) || 0),
    taskIds: Array.isArray(eod.taskIds) ? eod.taskIds : [],
    submittedAt: eod.submittedAt || new Date().toISOString(),
    status: eod.status === "still_working" ? "still_working" : "submitted",
    autoLoggedOut: Boolean(eod.autoLoggedOut),
  };
}

export async function upsertEodReportsToPostgresTable(items: EodReport[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const eod of items) {
    if (
      !eod ||
      typeof eod.id !== "string" ||
      !eod.id.trim() ||
      !eod.userId?.trim() ||
      !eod.date?.trim()
    ) {
      continue;
    }
    const vals = eodReportToPgValues(eod);
    await db
      .insert(schema.eodReports)
      .values(vals)
      .onConflictDoUpdate({
        target: schema.eodReports.id,
        set: {
          userId: vals.userId,
          date: vals.date,
          worked: vals.worked,
          completed: vals.completed,
          blockers: vals.blockers,
          hours: vals.hours,
          taskIds: vals.taskIds,
          submittedAt: vals.submittedAt,
          status: vals.status,
          autoLoggedOut: vals.autoLoggedOut,
        },
      });
  }
}

export async function loadAuthoritativeEodReportsFromPostgres(
  legacyItems?: EodReport[] | null,
): Promise<EodReport[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db
    .select()
    .from(schema.eodReports)
    .orderBy(desc(schema.eodReports.submittedAt))
    .catch(() => []);
  const pgItems = pgRows.map(pgRowToEodReport);
  const byId = new Map<string, EodReport>(pgItems.map((r) => [r.id, r]));
  const byUserDate = new Map<string, EodReport>();
  for (const r of pgItems) {
    const key = `${r.userId}:${r.date}`;
    const prev = byUserDate.get(key);
    if (!prev || (prev.autoLoggedOut && !r.autoLoggedOut)) {
      byUserDate.set(key, r);
    }
  }

  const toUpsert: EodReport[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        !item ||
        typeof item.id !== "string" ||
        !item.id.trim() ||
        typeof item.userId !== "string" ||
        !item.userId.trim() ||
        typeof item.date !== "string" ||
        !item.date.trim()
      ) {
        continue;
      }
      const key = `${item.userId}:${item.date}`;
      const existingById = byId.get(item.id);
      const existingByDate = byUserDate.get(key);
      if (!existingById && !existingByDate) {
        byId.set(item.id, item);
        byUserDate.set(key, item);
        toUpsert.push(item);
      } else if (
        existingByDate &&
        (existingByDate.autoLoggedOut || existingByDate.status === "still_working") &&
        item.autoLoggedOut !== true &&
        item.status !== "still_working" &&
        (item.worked?.trim() || item.completed?.trim())
      ) {
        const upgraded: EodReport = {
          ...item,
          id: existingByDate.id,
          status: "submitted",
          autoLoggedOut: false,
        };
        byId.set(upgraded.id, upgraded);
        byUserDate.set(key, upgraded);
        toUpsert.push(upgraded);
      }
    }
  }

  if (toUpsert.length > 0) {
    try {
      await upsertEodReportsToPostgresTable(toUpsert);
    } catch (err) {
      console.error("[Workpulse EOD] Legacy backfill error:", err);
    }
  }

  return Array.from(byUserDate.values()).sort((a, b) =>
    (b.submittedAt || b.date).localeCompare(a.submittedAt || a.date),
  );
}

export function computePendingPreviousEodForUser(params: {
  userId: string;
  role: User["role"];
  attendance: AttendanceRecord[];
  eodReports: EodReport[];
  todayIst?: string;
}): PendingPreviousEod {
  const todayIst = params.todayIst || formatDateKeyInZone(new Date(), "Asia/Kolkata");
  const priorByDate = new Map<string, AttendanceRecord>();

  for (const rec of params.attendance ?? []) {
    if (!rec || rec.userId !== params.userId) continue;
    if (
      rec.status === "week_off" ||
      rec.status === "absent" ||
      rec.status === "casual_leave" ||
      rec.status === "sick_leave" ||
      rec.status === "holiday"
    ) {
      continue;
    }
    const pIn = rec.punchIn ?? rec.punch_in_time ?? null;
    if (!pIn) continue;
    const pInIstKey = formatDateKeyInZone(new Date(pIn), "Asia/Kolkata");
    const recDate = rec.date && /^\d{4}-\d{2}-\d{2}$/.test(rec.date) ? rec.date : pInIstKey;
    if (!recDate || recDate >= todayIst) continue;

    const existing = priorByDate.get(recDate);
    if (!existing) {
      priorByDate.set(recDate, { ...rec, date: recDate, punchIn: pIn, punch_in_time: pIn });
    } else {
      const existingIn = existing.punchIn ?? existing.punch_in_time ?? "";
      if (pIn > existingIn || rec.autoLoggedOut) {
        priorByDate.set(recDate, { ...rec, date: recDate, punchIn: pIn, punch_in_time: pIn });
      }
    }
  }

  const priorShifts = Array.from(priorByDate.values()).sort((a, b) => b.date.localeCompare(a.date));

  if (priorShifts.length === 0) {
    return {
      required: false,
      missingDate: null,
      punchInTime: null,
      punchOutTime: null,
      autoLoggedOut: false,
      hours: 0,
    };
  }

  const hasValidSubmittedEod = (shiftDate: string): boolean => {
    return (params.eodReports ?? []).some(
      (r) =>
        r &&
        r.userId === params.userId &&
        r.date === shiftDate &&
        r.autoLoggedOut !== true &&
        r.status !== "still_working" &&
        Boolean((r.worked && r.worked.trim()) || (r.completed && r.completed.trim())),
    );
  };

  let targetShift: AttendanceRecord | undefined;
  const mostRecentPrior = priorShifts[0];
  if (mostRecentPrior && !hasValidSubmittedEod(mostRecentPrior.date)) {
    targetShift = mostRecentPrior;
  } else {
    targetShift = priorShifts.find((shift) => {
      if (hasValidSubmittedEod(shift.date)) return false;
      const matchingEod = (params.eodReports ?? []).find(
        (r) => r && r.userId === params.userId && r.date === shift.date,
      );
      const pOut = shift.punchOut ?? shift.punch_out_time ?? null;
      return Boolean(
        shift.autoLoggedOut ||
        !pOut ||
        matchingEod?.autoLoggedOut ||
        matchingEod?.status === "still_working",
      );
    });
  }

  if (!targetShift) {
    return {
      required: false,
      missingDate: null,
      punchInTime: null,
      punchOutTime: null,
      autoLoggedOut: false,
      hours: 0,
    };
  }

  const matchingEod = (params.eodReports ?? []).find(
    (r) => r && r.userId === params.userId && r.date === targetShift.date,
  );
  const pOut = targetShift.punchOut ?? targetShift.punch_out_time ?? null;
  const isAutoLoggedOut = Boolean(
    targetShift.autoLoggedOut ||
    !pOut ||
    matchingEod?.autoLoggedOut ||
    matchingEod?.status === "still_working",
  );

  return {
    required: params.role !== "super_admin",
    missingDate: targetShift.date,
    punchInTime: targetShift.punchIn ?? targetShift.punch_in_time ?? null,
    punchOutTime: pOut,
    autoLoggedOut: isAutoLoggedOut,
    hours:
      typeof targetShift.hours === "number" && targetShift.hours > 0
        ? targetShift.hours
        : typeof matchingEod?.hours === "number" && matchingEod.hours > 0
          ? matchingEod.hours
          : 9,
  };
}

export function pgRowToAward(
  row: typeof import("../db/schema.ts").awards.$inferSelect,
): RecognitionAward {
  return {
    id: row.id,
    userId: row.userId,
    type: row.type,
    period: row.period,
    reason: row.reason,
    nominatedById: row.nominatedById,
    ...(row.quote ? { quote: row.quote } : {}),
    featured: Boolean(row.featured),
  };
}

export async function upsertAwardsToPostgresTable(items: RecognitionAward[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const a of items) {
    if (!a || typeof a.id !== "string" || !a.id.trim() || !a.userId?.trim()) continue;
    await db
      .insert(schema.awards)
      .values({
        id: a.id.trim(),
        userId: a.userId.trim(),
        type: a.type || "Star Employee",
        period: a.period || "",
        reason: a.reason || "",
        nominatedById: a.nominatedById || "",
        quote: a.quote ?? null,
        featured: Boolean(a.featured),
      })
      .onConflictDoUpdate({
        target: schema.awards.id,
        set: {
          userId: a.userId.trim(),
          type: a.type || "Star Employee",
          period: a.period || "",
          reason: a.reason || "",
          nominatedById: a.nominatedById || "",
          quote: a.quote ?? null,
          featured: Boolean(a.featured),
        },
      });
  }
}

export async function loadAuthoritativeAwardsFromPostgres(
  legacyItems?: RecognitionAward[] | null,
): Promise<RecognitionAward[]> {
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.awards);
  const pgItems = pgRows.map(pgRowToAward);
  const pgIdSet = new Set(pgItems.map((a) => a.id));

  const missingLegacy: RecognitionAward[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.userId === "string" &&
        item.userId.trim() &&
        !pgIdSet.has(item.id)
      ) {
        pgIdSet.add(item.id);
        missingLegacy.push(item);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      await upsertAwardsToPostgresTable(missingLegacy);
    } catch (err) {
      console.error("[Workpulse Awards] Legacy backfill error:", err);
    }
    return [...pgItems, ...missingLegacy];
  }
  return pgItems;
}

export async function migratePortalEntitiesToTables(): Promise<void> {
  try {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");

    const stateRows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);

    const current = stateRows[0]?.data as Partial<AppState> | undefined;
    if (!current) return;

    await Promise.all([
      loadAuthoritativeVaultItemsFromPostgres(current.vaultItems),
      loadAuthoritativeLeadsFromPostgres(current.leads),
      loadAuthoritativeTicketsFromPostgres(current.tickets),
      loadAuthoritativeAttendanceFromPostgres(current.attendance),
      loadAuthoritativeEodReportsFromPostgres(current.eodReports),
      loadAuthoritativeAwardsFromPostgres(current.awards),
    ]);
  } catch (err) {
    console.error("[Workpulse Migration] Startup migration of portal entities failed:", err);
  }
}

export const SaveStateSchema = z.object({
  state: z.object({
    attendance: z.array(z.custom<AttendanceRecord>()).max(20_000).optional().default([]),
    tasks: z.array(TaskItemSchema).max(10_000).optional().default([]),
    leaves: z.array(z.custom<LeaveRequest>()).max(10_000).optional().default([]),
    leads: z.array(z.custom<LeadDataset>()).max(5000).optional().default([]),
    conversations: z.array(z.custom<Conversation>()).max(2000).optional().default([]),
    messages: z.array(z.custom<Message>()).max(30_000).optional().default([]),
    tickets: z.array(z.custom<Ticket>()).max(10_000).optional().default([]),
    awards: z.array(z.custom<RecognitionAward>()).max(5000).optional().default([]),
    notifications: z.array(z.custom<AppNotification>()).max(20_000).optional().default([]),
    audit: z.array(z.custom<AuditLog>()).max(20_000).optional().default([]),
    eodReports: z.array(z.custom<EodReport>()).max(20_000).optional().default([]),
    holidays: z.array(z.custom<CompanyHoliday>()).max(1000).optional().default([]),
    monthlyReviews: z.array(z.custom<MonthlyReview>()).max(10_000).optional().default([]),
    vaultItems: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            title: z.string().min(1).max(240),
            category: z
              .enum(["Passwords", "Secrets", "Credentials", "Small Text"])
              .catch("Small Text"),
            creatorId: z.string().min(1).max(128),
            recipientId: z.string().max(128).nullable().optional().default(null),
            visibility: z.enum(["close", "open"]).catch("close"),
            passwordProtected: z.boolean().optional().default(false),
            encryptedPayload: z.string().max(128_000),
            iv: z.string().max(512),
            salt: z.string().max(512),
            checkedByRecipient: z.boolean().optional().default(false),
            createdAt: z.string().max(64),
            unlockedAt: z.string().max(64).nullable().optional(),
          })
          .passthrough(),
      )
      .max(5000)
      .optional()
      .default([]),
    ticketSeq: z.number().int().min(0).max(10_000_000).optional().default(1000),
  }),
});

export const OfficeLocationSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  radiusMeters: z.number().finite().min(10).max(50_000),
  enabled: z.boolean(),
});

export const OfficeGeofenceSchema = z.object({
  enabled: z.boolean().optional(),
  geoFencingEnabled: z.boolean().optional(),
  fixedShiftEnabled: z.boolean().optional(),
  applyToAllUsers: z.boolean().optional(),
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
  autoLogoutEnabled: z.boolean().optional(),
  autoLogoutGraceMinutes: z.number().finite().min(0).max(480).optional(),
  portalTimeZone: z.string().trim().min(1).max(80).optional(),
});

export const CompanySettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  geoFencingEnabled: z.boolean().optional(),
  fixedShiftEnabled: z.boolean().optional(),
  applyToAllUsers: z.boolean().optional(),
  officeName: z.string().trim().min(1).max(120).optional(),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
  radiusMeters: z.number().finite().min(10).max(50_000).optional(),
  officeRadiusMeters: z.number().finite().min(10).max(50_000).optional(),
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
  autoLogoutEnabled: z.boolean().optional(),
  autoLogoutGraceMinutes: z.number().finite().min(0).max(480).optional(),
  portalTimeZone: z.string().trim().min(1).max(80).optional(),
});

export async function loadCompanySettingsFromPostgres(
  fallbackGeofence?: OfficeGeofenceConfig | null,
): Promise<CompanySettingsConfig> {
  const fallback: CompanySettingsConfig = {
    geoFencingEnabled: fallbackGeofence?.geoFencingEnabled ?? fallbackGeofence?.enabled ?? true,
    fixedShiftEnabled: fallbackGeofence?.fixedShiftEnabled ?? false,
    officeRadiusMeters: fallbackGeofence?.radiusMeters ?? DEFAULT_OFFICE_GEOFENCE.radiusMeters,
    shiftStartTime:
      fallbackGeofence?.shiftStartTime ?? DEFAULT_OFFICE_GEOFENCE.shiftStartTime ?? "09:30",
    shiftEndTime: fallbackGeofence?.shiftEndTime ?? DEFAULT_OFFICE_GEOFENCE.shiftEndTime ?? "18:30",
    portalTimeZone:
      fallbackGeofence?.portalTimeZone ?? DEFAULT_OFFICE_GEOFENCE.portalTimeZone ?? "Asia/Kolkata",
    lateCarryoverEnabled: fallbackGeofence?.lateCarryoverEnabled ?? true,
    autoLogoutEnabled: fallbackGeofence?.autoLogoutEnabled ?? true,
    autoLogoutGraceMinutes: fallbackGeofence?.autoLogoutGraceMinutes ?? 30,
    ...(fallbackGeofence?.updatedAt ? { updatedAt: fallbackGeofence.updatedAt } : {}),
    ...(fallbackGeofence?.updatedBy ? { updatedBy: fallbackGeofence.updatedBy } : {}),
  };
  try {
    const { hasPostgresConfig, db } = await import("../db/index.ts");
    if (!hasPostgresConfig()) return fallback;
    const { eq } = await import("drizzle-orm");
    const schema = await import("../db/schema.ts");
    const rows = await db
      .select()
      .from(schema.companySettings)
      .where(eq(schema.companySettings.id, "default"))
      .limit(1);
    const row = rows[0];
    if (!row) return fallback;
    return {
      geoFencingEnabled: Boolean(row.geoFencingEnabled),
      fixedShiftEnabled: Boolean(row.fixedShiftEnabled),
      officeRadiusMeters: row.officeRadiusMeters ?? fallback.officeRadiusMeters,
      shiftStartTime: row.shiftStartTime || fallback.shiftStartTime,
      shiftEndTime: row.shiftEndTime || fallback.shiftEndTime,
      portalTimeZone: row.portalTimeZone || fallback.portalTimeZone,
      lateCarryoverEnabled: row.lateCarryoverEnabled ?? fallback.lateCarryoverEnabled,
      autoLogoutEnabled: row.autoLogoutEnabled ?? fallback.autoLogoutEnabled,
      autoLogoutGraceMinutes: row.autoLogoutGraceMinutes ?? fallback.autoLogoutGraceMinutes,
      updatedAt: toSafeIsoString(row.updatedAt) ?? fallback.updatedAt,
      updatedBy: row.updatedBy ?? fallback.updatedBy ?? null,
    };
  } catch {
    return fallback;
  }
}

export function mergeOfficeGeofenceWithCompanySettings(
  rawGeofence: OfficeGeofenceConfig | undefined | null,
  companySettings: CompanySettingsConfig,
): OfficeGeofenceConfig {
  const base = rawGeofence ?? { ...DEFAULT_OFFICE_GEOFENCE };
  return {
    ...DEFAULT_OFFICE_GEOFENCE,
    ...base,
    enabled: companySettings.geoFencingEnabled,
    geoFencingEnabled: companySettings.geoFencingEnabled,
    fixedShiftEnabled: companySettings.fixedShiftEnabled,
    shiftStartTime: companySettings.shiftStartTime ?? base.shiftStartTime ?? "09:30",
    shiftEndTime: companySettings.shiftEndTime ?? base.shiftEndTime ?? "18:30",
    portalTimeZone: companySettings.portalTimeZone ?? base.portalTimeZone ?? "Asia/Kolkata",
    lateCarryoverEnabled: companySettings.lateCarryoverEnabled ?? base.lateCarryoverEnabled ?? true,
    autoLogoutEnabled: companySettings.autoLogoutEnabled ?? base.autoLogoutEnabled ?? true,
    autoLogoutGraceMinutes:
      companySettings.autoLogoutGraceMinutes ?? base.autoLogoutGraceMinutes ?? 30,
  };
}

export const PunchInGeofenceSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(100_000).optional(),
  source: z.enum(["dashboard", "header", "attendance"]).optional(),
  clientDateKey: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export const PortalBrandingSchema = z.object({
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

const LIVE_HEARTBEAT_WINDOW_MS = 5 * 60 * 1000;

function isHiddenSystemAccount(u: Pick<User, "id" | "email" | "username">): boolean {
  const email = (u.email || "").trim().toLowerCase();
  const username = (u.username || "").trim().toLowerCase();
  return (
    u.id === "u-superadmin" || email === "superadmin@sace.com" || username === "superadmin@sace.com"
  );
}

function hasOpenAttendancePunch(a: AttendanceRecord): boolean {
  const punchInVal = a.punchIn ?? a.punch_in_time ?? a.punch_in_at ?? null;
  const punchOutVal = a.punchOut ?? a.punch_out_time ?? a.punch_out_at ?? a.autoLogoutAt ?? null;
  return Boolean(punchInVal) && !punchOutVal;
}

function hasCompletedAttendancePunch(a: AttendanceRecord): boolean {
  const punchOutVal = a.punchOut ?? a.punch_out_time ?? a.punch_out_at ?? a.autoLogoutAt ?? null;
  return Boolean(punchOutVal);
}

export function computeLivePresenceByUserId(
  allUsers: User[],
  allAttendance: AttendanceRecord[],
  userPresenceMap?: Record<string, UserPresence>,
  nowMs = Date.now(),
): Record<string, UserLivePresenceSummary> {
  const todayIstKey = formatDateKeyInZone(new Date(nowMs), "Asia/Kolkata");
  const result: Record<string, UserLivePresenceSummary> = {};

  for (const u of allUsers) {
    const todayRecords = allAttendance.filter((a) => a.userId === u.id && a.date === todayIstKey);
    const isPunchedIn = todayRecords.some(hasOpenAttendancePunch);
    const hasPunchedOutToday = !isPunchedIn && todayRecords.some(hasCompletedAttendancePunch);

    const lastActiveAt = toSafeIsoString(u.lastActiveAt);
    const lastActiveMs = lastActiveAt ? Date.parse(lastActiveAt) : Number.NaN;
    const hasRecentHeartbeat =
      Number.isFinite(lastActiveMs) &&
      lastActiveMs <= nowMs + 60_000 &&
      nowMs - lastActiveMs <= LIVE_HEARTBEAT_WINDOW_MS;

    // A user is Active if they currently have an open shift today OR an active session heartbeat
    // within the last 5 minutes (unless they have already punched out today without punching back in).
    const isActive = isPunchedIn || (!hasPunchedOutToday && hasRecentHeartbeat);

    const customPresence = userPresenceMap?.[u.id];
    const hasUnexpiredPresence = Boolean(
      customPresence?.status && !isPresenceExpired(customPresence, nowMs),
    );
    const customLabel =
      hasUnexpiredPresence && customPresence ? String(customPresence.status).trim() : "";
    const isNonDefaultCustomStatus = Boolean(
      customLabel && (customPresence?.isCustomStatus || customLabel !== "On Desk"),
    );

    const hasCustomStatus = isActive && isNonDefaultCustomStatus;
    const statusLabel = isActive ? (hasCustomStatus ? customLabel : "Active") : "Off Duty";

    result[u.id] = {
      isActive,
      isPunchedIn,
      hasRecentHeartbeat,
      statusLabel,
      hasCustomStatus,
      lastActiveAt,
    };
  }

  return result;
}

export function computeCompanyLeaderboardData(input: {
  allUsers: User[];
  allTasks: Task[];
  allAttendance: AttendanceRecord[];
  allAwards: RecognitionAward[];
  nowMs?: number;
}): LeaderboardEntry[] {
  const nowMs = input.nowMs ?? Date.now();
  const activeUsers = input.allUsers.filter((u) => u.active && !isHiddenSystemAccount(u));

  const entries: LeaderboardEntry[] = activeUsers.map((u) => {
    const presentDateSet = new Set<string>();
    let totalActiveHours = 0;

    for (const a of input.allAttendance) {
      if (a.userId !== u.id || !a.date) continue;
      const isNonWorking =
        a.status === "absent" ||
        a.status === "week_off" ||
        a.status === "casual_leave" ||
        a.status === "sick_leave" ||
        a.status === "holiday";
      const punchInVal = a.punchIn ?? a.punch_in_time ?? a.punch_in_at ?? null;
      const punchOutVal =
        a.punchOut ?? a.punch_out_time ?? a.punch_out_at ?? a.autoLogoutAt ?? null;
      const recordedHours = Number(a.hours);
      const hasPunchedIn =
        Boolean(punchInVal) ||
        a.status === "present" ||
        a.status === "late" ||
        (!isNonWorking && Number.isFinite(recordedHours) && recordedHours > 0);
      if (hasPunchedIn) {
        presentDateSet.add(a.date);
      }

      if (!isNonWorking) {
        if (Number.isFinite(recordedHours) && recordedHours > 0) {
          totalActiveHours += recordedHours;
        } else if (punchInVal && !punchOutVal) {
          const punchInMs = Date.parse(String(punchInVal));
          if (Number.isFinite(punchInMs) && nowMs > punchInMs) {
            totalActiveHours += Math.min(16, Math.max(0, (nowMs - punchInMs) / (1000 * 60 * 60)));
          }
        }
      }
    }

    const userTasks = input.allTasks.filter((t) => t.assigneeId === u.id);
    const tasksDone = userTasks.filter((t) => isTaskCompletedStatus(t.status)).length;
    const waitingApprovalCount = userTasks.filter((t) =>
      isTaskWaitingForApprovalStatus(t.status),
    ).length;
    const totalTasks = userTasks.length;
    const daysPresent = presentDateSet.size;
    const awardsCount = input.allAwards.filter((aw) => aw.userId === u.id).length;
    const score = tasksDone * 10 + daysPresent * 3 + awardsCount * 15;

    return {
      userId: u.id,
      fullName: u.fullName,
      username: u.username,
      designation: u.designation,
      department: u.department || "General",
      role: u.role,
      avatarColor: u.avatarColor,
      avatarUrl: u.avatarUrl ?? null,
      departmentHeadId: u.departmentHeadId ?? null,
      isDepartmentHead: Boolean(u.isDepartmentHead),
      daysPresent,
      tasksDone,
      totalTasks,
      waitingApprovalCount,
      totalActiveHours: Math.round(totalActiveHours * 100) / 100,
      awardsCount,
      score,
    };
  });

  entries.sort((a, b) => {
    if (b.tasksDone !== a.tasksDone) return b.tasksDone - a.tasksDone;
    if (b.daysPresent !== a.daysPresent) return b.daysPresent - a.daysPresent;
    const hoursDiff = (b.totalActiveHours ?? 0) - (a.totalActiveHours ?? 0);
    if (Math.abs(hoursDiff) > 0.001) return hoursDiff;
    if (b.score !== a.score) return b.score - a.score;
    return a.fullName.localeCompare(b.fullName);
  });

  return entries;
}

export function scopeStateForCaller(
  fullState: AppState,
  allUsers: User[],
  callerId: string,
  callerRole: User["role"],
  perms?: ModulePermissionsMap,
  livePresenceByUserId?: Record<string, UserLivePresenceSummary>,
  companyLeaderboard?: LeaderboardEntry[],
): AppState {
  const isSuperAdmin = callerRole === "super_admin";
  const isAdmin = callerRole === "admin";
  const isPrivileged = isSuperAdmin || isAdmin;

  const teamIds = new Set<string>([callerId]);
  if (isSuperAdmin || isAdmin) {
    for (const u of allUsers) teamIds.add(u.id);
  }

  const resolvedLivePresence =
    livePresenceByUserId ??
    computeLivePresenceByUserId(allUsers, fullState.attendance ?? [], fullState.userPresence);
  const resolvedLeaderboard =
    companyLeaderboard ??
    computeCompanyLeaderboardData({
      allUsers,
      allTasks: fullState.tasks ?? [],
      allAttendance: fullState.attendance ?? [],
      allAwards: fullState.awards ?? [],
    });

  const scopedUsers: User[] = allUsers.map((u) => ({
    id: u.id,
    fullName: u.fullName,
    username: u.username,
    email: u.email,
    designation: u.designation,
    department: u.department,
    role: u.role,
    reportingAdminId: u.reportingAdminId,
    reportingAdminIds: u.reportingAdminIds,
    reportingAdminAuthority: u.reportingAdminAuthority,
    reportingAdminAuthorities: u.reportingAdminAuthorities,
    active: u.active,
    dailyVision: u.dailyVision,
    avatarColor: u.avatarColor,
    avatarUrl: u.avatarUrl ?? null,
    casualBalance: isSuperAdmin || isAdmin || u.id === callerId ? u.casualBalance : 0,
    sickBalance: isSuperAdmin || isAdmin || u.id === callerId ? u.sickBalance : 0,
    shiftStartTime: u.shiftStartTime ?? null,
    shiftEndTime: u.shiftEndTime ?? null,
    fixedShift: isFixedShiftEnabled(u),
    fixedShiftEnabled: isFixedShiftEnabled(u),
    weekOffs: u.weekOffs ?? null,
    workMode: u.workMode ?? "WFO",
    geoFenceMandatory: u.geoFencingEnabled ?? u.geoFenceMandatory ?? true,
    geoFencingEnabled: u.geoFencingEnabled ?? u.geoFenceMandatory ?? true,
    departmentHeadId: u.departmentHeadId ?? null,
    isDepartmentHead: Boolean(u.isDepartmentHead),
    lastLoginAt: u.lastLoginAt ?? null,
    lastActiveAt: u.lastActiveAt ?? null,
    livePresence: resolvedLivePresence[u.id],
  }));

  const visibleConvs = (fullState.conversations ?? []).filter(
    (c) => c.kind === "announcement" || c.participantIds.includes(callerId),
  );
  const visibleConvIds = new Set(visibleConvs.map((c) => c.id));
  const visibleMessages = (fullState.messages ?? []).filter((m) =>
    visibleConvIds.has(m.conversationId),
  );

  const visibleVaultItems = (fullState.vaultItems ?? []).filter(
    (v) =>
      v.creatorId === callerId ||
      v.recipientId === callerId ||
      (v.sharedWithUserIds ?? []).includes(callerId) ||
      (v.visibility === "open" && !v.recipientId && (v.sharedWithUserIds ?? []).length === 0),
  );

  const visibleTickets = (fullState.tickets ?? [])
    .filter((t) => isPrivileged || t.createdById === callerId || t.ownerId === callerId)
    .map((t) => ({
      ...t,
      comments: isPrivileged ? (t.comments ?? []) : (t.comments ?? []).filter((c) => !c.internal),
    }));

  const visibleLeads = isPrivileged
    ? (fullState.leads ?? [])
    : (fullState.leads ?? []).filter(
        (l) => l.visibility === "public" || l.uploadedById === callerId,
      );

  const rawResult: AppState = {
    users: scopedUsers,
    livePresenceByUserId: resolvedLivePresence,
    leaderboard: resolvedLeaderboard,
    attendance: isPrivileged
      ? (fullState.attendance ?? [])
      : (fullState.attendance ?? []).filter((a) => teamIds.has(a.userId)),
    tasks: isPrivileged
      ? (fullState.tasks ?? [])
      : (fullState.tasks ?? []).filter(
          (t) => teamIds.has(t.assigneeId) || t.assignedById === callerId,
        ),
    leaves: isPrivileged
      ? (fullState.leaves ?? [])
      : (fullState.leaves ?? []).filter((l) => teamIds.has(l.userId)),
    leads: visibleLeads,
    conversations: visibleConvs,
    messages: visibleMessages,
    tickets: visibleTickets,
    awards: fullState.awards ?? [],
    notifications: (fullState.notifications ?? []).filter((n) => n.userId === callerId),
    audit: isSuperAdmin
      ? (fullState.audit ?? [])
      : isAdmin
        ? (fullState.audit ?? []).filter((a) => teamIds.has(a.actorId))
        : (fullState.audit ?? []).filter((a) => a.actorId === callerId),
    eodReports: isPrivileged
      ? (fullState.eodReports ?? [])
      : (fullState.eodReports ?? []).filter((e) => teamIds.has(e.userId)),
    holidays: fullState.holidays ?? [],
    monthlyReviews: isPrivileged
      ? (fullState.monthlyReviews ?? [])
      : (fullState.monthlyReviews ?? []).filter((r) => teamIds.has(r.userId)),
    vaultItems: visibleVaultItems,
    officeGeofence: fullState.officeGeofence ?? { ...DEFAULT_OFFICE_GEOFENCE },
    companySettings: fullState.companySettings,
    branding: fullState.branding ?? { ...DEFAULT_PORTAL_BRANDING },
    userPresence: fullState.userPresence ?? {},
    battalions: fullState.battalions ?? [],
    momDocuments: (fullState.momDocuments ?? []).filter(
      (doc) =>
        isPrivileged ||
        doc.createdBy === callerId ||
        doc.visibility === "team" ||
        (doc.visibility === "selected" && (doc.sharedWithIds ?? []).includes(callerId)),
    ),
    momBrandAssets: fullState.momBrandAssets ?? [],
    ticketSeq: fullState.ticketSeq ?? 1000,
    sessionUserId: callerId,
    adminPerms: isPrivileged ? (fullState.adminPerms ?? []) : [],
  };

  if (!isSuperAdmin && perms) {
    if (!perms.attendance?.view) rawResult.attendance = [];
    if (!perms.tasks?.view) {
      rawResult.tasks = [];
      rawResult.monthlyReviews = [];
    }
    if (!perms.eod?.view) rawResult.eodReports = [];
    if (!perms.leave?.view) rawResult.leaves = [];
    if (!perms.messages_tickets?.view) {
      rawResult.conversations = [];
      rawResult.messages = [];
      rawResult.tickets = [];
    }
    if (!perms.vault?.view) rawResult.vaultItems = [];
    if (!perms.audit?.view) rawResult.audit = [];
    if (!perms.dashboard?.view) {
      rawResult.leads = [];
      rawResult.leaderboard = [];
    }
  }

  return rawResult;
}

export async function loadScopedPortalStateForAuth(context: {
  userId: string;
  role: User["role"];
}) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, loadAuthoritativeUsersFromPostgres } =
    await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { listConversationsAndMessagesForUser } = await import("./messages.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, perms] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  const [pgChat, dbNotifRows] = await Promise.all([
    listConversationsAndMessagesForUser(context.userId).catch((err) => {
      console.error("[Workpulse Chat] Failed loading dedicated PG chat tables:", err);
      return null;
    }),
    db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, context.userId))
      .catch(() => []),
  ]);

  const rawState: AppState =
    (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const [publicUsers, authoritativeTasks] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawState.users),
    loadAuthoritativeTasksFromPostgres(rawState.tasks),
  ]);
  const [authoritativeVaultItems, authoritativeLeads, authoritativeTickets] = await Promise.all([
    loadAuthoritativeVaultItemsFromPostgres(rawState.vaultItems),
    loadAuthoritativeLeadsFromPostgres(rawState.leads),
    loadAuthoritativeTicketsFromPostgres(rawState.tickets),
  ]);
  const [authoritativeAttendance, authoritativeEodReports, authoritativeAwards] = await Promise.all(
    [
      loadAuthoritativeAttendanceFromPostgres(rawState.attendance),
      loadAuthoritativeEodReportsFromPostgres(rawState.eodReports),
      loadAuthoritativeAwardsFromPostgres(rawState.awards),
    ],
  );

  const notifById = new Map((rawState.notifications ?? []).map((n) => [n.id, n]));
  for (const r of dbNotifRows) {
    const existingN = notifById.get(r.id);
    if (!existingN) {
      notifById.set(r.id, {
        id: r.id,
        userId: r.userId,
        title: r.title,
        body: r.body,
        at: r.at,
        read: Boolean(r.read),
        ...(r.href ? { href: r.href } : {}),
      });
    } else if (r.read && !existingN.read) {
      notifById.set(r.id, { ...existingN, read: true });
    }
  }
  const combinedNotifications = Array.from(notifById.values()).sort(
    (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
  );

  const reconciled = reconcileAndRepairAttendanceRecords({
    attendance: authoritativeAttendance,
    eodReports: authoritativeEodReports,
    notifications: combinedNotifications,
    audit: rawState.audit,
    users: publicUsers,
  });
  if (reconciled.repairedToUpsert.length > 0) {
    try {
      await upsertAttendanceToPostgresTable(reconciled.repairedToUpsert);
    } catch (err) {
      console.error("[Workpulse Attendance] Reconciliation persistence error:", err);
    }
  }

  const companySettings = await loadCompanySettingsFromPostgres(rawState.officeGeofence);
  const mergedOfficeGeofence = mergeOfficeGeofenceWithCompanySettings(
    rawState.officeGeofence,
    companySettings,
  );

  const mergedRawState: AppState = {
    ...rawState,
    officeGeofence: mergedOfficeGeofence,
    companySettings,
    tasks: authoritativeTasks,
    vaultItems: authoritativeVaultItems,
    leads: authoritativeLeads,
    tickets: authoritativeTickets,
    attendance: reconciled.records,
    eodReports: authoritativeEodReports,
    awards: authoritativeAwards,
    notifications: combinedNotifications,
    ...(pgChat
      ? {
          conversations: pgChat.conversations,
          messages: pgChat.messages,
        }
      : {}),
  };

  const livePresenceByUserId = computeLivePresenceByUserId(
    publicUsers,
    reconciled.records,
    mergedRawState.userPresence,
  );
  const companyLeaderboard = computeCompanyLeaderboardData({
    allUsers: publicUsers,
    allTasks: authoritativeTasks,
    allAttendance: reconciled.records,
    allAwards: authoritativeAwards,
  });

  const scopedData = scopeStateForCaller(
    mergedRawState,
    publicUsers,
    context.userId,
    context.role,
    perms,
    livePresenceByUserId,
    companyLeaderboard,
  );

  return {
    ok: true as const,
    data: {
      ...scopedData,
      supportTickets: scopedData.tickets,
    },
    source: "postgresql",
  };
}

export async function saveScopedPortalStateForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
  req?: Request | null,
) {
  const data = SaveStateSchema.parse(rawInput);
  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`save-state:${context.userId}`, { limit: 90, windowMs: 60_000 });

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const {
    initializeDatabaseOnStartup,
    loadAuthoritativeUsersFromPostgres,
    stripCredentialsFromUsers,
  } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, perms] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  const rawExisting = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const [publicUsers, authoritativeExistingTasks] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawExisting.users),
    loadAuthoritativeTasksFromPostgres(rawExisting.tasks),
  ]);
  const [
    authoritativeExistingAttendance,
    authoritativeExistingEodReports,
    authoritativeExistingAwards,
  ] = await Promise.all([
    loadAuthoritativeAttendanceFromPostgres(rawExisting.attendance),
    loadAuthoritativeEodReportsFromPostgres(rawExisting.eodReports),
    loadAuthoritativeAwardsFromPostgres(rawExisting.awards),
  ]);
  const existing: AppState = {
    ...rawExisting,
    tasks: authoritativeExistingTasks,
    vaultItems: rawExisting.vaultItems ?? [],
    leads: rawExisting.leads ?? [],
    tickets: rawExisting.tickets ?? [],
    attendance: authoritativeExistingAttendance,
    eodReports: authoritativeExistingEodReports,
    awards: authoritativeExistingAwards,
  };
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
      !perms.tasks?.edit &&
      (changed(existingScoped.tasks, incoming.tasks) ||
        changed(existingScoped.monthlyReviews, incoming.monthlyReviews))
    ) {
      throw new Error("Forbidden: View-Only access for Tasks & Planner.");
    }
    if (!perms.attendance?.edit && changed(existingScoped.attendance, incoming.attendance)) {
      throw new Error("Forbidden: View-Only access for Attendance & Punch In/Out.");
    }
    if (!perms.eod?.edit && changed(existingScoped.eodReports, incoming.eodReports)) {
      throw new Error("Forbidden: View-Only access for EOD Reports.");
    }
    if (
      !perms.leave?.edit &&
      (changed(existingScoped.leaves, incoming.leaves) ||
        changed(existingScoped.holidays, incoming.holidays))
    ) {
      throw new Error("Forbidden: View-Only access for Leave Management.");
    }
    if (
      !perms.messages_tickets?.edit &&
      incoming.tickets.length > 0 &&
      changed(existingScoped.tickets, incoming.tickets)
    ) {
      throw new Error("Forbidden: View-Only access for Messages & Support Tickets.");
    }
    if (
      !perms.vault?.edit &&
      incoming.vaultItems.length > 0 &&
      changed(existingScoped.vaultItems, incoming.vaultItems)
    ) {
      throw new Error("Forbidden: View-Only access for Vault / Credentials.");
    }
    if (
      !perms.dashboard?.edit &&
      ((incoming.leads.length > 0 && changed(existingScoped.leads, incoming.leads)) ||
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

  // 1. Vault items: authoritative in PostgreSQL schema.vaultItems table.
  // Never overwrite or drop vault items during background portalState saves.
  const mergedVaults: VaultItem[] = existing.vaultItems ?? [];

  // 2. Tasks: authoritative in PostgreSQL schema.tasks table; preserve all existing tasks
  // and upsert any modified or new tasks directly into schema.tasks via Drizzle ORM.
  const incomingTaskMap = new Map(incoming.tasks.map((t) => [t.id, t]));
  const mergedTasks: Task[] = [];
  const tasksToUpsertInPg: Task[] = [];
  const handledTaskIds = new Set<string>();

  for (const prevT of existing.tasks ?? []) {
    const nextT = incomingTaskMap.get(prevT.id);
    handledTaskIds.add(prevT.id);
    const prevWasCompletedOrApproved = prevT.status === "completed" || prevT.status === "approved";

    const protectCompletedTaskFromStaleDowngrade = (candidate: Task): Task => {
      if (!prevWasCompletedOrApproved) return candidate;
      const incomingStatus = normalizeTaskStatusValue(candidate.status, candidate.completedAt);
      if (incomingStatus === "completed" || incomingStatus === "approved") {
        return {
          ...candidate,
          status: incomingStatus,
          completedAt: candidate.completedAt || prevT.completedAt || new Date().toISOString(),
          weeklyAction: candidate.weeklyAction ?? prevT.weeklyAction ?? "done",
        };
      }
      // Only allow transitioning out of completed/approved during a background save if the incoming
      // payload explicitly marks weeklyAction === 'resumed' or 'rework' AND that differs from prevT.
      const isExplicitResumeOrRework =
        ((incomingStatus === "in_progress" && candidate.weeklyAction === "resumed") ||
          (incomingStatus === "revision_requested" && candidate.weeklyAction === "rework") ||
          incomingStatus === "rejected") &&
        prevT.weeklyAction !== candidate.weeklyAction;

      if (isExplicitResumeOrRework) {
        const { completedAt: _cleared, ...rest } = candidate;
        return {
          ...rest,
          status: incomingStatus,
        };
      }

      // Otherwise, candidate is a stale tab snapshot still holding "assigned" or "in_progress";
      // preserve the authoritative PostgreSQL completed/approved status and completedAt timestamp.
      return {
        ...candidate,
        status: prevT.status,
        ...(prevT.completedAt ? { completedAt: prevT.completedAt } : {}),
        weeklyAction: prevT.weeklyAction ?? "done",
      };
    };

    if (isPrivileged) {
      if (nextT) {
        const normalizedIncomingStatus = normalizeTaskStatusValue(nextT.status, nextT.completedAt);
        const mergedProofs = normalizeTaskProofList(nextT.proofs ?? prevT.proofs);
        const hasProofs = hasValidServerTaskProof(mergedProofs);
        const forbiddenMemberDirectComplete =
          !isPrivileged &&
          (normalizedIncomingStatus === "completed" || normalizedIncomingStatus === "approved") &&
          prevT.status !== "completed" &&
          prevT.status !== "approved";
        const resolvedStatus = forbiddenMemberDirectComplete
          ? hasProofs
            ? "waiting_for_approval"
            : prevT.status
          : normalizedIncomingStatus === "waiting_for_approval" && !hasProofs
            ? prevT.status
            : normalizedIncomingStatus;

        const normalizedNext = protectCompletedTaskFromStaleDowngrade({
          ...prevT,
          ...(nextT as Task),
          proofs: mergedProofs,
          assigneeId: isPrivileged ? nextT.assigneeId || prevT.assigneeId : prevT.assigneeId,
          assignedById: isPrivileged
            ? nextT.assignedById || prevT.assignedById
            : prevT.assignedById,
          status: resolvedStatus,
        });
        mergedTasks.push(normalizedNext);
        if (JSON.stringify(prevT) !== JSON.stringify(normalizedNext)) {
          tasksToUpsertInPg.push(normalizedNext);
        }
      } else {
        mergedTasks.push(prevT);
      }
    } else if (prevT.assigneeId === callerId || prevT.assignedById === callerId) {
      if (nextT) {
        const normalizedIncomingStatus = normalizeTaskStatusValue(nextT.status, nextT.completedAt);
        const mergedProofs = normalizeTaskProofList(nextT.proofs ?? prevT.proofs);
        const hasProofs = hasValidServerTaskProof(mergedProofs);
        const forbiddenSelfReview =
          (normalizedIncomingStatus === "approved" ||
            normalizedIncomingStatus === "completed" ||
            normalizedIncomingStatus === "rejected") &&
          prevT.status !== normalizedIncomingStatus;
        const resolvedStatus = forbiddenSelfReview
          ? hasProofs && normalizedIncomingStatus === "completed"
            ? "waiting_for_approval"
            : prevT.status
          : normalizedIncomingStatus === "waiting_for_approval" && !hasProofs
            ? prevT.status
            : normalizedIncomingStatus;

        const normalizedNext = protectCompletedTaskFromStaleDowngrade({
          ...prevT,
          ...(nextT as Task),
          proofs: mergedProofs,
          assigneeId: prevT.assigneeId,
          assignedById: prevT.assignedById,
          status: resolvedStatus,
        });
        mergedTasks.push(normalizedNext);
        if (JSON.stringify(prevT) !== JSON.stringify(normalizedNext)) {
          tasksToUpsertInPg.push(normalizedNext);
        }
      } else {
        mergedTasks.push(prevT);
      }
    } else {
      mergedTasks.push(prevT);
    }
  }
  for (const nextT of incoming.tasks) {
    if (!handledTaskIds.has(nextT.id)) {
      const nextAssignedBy =
        nextT.assignedById || (nextT as { creatorId?: string }).creatorId || callerId;
      const nextAssignee = nextT.assigneeId || callerId;
      if (isPrivileged || nextAssignee === callerId || nextAssignedBy === callerId) {
        const normalizedNewStatus = normalizeTaskStatusValue(nextT.status, nextT.completedAt);
        const hasProofs = hasValidServerTaskProof(nextT.proofs);
        const safeNewStatus =
          !isPrivileged &&
          (normalizedNewStatus === "approved" ||
            normalizedNewStatus === "completed" ||
            normalizedNewStatus === "rejected")
            ? hasProofs
              ? "waiting_for_approval"
              : "assigned"
            : normalizedNewStatus === "waiting_for_approval" && !hasProofs
              ? "assigned"
              : normalizedNewStatus;

        const createdTask: Task = {
          ...(nextT as Task),
          assigneeId: isPrivileged ? nextAssignee : callerId,
          assignedById: isPrivileged ? nextAssignedBy : callerId,
          status: safeNewStatus,
        };
        mergedTasks.push(createdTask);
        tasksToUpsertInPg.push(createdTask);
      }
    }
  }

  if (tasksToUpsertInPg.length > 0) {
    await upsertTasksToPostgresTable(tasksToUpsertInPg);
  }

  // 3. Leaves
  const incomingLeaveMap = new Map(incoming.leaves.map((l) => [l.id, l]));
  const mergedLeaves: LeaveRequest[] = [];
  const handledLeaveIds = new Set<string>();
  for (const prevL of existing.leaves ?? []) {
    const nextL = incomingLeaveMap.get(prevL.id);
    handledLeaveIds.add(prevL.id);
    if (isPrivileged) {
      mergedLeaves.push(nextL ?? prevL);
    } else if (prevL.userId === callerId) {
      mergedLeaves.push(nextL ? { ...nextL, userId: callerId, status: prevL.status } : prevL);
    } else {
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

  // 4. EOD / Reviews
  const mergeUserOwned = <T extends { id: string; userId: string }>(
    prevList: T[],
    nextList: T[],
  ): T[] => {
    const nextMap = new Map(nextList.map((x) => [x.id, x]));
    const out: T[] = [];
    const seen = new Set<string>();
    for (const prev of prevList) {
      seen.add(prev.id);
      if (isPrivileged) {
        out.push(nextMap.get(prev.id) ?? prev);
      } else if (prev.userId === callerId) {
        const updated = nextMap.get(prev.id);
        out.push(updated ? { ...updated, userId: callerId } : prev);
      } else {
        out.push(prev);
      }
    }
    for (const item of nextList) {
      if (!seen.has(item.id) && (isPrivileged || item.userId === callerId)) {
        out.push(isPrivileged ? item : { ...item, userId: callerId });
      }
    }
    return out;
  };

  // 5. Conversations, Messages, Tickets, and Leads are authoritative in dedicated PG tables.
  // Never overwrite them from debounced portalState snapshots.
  const mergedConvs: Conversation[] = existing.conversations ?? [];
  const mergedMessages: Message[] = existing.messages ?? [];
  const mergedTickets: Ticket[] = existing.tickets ?? [];
  const mergedLeads: LeadDataset[] = existing.leads ?? [];

  // 7. Notifications
  const existingNotifIds = new Set((existing.notifications ?? []).map((n) => n.id));
  const incomingNotifMap = new Map(incoming.notifications.map((n) => [n.id, n]));
  const mergedNotifications: AppNotification[] = [];
  const markedReadNotifIds: string[] = [];
  for (const prevN of existing.notifications ?? []) {
    if (prevN.userId === callerId) {
      const updated = incomingNotifMap.get(prevN.id);
      if (updated && updated.read && !prevN.read) {
        markedReadNotifIds.push(updated.id);
      }
      mergedNotifications.push(updated ?? prevN);
    } else {
      mergedNotifications.push(prevN);
    }
  }
  const newNotificationsForPush: AppNotification[] = [];
  for (const nextN of incoming.notifications) {
    if (!existingNotifIds.has(nextN.id)) {
      mergedNotifications.push(nextN);
      newNotificationsForPush.push(nextN);
    } else if (nextN.userId === callerId && nextN.read) {
      markedReadNotifIds.push(nextN.id);
    }
  }
  if (markedReadNotifIds.length > 0) {
    try {
      for (const nId of markedReadNotifIds) {
        await db
          .update(schema.notifications)
          .set({ read: true })
          .where(eq(schema.notifications.id, nId));
      }
    } catch {
      // Non-fatal
    }
  }

  // 8. Audit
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

  // Protect attendance punchIn and geofence audit metadata from stale client overwrites
  const attendanceToUpsertInPg: AttendanceRecord[] = [];
  const mergedAttendance: AttendanceRecord[] = (() => {
    const nextById = new Map(incoming.attendance.map((a) => [a.id, a]));
    const nextByUserDate = new Map(incoming.attendance.map((a) => [`${a.userId}:${a.date}`, a]));
    const out: AttendanceRecord[] = [];
    const seenIds = new Set<string>();
    const seenUserDates = new Set<string>();

    for (const prev of existing.attendance ?? []) {
      seenIds.add(prev.id);
      const userDateKey = `${prev.userId}:${prev.date}`;
      seenUserDates.add(userDateKey);

      if (!isPrivileged && prev.userId !== callerId) {
        out.push(prev);
        continue;
      }

      const updated = nextById.get(prev.id) ?? nextByUserDate.get(userDateKey);
      if (!updated) {
        out.push(prev);
        continue;
      }
      seenIds.add(updated.id);

      const adminExplicitNonPresentOverride =
        isPrivileged &&
        !updated.punchIn &&
        (updated.status === "absent" ||
          updated.status === "week_off" ||
          updated.status === "casual_leave" ||
          updated.status === "sick_leave");

      const targetUser = publicUsers.find((u) => u.id === (prev.userId || updated.userId));
      const resolvedPunchIn = adminExplicitNonPresentOverride
        ? null
        : (prev.punchIn ??
          (isPrivileged || !isGeoFencingEnabled(targetUser, activeGeofence)
            ? updated.punchIn
            : null));

      const prevPunchInMs = resolvedPunchIn ? Date.parse(resolvedPunchIn) : NaN;
      const updatedPunchOutMs = updated.punchOut ? Date.parse(updated.punchOut) : NaN;
      const isValidNewPunchOut =
        Boolean(updated.punchOut) &&
        (!Number.isFinite(prevPunchInMs) ||
          (Number.isFinite(updatedPunchOutMs) && updatedPunchOutMs > prevPunchInMs));
      const resolvedPunchOut = adminExplicitNonPresentOverride
        ? null
        : prev.punchOut
          ? prev.punchOut
          : isValidNewPunchOut
            ? updated.punchOut
            : null;

      const resolvedHours = adminExplicitNonPresentOverride
        ? 0
        : resolvedPunchOut
          ? Math.max(Number(prev.hours ?? 0) || 0, Number(updated.hours ?? 0) || 0)
          : Number(prev.hours ?? 0) || 0;
      const resolvedAutoLoggedOut = adminExplicitNonPresentOverride
        ? false
        : Boolean(prev.autoLoggedOut || updated.autoLoggedOut);
      const resolvedAutoLogoutAt = adminExplicitNonPresentOverride
        ? null
        : (prev.autoLogoutAt ?? updated.autoLogoutAt ?? null);
      const resolvedDate =
        resolvedPunchIn &&
        resolvedPunchIn.includes("T") &&
        !Number.isNaN(Date.parse(resolvedPunchIn))
          ? formatDateKeyInZone(new Date(resolvedPunchIn), "Asia/Kolkata")
          : prev.date || updated.date;
      const isFlexibleTarget = !isFixedShiftEnabled(targetUser, activeGeofence);
      const hasAnyActivity =
        Boolean(resolvedPunchIn) ||
        Boolean(resolvedPunchOut) ||
        resolvedAutoLoggedOut ||
        resolvedHours > 0;
      const resolvedStatus: AttendanceStatus | undefined = adminExplicitNonPresentOverride
        ? updated.status
        : hasAnyActivity
          ? isFlexibleTarget
            ? resolvedHours >= 9
              ? "present"
              : "in_progress"
            : resolvedHours >= 9 ||
                prev.status === "present" ||
                updated.status === "present" ||
                (Boolean(resolvedPunchIn) && (prev.lateMinutes ?? updated.lateMinutes ?? 0) <= 0)
              ? "present"
              : "late"
          : (updated.status ?? prev.status);

      const nextRec: AttendanceRecord = {
        ...prev,
        ...updated,
        id: prev.id,
        userId: isPrivileged ? updated.userId : callerId,
        date: resolvedDate,
        punchIn: resolvedPunchIn,
        punchOut: resolvedPunchOut,
        punch_in_time: resolvedPunchIn,
        punch_out_time: resolvedPunchOut,
        hours: resolvedHours,
        ...(resolvedStatus ? { status: resolvedStatus } : {}),
        autoLoggedOut: resolvedAutoLoggedOut,
        autoLogoutAt: resolvedAutoLogoutAt,
        punchInLatitude: prev.punchInLatitude ?? updated.punchInLatitude ?? null,
        punchInLongitude: prev.punchInLongitude ?? updated.punchInLongitude ?? null,
        punchInDistanceMeters: prev.punchInDistanceMeters ?? updated.punchInDistanceMeters ?? null,
        ...(prev.geofenceStatus
          ? { geofenceStatus: prev.geofenceStatus }
          : updated.geofenceStatus
            ? { geofenceStatus: updated.geofenceStatus }
            : {}),
        matchedOfficeId: prev.matchedOfficeId ?? updated.matchedOfficeId ?? undefined,
        matchedOfficeName: prev.matchedOfficeName ?? updated.matchedOfficeName ?? undefined,
        lateMinutes: isFlexibleTarget ? 0 : (prev.lateMinutes ?? updated.lateMinutes ?? 0),
        requiredLogoutAt: isFlexibleTarget
          ? null
          : (prev.requiredLogoutAt ?? updated.requiredLogoutAt ?? null),
      };
      out.push(nextRec);
      if (JSON.stringify(prev) !== JSON.stringify(nextRec)) {
        attendanceToUpsertInPg.push(nextRec);
      }
    }

    for (const item of incoming.attendance) {
      const userDateKey = `${item.userId}:${item.date}`;
      if (seenIds.has(item.id) || seenUserDates.has(userDateKey)) continue;
      if (!isPrivileged && item.userId !== callerId) continue;
      const createdRec: AttendanceRecord = {
        ...item,
        userId: isPrivileged ? item.userId : callerId,
      };
      out.push(createdRec);
      attendanceToUpsertInPg.push(createdRec);
    }
    return out;
  })();

  if (attendanceToUpsertInPg.length > 0) {
    await upsertAttendanceToPostgresTable(attendanceToUpsertInPg);
  }

  const mergedAwards: RecognitionAward[] = isPrivileged ? incoming.awards : (existing.awards ?? []);
  if (isPrivileged && JSON.stringify(existing.awards ?? []) !== JSON.stringify(mergedAwards)) {
    await upsertAwardsToPostgresTable(mergedAwards);
  }

  const mergedEodReports = mergeUserOwned(existing.eodReports ?? [], incoming.eodReports);
  if (JSON.stringify(existing.eodReports ?? []) !== JSON.stringify(mergedEodReports)) {
    await upsertEodReportsToPostgresTable(mergedEodReports);
  }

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
    leads: mergedLeads,
    conversations: mergedConvs,
    messages: mergedMessages,
    tickets: mergedTickets,
    awards: mergedAwards,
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
    sessionUserId: null,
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
    collectChangedOwners("eod", existing.eodReports ?? [], nextState.eodReports, (e) => [e.userId]);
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
      orgWideAreas.push("awards", "leaderboard");
    }
    if (changedAreas.includes("tasks") || changedAreas.includes("attendance")) {
      orgWideAreas.push("leaderboard");
    }

    if (orgWideAreas.length > 0 || changedAreas.length > 0) {
      const { publishBroadcast, publishToUsers } = await import("./realtime.server.ts");
      if (orgWideAreas.length > 0) {
        publishBroadcast("portal:updated", {
          actorId: callerId,
          areas: Array.from(new Set([...orgWideAreas, ...changedAreas])),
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
    const proto = req?.headers?.get("x-forwarded-proto") ?? "https";
    const host = req?.headers?.get("x-forwarded-host") ?? req?.headers?.get("host") ?? "";
    const baseUrl = req?.headers?.get("origin") || (host ? `${proto.split(",")[0]}://${host}` : "");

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
      const nextNorm = normalizeTaskStatusValue(nextTask.status, nextTask.completedAt);
      const prevNorm = prevTask
        ? normalizeTaskStatusValue(prevTask.status, prevTask.completedAt)
        : null;
      const movedToWaiting = prevNorm !== nextNorm && nextNorm === "waiting_for_approval";
      if (!addedProof && !movedToWaiting) continue;

      const actor = publicUsersById.get(nextTask.assigneeId) ??
        callerUser ?? {
          id: callerId,
          fullName: callerId,
          email: "",
          department: "Team",
          designation: "Team Member",
          role: context.role,
        };
      const reviewLink = `/tasks?reviewTask=${encodeURIComponent(nextTask.id)}`;
      await notifyLeadership({
        actorUser: actor,
        eventType: "task_submitted",
        title: "Proof Submitted — Waiting for Approval",
        message: `${actor.fullName} submitted proof for task '${nextTask.title}' — Waiting for Approval`,
        link: reviewLink,
        teamsText: `**${actor.fullName}** (${actor.department}) submitted proof for task **'${nextTask.title}'** — Waiting for Approval`,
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
}

export async function listTasksForAuth(context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, toPublicUser } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, userRows, perms] = await Promise.all([
    db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1),
    db.select().from(schema.users),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  if (context.role !== "super_admin" && !perms.tasks?.view) {
    return {
      ok: true as const,
      success: true as const,
      tasks: [] as Task[],
    };
  }

  const legacyTasks = (stateRows[0]?.data as Partial<AppState> | undefined)?.tasks;
  const allTasks = await loadAuthoritativeTasksFromPostgres(legacyTasks);
  const allUsers = userRows.map(toPublicUser);

  const isSuperAdmin = context.role === "super_admin";
  const isAdmin = context.role === "admin";
  const isPrivileged = isSuperAdmin || isAdmin;

  const teamIds = new Set<string>([context.userId]);
  if (isSuperAdmin || isAdmin) {
    for (const u of allUsers) teamIds.add(u.id);
  }

  const scopedTasks = isPrivileged
    ? allTasks
    : allTasks.filter((t) => teamIds.has(t.assigneeId) || t.assignedById === context.userId);

  return {
    ok: true as const,
    success: true as const,
    tasks: scopedTasks,
  };
}

const UpsertTaskPayloadSchema = z.union([z.object({ task: TaskItemSchema }), TaskItemSchema]);

export async function upsertTaskForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const parsed = UpsertTaskPayloadSchema.parse(rawInput);
  const rawIncoming = ("task" in parsed ? parsed.task : parsed) as Task & { creatorId?: string };

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`upsert-task:${context.userId}`, { limit: 120, windowMs: 60_000 });

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, stripCredentialsFromUsers, toPublicUser } =
    await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const callerId = context.userId;
  const incomingTask: Task = {
    ...rawIncoming,
    assigneeId: (rawIncoming.assigneeId || callerId).trim(),
    assignedById: (rawIncoming.assignedById || rawIncoming.creatorId || callerId).trim(),
    startDate: (rawIncoming.startDate || rawIncoming.dueDate || "").trim(),
    dueDate: (rawIncoming.dueDate || rawIncoming.startDate || "").trim(),
    plannedDate: rawIncoming.plannedDate ?? rawIncoming.dueDate,
  };

  const [stateRows, userRows, perms, existingTaskRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
    getEffectivePermissionsForUser(context.userId, context.role),
    db.select().from(schema.tasks).where(eq(schema.tasks.id, incomingTask.id)).limit(1),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const publicUsers = userRows.map(toPublicUser);
  const isSuperAdmin = context.role === "super_admin";
  const isAdmin = context.role === "admin";
  const isPrivileged = isSuperAdmin || isAdmin;

  if (!isSuperAdmin && !perms.tasks?.edit) {
    throw new Error("Forbidden: View-Only access for Tasks & Planner.");
  }

  const authoritativeTasks = await loadAuthoritativeTasksFromPostgres(existing.tasks);
  const existingTasks = [...authoritativeTasks];
  const existingIdx = existingTasks.findIndex((t) => t.id === incomingTask.id);
  const prevTask = existingTaskRows[0]
    ? pgRowToTask(existingTaskRows[0])
    : existingIdx >= 0
      ? existingTasks[existingIdx]
      : undefined;

  if (isAdmin && !isSuperAdmin) {
    const isCreatingOrReassigning = !prevTask || prevTask.assigneeId !== incomingTask.assigneeId;
    if (isCreatingOrReassigning && incomingTask.assigneeId !== callerId) {
      const assignee = publicUsers.find((u) => u.id === incomingTask.assigneeId);
      if (isMonitorOnlyForViewer(assignee, { id: callerId, role: context.role })) {
        throw new Error(
          `Forbidden: Monitor-Only mode is enabled for ${assignee?.fullName ?? "this user"}. You can monitor their work, but cannot assign tasks to them.`,
        );
      }
    }
  }

  const requestedStatus = normalizeTaskStatusValue(incomingTask.status, incomingTask.completedAt);
  const incomingProofs = normalizeTaskProofList(incomingTask.proofs);
  const effectiveProofs =
    incomingProofs.length > 0 ? incomingProofs : normalizeTaskProofList(prevTask?.proofs);
  const hasValidProof = hasValidServerTaskProof(effectiveProofs);

  if (
    !isPrivileged &&
    (requestedStatus === "completed" || requestedStatus === "approved") &&
    (!prevTask || (prevTask.status !== "completed" && prevTask.status !== "approved"))
  ) {
    throw new Error(
      "Forbidden: Regular staff cannot mark a task as Completed directly. Attach valid proof and submit it for Admin approval.",
    );
  }

  if (!isPrivileged && requestedStatus === "waiting_for_approval" && !hasValidProof) {
    throw new Error(
      "Please attach at least one valid proof (screenshot, file, link, or note) before submitting this task for approval.",
    );
  }

  const nowIso = new Date().toISOString();
  let savedTask: Task;
  if (prevTask) {
    if (!isPrivileged && prevTask.assigneeId !== callerId && prevTask.assignedById !== callerId) {
      throw new Error("Forbidden: You can only update tasks assigned to or created by you.");
    }
    const forbiddenSelfReview =
      !isPrivileged &&
      (requestedStatus === "approved" ||
        requestedStatus === "completed" ||
        requestedStatus === "rejected") &&
      prevTask.status !== requestedStatus;

    let finalStatus = forbiddenSelfReview ? prevTask.status : requestedStatus;
    if (
      !isPrivileged &&
      effectiveProofs.length > (prevTask.proofs?.length ?? 0) &&
      finalStatus !== "completed" &&
      finalStatus !== "approved"
    ) {
      finalStatus = "waiting_for_approval";
    }
    const isNowClosed = finalStatus === "completed" || finalStatus === "approved";

    savedTask = {
      ...prevTask,
      ...incomingTask,
      proofs: effectiveProofs,
      assigneeId: isPrivileged
        ? incomingTask.assigneeId || prevTask.assigneeId
        : prevTask.assigneeId,
      assignedById: isPrivileged
        ? incomingTask.assignedById || prevTask.assignedById
        : prevTask.assignedById,
      status: isNowClosed ? "completed" : finalStatus,
      completedAt: isNowClosed ? incomingTask.completedAt || prevTask.completedAt || nowIso : null,
      approvedBy: isNowClosed
        ? incomingTask.approvedBy || prevTask.approvedBy || (isPrivileged ? callerId : null)
        : null,
      approvedAt: isNowClosed
        ? incomingTask.approvedAt || prevTask.approvedAt || (isPrivileged ? nowIso : null)
        : null,
    };
  } else {
    const safeNewStatus =
      !isPrivileged &&
      (requestedStatus === "approved" ||
        requestedStatus === "completed" ||
        requestedStatus === "rejected")
        ? "assigned"
        : requestedStatus;
    const isNowClosed = safeNewStatus === "completed" || safeNewStatus === "approved";
    savedTask = {
      ...incomingTask,
      proofs: effectiveProofs,
      assigneeId: isPrivileged ? incomingTask.assigneeId || callerId : callerId,
      assignedById: isPrivileged ? incomingTask.assignedById || callerId : callerId,
      status: isNowClosed ? "completed" : safeNewStatus,
      completedAt: isNowClosed ? incomingTask.completedAt || nowIso : null,
      approvedBy: isNowClosed && isPrivileged ? callerId : null,
      approvedAt: isNowClosed && isPrivileged ? nowIso : null,
    };
  }

  // Commit directly to the dedicated PostgreSQL tasks table via Drizzle ORM before returning
  const pgValues = taskToPgValues(savedTask);
  const [persistedRow] = await db
    .insert(schema.tasks)
    .values(pgValues)
    .onConflictDoUpdate({
      target: schema.tasks.id,
      set: {
        title: pgValues.title,
        description: pgValues.description,
        assigneeId: pgValues.assigneeId,
        assignedById: pgValues.assignedById,
        priority: pgValues.priority,
        status: pgValues.status,
        cadence: pgValues.cadence,
        startDate: pgValues.startDate,
        dueDate: pgValues.dueDate,
        requiredProof: pgValues.requiredProof,
        proofs: pgValues.proofs,
        comments: pgValues.comments,
        completedAt: pgValues.completedAt,
        approvedBy: pgValues.approvedBy,
        approvedAt: pgValues.approvedAt,
        weeklyAction: pgValues.weeklyAction,
        plannedDate: pgValues.plannedDate,
      },
    })
    .returning();

  if (persistedRow) {
    savedTask = pgRowToTask(persistedRow);
  }

  if (existingIdx >= 0) {
    existingTasks[existingIdx] = savedTask;
  } else {
    existingTasks.unshift(savedTask);
  }

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(publicUsers),
    tasks: existingTasks,
    sessionUserId: null,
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

  try {
    const { touchUserLastActive } = await import("./auth.server.ts");
    await touchUserLastActive(callerId);
  } catch {
    /* non-fatal */
  }

  try {
    const isNewTask = !prevTask;
    const addedProof = (savedTask.proofs?.length ?? 0) > (prevTask?.proofs?.length ?? 0);
    const movedToWaitingApproval =
      prevTask?.status !== savedTask.status && savedTask.status === "waiting_for_approval";
    if (isNewTask || addedProof || movedToWaitingApproval) {
      const { notifyLeadership } = await import("./portal-notifications.server.ts");
      const actor = publicUsers.find((u) => u.id === callerId) ??
        publicUsers.find((u) => u.id === savedTask.assigneeId) ?? {
          id: callerId,
          fullName: callerId,
          email: "",
          department: "Team",
          designation: "Team Member",
          role: context.role,
        };
      const assigneeUser = publicUsers.find((u) => u.id === savedTask.assigneeId);
      if (isNewTask && !addedProof && !movedToWaitingApproval) {
        const assigneeLabel =
          assigneeUser && assigneeUser.id !== actor.id
            ? ` (assigned to ${assigneeUser.fullName})`
            : "";
        await notifyLeadership({
          actorUser: actor,
          eventType: "task_created",
          title: `New Task Created: ${savedTask.title}`,
          message: `${actor.fullName} created task "${savedTask.title}"${assigneeLabel}`,
          link: `/tasks?reviewTask=${encodeURIComponent(savedTask.id)}`,
          teamsText: `**${actor.fullName}** (${actor.department}) created task: **${savedTask.title}**${assigneeLabel}`,
        });
      } else if (addedProof || movedToWaitingApproval) {
        const submitterName = assigneeUser?.fullName || actor.fullName;
        const reviewLink = `/tasks?reviewTask=${encodeURIComponent(savedTask.id)}`;
        await notifyLeadership({
          actorUser: actor,
          eventType: "task_submitted",
          title: "Proof Submitted — Waiting for Approval",
          message: `${submitterName} submitted proof for task '${savedTask.title}' — Waiting for Approval`,
          link: reviewLink,
          teamsText: `**${submitterName}** (${actor.department}) submitted proof for task **'${savedTask.title}'** — Waiting for Approval`,
        });
      }
    }
  } catch (notifyErr) {
    console.error("[SACE Notify] Task upsert alert dispatch failed:", notifyErr);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: ["tasks", "leaderboard"],
    });
  } catch (rtErr) {
    console.error("[Workpulse Realtime] Task broadcast skipped:", rtErr);
  }

  return {
    ok: true as const,
    success: true as const,
    task: savedTask,
  };
}

const UpdateTaskStatusPayloadSchema = z.object({
  status: z.string().min(1).max(60),
  action: z.enum(["approve", "request_changes", "reject", "submit_proof"]).optional(),
  weeklyAction: z.enum(["done", "resumed", "rework"]).nullable().optional(),
  completedAt: z.string().max(64).nullable().optional(),
  dueDate: z.string().max(32).optional(),
  plannedDate: z.string().max(32).optional(),
  comment: z.string().max(4000).optional(),
});

export async function updateTaskStatusForAuth(
  context: { userId: string; role: User["role"] },
  taskId: string,
  rawInput: unknown,
) {
  const cleanTaskId = String(taskId ?? "").trim();
  if (!cleanTaskId) {
    throw new Error("Task ID is required.");
  }
  const parsed = UpdateTaskStatusPayloadSchema.parse(rawInput);
  let targetStatus = normalizeTaskStatusValue(parsed.status, parsed.completedAt);

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`update-task-status:${context.userId}`, { limit: 180, windowMs: 60_000 });

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, stripCredentialsFromUsers, toPublicUser } =
    await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const callerId = context.userId;
  const [stateRows, userRows, perms, existingTaskRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
    getEffectivePermissionsForUser(context.userId, context.role),
    db.select().from(schema.tasks).where(eq(schema.tasks.id, cleanTaskId)).limit(1),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const publicUsers = userRows.map(toPublicUser);
  const isSuperAdmin = context.role === "super_admin";
  const isAdmin = context.role === "admin";
  const isPrivileged = isSuperAdmin || isAdmin;

  if (!isSuperAdmin && !perms.tasks?.edit) {
    throw new Error("Forbidden: View-Only access for Tasks & Planner.");
  }

  const authoritativeTasks = await loadAuthoritativeTasksFromPostgres(existing.tasks);
  const existingTasks = [...authoritativeTasks];
  const existingIdx = existingTasks.findIndex((t) => t.id === cleanTaskId);
  const prevTask = existingTaskRows[0]
    ? pgRowToTask(existingTaskRows[0])
    : existingIdx >= 0
      ? existingTasks[existingIdx]
      : undefined;

  if (!prevTask) {
    throw new Error("Task not found.");
  }

  if (!isPrivileged && prevTask.assigneeId !== callerId && prevTask.assignedById !== callerId) {
    throw new Error("Forbidden: You can only update tasks assigned to or created by you.");
  }

  if (parsed.action === "approve") {
    if (!isPrivileged) {
      throw new Error("Forbidden: Only an Admin or Super Admin can approve tasks.");
    }
    targetStatus = "completed";
  } else if (parsed.action === "request_changes" || parsed.action === "reject") {
    if (!isPrivileged) {
      throw new Error(
        "Forbidden: Only an Admin or Super Admin can reject or request changes on submitted tasks.",
      );
    }
    targetStatus = "in_progress";
  }

  // Regular staff proof-gating enforcement
  if (!isPrivileged) {
    if (
      (targetStatus === "completed" || targetStatus === "approved") &&
      prevTask.status !== "completed" &&
      prevTask.status !== "approved"
    ) {
      throw new Error(
        "Forbidden: Regular staff cannot mark tasks as Completed directly. Upload valid proof to submit for Admin approval.",
      );
    }
    if (targetStatus === "rejected" && prevTask.status !== "rejected") {
      throw new Error("Forbidden: Only an administrator can reject tasks.");
    }
    if (targetStatus === "waiting_for_approval" && !hasValidServerTaskProof(prevTask.proofs)) {
      throw new Error(
        "Please attach at least one valid proof (screenshot, file, link, or note) before submitting this task for approval.",
      );
    }
  }

  const nowIso = new Date().toISOString();
  const isCompletedOrApproved = targetStatus === "completed" || targetStatus === "approved";
  const wasCompletedOrApproved = prevTask.status === "completed" || prevTask.status === "approved";
  const wasWaitingForApproval = prevTask.status === "waiting_for_approval";
  const isReviewChangesRequested =
    parsed.action === "request_changes" ||
    parsed.action === "reject" ||
    targetStatus === "revision_requested" ||
    targetStatus === "rejected" ||
    (isPrivileged && wasWaitingForApproval && targetStatus === "in_progress");

  const finalStatus: Task["status"] = isCompletedOrApproved
    ? "completed"
    : parsed.action === "request_changes" || parsed.action === "reject"
      ? "in_progress"
      : targetStatus;

  const nextCompletedAt: string | null = isCompletedOrApproved
    ? parsed.completedAt || prevTask.completedAt || nowIso
    : null;
  const nextApprovedBy: string | null = isCompletedOrApproved
    ? prevTask.approvedBy || (isPrivileged ? callerId : null)
    : null;
  const nextApprovedAt: string | null = isCompletedOrApproved
    ? prevTask.approvedAt || (isPrivileged ? nowIso : null)
    : null;

  let nextWeeklyAction: Task["weeklyAction"] | null = parsed.weeklyAction ?? null;
  if (parsed.weeklyAction === undefined) {
    if (isCompletedOrApproved) {
      nextWeeklyAction = "done";
    } else if (finalStatus === "in_progress" && wasCompletedOrApproved) {
      nextWeeklyAction = "resumed";
    } else if (isReviewChangesRequested) {
      nextWeeklyAction = "rework";
    } else {
      nextWeeklyAction = prevTask.weeklyAction ?? null;
    }
  }

  let nextProofs = normalizeTaskProofList(prevTask.proofs);
  if (isCompletedOrApproved && isPrivileged && nextProofs.length > 0) {
    nextProofs = nextProofs.map((p) =>
      p.status === "pending" || !p.status ? { ...p, status: "approved" } : p,
    );
  } else if (isReviewChangesRequested && isPrivileged && nextProofs.length > 0) {
    nextProofs = nextProofs.map((p) =>
      p.status === "pending" || !p.status
        ? {
            ...p,
            status: parsed.action === "reject" ? "rejected" : "revision_requested",
          }
        : p,
    );
  }

  const nextComments = [...(prevTask.comments ?? [])];
  if (parsed.comment && parsed.comment.trim()) {
    nextComments.push({
      id: `cmt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      authorId: callerId,
      body: parsed.comment.trim(),
      at: nowIso,
    });
  }

  const nextDueDate = parsed.dueDate?.trim() || prevTask.dueDate;
  const nextPlannedDate =
    parsed.plannedDate?.trim() ||
    parsed.dueDate?.trim() ||
    prevTask.plannedDate ||
    prevTask.dueDate;

  const updatedTaskDraft: Task = {
    ...prevTask,
    status: finalStatus,
    proofs: nextProofs,
    dueDate: nextDueDate,
    plannedDate: nextPlannedDate,
    comments: nextComments,
    ...(nextCompletedAt ? { completedAt: nextCompletedAt } : {}),
    ...(nextApprovedBy ? { approvedBy: nextApprovedBy } : {}),
    ...(nextApprovedAt ? { approvedAt: nextApprovedAt } : {}),
    ...(nextWeeklyAction ? { weeklyAction: nextWeeklyAction } : {}),
  };
  if (!nextCompletedAt) {
    delete updatedTaskDraft.completedAt;
  }
  if (!nextApprovedBy) {
    delete updatedTaskDraft.approvedBy;
  }
  if (!nextApprovedAt) {
    delete updatedTaskDraft.approvedAt;
  }
  if (!nextWeeklyAction) {
    delete updatedTaskDraft.weeklyAction;
  }

  const pgValues = taskToPgValues(updatedTaskDraft);

  // Execute immediate PostgreSQL UPDATE with RETURNING *
  const updatedRows = await db
    .update(schema.tasks)
    .set({
      status: pgValues.status,
      proofs: pgValues.proofs,
      completedAt: pgValues.completedAt,
      approvedBy: pgValues.approvedBy,
      approvedAt: pgValues.approvedAt,
      weeklyAction: pgValues.weeklyAction,
      dueDate: pgValues.dueDate,
      plannedDate: pgValues.plannedDate,
      comments: pgValues.comments,
    })
    .where(eq(schema.tasks.id, cleanTaskId))
    .returning();

  let persistedRow = updatedRows[0];
  if (!persistedRow) {
    const insertedRows = await db
      .insert(schema.tasks)
      .values(pgValues)
      .onConflictDoUpdate({
        target: schema.tasks.id,
        set: {
          title: pgValues.title,
          description: pgValues.description,
          assigneeId: pgValues.assigneeId,
          assignedById: pgValues.assignedById,
          priority: pgValues.priority,
          status: pgValues.status,
          cadence: pgValues.cadence,
          startDate: pgValues.startDate,
          dueDate: pgValues.dueDate,
          requiredProof: pgValues.requiredProof,
          proofs: pgValues.proofs,
          comments: pgValues.comments,
          completedAt: pgValues.completedAt,
          approvedBy: pgValues.approvedBy,
          approvedAt: pgValues.approvedAt,
          weeklyAction: pgValues.weeklyAction,
          plannedDate: pgValues.plannedDate,
        },
      })
      .returning();
    persistedRow = insertedRows[0];
  }

  const savedTask = persistedRow ? pgRowToTask(persistedRow) : updatedTaskDraft;

  if (existingIdx >= 0) {
    existingTasks[existingIdx] = savedTask;
  } else {
    existingTasks.unshift(savedTask);
  }

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(publicUsers),
    tasks: existingTasks,
    sessionUserId: null,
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

  try {
    const { touchUserLastActive } = await import("./auth.server.ts");
    await touchUserLastActive(callerId);
  } catch {
    /* non-fatal */
  }

  try {
    const { notifyLeadership, notifyUserInPostgres } =
      await import("./portal-notifications.server.ts");
    const callerUser = publicUsers.find((u) => u.id === callerId);
    const assigneeUser = publicUsers.find((u) => u.id === savedTask.assigneeId);

    if (prevTask.status !== savedTask.status && savedTask.status === "waiting_for_approval") {
      const actor = assigneeUser ??
        callerUser ?? {
          id: callerId,
          fullName: callerId,
          email: "",
          department: "Team",
          designation: "Team Member",
          role: context.role,
        };
      const reviewLink = `/tasks?reviewTask=${encodeURIComponent(savedTask.id)}`;
      await notifyLeadership({
        actorUser: actor,
        eventType: "task_submitted",
        title: "Proof Submitted — Waiting for Approval",
        message: `${actor.fullName} submitted proof for task '${savedTask.title}' — Waiting for Approval`,
        link: reviewLink,
        teamsText: `**${actor.fullName}** (${actor.department}) submitted proof for task **'${savedTask.title}'** — Waiting for Approval`,
      });
    } else if (
      isPrivileged &&
      isCompletedOrApproved &&
      !wasCompletedOrApproved &&
      savedTask.assigneeId &&
      savedTask.assigneeId !== callerId
    ) {
      const approverName = callerUser?.fullName || "Admin";
      await notifyUserInPostgres({
        userId: savedTask.assigneeId,
        title: "Task Approved & Completed",
        body: `${approverName} approved your task "${savedTask.title}" and marked it Completed.`,
        link: `/tasks?reviewTask=${encodeURIComponent(savedTask.id)}`,
        eventType: "task_submitted",
      });
    } else if (
      isPrivileged &&
      isReviewChangesRequested &&
      savedTask.assigneeId &&
      savedTask.assigneeId !== callerId
    ) {
      const reviewerName = callerUser?.fullName || "Admin";
      const noteText = parsed.comment?.trim() ? `: ${parsed.comment.trim()}` : "";
      await notifyUserInPostgres({
        userId: savedTask.assigneeId,
        title: "Changes Requested on Task",
        body: `${reviewerName} requested changes on "${savedTask.title}"${noteText} — returned to In Progress.`,
        link: `/tasks?reviewTask=${encodeURIComponent(savedTask.id)}`,
        eventType: "task_submitted",
      });
    }
  } catch (notifyErr) {
    console.error("[SACE Notify] Task status alert dispatch failed:", notifyErr);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: ["tasks", "eod", "leaderboard"],
    });
  } catch (rtErr) {
    console.error("[Workpulse Realtime] Task status broadcast skipped:", rtErr);
  }

  return {
    ok: true as const,
    success: true as const,
    task: savedTask,
  };
}

function normalizeSettingsInputKeys(rawInput: unknown): Record<string, unknown> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return {};
  }
  const src = { ...(rawInput as Record<string, unknown>) };
  if (src["geoFencingEnabled"] === undefined && src["geo_fencing_enabled"] !== undefined) {
    src["geoFencingEnabled"] = src["geo_fencing_enabled"];
  }
  if (src["fixedShiftEnabled"] === undefined && src["fixed_shift_enabled"] !== undefined) {
    src["fixedShiftEnabled"] = src["fixed_shift_enabled"];
  }
  if (src["applyToAllUsers"] === undefined && src["apply_to_all_users"] !== undefined) {
    src["applyToAllUsers"] = src["apply_to_all_users"];
  }
  if (src["officeRadiusMeters"] === undefined && src["office_radius_meters"] !== undefined) {
    src["officeRadiusMeters"] = src["office_radius_meters"];
  }
  if (src["shiftStartTime"] === undefined && src["shift_start_time"] !== undefined) {
    src["shiftStartTime"] = src["shift_start_time"];
  }
  if (src["shiftEndTime"] === undefined && src["shift_end_time"] !== undefined) {
    src["shiftEndTime"] = src["shift_end_time"];
  }
  if (src["portalTimeZone"] === undefined && src["portal_time_zone"] !== undefined) {
    src["portalTimeZone"] = src["portal_time_zone"];
  }
  if (src["enabled"] === undefined && src["geoFencingEnabled"] !== undefined) {
    src["enabled"] = src["geoFencingEnabled"];
  }
  if (src["geoFencingEnabled"] === undefined && src["enabled"] !== undefined) {
    src["geoFencingEnabled"] = src["enabled"];
  }
  return src;
}

export async function getCompanySettingsForAuth() {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const stateRows = await db
    .select()
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);
  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const companySettings = await loadCompanySettingsFromPostgres(existing.officeGeofence);
  const config = mergeOfficeGeofenceWithCompanySettings(existing.officeGeofence, companySettings);

  return {
    ok: true as const,
    settings: companySettings,
    config,
    geoFencingEnabled: companySettings.geoFencingEnabled,
    fixedShiftEnabled: companySettings.fixedShiftEnabled,
  };
}

export async function saveCompanySettingsForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const normalized = normalizeSettingsInputKeys(rawInput);
  const patch = CompanySettingsPatchSchema.parse(normalized);

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const stateRows = await db
    .select()
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);
  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const prevSettings = await loadCompanySettingsFromPostgres(existing.officeGeofence);
  const baseGeofence = mergeOfficeGeofenceWithCompanySettings(
    existing.officeGeofence,
    prevSettings,
  );
  const baseOffices = getConfiguredOffices(baseGeofence);
  const firstOffice = baseOffices[0]!;
  const resolvedRadius =
    patch.radiusMeters ??
    patch.officeRadiusMeters ??
    baseGeofence.radiusMeters ??
    firstOffice.radiusMeters;
  const resolvedOffices =
    patch.offices ??
    baseOffices.map((o, idx) =>
      idx === 0
        ? {
            ...o,
            name: patch.officeName ?? o.name,
            latitude: patch.latitude ?? o.latitude,
            longitude: patch.longitude ?? o.longitude,
            radiusMeters: resolvedRadius,
          }
        : o,
    );

  const nextGeoFencing = patch.geoFencingEnabled ?? patch.enabled ?? prevSettings.geoFencingEnabled;
  const nextFixedShift = patch.fixedShiftEnabled ?? prevSettings.fixedShiftEnabled;

  return saveOfficeGeofenceConfigForAuth(context, {
    enabled: nextGeoFencing,
    geoFencingEnabled: nextGeoFencing,
    fixedShiftEnabled: nextFixedShift,
    applyToAllUsers: patch.applyToAllUsers,
    officeName: patch.officeName ?? baseGeofence.officeName ?? firstOffice.name,
    latitude: patch.latitude ?? baseGeofence.latitude ?? firstOffice.latitude,
    longitude: patch.longitude ?? baseGeofence.longitude ?? firstOffice.longitude,
    radiusMeters: resolvedRadius,
    offices: resolvedOffices,
    shiftStartTime: patch.shiftStartTime ?? baseGeofence.shiftStartTime ?? "09:30",
    shiftEndTime: patch.shiftEndTime ?? baseGeofence.shiftEndTime ?? "18:30",
    lateCarryoverEnabled: patch.lateCarryoverEnabled ?? baseGeofence.lateCarryoverEnabled ?? true,
    autoLogoutEnabled: patch.autoLogoutEnabled ?? baseGeofence.autoLogoutEnabled ?? true,
    autoLogoutGraceMinutes:
      patch.autoLogoutGraceMinutes ?? baseGeofence.autoLogoutGraceMinutes ?? 30,
    portalTimeZone: patch.portalTimeZone ?? baseGeofence.portalTimeZone ?? "Asia/Kolkata",
  });
}

export async function saveOfficeGeofenceConfigForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = OfficeGeofenceSchema.parse(normalizeSettingsInputKeys(rawInput));
  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`geofence-config:${context.userId}`, { limit: 30, windowMs: 60_000 });

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, stripCredentialsFromUsers, toPublicUser } =
    await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, initialUserRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const prevSettings = await loadCompanySettingsFromPostgres(existing.officeGeofence);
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
  const nextGeoFencingEnabled =
    data.geoFencingEnabled ?? data.enabled ?? prevSettings.geoFencingEnabled;
  const nextFixedShiftEnabled = data.fixedShiftEnabled ?? prevSettings.fixedShiftEnabled;
  const shiftStartTime =
    data.shiftStartTime ??
    existing.officeGeofence?.shiftStartTime ??
    prevSettings.shiftStartTime ??
    "09:30";
  const shiftEndTime =
    data.shiftEndTime ??
    existing.officeGeofence?.shiftEndTime ??
    prevSettings.shiftEndTime ??
    "18:30";
  const lateCarryoverEnabled =
    data.lateCarryoverEnabled ??
    existing.officeGeofence?.lateCarryoverEnabled ??
    prevSettings.lateCarryoverEnabled ??
    true;
  const autoLogoutEnabled =
    data.autoLogoutEnabled ??
    existing.officeGeofence?.autoLogoutEnabled ??
    prevSettings.autoLogoutEnabled ??
    true;
  const rawGrace =
    data.autoLogoutGraceMinutes ??
    existing.officeGeofence?.autoLogoutGraceMinutes ??
    prevSettings.autoLogoutGraceMinutes ??
    30;
  const autoLogoutGraceMinutes = Math.max(0, Math.min(480, Math.round(rawGrace)));
  const portalTimeZone = resolvePortalTimeZone(
    data.portalTimeZone ?? existing.officeGeofence?.portalTimeZone ?? prevSettings.portalTimeZone,
  );

  await db
    .insert(schema.companySettings)
    .values({
      id: "default",
      geoFencingEnabled: nextGeoFencingEnabled,
      fixedShiftEnabled: nextFixedShiftEnabled,
      officeRadiusMeters: primaryOffice.radiusMeters,
      shiftStartTime,
      shiftEndTime,
      portalTimeZone,
      lateCarryoverEnabled,
      autoLogoutEnabled,
      autoLogoutGraceMinutes,
      updatedAt: new Date(now),
      updatedBy: context.userId,
    })
    .onConflictDoUpdate({
      target: schema.companySettings.id,
      set: {
        geoFencingEnabled: nextGeoFencingEnabled,
        fixedShiftEnabled: nextFixedShiftEnabled,
        officeRadiusMeters: primaryOffice.radiusMeters,
        shiftStartTime,
        shiftEndTime,
        portalTimeZone,
        lateCarryoverEnabled,
        autoLogoutEnabled,
        autoLogoutGraceMinutes,
        updatedAt: new Date(now),
        updatedBy: context.userId,
      },
    });

  let userRows = initialUserRows;
  if (data.applyToAllUsers !== false) {
    const geoChanged = nextGeoFencingEnabled !== prevSettings.geoFencingEnabled;
    const fixedChanged = nextFixedShiftEnabled !== prevSettings.fixedShiftEnabled;
    const forceAll = data.applyToAllUsers === true;
    const userPatch: Partial<typeof schema.users.$inferInsert> = {};
    if (geoChanged || forceAll) {
      userPatch.geoFencingEnabled = nextGeoFencingEnabled;
      userPatch.geoFenceMandatory = nextGeoFencingEnabled;
    }
    if (fixedChanged || forceAll) {
      userPatch.fixedShiftEnabled = nextFixedShiftEnabled;
      userPatch.fixedShift = nextFixedShiftEnabled;
    }
    if (Object.keys(userPatch).length > 0) {
      await db.update(schema.users).set(userPatch);
      userRows = await db.select().from(schema.users);
    }
  }

  const nextCompanySettings: CompanySettingsConfig = {
    geoFencingEnabled: nextGeoFencingEnabled,
    fixedShiftEnabled: nextFixedShiftEnabled,
    officeRadiusMeters: primaryOffice.radiusMeters,
    shiftStartTime,
    shiftEndTime,
    portalTimeZone,
    lateCarryoverEnabled,
    autoLogoutEnabled,
    autoLogoutGraceMinutes,
    updatedAt: now,
    updatedBy: context.userId,
  };

  const updatedConfig: OfficeGeofenceConfig = {
    enabled: nextGeoFencingEnabled,
    geoFencingEnabled: nextGeoFencingEnabled,
    fixedShiftEnabled: nextFixedShiftEnabled,
    officeName: primaryOffice.name,
    latitude: primaryOffice.latitude,
    longitude: primaryOffice.longitude,
    radiusMeters: primaryOffice.radiusMeters,
    offices: normalizedOffices,
    shiftStartTime,
    shiftEndTime,
    lateCarryoverEnabled,
    autoLogoutEnabled,
    autoLogoutGraceMinutes,
    portalTimeZone,
    updatedAt: now,
    updatedBy: context.userId,
  };

  const auditEntry: AuditLog = {
    id: `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    actorId: context.userId,
    action: "office_geofence_updated",
    detail: `Configured ${normalizedOffices.length} office location(s) (primary "${updatedConfig.officeName}"), Geo-Fencing ${nextGeoFencingEnabled ? "Enabled" : "Disabled"}, Fixed Shift ${nextFixedShiftEnabled ? `${shiftStartTime}–${shiftEndTime}` : "Off (Flexible 9h/day)"}, (${portalTimeZone}), auto-logout ${autoLogoutEnabled ? `${autoLogoutGraceMinutes}m grace` : "Off"}.`,
    at: now,
  };

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
    officeGeofence: updatedConfig,
    companySettings: nextCompanySettings,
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
    areas: ["settings", "users"],
  });

  return {
    ok: true as const,
    config: updatedConfig,
    settings: nextCompanySettings,
    geoFencingEnabled: nextGeoFencingEnabled,
    fixedShiftEnabled: nextFixedShiftEnabled,
  };
}

export async function punchInWithGeofenceForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = PunchInGeofenceSchema.parse(rawInput);
  const { assertModuleAccess } = await import("./permissions.server.ts");
  await assertModuleAccess(context.userId, context.role, "attendance", "edit");

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`punch-in:${context.userId}`, { limit: 20, windowMs: 60_000 });

  const cryptoMod = await import("node:crypto");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  const [stateRows, userRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const [authoritativeAttendance, authoritativeEodReports, companySettings] = await Promise.all([
    loadAuthoritativeAttendanceFromPostgres(existing.attendance),
    loadAuthoritativeEodReportsFromPostgres(existing.eodReports),
    loadCompanySettingsFromPostgres(existing.officeGeofence),
  ]);
  const rawConfig = mergeOfficeGeofenceWithCompanySettings(
    existing.officeGeofence,
    companySettings,
  );
  const portalTimeZone = resolvePortalTimeZone(rawConfig.portalTimeZone);
  const callingUser = userRows.find((u) => u.id === context.userId);
  const publicCallingUser = callingUser ? toPublicUser(callingUser) : null;
  const userWorkMode: "WFO" | "WFH" = callingUser?.workMode === "WFH" ? "WFH" : "WFO";
  const userRequiresGeofence = isGeoFencingEnabled(publicCallingUser, rawConfig);
  const isFixedShift = isFixedShiftEnabled(publicCallingUser, rawConfig);
  const config: OfficeGeofenceConfig = {
    ...DEFAULT_OFFICE_GEOFENCE,
    ...rawConfig,
    portalTimeZone,
    enabled: userRequiresGeofence,
    geoFencingEnabled: userRequiresGeofence,
    fixedShiftEnabled: isFixedShift,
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
  const istDateKey = formatDateKeyInZone(nowDate, "Asia/Kolkata");
  const portalDateKey = formatDateKeyInZone(nowDate, portalTimeZone);
  const todayKey = istDateKey;

  // Enforce Previous-Shift EOD Gate before allowing a new-day punch-in
  const pendingPreviousEod = computePendingPreviousEodForUser({
    userId: context.userId,
    role: context.role,
    attendance: authoritativeAttendance,
    eodReports: authoritativeEodReports,
    todayIst: todayKey,
  });
  if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
    const err = new Error(
      `Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`,
    ) as Error & {
      statusCode?: number;
      missingDate?: string;
      pendingPreviousEod?: PendingPreviousEod;
    };
    err.statusCode = 403;
    err.missingDate = pendingPreviousEod.missingDate;
    err.pendingPreviousEod = pendingPreviousEod;
    throw err;
  }

  const lat = Number(data.latitude.toFixed(6));
  const lon = Number(data.longitude.toFixed(6));

  const evaluation = evaluateGeofence(lat, lon, config);

  const existingAttendance = [...authoritativeAttendance];
  let existingIdx = existingAttendance.findIndex((a) => {
    const pIn = a.punchIn ?? a.punch_in_time ?? null;
    const pOut = a.punchOut ?? a.punch_out_time ?? null;
    const pInIstKey = pIn ? formatDateKeyInZone(new Date(pIn), "Asia/Kolkata") : null;
    return (
      a.userId === context.userId &&
      (a.date === todayKey ||
        a.date === portalDateKey ||
        a.date === data.clientDateKey ||
        pInIstKey === todayKey) &&
      Boolean(pIn) &&
      !pOut &&
      a.status !== "week_off"
    );
  });
  if (existingIdx < 0) {
    existingIdx = existingAttendance.findIndex(
      (a) =>
        a.userId === context.userId &&
        (a.date === todayKey || a.date === portalDateKey || a.date === data.clientDateKey),
    );
  }

  const userShiftForCalc = {
    shiftStartTime: callingUser?.shiftStartTime ?? null,
    shiftEndTime: callingUser?.shiftEndTime ?? null,
    fixedShift: isFixedShift,
    fixedShiftEnabled: isFixedShift,
  };

  if (
    existingIdx >= 0 &&
    (existingAttendance[existingIdx]?.punchIn ?? existingAttendance[existingIdx]?.punch_in_time) &&
    !(existingAttendance[existingIdx]?.punchOut ?? existingAttendance[existingIdx]?.punch_out_time)
  ) {
    const rawRec = existingAttendance[existingIdx]!;
    const effectivePunchIn = (rawRec.punchIn ?? rawRec.punch_in_time)!;
    const computedSchedule = calculateShiftScheduleForPunchIn(
      new Date(effectivePunchIn),
      config,
      userShiftForCalc,
    );
    const resolvedLateMinutes = !isFixedShift
      ? 0
      : typeof rawRec.lateMinutes === "number"
        ? rawRec.lateMinutes
        : computedSchedule.lateMinutes;
    const resolvedRequiredLogoutAt = !isFixedShift
      ? null
      : (rawRec.requiredLogoutAt ?? computedSchedule.requiredLogoutAt);
    const existingRec: AttendanceRecord = {
      ...rawRec,
      date: formatDateKeyInZone(new Date(effectivePunchIn), "Asia/Kolkata") || rawRec.date,
      punchIn: effectivePunchIn,
      punchOut: null,
      punch_in_time: effectivePunchIn,
      punch_out_time: null,
      punch_in_at: effectivePunchIn,
      punch_out_at: null,
      lateMinutes: resolvedLateMinutes,
      requiredLogoutAt: resolvedRequiredLogoutAt,
      ...(isFixedShift ? {} : { status: "in_progress" }),
    };
    const punchInMs = Date.parse(effectivePunchIn);
    const elapsedMs = Number.isFinite(punchInMs) ? Math.max(0, Date.now() - punchInMs) : 0;
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    return {
      ok: true as const,
      success: true as const,
      alreadyPunchedIn: true,
      allowed: true,
      status: existingRec.geofenceStatus ?? evaluation.status,
      distanceMeters: existingRec.punchInDistanceMeters ?? evaluation.distanceMeters,
      radiusMeters: evaluation.radiusMeters,
      officeName: existingRec.matchedOfficeName ?? evaluation.officeName,
      lateMinutes: resolvedLateMinutes,
      requiredLogoutAt: resolvedRequiredLogoutAt,
      record: existingRec,
      attendance: existingRec,
      activePunchIn: {
        id: existingRec.id,
        date: existingRec.date,
        punchIn: effectivePunchIn,
        elapsedMs,
        workMode: userWorkMode,
        matchedOfficeName: existingRec.matchedOfficeName ?? evaluation.officeName,
        geofenceStatus: existingRec.geofenceStatus ?? evaluation.status,
        lateMinutes: resolvedLateMinutes,
        requiredLogoutAt: resolvedRequiredLogoutAt,
        record: existingRec,
        punch_in_time: effectivePunchIn,
        punch_in_at: effectivePunchIn,
        elapsed_seconds: elapsedSeconds,
        work_mode: userWorkMode,
        office_name: existingRec.matchedOfficeName ?? evaluation.officeName,
        late_minutes: resolvedLateMinutes,
        required_logout_at: resolvedRequiredLogoutAt,
      },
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
      success: false as const,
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

  const shiftSchedule = calculateShiftScheduleForPunchIn(nowDate, config, userShiftForCalc);
  const initialPunchStatus: AttendanceStatus = !isFixedShift
    ? "in_progress"
    : shiftSchedule.lateMinutes > 0
      ? "late"
      : "present";

  let savedRecord: AttendanceRecord;
  if (existingIdx >= 0) {
    const prev = existingAttendance[existingIdx]!;
    savedRecord = {
      ...prev,
      date: todayKey,
      punchIn: nowIso,
      punchOut: null,
      punch_in_time: nowIso,
      punch_out_time: null,
      punch_in_at: nowIso,
      punch_out_at: null,
      hours: 0,
      status: initialPunchStatus,
      punchInLatitude: lat,
      punchInLongitude: lon,
      punchInDistanceMeters: evaluation.distanceMeters,
      geofenceStatus: evaluation.status,
      matchedOfficeId: evaluation.officeId,
      matchedOfficeName: evaluation.officeName,
      lateMinutes: shiftSchedule.lateMinutes,
      requiredLogoutAt: shiftSchedule.requiredLogoutAt,
      autoLoggedOut: false,
      autoLogoutAt: null,
    };
    existingAttendance[existingIdx] = savedRecord;
  } else {
    savedRecord = {
      id: cryptoMod.randomUUID().slice(0, 12),
      userId: context.userId,
      date: todayKey,
      punchIn: nowIso,
      punchOut: null,
      punch_in_time: nowIso,
      punch_out_time: null,
      punch_in_at: nowIso,
      punch_out_at: null,
      hours: 0,
      status: initialPunchStatus,
      punchInLatitude: lat,
      punchInLongitude: lon,
      punchInDistanceMeters: evaluation.distanceMeters,
      geofenceStatus: evaluation.status,
      matchedOfficeId: evaluation.officeId,
      matchedOfficeName: evaluation.officeName,
      lateMinutes: shiftSchedule.lateMinutes,
      requiredLogoutAt: shiftSchedule.requiredLogoutAt,
      autoLoggedOut: false,
      autoLogoutAt: null,
    };
    existingAttendance.push(savedRecord);
  }

  await upsertAttendanceToPostgresTable([savedRecord]);

  // Deduplicate any stale closed records for this user on todayKey so the open shift is canonical
  const dedupedAttendance = existingAttendance.filter(
    (a) =>
      a.id === savedRecord.id ||
      a.userId !== context.userId ||
      (a.date !== todayKey && a.date !== portalDateKey && a.date !== data.clientDateKey),
  );

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(userRows.map(toPublicUser)),
    attendance: dedupedAttendance,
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
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["attendance", "leaderboard"],
    });
  } catch {
    /* ignore realtime errors */
  }

  return {
    ok: true as const,
    success: true as const,
    alreadyPunchedIn: false,
    allowed: true,
    status: evaluation.status,
    distanceMeters: evaluation.distanceMeters,
    radiusMeters: evaluation.radiusMeters,
    officeName: evaluation.officeName,
    lateMinutes: shiftSchedule.lateMinutes,
    requiredLogoutAt: shiftSchedule.requiredLogoutAt,
    fixedShift: isFixedShift,
    fixedShiftEnabled: isFixedShift,
    geoFencingEnabled: userRequiresGeofence,
    record: savedRecord,
    attendance: savedRecord,
    activePunchIn: {
      id: savedRecord.id,
      date: savedRecord.date,
      punchIn: savedRecord.punchIn!,
      elapsedMs: 0,
      workMode: userWorkMode,
      matchedOfficeName: savedRecord.matchedOfficeName ?? evaluation.officeName,
      geofenceStatus: savedRecord.geofenceStatus ?? evaluation.status,
      lateMinutes: savedRecord.lateMinutes ?? 0,
      requiredLogoutAt: savedRecord.requiredLogoutAt ?? null,
      record: savedRecord,
      punch_in_time: savedRecord.punchIn!,
      punch_in_at: savedRecord.punchIn!,
      elapsed_seconds: 0,
      work_mode: userWorkMode,
      office_name: savedRecord.matchedOfficeName ?? evaluation.officeName,
      late_minutes: savedRecord.lateMinutes ?? 0,
      required_logout_at: savedRecord.requiredLogoutAt ?? null,
    },
  };
}

export const PunchOutSchema = z.object({
  clientDateKey: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  eodReport: z
    .object({
      id: z.string().min(1).max(128).optional(),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      worked: z.string().max(10_000).optional().default(""),
      completed: z.string().max(10_000).optional().default(""),
      blockers: z.string().max(10_000).optional().default(""),
      hours: z.number().finite().min(0).max(24).optional(),
      taskIds: z.array(z.string()).max(200).optional().default([]),
    })
    .optional(),
});

export async function punchOutForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = PunchOutSchema.parse(rawInput ?? {});
  const { assertModuleAccess } = await import("./permissions.server.ts");
  await assertModuleAccess(context.userId, context.role, "attendance", "edit");

  const cryptoMod = await import("node:crypto");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  const [stateRows, userRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const [authoritativeAttendance, authoritativeEodReports] = await Promise.all([
    loadAuthoritativeAttendanceFromPostgres(existing.attendance),
    loadAuthoritativeEodReportsFromPostgres(existing.eodReports),
  ]);
  const publicUsers = userRows.map(toPublicUser);
  const portalTimeZone = resolvePortalTimeZone(existing.officeGeofence?.portalTimeZone);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const istDateKey = formatDateKeyInZone(nowDate, "Asia/Kolkata");
  const portalDateKey = formatDateKeyInZone(nowDate, portalTimeZone);
  const todayKey = istDateKey;

  const existingAttendance = [...authoritativeAttendance];
  let openIdx = existingAttendance.findIndex((a) => {
    const pIn = a.punchIn ?? a.punch_in_time ?? null;
    const pOut = a.punchOut ?? a.punch_out_time ?? null;
    return a.userId === context.userId && Boolean(pIn) && !pOut && a.status !== "week_off";
  });
  if (openIdx < 0) {
    openIdx = existingAttendance.findIndex(
      (a) =>
        a.userId === context.userId &&
        (a.date === todayKey || a.date === portalDateKey || a.date === data.clientDateKey),
    );
  }

  let updatedRecord: AttendanceRecord | null = null;
  let computedHours = data.eodReport?.hours ?? 0;

  if (
    openIdx >= 0 &&
    (existingAttendance[openIdx]?.punchIn ?? existingAttendance[openIdx]?.punch_in_time)
  ) {
    const prevRec = existingAttendance[openIdx]!;
    const effectivePunchIn = (prevRec.punchIn ?? prevRec.punch_in_time)!;
    const effectivePunchOut = prevRec.punchOut ?? prevRec.punch_out_time ?? nowIso;
    const canonicalDate =
      effectivePunchIn.includes("T") && !Number.isNaN(Date.parse(effectivePunchIn))
        ? formatDateKeyInZone(new Date(effectivePunchIn), "Asia/Kolkata")
        : prevRec.date || todayKey;
    const punchInMs = Date.parse(effectivePunchIn);
    const rawHours = Number.isFinite(punchInMs)
      ? Math.max(0.01, Math.round(((nowDate.getTime() - punchInMs) / 3_600_000) * 100) / 100)
      : prevRec.hours || 0;
    computedHours = rawHours;

    const callingUserRow = userRows.find((u) => u.id === context.userId);
    const isFixedShift = isFixedShiftEnabled(
      callingUserRow ? toPublicUser(callingUserRow) : null,
      existing.companySettings ?? existing.officeGeofence,
    );
    const rawConfig = existing.officeGeofence ?? { ...DEFAULT_OFFICE_GEOFENCE };
    const effectiveConfig: OfficeGeofenceConfig = {
      ...DEFAULT_OFFICE_GEOFENCE,
      ...rawConfig,
      portalTimeZone,
      shiftStartTime:
        callingUserRow?.shiftStartTime ||
        rawConfig.shiftStartTime ||
        DEFAULT_OFFICE_GEOFENCE.shiftStartTime ||
        "09:30",
      shiftEndTime:
        callingUserRow?.shiftEndTime ||
        rawConfig.shiftEndTime ||
        DEFAULT_OFFICE_GEOFENCE.shiftEndTime ||
        "18:30",
    };
    const fallbackSchedule = Number.isFinite(punchInMs)
      ? calculateShiftScheduleForPunchIn(new Date(punchInMs), effectiveConfig, {
          shiftStartTime: callingUserRow?.shiftStartTime ?? null,
          shiftEndTime: callingUserRow?.shiftEndTime ?? null,
          fixedShift: isFixedShift,
          fixedShiftEnabled: isFixedShift,
        })
      : null;
    const resolvedLateMinutes = !isFixedShift
      ? 0
      : typeof prevRec.lateMinutes === "number"
        ? prevRec.lateMinutes
        : (fallbackSchedule?.lateMinutes ?? 0);

    updatedRecord = {
      ...prevRec,
      date: canonicalDate,
      punchIn: effectivePunchIn,
      punchOut: effectivePunchOut,
      punch_in_time: effectivePunchIn,
      punch_out_time: effectivePunchOut,
      punch_in_at: effectivePunchIn,
      punch_out_at: effectivePunchOut,
      hours: rawHours,
      lateMinutes: resolvedLateMinutes,
      requiredLogoutAt: !isFixedShift
        ? null
        : (prevRec.requiredLogoutAt ?? fallbackSchedule?.requiredLogoutAt ?? null),
      status: !isFixedShift
        ? rawHours >= 9
          ? "present"
          : "in_progress"
        : rawHours >= 9 || resolvedLateMinutes <= 0
          ? "present"
          : "late",
    };
    existingAttendance[openIdx] = updatedRecord;
    await upsertAttendanceToPostgresTable([updatedRecord]);
  }

  const existingEodReports = [...authoritativeEodReports];
  let savedEod: EodReport | null = null;
  if (data.eodReport && (data.eodReport.worked.trim() || data.eodReport.completed.trim())) {
    const targetDate = data.eodReport.date || updatedRecord?.date || todayKey;
    const eodIdx = existingEodReports.findIndex(
      (r) => r.userId === context.userId && r.date === targetDate,
    );
    const resolvedEodHours = data.eodReport.hours ?? (computedHours > 0 ? computedHours : 9);
    savedEod = {
      id:
        (eodIdx >= 0 ? existingEodReports[eodIdx]?.id : undefined) ??
        data.eodReport.id ??
        cryptoMod.randomUUID().slice(0, 12),
      userId: context.userId,
      date: targetDate,
      worked: data.eodReport.worked.trim(),
      completed: data.eodReport.completed.trim(),
      blockers: data.eodReport.blockers.trim(),
      hours: resolvedEodHours,
      taskIds: data.eodReport.taskIds ?? [],
      submittedAt: nowIso,
      status: "submitted",
      autoLoggedOut: false,
    };
    if (eodIdx >= 0) {
      existingEodReports[eodIdx] = savedEod;
    } else {
      existingEodReports.unshift(savedEod);
    }
    await upsertEodReportsToPostgresTable([savedEod]);

    if (!updatedRecord) {
      const syntheticPunchIn = new Date(
        nowDate.getTime() - resolvedEodHours * 3_600_000,
      ).toISOString();
      updatedRecord = {
        id: `att-${cryptoMod.randomUUID().slice(0, 12)}`,
        userId: context.userId,
        date: targetDate,
        punchIn: syntheticPunchIn,
        punchOut: nowIso,
        punch_in_time: syntheticPunchIn,
        punch_out_time: nowIso,
        hours: resolvedEodHours,
        status: resolvedEodHours >= 9 ? "present" : "late",
        autoLoggedOut: false,
        autoLogoutAt: null,
      };
      existingAttendance.push(updatedRecord);
      await upsertAttendanceToPostgresTable([updatedRecord]);
    }
  }

  const auditLog: AuditLog = {
    id: cryptoMod.randomUUID().slice(0, 12),
    actorId: context.userId,
    action: "punch_out_recorded",
    detail: `Punched out at ${nowIso} (${computedHours}h logged)`,
    at: nowIso,
  };

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(publicUsers),
    attendance: existingAttendance,
    eodReports: existingEodReports,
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
    /* non-fatal */
  }

  try {
    const { notifyLeadership, notifySuperAdminsOnPunchOutAndCheckDailyEod } =
      await import("./portal-notifications.server.ts");
    await notifySuperAdminsOnPunchOutAndCheckDailyEod({
      prevAttendance: existing.attendance ?? [],
      nextAttendance: existingAttendance,
      prevEodReports: existing.eodReports ?? [],
      nextEodReports: existingEodReports,
      users: publicUsers,
    });
    if (savedEod) {
      const actor = publicUsers.find((u) => u.id === context.userId) ?? {
        id: context.userId,
        fullName: context.userId,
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
        teamsText: `**${actor.fullName}** (${actor.department}) submitted today's EOD report (${savedEod.date})\n\n• **Worked On:** ${savedEod.worked || "—"}\n• **Completed:** ${savedEod.completed || "—"}`,
      });
    }
  } catch (notifyErr) {
    console.error("[SACE Notify] Punch-out alert dispatch failed:", notifyErr);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: savedEod ? ["attendance", "eod", "leaderboard"] : ["attendance", "leaderboard"],
    });
  } catch {
    /* ignore realtime errors */
  }

  const pendingPreviousEod = computePendingPreviousEodForUser({
    userId: context.userId,
    role: context.role,
    attendance: existingAttendance,
    eodReports: existingEodReports,
    todayIst: todayKey,
  });

  return {
    ok: true as const,
    success: true as const,
    record: updatedRecord,
    attendance: updatedRecord,
    eodReport: savedEod,
    activePunchIn: null,
    pendingPreviousEod,
  };
}

export const SubmitEodSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.")
    .optional(),
  worked: z.string().max(10_000).optional().default(""),
  completed: z.string().max(10_000).optional().default(""),
  tasksStatus: z.string().max(10_000).optional().default(""),
  blockers: z.string().max(10_000).optional().default(""),
  hours: z.number().finite().min(0).max(24).optional(),
  taskIds: z.array(z.string()).max(200).optional().default([]),
});

export async function submitEodReportForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = SubmitEodSchema.parse(rawInput ?? {});
  const { assertModuleAccess } = await import("./permissions.server.ts");
  await assertModuleAccess(context.userId, context.role, "eod", "edit");

  const cleanWorked = data.worked.trim();
  const cleanCompleted = (data.completed.trim() || data.tasksStatus.trim()).trim();
  if (!cleanWorked && !cleanCompleted) {
    throw new Error("Please fill in your work summary and completed tasks status.");
  }

  const cryptoMod = await import("node:crypto");
  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  const [stateRows, userRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    db.select().from(schema.users),
  ]);

  const existing = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const [authoritativeAttendance, authoritativeEodReports] = await Promise.all([
    loadAuthoritativeAttendanceFromPostgres(existing.attendance),
    loadAuthoritativeEodReportsFromPostgres(existing.eodReports),
  ]);
  const publicUsers = userRows.map(toPublicUser);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const todayIst = formatDateKeyInZone(nowDate, "Asia/Kolkata");
  const targetDate = data.date || todayIst;

  const existingEodReports = [...authoritativeEodReports];
  const eodIdx = existingEodReports.findIndex(
    (r) => r.userId === context.userId && r.date === targetDate,
  );
  const matchingAtt = authoritativeAttendance.find(
    (a) => a.userId === context.userId && a.date === targetDate,
  );
  const defaultHours =
    data.hours !== undefined && data.hours > 0
      ? data.hours
      : matchingAtt && typeof matchingAtt.hours === "number" && matchingAtt.hours > 0
        ? matchingAtt.hours
        : 9;

  const resolvedId =
    (eodIdx >= 0 ? existingEodReports[eodIdx]?.id : undefined) ??
    data.id ??
    `eod-${cryptoMod.randomUUID().slice(0, 12)}`;

  const savedEod: EodReport = {
    id: resolvedId,
    userId: context.userId,
    date: targetDate,
    worked: cleanWorked || cleanCompleted,
    completed: cleanCompleted || cleanWorked,
    blockers: data.blockers.trim() || "None",
    hours: defaultHours,
    taskIds: data.taskIds ?? [],
    submittedAt: nowIso,
    status: "submitted",
    autoLoggedOut: false,
  };

  // Remove any duplicate or auto-logout placeholder rows for (userId, targetDate) before upserting
  await db
    .delete(schema.eodReports)
    .where(
      and(eq(schema.eodReports.userId, context.userId), eq(schema.eodReports.date, targetDate)),
    )
    .catch(() => {});

  await upsertEodReportsToPostgresTable([savedEod]);

  // Ensure an authoritative non-absent attendance record exists in PostgreSQL for (userId, targetDate)
  const eodCallingUser = publicUsers.find((u) => u.id === context.userId);
  const eodUserFixedShift = isFixedShiftEnabled(
    eodCallingUser,
    existing.companySettings ?? existing.officeGeofence,
  );
  const nextAttendance = [...authoritativeAttendance];
  const attIdx = nextAttendance.findIndex(
    (a) => a.userId === context.userId && a.date === targetDate,
  );
  if (attIdx >= 0) {
    const prevAtt = nextAttendance[attIdx]!;
    const resolvedHours = Math.max(prevAtt.hours || 0, defaultHours);
    const resolvedOut =
      prevAtt.punchOut ??
      prevAtt.punch_out_time ??
      prevAtt.autoLogoutAt ??
      (targetDate === todayIst ? nowIso : `${targetDate}T18:24:00.000Z`);
    const resolvedOutDate = toSafeDate(resolvedOut);
    const resolvedIn =
      prevAtt.punchIn ??
      prevAtt.punch_in_time ??
      toSafeIsoStringOrNow(
        resolvedOutDate ? resolvedOutDate.getTime() - resolvedHours * 3_600_000 : null,
      );
    const repairedAtt: AttendanceRecord = {
      ...prevAtt,
      date: targetDate,
      punchIn: resolvedIn,
      punchOut: resolvedOut,
      punch_in_time: resolvedIn,
      punch_out_time: resolvedOut,
      hours: resolvedHours,
      ...(eodUserFixedShift ? {} : { lateMinutes: 0, requiredLogoutAt: null }),
      status: !eodUserFixedShift
        ? resolvedHours >= 9 || prevAtt.status === "present"
          ? "present"
          : "in_progress"
        : resolvedHours >= 9 || prevAtt.status === "present" || (prevAtt.lateMinutes ?? 0) <= 0
          ? "present"
          : "late",
    };
    nextAttendance[attIdx] = repairedAtt;
    await upsertAttendanceToPostgresTable([repairedAtt]);
  } else {
    const resolvedOut = targetDate === todayIst ? nowIso : `${targetDate}T18:24:00.000Z`;
    const resolvedIn = new Date(Date.parse(resolvedOut) - defaultHours * 3_600_000).toISOString();
    const createdAtt: AttendanceRecord = {
      id: `att-eod-${context.userId}-${targetDate}`,
      userId: context.userId,
      date: targetDate,
      punchIn: resolvedIn,
      punchOut: resolvedOut,
      punch_in_time: resolvedIn,
      punch_out_time: resolvedOut,
      hours: defaultHours,
      status: defaultHours >= 9 ? "present" : eodUserFixedShift ? "late" : "in_progress",
      ...(eodUserFixedShift ? {} : { lateMinutes: 0, requiredLogoutAt: null }),
      autoLoggedOut: false,
      autoLogoutAt: null,
    };
    nextAttendance.push(createdAtt);
    await upsertAttendanceToPostgresTable([createdAtt]);
  }

  const filteredEods = existingEodReports.filter(
    (r) => !(r.userId === context.userId && r.date === targetDate),
  );
  const nextEodReports = [savedEod, ...filteredEods];

  const auditLog: AuditLog = {
    id: cryptoMod.randomUUID().slice(0, 12),
    actorId: context.userId,
    action: targetDate < todayIst ? "previous_shift_eod_submitted" : "eod_submitted",
    detail: `Submitted EOD report for ${targetDate} (${defaultHours}h logged)`,
    at: nowIso,
  };

  const nextState: AppState = {
    ...existing,
    users: stripCredentialsFromUsers(publicUsers),
    attendance: nextAttendance,
    eodReports: nextEodReports,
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
    const { notifyLeadership } = await import("./portal-notifications.server.ts");
    const actor = publicUsers.find((u) => u.id === context.userId) ?? {
      id: context.userId,
      fullName: context.userId,
      email: "",
      department: "Team",
      designation: "Team Member",
      role: context.role,
    };
    const isPriorShift = targetDate < todayIst;
    await notifyLeadership({
      actorUser: actor,
      eventType: "eod_submitted",
      title: `${isPriorShift ? `Previous Shift EOD (${targetDate})` : "EOD Report"}: ${actor.fullName}`,
      message: `${actor.fullName} submitted their EOD report for ${targetDate}`,
      link: "/eod",
      teamsText: `**${actor.fullName}** (${actor.department}) submitted their EOD report for **${targetDate}**\n\n• **Work Summary:** ${savedEod.worked || "—"}\n• **Tasks / Completed:** ${savedEod.completed || "—"}\n• **Blockers:** ${savedEod.blockers || "None"}`,
    });
  } catch (notifyErr) {
    console.error("[SACE Notify] EOD submission alert failed:", notifyErr);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["eod", "attendance", "leaderboard"],
    });
  } catch {
    /* ignore realtime errors */
  }

  const pendingPreviousEod = computePendingPreviousEodForUser({
    userId: context.userId,
    role: context.role,
    attendance: authoritativeAttendance,
    eodReports: nextEodReports,
    todayIst,
  });

  return {
    ok: true as const,
    success: true as const,
    eodReport: savedEod,
    pendingPreviousEod,
  };
}

export async function savePortalBrandingConfigForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = PortalBrandingSchema.parse(rawInput);
  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`branding-config:${context.userId}`, { limit: 30, windowMs: 60_000 });

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { stripCredentialsFromUsers, toPublicUser } = await import("./auth.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  const [stateRows, userRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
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
}

// ============================================================================
// Direct PostgreSQL CRUD for Vault Items, Leads, Support Tickets & Leaderboard
// ============================================================================

const VaultItemInputSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    companyId: z.string().max(128).optional(),
    title: z.string().trim().min(1).max(240),
    category: z.enum(["Passwords", "Secrets", "Credentials", "Small Text"]).catch("Small Text"),
    username: z.string().max(500).optional(),
    secretValue: z.string().max(128_000).optional(),
    url: z.string().max(2000).optional(),
    notes: z.string().max(10_000).optional(),
    passcode: z.string().max(256).nullable().optional(),
    sharedWithUserIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    creatorId: z.string().max(128).optional(),
    createdBy: z.string().max(128).optional(),
    recipientId: z.string().max(128).nullable().optional().default(null),
    visibility: z.enum(["close", "open", "all"]).catch("close"),
    passwordProtected: z.boolean().optional().default(false),
    encryptedPayload: z.string().max(128_000).optional().default(""),
    iv: z.string().max(512).optional().default(""),
    salt: z.string().max(512).optional().default(""),
    checkedByRecipient: z.boolean().optional().default(false),
    createdAt: z.string().max(64).optional(),
    unlockedAt: z.string().max(64).nullable().optional(),
  })
  .passthrough();

const UpsertVaultPayloadSchema = z.union([
  z.object({ item: VaultItemInputSchema }),
  z.object({ vaultItem: VaultItemInputSchema }),
  VaultItemInputSchema,
]);

export async function listVaultItemsForAuth(context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, perms] = await Promise.all([
    db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  if (context.role !== "super_admin" && !perms.vault?.view) {
    return { ok: true as const, success: true as const, vaultItems: [] as VaultItem[] };
  }

  const legacyItems = (stateRows[0]?.data as Partial<AppState> | undefined)?.vaultItems;
  const allItems = await loadAuthoritativeVaultItemsFromPostgres(legacyItems);
  const callerId = context.userId;
  const visible = allItems.filter(
    (v) =>
      v.creatorId === callerId ||
      v.recipientId === callerId ||
      (v.sharedWithUserIds ?? []).includes(callerId) ||
      (v.visibility === "open" && !v.recipientId && (v.sharedWithUserIds ?? []).length === 0),
  );

  return { ok: true as const, success: true as const, vaultItems: visible, items: visible };
}

export async function upsertVaultItemForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const parsed = UpsertVaultPayloadSchema.parse(rawInput);
  const rawItem =
    "item" in parsed ? parsed.item : "vaultItem" in parsed ? parsed.vaultItem : parsed;

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`upsert-vault:${context.userId}`, { limit: 120, windowMs: 60_000 });

  const cryptoMod = await import("node:crypto");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.vault?.edit) {
    throw new Error("Forbidden: View-Only access for Vault / Credentials.");
  }

  const callerId = context.userId;
  const itemId = (rawItem.id || `v-${cryptoMod.randomUUID().slice(0, 12)}`).trim();
  const normalizedVisibility: VaultVisibility =
    rawItem.visibility === "open" || rawItem.visibility === "all" ? "open" : "close";

  const [existingRows, stateRows] = await Promise.all([
    db.select().from(schema.vaultItems).where(eq(schema.vaultItems.id, itemId)).limit(1),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);

  const existingPgRow = existingRows[0];
  const existingRow = existingPgRow ? pgRowToVaultItem(existingPgRow) : undefined;

  const incomingShared = Array.isArray(rawItem.sharedWithUserIds)
    ? rawItem.sharedWithUserIds.filter(
        (x): x is string => typeof x === "string" && x.trim().length > 0,
      )
    : [];
  const incomingRecipient =
    rawItem.recipientId && String(rawItem.recipientId).trim()
      ? String(rawItem.recipientId).trim()
      : null;
  const normalizedSharedIds = Array.from(
    new Set([
      ...incomingShared.map((x) => x.trim()),
      ...(incomingRecipient ? [incomingRecipient] : []),
    ]),
  ).filter((uid) => uid !== callerId);
  const primaryRecipientId = incomingRecipient ?? normalizedSharedIds[0] ?? null;

  let candidate: VaultItem & {
    companyId?: string;
    username?: string;
    secretValue?: string;
    url?: string;
    notes?: string;
    passcode?: string | null;
  };
  let recipientsToDeliver: string[] = [];

  if (existingRow && existingPgRow) {
    const existingSharedSet = new Set([
      ...(existingRow.sharedWithUserIds ?? []),
      ...(existingRow.recipientId ? [existingRow.recipientId] : []),
    ]);

    if (existingRow.creatorId === callerId || context.role === "super_admin") {
      const nextPasscode =
        typeof rawItem.passcode === "string" && rawItem.passcode.trim().length > 0
          ? rawItem.passcode
          : (existingPgRow.passcode ?? null);
      const passcodeChanged =
        typeof rawItem.passcode === "string" &&
        rawItem.passcode.trim().length > 0 &&
        rawItem.passcode !== existingPgRow.passcode;

      const nextSharedIds =
        normalizedSharedIds.length > 0 || rawItem.sharedWithUserIds !== undefined
          ? normalizedSharedIds
          : Array.from(existingSharedSet).filter((uid) => uid !== existingRow.creatorId);
      const nextRecipientId =
        rawItem.recipientId !== undefined
          ? primaryRecipientId
          : (existingRow.recipientId ?? nextSharedIds[0] ?? null);

      recipientsToDeliver = passcodeChanged
        ? nextSharedIds.filter((uid) => uid !== callerId)
        : nextSharedIds.filter((uid) => uid !== callerId && !existingSharedSet.has(uid));

      candidate = {
        ...existingRow,
        title: rawItem.title.trim(),
        category: rawItem.category,
        recipientId: nextRecipientId,
        sharedWithUserIds: nextSharedIds,
        passcode: nextPasscode,
        username: rawItem.username ?? existingPgRow.username ?? "",
        secretValue: rawItem.secretValue ?? existingPgRow.secretValue ?? "",
        url: rawItem.url ?? existingPgRow.url ?? "",
        notes: rawItem.notes ?? existingPgRow.notes ?? "",
        visibility: normalizedVisibility,
        passwordProtected: Boolean(rawItem.passwordProtected),
        encryptedPayload: rawItem.encryptedPayload || existingRow.encryptedPayload,
        iv: rawItem.iv || existingRow.iv,
        salt: rawItem.salt || existingRow.salt,
        checkedByRecipient: Boolean(rawItem.checkedByRecipient),
        unlockedAt: rawItem.unlockedAt ?? existingRow.unlockedAt ?? null,
      };
    } else if (existingSharedSet.has(callerId)) {
      candidate = {
        ...existingRow,
        passcode: existingPgRow.passcode ?? null,
        username: existingPgRow.username ?? "",
        secretValue: existingPgRow.secretValue ?? "",
        url: existingPgRow.url ?? "",
        notes: existingPgRow.notes ?? "",
        checkedByRecipient: Boolean(rawItem.checkedByRecipient ?? existingRow.checkedByRecipient),
        unlockedAt: rawItem.unlockedAt ?? existingRow.unlockedAt ?? null,
      };
    } else {
      throw new Error("Forbidden: You can only modify vault items created by or shared with you.");
    }
  } else {
    const cleanPasscode =
      typeof rawItem.passcode === "string" && rawItem.passcode.trim().length > 0
        ? rawItem.passcode
        : null;
    recipientsToDeliver = normalizedSharedIds.filter((uid) => uid !== callerId);
    candidate = {
      id: itemId,
      title: rawItem.title.trim(),
      category: rawItem.category,
      creatorId: callerId,
      recipientId: primaryRecipientId,
      sharedWithUserIds: normalizedSharedIds,
      passcode: cleanPasscode,
      username: rawItem.username ?? "",
      secretValue: rawItem.secretValue ?? "",
      url: rawItem.url ?? "",
      notes: rawItem.notes ?? "",
      visibility: normalizedVisibility,
      passwordProtected: Boolean(rawItem.passwordProtected),
      encryptedPayload: rawItem.encryptedPayload ?? "",
      iv: rawItem.iv ?? "",
      salt: rawItem.salt ?? "",
      checkedByRecipient: Boolean(rawItem.checkedByRecipient),
      createdAt: toSafeIsoStringOrNow(rawItem.createdAt),
      unlockedAt: rawItem.unlockedAt ? toSafeIsoString(rawItem.unlockedAt) : null,
    };
  }

  const pgValues = vaultItemToPgValues({
    ...candidate,
    ...(rawItem.companyId ? { companyId: rawItem.companyId } : {}),
  });

  const deliveredEvents: Array<{
    recipientId: string;
    conversation: Conversation;
    message: Message;
    notification: AppNotification;
  }> = [];

  const savedItem = await db.transaction(async (tx) => {
    const [persistedRow] = await tx
      .insert(schema.vaultItems)
      .values(pgValues)
      .onConflictDoUpdate({
        target: schema.vaultItems.id,
        set: {
          companyId: pgValues.companyId,
          title: pgValues.title,
          category: pgValues.category,
          username: pgValues.username,
          secretValue: pgValues.secretValue,
          url: pgValues.url,
          notes: pgValues.notes,
          passcode: pgValues.passcode,
          sharedWithUserIds: pgValues.sharedWithUserIds,
          creatorId: pgValues.creatorId,
          createdBy: pgValues.createdBy,
          recipientId: pgValues.recipientId,
          visibility: pgValues.visibility,
          passwordProtected: pgValues.passwordProtected,
          encryptedPayload: pgValues.encryptedPayload,
          iv: pgValues.iv,
          salt: pgValues.salt,
          checkedByRecipient: pgValues.checkedByRecipient,
          createdAt: pgValues.createdAt,
          unlockedAt: pgValues.unlockedAt,
        },
      })
      .returning();

    const itemResult = persistedRow ? pgRowToVaultItem(persistedRow) : pgRowToVaultItem(pgValues);

    if (recipientsToDeliver.length > 0) {
      const [userRows, convRows] = await Promise.all([
        tx
          .select({
            id: schema.users.id,
            fullName: schema.users.fullName,
            active: schema.users.active,
          })
          .from(schema.users),
        tx.select().from(schema.conversations),
      ]);

      const userById = new Map(userRows.map((u) => [u.id, u]));
      const creatorName = userById.get(callerId)?.fullName ?? "A teammate";
      const nowDate = toSafeDateOrNow(new Date());
      const nowIso = toSafeIsoStringOrNow(nowDate);
      const effectivePasscode = pgValues.passcode;

      for (const rid of recipientsToDeliver) {
        const targetUser = userById.get(rid);
        if (!targetUser) continue;

        const existingDirect = convRows.find(
          (c) =>
            c.kind === "direct" &&
            Array.isArray(c.participantIds) &&
            c.participantIds.length === 2 &&
            c.participantIds.includes(callerId) &&
            c.participantIds.includes(rid),
        );

        let convObj: Conversation;
        if (existingDirect) {
          await tx
            .update(schema.conversations)
            .set({ updatedAt: nowIso })
            .where(eq(schema.conversations.id, existingDirect.id));
          convObj = {
            id: existingDirect.id,
            name: existingDirect.name,
            kind: "direct",
            participantIds: Array.isArray(existingDirect.participantIds)
              ? existingDirect.participantIds
              : [callerId, rid],
            topic: existingDirect.topic ?? null,
            createdBy: existingDirect.createdBy ?? null,
            createdAt: toSafeIsoString(existingDirect.createdAt),
            updatedAt: nowIso,
          };
        } else {
          const newConvId = `conv-${cryptoMod.randomUUID().slice(0, 12)}`;
          convObj = {
            id: newConvId,
            name: targetUser.fullName,
            kind: "direct",
            participantIds: [callerId, rid],
            topic: null,
            createdBy: callerId,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          await tx.insert(schema.conversations).values({
            id: convObj.id,
            name: convObj.name,
            kind: "direct",
            participantIds: convObj.participantIds,
            topic: null,
            createdBy: callerId,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }

        const dmBody = effectivePasscode
          ? [
              `🔐 Vault Item Shared: ${itemResult.title}`,
              `Category: ${itemResult.category}`,
              `Passcode: ${effectivePasscode}`,
              "",
              `Open in Vault: /vault?check=${itemResult.id}`,
            ].join("\n")
          : [
              `🔐 Vault Item Shared: ${itemResult.title}`,
              `Category: ${itemResult.category}`,
              "",
              `Open in Vault: /vault?check=${itemResult.id}`,
            ].join("\n");

        const msgId = `msg-${cryptoMod.randomUUID().slice(0, 12)}`;
        const [insertedMsg] = await tx
          .insert(schema.messages)
          .values({
            id: msgId,
            companyId: pgValues.companyId,
            conversationId: convObj.id,
            senderId: callerId,
            recipientId: rid,
            channelId: convObj.id,
            body: dmBody,
            at: nowIso,
            createdAt: nowDate,
            readBy: [callerId],
            isRead: false,
            attachment: null,
            attachments: [],
          })
          .returning();

        const messageObj: Message = {
          id: insertedMsg?.id ?? msgId,
          conversationId: convObj.id,
          senderId: callerId,
          body: dmBody,
          at: toSafeIsoStringOrNow(insertedMsg?.at ?? nowIso),
          readBy: [callerId],
        };

        const notifId = `notif-${cryptoMod.randomUUID().slice(0, 12)}`;
        const notifObj: AppNotification = {
          id: notifId,
          userId: rid,
          title: "Vault Item Shared",
          body: effectivePasscode
            ? `${creatorName} shared a Vault item '${itemResult.title}' with you. Check your Direct Messages for the passcode.`
            : `${creatorName} shared a Vault item '${itemResult.title}' with you.`,
          at: nowIso,
          read: false,
          href: `/vault?check=${itemResult.id}`,
          eventType: "other",
        };

        await tx.insert(schema.notifications).values({
          id: notifObj.id,
          userId: notifObj.userId,
          title: notifObj.title,
          body: notifObj.body,
          at: notifObj.at,
          read: false,
          href: notifObj.href ?? null,
        });

        deliveredEvents.push({
          recipientId: rid,
          conversation: convObj,
          message: messageObj,
          notification: notifObj,
        });
      }
    }

    return itemResult;
  });

  // Keep portal_state snapshot in sync (vaultItems + notifications)
  try {
    const current = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const list = Array.isArray(current.vaultItems) ? [...current.vaultItems] : [];
    const idx = list.findIndex((x) => x.id === savedItem.id);
    if (idx >= 0) list[idx] = savedItem;
    else list.unshift(savedItem);

    const newNotifications = deliveredEvents.map((ev) => ev.notification);
    const existingNotifs = Array.isArray(current.notifications) ? current.notifications : [];
    const existingNotifIds = new Set(existingNotifs.map((n) => n.id));
    const mergedNotifications = [
      ...newNotifications.filter((n) => !existingNotifIds.has(n.id)),
      ...existingNotifs,
    ].slice(0, 5000);

    await db
      .insert(schema.portalState)
      .values({
        id: PORTAL_STATE_ID,
        data: { ...current, vaultItems: list, notifications: mergedNotifications },
      })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: {
          data: { ...current, vaultItems: list, notifications: mergedNotifications },
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn("[Workpulse Vault] Non-fatal portal_state snapshot sync error:", err);
  }

  try {
    const { publishBroadcast, publishToUsers } = await import("./realtime.server.ts");
    for (const ev of deliveredEvents) {
      publishToUsers([callerId, ev.recipientId], "conversation:upsert", {
        conversation: ev.conversation,
      });
      publishToUsers([callerId, ev.recipientId], "message:new", {
        message: ev.message,
        conversation: ev.conversation,
      });
      publishToUsers([ev.recipientId], "notification:new", {
        notification: ev.notification,
      });
    }
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: deliveredEvents.length > 0 ? ["vault", "messages", "notifications"] : ["vault"],
    });
  } catch {
    /* ignore */
  }

  return {
    ok: true as const,
    success: true as const,
    vaultItem: savedItem,
    item: savedItem,
    deliveredRecipientsCount: deliveredEvents.length,
  };
}

const UnlockVaultPayloadSchema = z.object({
  passcode: z.string().min(1, "Enter the vault passcode.").max(256),
  markChecked: z.boolean().optional().default(true),
});

export async function unlockVaultItemForAuth(
  context: { userId: string; role: User["role"] },
  itemId: string,
  rawInput: unknown,
) {
  const cleanId = itemId.trim();
  if (!cleanId) {
    throw new Error("Missing vault item ID.");
  }

  const parsed = UnlockVaultPayloadSchema.parse(rawInput);

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`unlock-vault:${context.userId}:${cleanId}`, {
    limit: 30,
    windowMs: 60_000,
  });

  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.vault?.view) {
    throw new Error("Forbidden: You do not have permission to access Vault items.");
  }

  const rows = await db
    .select()
    .from(schema.vaultItems)
    .where(eq(schema.vaultItems.id, cleanId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new Error("Vault item not found.");
  }

  const item = pgRowToVaultItem(row);
  const callerId = context.userId;
  const isRecipient =
    item.recipientId === callerId || (item.sharedWithUserIds ?? []).includes(callerId);
  const hasAccess =
    item.creatorId === callerId ||
    isRecipient ||
    (item.visibility === "open" &&
      !item.recipientId &&
      (item.sharedWithUserIds ?? []).length === 0) ||
    context.role === "super_admin";

  if (!hasAccess) {
    throw new Error("Forbidden: You do not have access to this vault item.");
  }

  const storedPasscode =
    typeof row.passcode === "string" && row.passcode.length > 0 ? row.passcode : null;
  if (storedPasscode) {
    const candidate = parsed.passcode;
    const matches = candidate === storedPasscode || candidate.trim() === storedPasscode.trim();
    if (!matches) {
      throw new Error(
        "Forbidden: Incorrect passcode. Check your Direct Messages for the exact passcode.",
      );
    }
  }

  const nowIso = toSafeIsoStringOrNow(new Date());
  let updatedItem = item;
  if (parsed.markChecked && isRecipient && !item.checkedByRecipient && storedPasscode) {
    const [updatedRow] = await db
      .update(schema.vaultItems)
      .set({ checkedByRecipient: true, unlockedAt: nowIso })
      .where(eq(schema.vaultItems.id, cleanId))
      .returning();
    if (updatedRow) {
      updatedItem = pgRowToVaultItem(updatedRow);
    }
  }

  // Mark related Vault notifications as read for this recipient
  if (isRecipient && storedPasscode) {
    const hrefMatch = `/vault?check=${cleanId}`;
    await db
      .update(schema.notifications)
      .set({ read: true })
      .where(
        and(eq(schema.notifications.userId, callerId), eq(schema.notifications.href, hrefMatch)),
      )
      .catch(() => undefined);

    try {
      const stateRows = await db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1);
      const current = stateRows[0]?.data as AppState | undefined;
      if (current) {
        const nextVaults = (current.vaultItems ?? []).map((v) =>
          v.id === cleanId ? updatedItem : v,
        );
        const nextNotifs = (current.notifications ?? []).map((n) =>
          n.userId === callerId && n.href === hrefMatch ? { ...n, read: true } : n,
        );
        await db
          .update(schema.portalState)
          .set({
            data: { ...current, vaultItems: nextVaults, notifications: nextNotifs },
            updatedAt: new Date(),
          })
          .where(eq(schema.portalState.id, PORTAL_STATE_ID));
      }
    } catch {
      /* non-fatal */
    }
  }

  return {
    ok: true as const,
    success: true as const,
    verified: Boolean(storedPasscode),
    verifyClientSide: !storedPasscode,
    vaultItem: updatedItem,
    unlockedData: storedPasscode
      ? {
          username: row.username ?? "",
          secretValue: row.secretValue ?? "",
          url: row.url ?? "",
          notes: row.notes ?? "",
        }
      : null,
  };
}

export async function deleteVaultItemForAuth(
  context: { userId: string; role: User["role"] },
  itemIdOrPayload: string | { id?: string; itemId?: string } | unknown,
) {
  const rawId =
    typeof itemIdOrPayload === "string"
      ? itemIdOrPayload
      : itemIdOrPayload && typeof itemIdOrPayload === "object"
        ? String(
            (itemIdOrPayload as { id?: unknown; itemId?: unknown }).id ??
              (itemIdOrPayload as { id?: unknown; itemId?: unknown }).itemId ??
              "",
          )
        : "";
  const cleanId = rawId.trim();
  if (!cleanId) throw new Error("Missing vault item ID.");

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.vault?.edit) {
    throw new Error("Forbidden: View-Only access for Vault / Credentials.");
  }

  const existingRows = await db
    .select()
    .from(schema.vaultItems)
    .where(eq(schema.vaultItems.id, cleanId))
    .limit(1);
  const existingRow = existingRows[0];
  if (
    existingRow &&
    existingRow.creatorId !== context.userId &&
    existingRow.createdBy !== context.userId &&
    context.role !== "super_admin"
  ) {
    throw new Error("Forbidden: Only the creator or Super Admin can delete this vault item.");
  }

  await db.delete(schema.vaultItems).where(eq(schema.vaultItems.id, cleanId));

  try {
    const stateRows = await db
      .select()
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const current = stateRows[0]?.data as AppState | undefined;
    if (current && Array.isArray(current.vaultItems)) {
      const nextList = current.vaultItems.filter((v) => v.id !== cleanId);
      await db
        .update(schema.portalState)
        .set({ data: { ...current, vaultItems: nextList }, updatedAt: new Date() })
        .where(eq(schema.portalState.id, PORTAL_STATE_ID));
    }
  } catch {
    /* ignore */
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["vault"],
    });
  } catch {
    /* ignore */
  }

  return { ok: true as const, success: true as const, deletedId: cleanId };
}

const LeadInputSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    companyId: z.string().max(128).optional(),
    name: z.string().trim().min(1).max(240),
    email: z.string().max(240).optional(),
    phone: z.string().max(120).optional(),
    companyName: z.string().max(240).optional(),
    description: z.string().max(4000).optional().default(""),
    source: z.string().max(500).optional().default(""),
    status: z.string().max(120).optional(),
    value: z.union([z.number(), z.string()]).optional(),
    assignedTo: z.string().max(128).nullable().optional(),
    notes: z.string().max(4000).optional(),
    uploadedById: z.string().max(128).optional(),
    createdBy: z.string().max(128).optional(),
    uploadedAt: z.string().max(64).optional(),
    createdAt: z.string().max(64).optional(),
    visibility: z.enum(["public", "private"]).catch("public"),
    locked: z.boolean().optional().default(false),
    records: z.number().int().min(0).max(100_000_000).optional().default(0),
    tags: z.array(z.string()).max(100).optional().default([]),
  })
  .passthrough();

const UpsertLeadPayloadSchema = z.union([
  z.object({ lead: LeadInputSchema }),
  z.object({ dataset: LeadInputSchema }),
  LeadInputSchema,
]);

export async function listLeadsForAuth(context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, perms] = await Promise.all([
    db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  if (context.role !== "super_admin" && !perms.dashboard?.view) {
    return { ok: true as const, success: true as const, leads: [] as LeadDataset[] };
  }

  const legacyLeads = (stateRows[0]?.data as Partial<AppState> | undefined)?.leads;
  const allLeads = await loadAuthoritativeLeadsFromPostgres(legacyLeads);
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  const visible = isPrivileged
    ? allLeads
    : allLeads.filter((l) => l.visibility === "public" || l.uploadedById === context.userId);

  return { ok: true as const, success: true as const, leads: visible };
}

export async function upsertLeadForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const parsed = UpsertLeadPayloadSchema.parse(rawInput);
  const rawLead = "lead" in parsed ? parsed.lead : "dataset" in parsed ? parsed.dataset : parsed;

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`upsert-lead:${context.userId}`, { limit: 120, windowMs: 60_000 });

  const cryptoMod = await import("node:crypto");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.dashboard?.edit) {
    throw new Error("Forbidden: View-Only access for Leads Repository.");
  }

  const callerId = context.userId;
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  const leadId = (rawLead.id || `lead-${cryptoMod.randomUUID().slice(0, 12)}`).trim();

  const [existingRows, stateRows] = await Promise.all([
    db.select().from(schema.leads).where(eq(schema.leads.id, leadId)).limit(1),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);

  const existingRow = existingRows[0] ? pgRowToLead(existingRows[0]) : undefined;
  if (existingRow && !isPrivileged && existingRow.uploadedById !== callerId) {
    throw new Error("Forbidden: You can only modify lead datasets uploaded by you.");
  }

  const candidate: LeadDataset = {
    id: leadId,
    name: rawLead.name.trim(),
    description: rawLead.description || rawLead.notes || existingRow?.description || "",
    source: (rawLead.source || existingRow?.source || "Manual entry").trim(),
    uploadedById:
      existingRow?.uploadedById || rawLead.uploadedById || rawLead.createdBy || callerId,
    uploadedAt: existingRow?.uploadedAt || toSafeDateKey(rawLead.uploadedAt),
    visibility: rawLead.visibility ?? existingRow?.visibility ?? "public",
    locked: Boolean(rawLead.locked ?? existingRow?.locked ?? false),
    records: typeof rawLead.records === "number" ? rawLead.records : (existingRow?.records ?? 0),
    tags: Array.isArray(rawLead.tags) ? rawLead.tags : (existingRow?.tags ?? []),
  };

  const pgValues = leadToPgValues({
    ...candidate,
    ...(rawLead.companyId ? { companyId: rawLead.companyId } : {}),
    ...(rawLead.email ? { email: rawLead.email } : {}),
    ...(rawLead.phone ? { phone: rawLead.phone } : {}),
    ...(rawLead.companyName ? { companyName: rawLead.companyName } : {}),
    ...(rawLead.status ? { status: rawLead.status } : {}),
    ...(rawLead.value !== undefined ? { value: rawLead.value } : {}),
    ...(rawLead.assignedTo !== undefined ? { assignedTo: rawLead.assignedTo } : {}),
    ...(rawLead.notes ? { notes: rawLead.notes } : {}),
  });
  const [persistedRow] = await db
    .insert(schema.leads)
    .values(pgValues)
    .onConflictDoUpdate({
      target: schema.leads.id,
      set: {
        companyId: pgValues.companyId,
        name: pgValues.name,
        email: pgValues.email,
        phone: pgValues.phone,
        companyName: pgValues.companyName,
        description: pgValues.description,
        source: pgValues.source,
        status: pgValues.status,
        value: pgValues.value,
        assignedTo: pgValues.assignedTo,
        notes: pgValues.notes,
        uploadedById: pgValues.uploadedById,
        createdBy: pgValues.createdBy,
        uploadedAt: pgValues.uploadedAt,
        visibility: pgValues.visibility,
        locked: pgValues.locked,
        records: pgValues.records,
        tags: pgValues.tags,
      },
    })
    .returning();

  const savedLead = persistedRow ? pgRowToLead(persistedRow) : candidate;

  try {
    const current = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const list = Array.isArray(current.leads) ? [...current.leads] : [];
    const idx = list.findIndex((x) => x.id === savedLead.id);
    if (idx >= 0) list[idx] = savedLead;
    else list.unshift(savedLead);
    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: { ...current, leads: list } })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: { ...current, leads: list }, updatedAt: new Date() },
      });
  } catch (err) {
    console.warn("[Workpulse Leads] Non-fatal portal_state snapshot sync error:", err);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: ["leads"],
    });
  } catch {
    /* ignore */
  }

  return { ok: true as const, success: true as const, lead: savedLead };
}

export async function deleteLeadForAuth(
  context: { userId: string; role: User["role"] },
  leadIdOrPayload: string | { id?: string; leadId?: string } | unknown,
) {
  const rawId =
    typeof leadIdOrPayload === "string"
      ? leadIdOrPayload
      : leadIdOrPayload && typeof leadIdOrPayload === "object"
        ? String(
            (leadIdOrPayload as { id?: unknown; leadId?: unknown }).id ??
              (leadIdOrPayload as { id?: unknown; leadId?: unknown }).leadId ??
              "",
          )
        : "";
  const cleanId = rawId.trim();
  if (!cleanId) throw new Error("Missing lead ID.");

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.dashboard?.edit) {
    throw new Error("Forbidden: View-Only access for Leads Repository.");
  }

  const existingRows = await db
    .select()
    .from(schema.leads)
    .where(eq(schema.leads.id, cleanId))
    .limit(1);
  const existingRow = existingRows[0];
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  if (
    existingRow &&
    !isPrivileged &&
    existingRow.uploadedById !== context.userId &&
    existingRow.createdBy !== context.userId
  ) {
    throw new Error("Forbidden: Only the creator or Admin can delete this lead dataset.");
  }

  await db.delete(schema.leads).where(eq(schema.leads.id, cleanId));

  try {
    const stateRows = await db
      .select()
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const current = stateRows[0]?.data as AppState | undefined;
    if (current && Array.isArray(current.leads)) {
      const nextList = current.leads.filter((l) => l.id !== cleanId);
      await db
        .update(schema.portalState)
        .set({ data: { ...current, leads: nextList }, updatedAt: new Date() })
        .where(eq(schema.portalState.id, PORTAL_STATE_ID));
    }
  } catch {
    /* ignore */
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["leads"],
    });
  } catch {
    /* ignore */
  }

  return { ok: true as const, success: true as const, deletedId: cleanId };
}

const TicketCommentSchema = z.object({
  id: z.string().min(1).max(128),
  authorId: z.string().min(1).max(128),
  body: z.string().min(1).max(10_000),
  at: z
    .union([z.string(), z.number(), z.date()])
    .optional()
    .transform((v) => toSafeIsoStringOrNow(v)),
  internal: z.boolean().optional().default(false),
});

const TicketInputSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    companyId: z.string().max(128).optional(),
    code: z.string().max(64).optional(),
    subject: z.string().trim().min(1).max(400),
    category: z.enum(["platform", "hr", "work", "it", "payroll", "other"]).catch("platform"),
    description: z.string().max(10_000).optional().default(""),
    priority: z.enum(["low", "medium", "high", "urgent"]).catch("medium"),
    status: z
      .enum(["created", "open", "in_progress", "waiting_employee", "completed", "closed"])
      .catch("open"),
    attachments: z.array(z.unknown()).optional(),
    createdById: z.string().max(128).optional(),
    createdBy: z.string().max(128).optional(),
    ownerId: z.string().max(128).nullable().optional().default(null),
    assignedTo: z.string().max(128).nullable().optional(),
    createdAt: z.union([z.string(), z.number(), z.date()]).optional(),
    updatedAt: z.union([z.string(), z.number(), z.date()]).optional(),
    comments: z.array(TicketCommentSchema).max(500).optional().default([]),
  })
  .passthrough();

const UpsertTicketPayloadSchema = z.union([
  z.object({ ticket: TicketInputSchema }),
  z.object({ supportTicket: TicketInputSchema }),
  TicketInputSchema,
]);

export async function listTicketsForAuth(context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const [stateRows, perms] = await Promise.all([
    db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
  ]);

  if (context.role !== "super_admin" && !perms.messages_tickets?.view) {
    return {
      ok: true as const,
      success: true as const,
      tickets: [] as Ticket[],
      supportTickets: [] as Ticket[],
    };
  }

  const legacyTickets = (stateRows[0]?.data as Partial<AppState> | undefined)?.tickets;
  const allTickets = await loadAuthoritativeTicketsFromPostgres(legacyTickets);
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  const callerId = context.userId;

  const visible = allTickets
    .filter((t) => isPrivileged || t.createdById === callerId || t.ownerId === callerId)
    .map((t) => ({
      ...t,
      comments: isPrivileged ? (t.comments ?? []) : (t.comments ?? []).filter((c) => !c.internal),
    }));

  return {
    ok: true as const,
    success: true as const,
    tickets: visible,
    supportTickets: visible,
  };
}

export async function upsertTicketForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const parsed = UpsertTicketPayloadSchema.parse(rawInput);
  const rawTicket =
    "ticket" in parsed ? parsed.ticket : "supportTicket" in parsed ? parsed.supportTicket : parsed;

  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`upsert-ticket:${context.userId}`, { limit: 120, windowMs: 60_000 });

  const cryptoMod = await import("node:crypto");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");
  const { createEmptyPortalState } = await import("./seed.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.messages_tickets?.edit) {
    throw new Error("Forbidden: View-Only access for Support Tickets.");
  }

  const callerId = context.userId;
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  const ticketId = (rawTicket.id || `tck-${cryptoMod.randomUUID().slice(0, 12)}`).trim();

  const [existingSupportRows, existingTicketRows, stateRows] = await Promise.all([
    db
      .select()
      .from(schema.supportTickets)
      .where(eq(schema.supportTickets.id, ticketId))
      .limit(1)
      .catch(() => []),
    db
      .select()
      .from(schema.tickets)
      .where(eq(schema.tickets.id, ticketId))
      .limit(1)
      .catch(() => []),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);

  const current = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const rawExistingRow = existingSupportRows[0] ?? existingTicketRows[0];
  const existingRow = rawExistingRow ? pgRowToTicket(rawExistingRow) : undefined;

  if (
    existingRow &&
    !isPrivileged &&
    existingRow.createdById !== callerId &&
    existingRow.ownerId !== callerId
  ) {
    throw new Error("Forbidden: You can only update tickets created by or assigned to you.");
  }

  let nextTicketSeq = current.ticketSeq ?? 1000;
  let resolvedCode = (rawTicket.code || existingRow?.code || "").trim();
  if (!resolvedCode) {
    nextTicketSeq += 1;
    resolvedCode = `TCK-${nextTicketSeq}`;
  } else {
    const parsedNum = Number(resolvedCode.replace(/[^0-9]/g, ""));
    if (Number.isFinite(parsedNum) && parsedNum > nextTicketSeq) {
      nextTicketSeq = parsedNum;
    }
  }

  let resolvedComments = rawTicket.comments ?? existingRow?.comments ?? [];
  if (existingRow && !isPrivileged) {
    const existingInternals = (existingRow.comments ?? []).filter((c) => c.internal);
    const publicComments = resolvedComments.filter((c) => !c.internal);
    resolvedComments = [...publicComments, ...existingInternals];
  }

  const resolvedOwner =
    rawTicket.ownerId !== undefined
      ? rawTicket.ownerId
      : rawTicket.assignedTo !== undefined
        ? rawTicket.assignedTo
        : (existingRow?.ownerId ?? null);

  const candidate: Ticket = {
    id: ticketId,
    code: resolvedCode,
    subject: rawTicket.subject.trim(),
    category: rawTicket.category,
    description: rawTicket.description ?? existingRow?.description ?? "",
    priority: rawTicket.priority,
    status: rawTicket.status,
    createdById:
      existingRow?.createdById ||
      (isPrivileged ? rawTicket.createdById || rawTicket.createdBy || callerId : callerId),
    ownerId: isPrivileged ? resolvedOwner : (existingRow?.ownerId ?? resolvedOwner ?? null),
    createdAt:
      existingRow?.createdAt ||
      (typeof rawTicket.createdAt === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(rawTicket.createdAt.trim())
        ? rawTicket.createdAt.trim()
        : toSafeIsoStringOrNow(rawTicket.createdAt)),
    comments: resolvedComments,
  };

  const pgValues = ticketToPgValues({
    ...candidate,
    ...(rawTicket.companyId ? { companyId: rawTicket.companyId } : {}),
    ...(Array.isArray(rawTicket.attachments) ? { attachments: rawTicket.attachments } : {}),
    ...(rawTicket.updatedAt !== undefined ? { updatedAt: toSafeDate(rawTicket.updatedAt) } : {}),
  });
  const updateSet = {
    companyId: pgValues.companyId,
    code: pgValues.code,
    subject: pgValues.subject,
    category: pgValues.category,
    description: pgValues.description,
    priority: pgValues.priority,
    status: pgValues.status,
    attachments: pgValues.attachments,
    createdById: pgValues.createdById,
    createdBy: pgValues.createdBy,
    ownerId: pgValues.ownerId,
    assignedTo: pgValues.assignedTo,
    createdAt: pgValues.createdAt,
    updatedAt: pgValues.updatedAt,
    comments: pgValues.comments,
  };

  const [[persistedSupportRow]] = await Promise.all([
    db
      .insert(schema.supportTickets)
      .values(pgValues)
      .onConflictDoUpdate({
        target: schema.supportTickets.id,
        set: updateSet,
      })
      .returning(),
    db
      .insert(schema.tickets)
      .values(pgValues)
      .onConflictDoUpdate({
        target: schema.tickets.id,
        set: updateSet,
      })
      .returning(),
  ]);

  const savedTicket = persistedSupportRow ? pgRowToTicket(persistedSupportRow) : candidate;

  try {
    const list = Array.isArray(current.tickets) ? [...current.tickets] : [];
    const idx = list.findIndex((x) => x.id === savedTicket.id);
    if (idx >= 0) list[idx] = savedTicket;
    else list.unshift(savedTicket);
    await db
      .insert(schema.portalState)
      .values({
        id: PORTAL_STATE_ID,
        data: { ...current, tickets: list, ticketSeq: nextTicketSeq },
      })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: {
          data: { ...current, tickets: list, ticketSeq: nextTicketSeq },
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn("[Workpulse Tickets] Non-fatal portal_state snapshot sync error:", err);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: ["tickets"],
    });
  } catch {
    /* ignore */
  }

  return {
    ok: true as const,
    success: true as const,
    ticket: savedTicket,
    supportTicket: savedTicket,
    ticketSeq: nextTicketSeq,
  };
}

export async function deleteTicketForAuth(
  context: { userId: string; role: User["role"] },
  ticketIdOrPayload: string | { id?: string; ticketId?: string } | unknown,
) {
  const rawId =
    typeof ticketIdOrPayload === "string"
      ? ticketIdOrPayload
      : ticketIdOrPayload && typeof ticketIdOrPayload === "object"
        ? String(
            (ticketIdOrPayload as { id?: unknown; ticketId?: unknown }).id ??
              (ticketIdOrPayload as { id?: unknown; ticketId?: unknown }).ticketId ??
              "",
          )
        : "";
  const cleanId = rawId.trim();
  if (!cleanId) throw new Error("Missing support ticket ID.");

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.messages_tickets?.edit) {
    throw new Error("Forbidden: View-Only access for Support Tickets.");
  }

  const [existingSupportRows, existingTicketRows] = await Promise.all([
    db
      .select()
      .from(schema.supportTickets)
      .where(eq(schema.supportTickets.id, cleanId))
      .limit(1)
      .catch(() => []),
    db
      .select()
      .from(schema.tickets)
      .where(eq(schema.tickets.id, cleanId))
      .limit(1)
      .catch(() => []),
  ]);
  const existingRow = existingSupportRows[0] ?? existingTicketRows[0];
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  if (
    existingRow &&
    !isPrivileged &&
    existingRow.createdById !== context.userId &&
    existingRow.createdBy !== context.userId
  ) {
    throw new Error("Forbidden: Only the creator or Admin can delete this support ticket.");
  }

  await Promise.all([
    db.delete(schema.supportTickets).where(eq(schema.supportTickets.id, cleanId)),
    db.delete(schema.tickets).where(eq(schema.tickets.id, cleanId)),
  ]);

  try {
    const stateRows = await db
      .select()
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);
    const current = stateRows[0]?.data as AppState | undefined;
    if (current && Array.isArray(current.tickets)) {
      const nextList = current.tickets.filter((t) => t.id !== cleanId);
      await db
        .update(schema.portalState)
        .set({ data: { ...current, tickets: nextList }, updatedAt: new Date() })
        .where(eq(schema.portalState.id, PORTAL_STATE_ID));
    }
  } catch {
    /* ignore */
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: context.userId,
      areas: ["tickets"],
    });
  } catch {
    /* ignore */
  }

  return { ok: true as const, success: true as const, deletedId: cleanId };
}

export async function getMessagesDirectoryUsersForAuth(context: {
  userId: string;
  role: User["role"];
}) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, loadAuthoritativeUsersFromPostgres } =
    await import("./auth.server.ts");
  const { assertModuleAccess } = await import("./permissions.server.ts");

  await assertModuleAccess(context.userId, context.role, "messages_tickets", "view");
  await initializeDatabaseOnStartup();

  const stateRows = await db
    .select({ data: schema.portalState.data })
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);

  const rawState = stateRows[0]?.data as Partial<AppState> | undefined;
  const [allUsers, allAttendance] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawState?.users),
    loadAuthoritativeAttendanceFromPostgres(rawState?.attendance),
  ]);

  const livePresenceByUserId = computeLivePresenceByUserId(
    allUsers,
    allAttendance,
    rawState?.userPresence,
  );
  const isPrivileged = context.role === "super_admin" || context.role === "admin";

  const users: User[] = allUsers
    .filter((u) => u.active && !isHiddenSystemAccount(u))
    .map((u) => ({
      ...u,
      casualBalance: isPrivileged || u.id === context.userId ? u.casualBalance : 0,
      sickBalance: isPrivileged || u.id === context.userId ? u.sickBalance : 0,
      livePresence: livePresenceByUserId[u.id],
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  return {
    ok: true as const,
    success: true as const,
    users,
    livePresenceByUserId,
  };
}

export async function getLeaderboardForAuth(context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, loadAuthoritativeUsersFromPostgres } =
    await import("./auth.server.ts");
  const { assertModuleAccess } = await import("./permissions.server.ts");

  await assertModuleAccess(context.userId, context.role, "dashboard", "view");
  await initializeDatabaseOnStartup();

  const stateRows = await db
    .select({ data: schema.portalState.data })
    .from(schema.portalState)
    .where(eq(schema.portalState.id, PORTAL_STATE_ID))
    .limit(1);

  const rawState = stateRows[0]?.data as Partial<AppState> | undefined;

  const [allUsers, allTasks, allAttendance, allAwards] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawState?.users),
    loadAuthoritativeTasksFromPostgres(rawState?.tasks),
    loadAuthoritativeAttendanceFromPostgres(rawState?.attendance),
    loadAuthoritativeAwardsFromPostgres(rawState?.awards),
  ]);

  const entries = computeCompanyLeaderboardData({
    allUsers,
    allTasks,
    allAttendance,
    allAwards,
  });

  return {
    ok: true as const,
    success: true as const,
    leaderboard: entries,
    entries,
    awards: allAwards,
  };
}
