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
  resolvePortalTimeZone,
} from "./geofence.ts";
import { getUserReportingAdminIds, isMonitorOnlyForViewer } from "./reporting.ts";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "./eod-helpers.ts";
import type { ModulePermissionsMap } from "./permissions.ts";
import type {
  AppNotification,
  AppState,
  AttendanceRecord,
  AttendanceStatus,
  AuditLog,
  CompanyHoliday,
  Conversation,
  EodReport,
  GeofenceStatus,
  LeadDataset,
  LeaderboardEntry,
  LeaveRequest,
  Message,
  MonthlyReview,
  OfficeGeofenceConfig,
  Perm,
  PortalBrandingConfig,
  RecognitionAward,
  Task,
  TaskProof,
  TaskProofStatus,
  Ticket,
  TicketCategory,
  TicketStatus,
  User,
  VaultCategory,
  VaultItem,
  VaultVisibility,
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
        "assigned",
        "in_progress",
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
  const validStatus =
    row.status === "assigned" ||
    row.status === "in_progress" ||
    row.status === "submitted" ||
    row.status === "revision_requested" ||
    row.status === "rejected" ||
    row.status === "approved" ||
    row.status === "completed"
      ? row.status
      : "assigned";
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
    ...(row.completedAt ? { completedAt: row.completedAt } : {}),
    ...(validWeeklyAction ? { weeklyAction: validWeeklyAction } : {}),
    plannedDate: row.plannedDate ?? row.dueDate,
  };
}

export function taskToPgValues(task: Task) {
  const due = (task.dueDate || task.startDate || new Date().toISOString().slice(0, 10)).trim();
  const start = (task.startDate || due).trim();
  return {
    id: String(task.id).trim(),
    title: String(task.title).trim(),
    description: typeof task.description === "string" ? task.description : "",
    assigneeId: String(task.assigneeId).trim(),
    assignedById: String(task.assignedById).trim(),
    priority: task.priority || "medium",
    status: task.status || "assigned",
    cadence: task.cadence || "today",
    startDate: start,
    dueDate: due,
    requiredProof: task.requiredProof || "any",
    proofs: normalizeTaskProofList(task.proofs),
    comments: Array.isArray(task.comments) ? task.comments : [],
    completedAt: task.completedAt ?? null,
    weeklyAction: task.weeklyAction ?? null,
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
  title: string;
  category: string;
  creatorId: string;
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
  const validVisibility: VaultVisibility = row.visibility === "open" ? "open" : "close";
  return {
    id: row.id,
    title: row.title,
    category: validCategory,
    creatorId: row.creatorId,
    recipientId: row.recipientId ?? null,
    visibility: validVisibility,
    passwordProtected: Boolean(row.passwordProtected),
    encryptedPayload: row.encryptedPayload,
    iv: row.iv,
    salt: row.salt,
    checkedByRecipient: Boolean(row.checkedByRecipient),
    createdAt: row.createdAt,
    unlockedAt: row.unlockedAt ?? null,
  };
}

export function vaultItemToPgValues(v: VaultItem) {
  return {
    id: String(v.id).trim(),
    title: String(v.title).trim(),
    category: v.category || "Small Text",
    creatorId: String(v.creatorId).trim(),
    recipientId: v.recipientId ? String(v.recipientId).trim() : null,
    visibility: v.visibility === "open" ? "open" : "close",
    passwordProtected: Boolean(v.passwordProtected),
    encryptedPayload: String(v.encryptedPayload ?? ""),
    iv: String(v.iv ?? ""),
    salt: String(v.salt ?? ""),
    checkedByRecipient: Boolean(v.checkedByRecipient),
    createdAt: v.createdAt || new Date().toISOString(),
    unlockedAt: v.unlockedAt ?? null,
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
      .onConflictDoUpdate({
        target: schema.vaultItems.id,
        set: {
          title: vals.title,
          category: vals.category,
          creatorId: vals.creatorId,
          recipientId: vals.recipientId,
          visibility: vals.visibility,
          passwordProtected: vals.passwordProtected,
          encryptedPayload: vals.encryptedPayload,
          iv: vals.iv,
          salt: vals.salt,
          checkedByRecipient: vals.checkedByRecipient,
          createdAt: vals.createdAt,
          unlockedAt: vals.unlockedAt,
        },
      });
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
  name: string;
  description: string;
  source: string;
  uploadedById: string;
  uploadedAt: string;
  visibility: string;
  locked: boolean;
  records: number;
  tags: unknown;
}): LeadDataset {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    source: row.source ?? "",
    uploadedById: row.uploadedById,
    uploadedAt: row.uploadedAt,
    visibility: row.visibility === "private" ? "private" : "public",
    locked: Boolean(row.locked),
    records: typeof row.records === "number" ? row.records : Number(row.records) || 0,
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string") : [],
  };
}

export function leadToPgValues(l: LeadDataset) {
  return {
    id: String(l.id).trim(),
    name: String(l.name).trim(),
    description: typeof l.description === "string" ? l.description : "",
    source: typeof l.source === "string" ? l.source : "",
    uploadedById: String(l.uploadedById).trim(),
    uploadedAt: l.uploadedAt || new Date().toISOString().slice(0, 10),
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
          name: vals.name,
          description: vals.description,
          source: vals.source,
          uploadedById: vals.uploadedById,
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
  code: string;
  subject: string;
  category: string;
  description: string;
  priority: string;
  status: string;
  createdById: string;
  ownerId: string | null;
  createdAt: string;
  comments: unknown;
}): Ticket {
  const validCategory: TicketCategory =
    row.category === "platform" ||
    row.category === "hr" ||
    row.category === "work" ||
    row.category === "it" ||
    row.category === "payroll" ||
    row.category === "other"
      ? row.category
      : "platform";
  const validPriority =
    row.priority === "low" ||
    row.priority === "medium" ||
    row.priority === "high" ||
    row.priority === "urgent"
      ? row.priority
      : "medium";
  const validStatus: TicketStatus =
    row.status === "created" ||
    row.status === "open" ||
    row.status === "in_progress" ||
    row.status === "waiting_employee" ||
    row.status === "completed" ||
    row.status === "closed"
      ? row.status
      : "open";
  return {
    id: row.id,
    code: row.code,
    subject: row.subject,
    category: validCategory,
    description: row.description ?? "",
    priority: validPriority,
    status: validStatus,
    createdById: row.createdById,
    ownerId: row.ownerId ?? null,
    createdAt: row.createdAt,
    comments: Array.isArray(row.comments) ? (row.comments as Ticket["comments"]) : [],
  };
}

export function ticketToPgValues(t: Ticket) {
  return {
    id: String(t.id).trim(),
    code: String(t.code || `TCK-${Date.now().toString().slice(-4)}`).trim(),
    subject: String(t.subject).trim(),
    category: t.category || "platform",
    description: typeof t.description === "string" ? t.description : "",
    priority: t.priority || "medium",
    status: t.status || "open",
    createdById: String(t.createdById).trim(),
    ownerId: t.ownerId ? String(t.ownerId).trim() : null,
    createdAt: t.createdAt || new Date().toISOString().slice(0, 10),
    comments: Array.isArray(t.comments) ? t.comments : [],
  };
}

export async function upsertTicketsToPostgresTable(items: Ticket[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  for (const t of items) {
    if (!t || typeof t.id !== "string" || !t.id.trim() || !t.subject?.trim()) continue;
    const vals = ticketToPgValues(t);
    await db
      .insert(schema.tickets)
      .values(vals)
      .onConflictDoUpdate({
        target: schema.tickets.id,
        set: {
          code: vals.code,
          subject: vals.subject,
          category: vals.category,
          description: vals.description,
          priority: vals.priority,
          status: vals.status,
          createdById: vals.createdById,
          ownerId: vals.ownerId,
          createdAt: vals.createdAt,
          comments: vals.comments,
        },
      });
  }
}

export async function loadAuthoritativeTicketsFromPostgres(
  legacyItems?: Ticket[] | null,
): Promise<Ticket[]> {
  const { desc } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.tickets).orderBy(desc(schema.tickets.createdAt));
  const pgItems = pgRows.map(pgRowToTicket);
  const pgIdSet = new Set(pgItems.map((t) => t.id));

  const missingLegacy: Ticket[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.subject === "string" &&
        item.subject.trim() &&
        !pgIdSet.has(item.id)
      ) {
        pgIdSet.add(item.id);
        missingLegacy.push(item);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      await upsertTicketsToPostgresTable(missingLegacy);
    } catch (err) {
      console.error("[Workpulse Tickets] Legacy backfill error:", err);
    }
    return [...pgItems, ...missingLegacy];
  }
  return pgItems;
}

export function pgRowToAttendance(
  row: typeof import("../db/schema.ts").attendance.$inferSelect,
): AttendanceRecord {
  const validStatus: AttendanceStatus | undefined =
    row.status === "present" ||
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

  return {
    id: row.id,
    userId: row.userId,
    date: row.date,
    punchIn: row.punchIn ?? null,
    punchOut: row.punchOut ?? null,
    hours: Number(row.hours ?? 0) || 0,
    ...(validStatus ? { status: validStatus } : {}),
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
    autoLogoutAt: row.autoLogoutAt ?? null,
  };
}

export function attendanceToPgValues(a: AttendanceRecord) {
  return {
    id: String(a.id).trim(),
    userId: String(a.userId).trim(),
    date: String(a.date).trim(),
    punchIn: a.punchIn ?? null,
    punchOut: a.punchOut ?? null,
    hours: String(Number(a.hours ?? 0) || 0),
    status: a.status ?? null,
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

export async function loadAuthoritativeAttendanceFromPostgres(
  legacyItems?: AttendanceRecord[] | null,
): Promise<AttendanceRecord[]> {
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");

  const pgRows = await db.select().from(schema.attendance);
  const pgItems = pgRows.map(pgRowToAttendance);
  const pgIdSet = new Set(pgItems.map((a) => a.id));

  const missingLegacy: AttendanceRecord[] = [];
  if (Array.isArray(legacyItems)) {
    for (const item of legacyItems) {
      if (
        item &&
        typeof item.id === "string" &&
        item.id.trim() &&
        typeof item.userId === "string" &&
        item.userId.trim() &&
        typeof item.date === "string" &&
        item.date.trim() &&
        !pgIdSet.has(item.id)
      ) {
        pgIdSet.add(item.id);
        missingLegacy.push(item);
      }
    }
  }

  if (missingLegacy.length > 0) {
    try {
      await upsertAttendanceToPostgresTable(missingLegacy);
    } catch (err) {
      console.error("[Workpulse Attendance] Legacy backfill error:", err);
    }
    return [...pgItems, ...missingLegacy];
  }
  return pgItems;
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
  autoLogoutEnabled: z.boolean().optional(),
  autoLogoutGraceMinutes: z.number().finite().min(0).max(480).optional(),
  portalTimeZone: z.string().trim().min(1).max(80).optional(),
});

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
  if (isSuperAdmin || isAdmin) {
    for (const u of allUsers) teamIds.add(u.id);
  }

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
    weekOffs: u.weekOffs ?? null,
    workMode: u.workMode ?? "WFO",
    geoFenceMandatory: u.geoFenceMandatory ?? true,
    departmentHeadId: u.departmentHeadId ?? null,
    isDepartmentHead: Boolean(u.isDepartmentHead),
    lastLoginAt: u.lastLoginAt ?? null,
    lastActiveAt: u.lastActiveAt ?? null,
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
      (v.visibility === "open" && v.recipientId === null),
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
    if (!perms.attendance.view) rawResult.attendance = [];
    if (!perms.tasks.view) {
      rawResult.tasks = [];
      rawResult.monthlyReviews = [];
    }
    if (!perms.eod.view) rawResult.eodReports = [];
    if (!perms.leave.view) rawResult.leaves = [];
    if (!perms.messages_tickets.view) {
      rawResult.conversations = [];
      rawResult.messages = [];
      rawResult.tickets = [];
    }
    if (!perms.vault.view) rawResult.vaultItems = [];
    if (!perms.audit_logs.view) rawResult.audit = [];
    if (!perms.dashboard.view) rawResult.leads = [];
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

  const [stateRows, perms, pgChat, dbNotifRows] = await Promise.all([
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
    getEffectivePermissionsForUser(context.userId, context.role),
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
  const [
    publicUsers,
    authoritativeTasks,
    authoritativeVaultItems,
    authoritativeLeads,
    authoritativeTickets,
    authoritativeAttendance,
    authoritativeAwards,
  ] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawState.users),
    loadAuthoritativeTasksFromPostgres(rawState.tasks),
    loadAuthoritativeVaultItemsFromPostgres(rawState.vaultItems),
    loadAuthoritativeLeadsFromPostgres(rawState.leads),
    loadAuthoritativeTicketsFromPostgres(rawState.tickets),
    loadAuthoritativeAttendanceFromPostgres(rawState.attendance),
    loadAuthoritativeAwardsFromPostgres(rawState.awards),
  ]);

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

  const mergedRawState: AppState = {
    ...rawState,
    tasks: authoritativeTasks,
    vaultItems: authoritativeVaultItems,
    leads: authoritativeLeads,
    tickets: authoritativeTickets,
    attendance: authoritativeAttendance,
    awards: authoritativeAwards,
    notifications: combinedNotifications,
    ...(pgChat
      ? {
          conversations: pgChat.conversations,
          messages: pgChat.messages,
        }
      : {}),
  };

  return {
    ok: true as const,
    data: scopeStateForCaller(mergedRawState, publicUsers, context.userId, context.role, perms),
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
  const [
    publicUsers,
    authoritativeExistingTasks,
    authoritativeExistingVaults,
    authoritativeExistingLeads,
    authoritativeExistingTickets,
    authoritativeExistingAttendance,
    authoritativeExistingAwards,
  ] = await Promise.all([
    loadAuthoritativeUsersFromPostgres(rawExisting.users),
    loadAuthoritativeTasksFromPostgres(rawExisting.tasks),
    loadAuthoritativeVaultItemsFromPostgres(rawExisting.vaultItems),
    loadAuthoritativeLeadsFromPostgres(rawExisting.leads),
    loadAuthoritativeTicketsFromPostgres(rawExisting.tickets),
    loadAuthoritativeAttendanceFromPostgres(rawExisting.attendance),
    loadAuthoritativeAwardsFromPostgres(rawExisting.awards),
  ]);
  const existing: AppState = {
    ...rawExisting,
    tasks: authoritativeExistingTasks,
    vaultItems: authoritativeExistingVaults,
    leads: authoritativeExistingLeads,
    tickets: authoritativeExistingTickets,
    attendance: authoritativeExistingAttendance,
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

  // 1. Vault items: preserve all existing items in PostgreSQL unless explicitly updated;
  // deletion is handled via DELETE /api/vault/:id so stale background state saves never drop items.
  const incomingVaultMap = new Map(incoming.vaultItems.map((v) => [v.id, v]));
  const mergedVaults: VaultItem[] = [];
  const vaultsToUpsertInPg: VaultItem[] = [];
  const handledVaultIds = new Set<string>();

  for (const prevV of existing.vaultItems ?? []) {
    const nextV = incomingVaultMap.get(prevV.id);
    handledVaultIds.add(prevV.id);
    if (prevV.creatorId === callerId) {
      if (nextV) {
        const updatedV: VaultItem = {
          ...prevV,
          ...nextV,
          creatorId: callerId,
          unlockedAt: nextV.unlockedAt ?? prevV.unlockedAt ?? null,
        };
        mergedVaults.push(updatedV);
        if (JSON.stringify(prevV) !== JSON.stringify(updatedV)) {
          vaultsToUpsertInPg.push(updatedV);
        }
      } else {
        mergedVaults.push(prevV);
      }
    } else if (prevV.recipientId === callerId) {
      const updatedV: VaultItem = {
        ...prevV,
        checkedByRecipient: nextV?.checkedByRecipient ?? prevV.checkedByRecipient,
        unlockedAt: nextV?.unlockedAt ?? prevV.unlockedAt ?? null,
      };
      mergedVaults.push(updatedV);
      if (JSON.stringify(prevV) !== JSON.stringify(updatedV)) {
        vaultsToUpsertInPg.push(updatedV);
      }
    } else {
      mergedVaults.push(prevV);
    }
  }
  for (const nextV of incoming.vaultItems) {
    if (!handledVaultIds.has(nextV.id) && nextV.creatorId === callerId) {
      const createdV: VaultItem = {
        ...nextV,
        creatorId: callerId,
        unlockedAt: nextV.unlockedAt ?? null,
      };
      mergedVaults.push(createdV);
      vaultsToUpsertInPg.push(createdV);
    }
  }
  if (vaultsToUpsertInPg.length > 0) {
    await upsertVaultItemsToPostgresTable(vaultsToUpsertInPg);
  }

  // 2. Tasks: authoritative in PostgreSQL schema.tasks table; preserve all existing tasks
  // and upsert any modified or new tasks directly into schema.tasks via Drizzle ORM.
  const incomingTaskMap = new Map(incoming.tasks.map((t) => [t.id, t]));
  const mergedTasks: Task[] = [];
  const tasksToUpsertInPg: Task[] = [];
  const handledTaskIds = new Set<string>();

  for (const prevT of existing.tasks ?? []) {
    const nextT = incomingTaskMap.get(prevT.id);
    handledTaskIds.add(prevT.id);
    if (isPrivileged) {
      if (nextT) {
        const normalizedNext: Task = {
          ...prevT,
          ...(nextT as Task),
          assigneeId: nextT.assigneeId || prevT.assigneeId,
          assignedById: nextT.assignedById || prevT.assignedById,
        };
        mergedTasks.push(normalizedNext);
        if (JSON.stringify(prevT) !== JSON.stringify(normalizedNext)) {
          tasksToUpsertInPg.push(normalizedNext);
        }
      } else {
        mergedTasks.push(prevT);
      }
    } else if (prevT.assigneeId === callerId || prevT.assignedById === callerId) {
      if (nextT) {
        const forbiddenSelfReview =
          (nextT.status === "approved" || nextT.status === "rejected") &&
          prevT.status !== nextT.status;
        const normalizedNext: Task = {
          ...prevT,
          ...(nextT as Task),
          assigneeId: prevT.assigneeId,
          assignedById: prevT.assignedById,
          status: forbiddenSelfReview ? prevT.status : nextT.status,
        };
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
        const createdTask: Task = {
          ...(nextT as Task),
          assigneeId: isPrivileged ? nextAssignee : callerId,
          assignedById: isPrivileged ? nextAssignedBy : callerId,
          status:
            !isPrivileged && (nextT.status === "approved" || nextT.status === "rejected")
              ? "assigned"
              : nextT.status,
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

  // 5. Conversations & Messages are stored in dedicated PG tables
  const mergedConvs: Conversation[] = existing.conversations ?? [];
  const mergedMessages: Message[] = existing.messages ?? [];

  // 6. Tickets: authoritative in PostgreSQL schema.tickets table
  const incomingTicketMap = new Map(incoming.tickets.map((t) => [t.id, t]));
  const mergedTickets: Ticket[] = [];
  const ticketsToUpsertInPg: Ticket[] = [];
  const handledTicketIds = new Set<string>();

  for (const prevTick of existing.tickets ?? []) {
    const nextTick = incomingTicketMap.get(prevTick.id);
    handledTicketIds.add(prevTick.id);
    if (isPrivileged) {
      if (nextTick) {
        mergedTickets.push(nextTick);
        if (JSON.stringify(prevTick) !== JSON.stringify(nextTick)) {
          ticketsToUpsertInPg.push(nextTick);
        }
      } else {
        mergedTickets.push(prevTick);
      }
    } else if (prevTick.createdById === callerId || prevTick.ownerId === callerId) {
      if (nextTick) {
        const existingInternals = (prevTick.comments ?? []).filter((c) => c.internal);
        const publicComments = (nextTick.comments ?? []).filter((c) => !c.internal);
        const updatedTick: Ticket = {
          ...prevTick,
          ...nextTick,
          createdById: prevTick.createdById,
          comments: [...publicComments, ...existingInternals],
        };
        mergedTickets.push(updatedTick);
        if (JSON.stringify(prevTick) !== JSON.stringify(updatedTick)) {
          ticketsToUpsertInPg.push(updatedTick);
        }
      } else {
        mergedTickets.push(prevTick);
      }
    } else {
      mergedTickets.push(prevTick);
    }
  }
  for (const nextTick of incoming.tickets) {
    if (!handledTicketIds.has(nextTick.id) && (isPrivileged || nextTick.createdById === callerId)) {
      const createdTick: Ticket = {
        ...nextTick,
        createdById: isPrivileged ? nextTick.createdById || callerId : callerId,
      };
      mergedTickets.push(createdTick);
      ticketsToUpsertInPg.push(createdTick);
    }
  }
  if (ticketsToUpsertInPg.length > 0) {
    await upsertTicketsToPostgresTable(ticketsToUpsertInPg);
  }

  // 6b. Leads: authoritative in PostgreSQL schema.leads table
  const incomingLeadMap = new Map(incoming.leads.map((l) => [l.id, l]));
  const mergedLeads: LeadDataset[] = [];
  const leadsToUpsertInPg: LeadDataset[] = [];
  const handledLeadIds = new Set<string>();

  for (const prevLead of existing.leads ?? []) {
    const nextLead = incomingLeadMap.get(prevLead.id);
    handledLeadIds.add(prevLead.id);
    if (isPrivileged || prevLead.uploadedById === callerId) {
      if (nextLead) {
        mergedLeads.push(nextLead);
        if (JSON.stringify(prevLead) !== JSON.stringify(nextLead)) {
          leadsToUpsertInPg.push(nextLead);
        }
      } else {
        mergedLeads.push(prevLead);
      }
    } else {
      mergedLeads.push(prevLead);
    }
  }
  for (const nextLead of incoming.leads) {
    if (!handledLeadIds.has(nextLead.id) && (isPrivileged || nextLead.uploadedById === callerId)) {
      const createdLead: LeadDataset = {
        ...nextLead,
        uploadedById: isPrivileged ? nextLead.uploadedById || callerId : callerId,
      };
      mergedLeads.push(createdLead);
      leadsToUpsertInPg.push(createdLead);
    }
  }
  if (leadsToUpsertInPg.length > 0) {
    await upsertLeadsToPostgresTable(leadsToUpsertInPg);
  }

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

      const resolvedPunchIn = adminExplicitNonPresentOverride
        ? null
        : (prev.punchIn ?? (isPrivileged || !activeGeofence.enabled ? updated.punchIn : null));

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

      const nextRec: AttendanceRecord = {
        ...prev,
        ...updated,
        id: prev.id,
        userId: isPrivileged ? updated.userId : callerId,
        punchIn: resolvedPunchIn,
        punchOut: resolvedPunchOut,
        hours: resolvedPunchOut ? updated.hours || prev.hours || 0 : 0,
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
        lateMinutes: prev.lateMinutes ?? updated.lateMinutes ?? 0,
        requiredLogoutAt: prev.requiredLogoutAt ?? updated.requiredLogoutAt ?? null,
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

  if (context.role !== "super_admin" && !perms.tasks.view) {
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

  if (!isSuperAdmin && !perms.tasks.edit) {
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

  let savedTask: Task;
  if (prevTask) {
    if (!isPrivileged && prevTask.assigneeId !== callerId && prevTask.assignedById !== callerId) {
      throw new Error("Forbidden: You can only update tasks assigned to or created by you.");
    }
    const forbiddenSelfReview =
      !isPrivileged &&
      (incomingTask.status === "approved" || incomingTask.status === "rejected") &&
      prevTask.status !== incomingTask.status;

    savedTask = {
      ...prevTask,
      ...incomingTask,
      assigneeId: isPrivileged
        ? incomingTask.assigneeId || prevTask.assigneeId
        : prevTask.assigneeId,
      assignedById: isPrivileged
        ? incomingTask.assignedById || prevTask.assignedById
        : prevTask.assignedById,
      status: forbiddenSelfReview ? prevTask.status : incomingTask.status,
    };
  } else {
    savedTask = {
      ...incomingTask,
      assigneeId: isPrivileged ? incomingTask.assigneeId || callerId : callerId,
      assignedById: isPrivileged ? incomingTask.assignedById || callerId : callerId,
      status:
        !isPrivileged && (incomingTask.status === "approved" || incomingTask.status === "rejected")
          ? "assigned"
          : incomingTask.status,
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
    const movedToSubmittedOrDone =
      prevTask?.status !== savedTask.status &&
      (savedTask.status === "submitted" || savedTask.status === "completed");
    if (isNewTask || addedProof || movedToSubmittedOrDone) {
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
      if (isNewTask && !addedProof && !movedToSubmittedOrDone) {
        const assigneeLabel =
          assigneeUser && assigneeUser.id !== actor.id
            ? ` (assigned to ${assigneeUser.fullName})`
            : "";
        await notifyLeadership({
          actorUser: actor,
          eventType: "task_created",
          title: `New Task Created: ${savedTask.title}`,
          message: `${actor.fullName} created task "${savedTask.title}"${assigneeLabel}`,
          link: "/tasks",
          teamsText: `**${actor.fullName}** (${actor.department}) created task: **${savedTask.title}**${assigneeLabel}`,
        });
      } else {
        await notifyLeadership({
          actorUser: actor,
          eventType: "task_submitted",
          title: `Task Submitted: ${savedTask.title}`,
          message: `${actor.fullName} submitted task: ${savedTask.title}`,
          link: "/tasks",
          teamsText: `**${actor.fullName}** (${actor.department}) submitted task: **${savedTask.title}**`,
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

export async function saveOfficeGeofenceConfigForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const data = OfficeGeofenceSchema.parse(rawInput);
  const { assertRateLimit } = await import("./rate-limit.server.ts");
  assertRateLimit(`geofence-config:${context.userId}`, { limit: 30, windowMs: 60_000 });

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
  const shiftStartTime = data.shiftStartTime ?? existing.officeGeofence?.shiftStartTime ?? "09:30";
  const shiftEndTime = data.shiftEndTime ?? existing.officeGeofence?.shiftEndTime ?? "18:30";
  const lateCarryoverEnabled =
    data.lateCarryoverEnabled ?? existing.officeGeofence?.lateCarryoverEnabled ?? true;
  const autoLogoutEnabled =
    data.autoLogoutEnabled ?? existing.officeGeofence?.autoLogoutEnabled ?? true;
  const rawGrace =
    data.autoLogoutGraceMinutes ?? existing.officeGeofence?.autoLogoutGraceMinutes ?? 30;
  const autoLogoutGraceMinutes = Math.max(0, Math.min(480, Math.round(rawGrace)));
  const portalTimeZone = resolvePortalTimeZone(
    data.portalTimeZone ?? existing.officeGeofence?.portalTimeZone,
  );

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
    detail: `Configured ${normalizedOffices.length} office location(s) (primary "${updatedConfig.officeName}"), shift ${shiftStartTime}–${shiftEndTime} (${portalTimeZone}), auto-logout ${autoLogoutEnabled ? `${autoLogoutGraceMinutes}m grace` : "Off"}, geofence ${updatedConfig.enabled ? "Enabled" : "Disabled"}.`,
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
  const authoritativeAttendance = await loadAuthoritativeAttendanceFromPostgres(
    existing.attendance,
  );
  const rawConfig: OfficeGeofenceConfig = existing.officeGeofence ?? {
    ...DEFAULT_OFFICE_GEOFENCE,
  };
  const portalTimeZone = resolvePortalTimeZone(rawConfig.portalTimeZone);
  const callingUser = userRows.find((u) => u.id === context.userId);
  const userWorkMode: "WFO" | "WFH" = callingUser?.workMode === "WFH" ? "WFH" : "WFO";
  const userRequiresGeofence =
    callingUser?.geoFenceMandatory !== false && callingUser?.workMode !== "WFH";
  const config: OfficeGeofenceConfig = {
    ...DEFAULT_OFFICE_GEOFENCE,
    ...rawConfig,
    portalTimeZone,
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
  const portalDateKey = formatDateKeyInZone(nowDate, portalTimeZone);
  const todayKey = data.clientDateKey || portalDateKey;
  const lat = Number(data.latitude.toFixed(6));
  const lon = Number(data.longitude.toFixed(6));

  const evaluation = evaluateGeofence(lat, lon, config);

  const existingAttendance = [...authoritativeAttendance];
  let existingIdx = existingAttendance.findIndex(
    (a) =>
      a.userId === context.userId && Boolean(a.punchIn) && !a.punchOut && a.status !== "week_off",
  );
  if (existingIdx < 0) {
    existingIdx = existingAttendance.findIndex(
      (a) => a.userId === context.userId && (a.date === todayKey || a.date === portalDateKey),
    );
  }

  if (
    existingIdx >= 0 &&
    existingAttendance[existingIdx]?.punchIn &&
    !existingAttendance[existingIdx]?.punchOut
  ) {
    const existingRec = existingAttendance[existingIdx]!;
    const punchInMs = Date.parse(existingRec.punchIn!);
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
      lateMinutes: existingRec.lateMinutes ?? 0,
      requiredLogoutAt: existingRec.requiredLogoutAt ?? null,
      record: existingRec,
      activePunchIn: {
        id: existingRec.id,
        date: existingRec.date,
        punchIn: existingRec.punchIn!,
        elapsedMs,
        workMode: userWorkMode,
        matchedOfficeName: existingRec.matchedOfficeName ?? evaluation.officeName,
        geofenceStatus: existingRec.geofenceStatus ?? evaluation.status,
        lateMinutes: existingRec.lateMinutes ?? 0,
        requiredLogoutAt: existingRec.requiredLogoutAt ?? null,
        record: existingRec,
        punch_in_time: existingRec.punchIn!,
        elapsed_seconds: elapsedSeconds,
        work_mode: userWorkMode,
        office_name: existingRec.matchedOfficeName ?? evaluation.officeName,
        late_minutes: existingRec.lateMinutes ?? 0,
        required_logout_at: existingRec.requiredLogoutAt ?? null,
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

  const shiftSchedule = calculateShiftScheduleForPunchIn(nowDate, config);

  let savedRecord: AttendanceRecord;
  if (existingIdx >= 0) {
    const prev = existingAttendance[existingIdx]!;
    savedRecord = {
      ...prev,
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
      (a.date !== todayKey && a.date !== portalDateKey),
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
    record: savedRecord,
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
  const authoritativeAttendance = await loadAuthoritativeAttendanceFromPostgres(
    existing.attendance,
  );
  const publicUsers = userRows.map(toPublicUser);
  const portalTimeZone = resolvePortalTimeZone(existing.officeGeofence?.portalTimeZone);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const portalDateKey = formatDateKeyInZone(nowDate, portalTimeZone);
  const todayKey = data.clientDateKey || portalDateKey;

  const existingAttendance = [...authoritativeAttendance];
  let openIdx = existingAttendance.findIndex(
    (a) =>
      a.userId === context.userId && Boolean(a.punchIn) && !a.punchOut && a.status !== "week_off",
  );
  if (openIdx < 0) {
    openIdx = existingAttendance.findIndex(
      (a) => a.userId === context.userId && (a.date === todayKey || a.date === portalDateKey),
    );
  }

  let updatedRecord: AttendanceRecord | null = null;
  let computedHours = data.eodReport?.hours ?? 0;

  if (openIdx >= 0 && existingAttendance[openIdx]?.punchIn) {
    const prevRec = existingAttendance[openIdx]!;
    const punchInMs = Date.parse(prevRec.punchIn!);
    const rawHours = Number.isFinite(punchInMs)
      ? Math.max(0.01, Math.round(((nowDate.getTime() - punchInMs) / 3_600_000) * 100) / 100)
      : prevRec.hours || 0;
    computedHours = rawHours;
    updatedRecord = {
      ...prevRec,
      punchOut: prevRec.punchOut ?? nowIso,
      hours: rawHours,
      status: "present",
    };
    existingAttendance[openIdx] = updatedRecord;
    await upsertAttendanceToPostgresTable([updatedRecord]);
  }

  const existingEodReports = [...(existing.eodReports ?? [])];
  let savedEod: EodReport | null = null;
  if (data.eodReport && (data.eodReport.worked.trim() || data.eodReport.completed.trim())) {
    const targetDate = data.eodReport.date || updatedRecord?.date || todayKey;
    const eodIdx = existingEodReports.findIndex(
      (r) => r.userId === context.userId && r.date === targetDate,
    );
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
      hours: data.eodReport.hours ?? computedHours,
      taskIds: data.eodReport.taskIds ?? [],
      submittedAt: nowIso,
      status: "submitted",
    };
    if (eodIdx >= 0) {
      existingEodReports[eodIdx] = savedEod;
    } else {
      existingEodReports.unshift(savedEod);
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

  return {
    ok: true as const,
    success: true as const,
    record: updatedRecord,
    eodReport: savedEod,
    activePunchIn: null,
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
    title: z.string().trim().min(1).max(240),
    category: z.enum(["Passwords", "Secrets", "Credentials", "Small Text"]).catch("Small Text"),
    creatorId: z.string().max(128).optional(),
    recipientId: z.string().max(128).nullable().optional().default(null),
    visibility: z.enum(["close", "open"]).catch("close"),
    passwordProtected: z.boolean().optional().default(false),
    encryptedPayload: z.string().max(128_000),
    iv: z.string().max(512),
    salt: z.string().max(512),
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

  if (context.role !== "super_admin" && !perms.vault.view) {
    return { ok: true as const, success: true as const, vaultItems: [] as VaultItem[] };
  }

  const legacyItems = (stateRows[0]?.data as Partial<AppState> | undefined)?.vaultItems;
  const allItems = await loadAuthoritativeVaultItemsFromPostgres(legacyItems);
  const callerId = context.userId;
  const visible = allItems.filter(
    (v) =>
      v.creatorId === callerId ||
      v.recipientId === callerId ||
      (v.visibility === "open" && v.recipientId === null),
  );

  return { ok: true as const, success: true as const, vaultItems: visible };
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
  if (context.role !== "super_admin" && !perms.vault.edit) {
    throw new Error("Forbidden: View-Only access for Vault / Credentials.");
  }

  const callerId = context.userId;
  const itemId = (rawItem.id || `v-${cryptoMod.randomUUID().slice(0, 12)}`).trim();

  const [existingRows, stateRows] = await Promise.all([
    db.select().from(schema.vaultItems).where(eq(schema.vaultItems.id, itemId)).limit(1),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);

  const existingRow = existingRows[0] ? pgRowToVaultItem(existingRows[0]) : undefined;
  let candidate: VaultItem;

  if (existingRow) {
    if (existingRow.creatorId === callerId || context.role === "super_admin") {
      candidate = {
        ...existingRow,
        title: rawItem.title.trim(),
        category: rawItem.category,
        recipientId: rawItem.recipientId ?? null,
        visibility: rawItem.visibility,
        passwordProtected: Boolean(rawItem.passwordProtected),
        encryptedPayload: rawItem.encryptedPayload,
        iv: rawItem.iv,
        salt: rawItem.salt,
        checkedByRecipient: Boolean(rawItem.checkedByRecipient),
        unlockedAt: rawItem.unlockedAt ?? existingRow.unlockedAt ?? null,
      };
    } else if (existingRow.recipientId === callerId) {
      candidate = {
        ...existingRow,
        checkedByRecipient: Boolean(rawItem.checkedByRecipient ?? existingRow.checkedByRecipient),
        unlockedAt: rawItem.unlockedAt ?? existingRow.unlockedAt ?? null,
      };
    } else {
      throw new Error("Forbidden: You can only modify vault items created by or shared with you.");
    }
  } else {
    candidate = {
      id: itemId,
      title: rawItem.title.trim(),
      category: rawItem.category,
      creatorId: callerId,
      recipientId: rawItem.recipientId ?? null,
      visibility: rawItem.visibility,
      passwordProtected: Boolean(rawItem.passwordProtected),
      encryptedPayload: rawItem.encryptedPayload,
      iv: rawItem.iv,
      salt: rawItem.salt,
      checkedByRecipient: Boolean(rawItem.checkedByRecipient),
      createdAt: rawItem.createdAt || new Date().toISOString(),
      unlockedAt: rawItem.unlockedAt ?? null,
    };
  }

  const pgValues = vaultItemToPgValues(candidate);
  const [persistedRow] = await db
    .insert(schema.vaultItems)
    .values(pgValues)
    .onConflictDoUpdate({
      target: schema.vaultItems.id,
      set: {
        title: pgValues.title,
        category: pgValues.category,
        creatorId: pgValues.creatorId,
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

  const savedItem = persistedRow ? pgRowToVaultItem(persistedRow) : candidate;

  // Keep portal_state snapshot in sync
  try {
    const current = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
    const list = Array.isArray(current.vaultItems) ? [...current.vaultItems] : [];
    const idx = list.findIndex((x) => x.id === savedItem.id);
    if (idx >= 0) list[idx] = savedItem;
    else list.unshift(savedItem);
    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: { ...current, vaultItems: list } })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: { ...current, vaultItems: list }, updatedAt: new Date() },
      });
  } catch (err) {
    console.warn("[Workpulse Vault] Non-fatal portal_state snapshot sync error:", err);
  }

  try {
    const { publishBroadcast } = await import("./realtime.server.ts");
    publishBroadcast("portal:updated", {
      actorId: callerId,
      areas: ["vault"],
    });
  } catch {
    /* ignore */
  }

  return { ok: true as const, success: true as const, vaultItem: savedItem, item: savedItem };
}

export async function deleteVaultItemForAuth(
  context: { userId: string; role: User["role"] },
  itemId: string,
) {
  const cleanId = itemId.trim();
  if (!cleanId) throw new Error("Missing vault item ID.");

  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup } = await import("./auth.server.ts");
  const { getEffectivePermissionsForUser } = await import("./permissions.server.ts");

  await initializeDatabaseOnStartup();

  const perms = await getEffectivePermissionsForUser(context.userId, context.role);
  if (context.role !== "super_admin" && !perms.vault.edit) {
    throw new Error("Forbidden: View-Only access for Vault / Credentials.");
  }

  const existingRows = await db
    .select()
    .from(schema.vaultItems)
    .where(eq(schema.vaultItems.id, cleanId))
    .limit(1);
  const existingRow = existingRows[0];
  if (existingRow && existingRow.creatorId !== context.userId && context.role !== "super_admin") {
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
    name: z.string().trim().min(1).max(240),
    description: z.string().max(4000).optional().default(""),
    source: z.string().max(500).optional().default(""),
    uploadedById: z.string().max(128).optional(),
    uploadedAt: z.string().max(64).optional(),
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

  if (context.role !== "super_admin" && !perms.dashboard.view) {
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
  if (context.role !== "super_admin" && !perms.dashboard.edit) {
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
    description: rawLead.description ?? existingRow?.description ?? "",
    source: rawLead.source ?? existingRow?.source ?? "",
    uploadedById: existingRow?.uploadedById || rawLead.uploadedById || callerId,
    uploadedAt:
      existingRow?.uploadedAt || rawLead.uploadedAt || new Date().toISOString().slice(0, 10),
    visibility: rawLead.visibility ?? existingRow?.visibility ?? "public",
    locked: Boolean(rawLead.locked ?? existingRow?.locked ?? false),
    records: typeof rawLead.records === "number" ? rawLead.records : (existingRow?.records ?? 0),
    tags: Array.isArray(rawLead.tags) ? rawLead.tags : (existingRow?.tags ?? []),
  };

  const pgValues = leadToPgValues(candidate);
  const [persistedRow] = await db
    .insert(schema.leads)
    .values(pgValues)
    .onConflictDoUpdate({
      target: schema.leads.id,
      set: {
        name: pgValues.name,
        description: pgValues.description,
        source: pgValues.source,
        uploadedById: pgValues.uploadedById,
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

const TicketCommentSchema = z.object({
  id: z.string().min(1).max(128),
  authorId: z.string().min(1).max(128),
  body: z.string().min(1).max(10_000),
  at: z.string().max(64),
  internal: z.boolean().optional().default(false),
});

const TicketInputSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    code: z.string().max(64).optional(),
    subject: z.string().trim().min(1).max(400),
    category: z.enum(["platform", "hr", "work", "it", "payroll", "other"]).catch("platform"),
    description: z.string().max(10_000).optional().default(""),
    priority: z.enum(["low", "medium", "high", "urgent"]).catch("medium"),
    status: z
      .enum(["created", "open", "in_progress", "waiting_employee", "completed", "closed"])
      .catch("open"),
    createdById: z.string().max(128).optional(),
    ownerId: z.string().max(128).nullable().optional().default(null),
    createdAt: z.string().max(64).optional(),
    comments: z.array(TicketCommentSchema).max(500).optional().default([]),
  })
  .passthrough();

const UpsertTicketPayloadSchema = z.union([
  z.object({ ticket: TicketInputSchema }),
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

  if (context.role !== "super_admin" && !perms.messages_tickets.view) {
    return { ok: true as const, success: true as const, tickets: [] as Ticket[] };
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

  return { ok: true as const, success: true as const, tickets: visible };
}

export async function upsertTicketForAuth(
  context: { userId: string; role: User["role"] },
  rawInput: unknown,
) {
  const parsed = UpsertTicketPayloadSchema.parse(rawInput);
  const rawTicket = "ticket" in parsed ? parsed.ticket : parsed;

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
  if (context.role !== "super_admin" && !perms.messages_tickets.edit) {
    throw new Error("Forbidden: View-Only access for Support Tickets.");
  }

  const callerId = context.userId;
  const isPrivileged = context.role === "super_admin" || context.role === "admin";
  const ticketId = (rawTicket.id || `tck-${cryptoMod.randomUUID().slice(0, 12)}`).trim();

  const [existingRows, stateRows] = await Promise.all([
    db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).limit(1),
    db.select().from(schema.portalState).where(eq(schema.portalState.id, PORTAL_STATE_ID)).limit(1),
  ]);

  const current = (stateRows[0]?.data as AppState | undefined) ?? createEmptyPortalState();
  const existingRow = existingRows[0] ? pgRowToTicket(existingRows[0]) : undefined;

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

  const candidate: Ticket = {
    id: ticketId,
    code: resolvedCode,
    subject: rawTicket.subject.trim(),
    category: rawTicket.category,
    description: rawTicket.description ?? existingRow?.description ?? "",
    priority: rawTicket.priority,
    status: rawTicket.status,
    createdById:
      existingRow?.createdById || (isPrivileged ? rawTicket.createdById || callerId : callerId),
    ownerId: isPrivileged
      ? rawTicket.ownerId !== undefined
        ? rawTicket.ownerId
        : (existingRow?.ownerId ?? null)
      : (existingRow?.ownerId ?? rawTicket.ownerId ?? null),
    createdAt:
      existingRow?.createdAt || rawTicket.createdAt || new Date().toISOString().slice(0, 10),
    comments: resolvedComments,
  };

  const pgValues = ticketToPgValues(candidate);
  const [persistedRow] = await db
    .insert(schema.tickets)
    .values(pgValues)
    .onConflictDoUpdate({
      target: schema.tickets.id,
      set: {
        code: pgValues.code,
        subject: pgValues.subject,
        category: pgValues.category,
        description: pgValues.description,
        priority: pgValues.priority,
        status: pgValues.status,
        createdById: pgValues.createdById,
        ownerId: pgValues.ownerId,
        createdAt: pgValues.createdAt,
        comments: pgValues.comments,
      },
    })
    .returning();

  const savedTicket = persistedRow ? pgRowToTicket(persistedRow) : candidate;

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
    ticketSeq: nextTicketSeq,
  };
}

export async function getLeaderboardForAuth(_context: { userId: string; role: User["role"] }) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../db/index.ts");
  const schema = await import("../db/schema.ts");
  const { initializeDatabaseOnStartup, loadAuthoritativeUsersFromPostgres } =
    await import("./auth.server.ts");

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

  // Every active company account (excluding hidden system account superadmin@sace.com)
  // is visible to all roles (member, admin, super_admin) on the unified Leaderboard.
  const activeUsers = allUsers.filter((u) => {
    if (!u.active) return false;
    const email = (u.email || "").trim().toLowerCase();
    const username = (u.username || "").trim().toLowerCase();
    if (
      u.id === "u-superadmin" ||
      email === "superadmin@sace.com" ||
      username === "superadmin@sace.com"
    ) {
      return false;
    }
    return true;
  });

  const entries: LeaderboardEntry[] = activeUsers.map((u) => {
    const presentDateSet = new Set<string>();
    for (const a of allAttendance) {
      if (a.userId !== u.id || !a.date) continue;
      const isNonWorking =
        a.status === "absent" ||
        a.status === "week_off" ||
        a.status === "casual_leave" ||
        a.status === "sick_leave" ||
        a.status === "holiday";
      const hasPunchedIn =
        Boolean(a.punchIn) ||
        a.status === "present" ||
        a.status === "late" ||
        (!isNonWorking && Number(a.hours) > 0);
      if (hasPunchedIn) {
        presentDateSet.add(a.date);
      }
    }

    const userTasks = allTasks.filter((t) => t.assigneeId === u.id);
    const tasksDone = userTasks.filter(
      (t) => t.status === "completed" || t.status === "approved",
    ).length;
    const totalTasks = userTasks.length;
    const daysPresent = presentDateSet.size;
    const awardsCount = allAwards.filter((aw) => aw.userId === u.id).length;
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
      awardsCount,
      score,
    };
  });

  entries.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.tasksDone !== a.tasksDone) return b.tasksDone - a.tasksDone;
    if (b.daysPresent !== a.daysPresent) return b.daysPresent - a.daysPresent;
    return a.fullName.localeCompare(b.fullName);
  });

  return {
    ok: true as const,
    success: true as const,
    entries,
    awards: allAwards,
  };
}
