import * as React from "react";
import { toast } from "sonner";
import { getPublicPortalBranding, getScopedPortalState } from "./db.functions";
import { logoutPortal } from "./auth.functions";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_ADMIN_PERMS, dateKey } from "./seed";
import { DEFAULT_PORTAL_BRANDING, applyPortalBrandingToDocument } from "./branding";
import {
  DEFAULT_OFFICE_GEOFENCE,
  evaluateGeofence,
  isFixedShiftEnabled,
  isGeoFencingEnabled,
  requestCurrentPosition,
} from "./geofence";
import { clearPortalClientStorage } from "./security";
import { toSafeIsoString, toSafeIsoStringOrNow } from "./date-utils";
import {
  getClientSessionToken,
  getPortalAuthHeaders,
  setClientSessionToken,
} from "./portal-session-client";
import {
  saveAdminPerms as saveAdminPermsFn,
  type CreateAccountInput,
  type SaveAccountInput,
} from "./accounts.functions";
import { askAddy } from "./addy.functions";
import { updateMyPresence } from "./battalion.functions";
import {
  DEFAULT_MEMBER_MODULE_PERMISSIONS,
  createFullPermissionsMap,
  resolveEffectivePermissions,
  type ModuleKey,
  type ModulePermissionsMap,
} from "./permissions";
import {
  inferNotificationEventType,
  playMessageNotificationSound,
  playReminderSound,
  playUpdateNotificationSound,
  shouldPlayNotificationSoundForRole,
} from "./reminder-sound";
import type { UpdatePresenceInput } from "./battalion";
import type {
  ActivePunchIn,
  AppNotification,
  AppState,
  AttendanceRecord,
  AttendanceStatus,
  Conversation,
  EodReport,
  GeofenceStatus,
  LeadDataset,
  LeaveRequest,
  Message,
  MessageAttachment,
  OfficeGeofenceConfig,
  PendingPreviousEod,
  Perm,
  PortalBrandingConfig,
  RecognitionAward,
  Task,
  TaskProof,
  Ticket,
  User,
  UserPresence,
  VaultItem,
} from "./types";

function createEmptyState(): AppState {
  return {
    users: [],
    livePresenceByUserId: {},
    leaderboard: [],
    attendance: [],
    tasks: [],
    leaves: [],
    leads: [],
    conversations: [],
    messages: [],
    tickets: [],
    awards: [],
    notifications: [],
    audit: [],
    eodReports: [],
    holidays: [],
    monthlyReviews: [],
    vaultItems: [],
    officeGeofence: { ...DEFAULT_OFFICE_GEOFENCE },
    branding: { ...DEFAULT_PORTAL_BRANDING },
    userPresence: {},
    battalions: [],
    ticketSeq: 1000,
    sessionUserId: null,
    adminPerms: DEFAULT_ADMIN_PERMS,
  };
}

const uid = () => {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID().slice(0, 12);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
};
const nowIso = () => new Date().toISOString();

type Result = { ok: boolean; error?: string };

export interface PunchInLocationResult {
  ok: boolean;
  error?: string;
  status?: GeofenceStatus;
  distanceMeters?: number;
  radiusMeters?: number;
  officeName?: string;
  latitude?: number;
  longitude?: number;
  lateMinutes?: number;
  requiredLogoutAt?: string | null;
}

export type PreviousEodTriggerReason = "login" | "punch_in" | "logout" | "manual";

interface Ctx {
  state: AppState;
  me: User | null;
  activePunchIn: ActivePunchIn | null;
  pendingPreviousEod: PendingPreviousEod;
  previousEodModalOpen: boolean;
  setPreviousEodModalOpen: (open: boolean) => void;
  previousEodTriggerReason: PreviousEodTriggerReason;
  openPreviousEodModal: (reason?: PreviousEodTriggerReason) => void;
  submitEodReport: (input: {
    id?: string;
    date: string;
    worked: string;
    completed: string;
    tasksStatus?: string;
    blockers?: string;
    hours?: number;
    taskIds?: string[];
  }) => Promise<Result & { eodReport?: EodReport; pendingPreviousEod?: PendingPreviousEod }>;
  ready: boolean;
  isAuthLoading: boolean;
  isAuthenticated: boolean;
  dbConnected: boolean;
  syncToCloud: () => Promise<void>;
  login: (identifier: string, password: string) => Promise<Result>;
  setupInitialAdmin: (input: {
    fullName: string;
    email: string;
    password: string;
  }) => Promise<Result>;
  logout: () => Promise<void>;
  update: (fn: (draft: AppState) => void) => void;
  createTask: (task: Task) => Promise<Result & { task?: Task }>;
  updateTaskStatus: (
    taskId: string,
    input: {
      status: Task["status"];
      action?: "approve" | "request_changes" | "reject" | "submit_proof";
      weeklyAction?: Task["weeklyAction"] | null;
      completedAt?: string | null;
      dueDate?: string;
      plannedDate?: string;
      comment?: string;
    },
  ) => Promise<Result & { task?: Task }>;
  refreshTasks: (explicitToken?: string) => Promise<Task[] | null>;
  refreshVaultItems: (explicitToken?: string) => Promise<VaultItem[] | null>;
  saveVaultItem: (
    item: VaultItem,
  ) => Promise<Result & { item?: VaultItem; deliveredRecipientsCount?: number }>;
  unlockVaultItem: (
    id: string,
    passcode: string,
    markChecked?: boolean,
  ) => Promise<
    Result & {
      verified?: boolean;
      verifyClientSide?: boolean;
      vaultItem?: VaultItem;
      unlockedData?: {
        username: string;
        secretValue: string;
        url: string;
        notes: string;
      } | null;
    }
  >;
  deleteVaultItem: (id: string) => Promise<Result>;
  refreshLeads: (explicitToken?: string) => Promise<LeadDataset[] | null>;
  saveLead: (lead: LeadDataset) => Promise<Result & { lead?: LeadDataset }>;
  deleteLead: (id: string) => Promise<Result>;
  refreshSupportTickets: (explicitToken?: string) => Promise<Ticket[] | null>;
  saveTicket: (ticket: Ticket) => Promise<Result & { ticket?: Ticket }>;
  deleteTicket: (id: string) => Promise<Result>;
  refreshMessages: (
    explicitToken?: string,
  ) => Promise<{ conversations: Conversation[]; messages: Message[] } | null>;
  punchInWithLocation: (
    source?: "dashboard" | "header" | "attendance",
  ) => Promise<PunchInLocationResult>;
  punchOutWithEod: (input?: {
    clientDateKey?: string;
    eodReport?: Partial<EodReport>;
  }) => Promise<Result & { record?: AttendanceRecord | null; eodReport?: EodReport | null }>;
  saveOfficeGeofence: (
    config: OfficeGeofenceConfig & { applyToAllUsers?: boolean },
  ) => Promise<Result>;
  branding: PortalBrandingConfig;
  savePortalBranding: (config: PortalBrandingConfig) => Promise<Result>;
  createAccount: (input: CreateAccountInput) => Promise<Result & { user?: User }>;
  saveUser: (input: SaveAccountInput) => Promise<Result>;
  deleteAccount: (userId: string) => Promise<Result>;
  refreshAccounts: () => Promise<void>;
  can: (perm: Perm) => boolean;
  modulePermissions: ModulePermissionsMap;
  canViewModule: (moduleKey: ModuleKey) => boolean;
  canEditModule: (moduleKey: ModuleKey) => boolean;
  refreshPermissions: () => Promise<void>;
  adminPerms: Perm[];
  setAdminPerms: (perms: Perm[]) => void;
  visibleUsers: () => User[];
  attendanceStatus: (userId: string, date: Date) => AttendanceStatus;
  notify: (userId: string, title: string, body: string, href?: string) => void;
  markNotificationRead: (notificationId: string) => void;
  markAllNotificationsRead: () => void;
  clearNotification: (notificationId: string) => void;
  clearAllNotifications: () => void;
  markModuleRead: (pathOrModule: string) => void;
  unreadCounts: Record<string, number>;
  log: (action: string, detail: string) => void;
  myPresence: UserPresence | null;
  updatePresence: (
    input: UpdatePresenceInput,
  ) => Promise<{ ok: boolean; error?: string; presence?: UserPresence }>;
  sendChatMessage: (input: {
    id?: string | undefined;
    conversationId: string;
    body: string;
    attachment?: MessageAttachment | null | undefined;
  }) => Promise<
    Result & { message?: Message | undefined; conversation?: Conversation | undefined }
  >;
  startDirectChat: (
    targetUserId: string,
  ) => Promise<Result & { conversation?: Conversation | undefined; existed?: boolean | undefined }>;
  createGroupChannel: (input: {
    name: string;
    topic?: string | undefined;
    participantIds: string[];
  }) => Promise<
    Result & { conversation?: Conversation | undefined; message?: Message | undefined }
  >;
  createAnnouncement: (input: {
    title: string;
    body: string;
  }) => Promise<
    Result & { conversation?: Conversation | undefined; message?: Message | undefined }
  >;
  addChannelMember: (
    conversationId: string,
    userId: string,
  ) => Promise<Result & { conversation?: Conversation | undefined; message?: Message | undefined }>;
  markMessagesRead: (input: {
    conversationId?: string | undefined;
    markAll?: boolean | undefined;
  }) => Promise<Result>;
  reset: () => void;
}

export type { Perm };

const SUPER_ADMIN_PERMS: Perm[] = [
  "manage_users",
  "manage_admins",
  "approve_leave",
  "upload_leads",
  "view_all_tickets",
  "view_reports",
  "view_all_eod",
  "manage_recognition",
  "manage_holidays",
  "system_settings",
];

declare global {
  var __saceAppCtx: React.Context<Ctx | null> | undefined;
}

const AppCtx = (globalThis.__saceAppCtx ??= React.createContext<Ctx | null>(null));

const RUNTIME_LEAK_RE =
  /is not defined|is not a function|ES module scope|ReferenceError|TypeError|SyntaxError|RangeError|ENOENT|ECONNREFUSED|ETIMEDOUT|EACCES|HTTPError|Cannot read properties|Unexpected token|JSON\.parse/i;

function errMessage(e: unknown, fallback: string) {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const cleaned = raw.replace(/^Error:\s*/i, "").trim();
  if (!cleaned || cleaned.length > 240 || RUNTIME_LEAK_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

function sanitizeAuthBannerError(
  raw: unknown,
  fallback = "Unable to sign in right now. Please try again.",
) {
  const cleaned = typeof raw === "string" ? raw.replace(/^Error:\s*/i, "").trim() : "";
  if (!cleaned || cleaned.length > 240 || RUNTIME_LEAK_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<AppState>(() => createEmptyState());
  const [users, setUsers] = React.useState<User[]>([]);
  const [adminPerms, setPerms] = React.useState<Perm[]>(DEFAULT_ADMIN_PERMS);
  const [branding, setBranding] = React.useState<PortalBrandingConfig>(() => ({
    ...DEFAULT_PORTAL_BRANDING,
  }));
  const [sessionUserId, setSessionUserId] = React.useState<string | null>(null);
  const [authUserRecord, setAuthUserRecord] = React.useState<User | null>(null);
  const [modulePermissions, setModulePermissions] = React.useState<ModulePermissionsMap>(() => ({
    ...DEFAULT_MEMBER_MODULE_PERMISSIONS,
  }));
  const [ready, setReady] = React.useState(false);
  const [dbConnected, setDbConnected] = React.useState(true);
  const [bootActivePunchIn, setBootActivePunchIn] = React.useState<ActivePunchIn | null>(null);
  const [bootPendingPreviousEod, setBootPendingPreviousEod] =
    React.useState<PendingPreviousEod | null>(null);
  const [previousEodModalOpen, setPreviousEodModalOpen] = React.useState(false);
  const [previousEodTriggerReason, setPreviousEodTriggerReason] =
    React.useState<PreviousEodTriggerReason>("login");
  const openPreviousEodModal = React.useCallback((reason: PreviousEodTriggerReason = "manual") => {
    setPreviousEodTriggerReason(reason);
    setPreviousEodModalOpen(true);
  }, []);
  const loadedFromServerRef = React.useRef(false);
  const pendingSaveRef = React.useRef<Promise<unknown>>(Promise.resolve());
  const clientMutationSeqRef = React.useRef(0);
  const lastSavedSeqRef = React.useRef(0);
  const seenRealtimeMsgIdsRef = React.useRef<Set<string>>(new Set());
  const seenRealtimeNotifIdsRef = React.useRef<Set<string>>(new Set());
  const knownUnreadNotifIdsRef = React.useRef<Set<string>>(new Set());
  const hasSeededNotifDiffRef = React.useRef(false);
  const portalRefreshTimerRef = React.useRef<number | null>(null);

  const refreshPermissions = React.useCallback(async () => {
    try {
      const response = await fetch("/api/auth/me", {
        method: "GET",
        credentials: "include",
        headers: getPortalAuthHeaders(),
      });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        ok?: boolean;
        user?: User;
        permissions?: ModulePermissionsMap;
        pendingPreviousEod?: PendingPreviousEod | null;
      };
      if (payload.ok && payload.user) {
        setAuthUserRecord(payload.user);
        authUserRef.current = payload.user;
      }
      if (payload.ok && payload.user && payload.permissions) {
        setModulePermissions(
          resolveEffectivePermissions(payload.user.role, payload.permissions, null),
        );
      }
      if (payload.ok && payload.pendingPreviousEod) {
        setBootPendingPreviousEod(payload.pendingPreviousEod);
      }
    } catch {
      /* ignore transient permission refresh errors */
    }
  }, []);

  const sessionUserIdRef = React.useRef<string | null>(null);
  const meRef = React.useRef<User | null>(null);
  const authUserRef = React.useRef<User | null>(null);
  const bootActivePunchInRef = React.useRef<ActivePunchIn | null>(null);
  React.useEffect(() => {
    sessionUserIdRef.current = sessionUserId;
  }, [sessionUserId]);
  React.useEffect(() => {
    authUserRef.current = authUserRecord;
  }, [authUserRecord]);
  React.useEffect(() => {
    bootActivePunchInRef.current = bootActivePunchIn;
  }, [bootActivePunchIn]);

  const upsertConversationInState = React.useCallback((conv: Conversation) => {
    const normalizedConv: Conversation = {
      ...conv,
      createdAt: toSafeIsoString(conv.createdAt),
      updatedAt: toSafeIsoString(conv.updatedAt),
    };
    setState((prev) => {
      const idx = prev.conversations.findIndex((c) => c.id === normalizedConv.id);
      const nextConvs =
        idx >= 0
          ? prev.conversations.map((c, i) => (i === idx ? { ...c, ...normalizedConv } : c))
          : [normalizedConv, ...prev.conversations];
      return { ...prev, conversations: nextConvs };
    });
  }, []);

  const upsertMessageInState = React.useCallback((msg: Message, conv?: Conversation) => {
    const normalizedMsg: Message = {
      ...msg,
      at: toSafeIsoStringOrNow(msg.at),
    };
    const normalizedConv: Conversation | undefined = conv
      ? {
          ...conv,
          createdAt: toSafeIsoString(conv.createdAt),
          updatedAt: toSafeIsoString(conv.updatedAt),
        }
      : undefined;
    setState((prev) => {
      const exists = prev.messages.some((m) => m.id === normalizedMsg.id);
      const nextMessages = exists
        ? prev.messages.map((m) =>
            m.id === normalizedMsg.id
              ? {
                  ...m,
                  ...normalizedMsg,
                  readBy: Array.from(
                    new Set([...(m.readBy ?? []), ...(normalizedMsg.readBy ?? [])]),
                  ),
                }
              : m,
          )
        : [...prev.messages, normalizedMsg];

      let nextConversations = prev.conversations;
      if (normalizedConv) {
        const idx = prev.conversations.findIndex((c) => c.id === normalizedConv.id);
        nextConversations =
          idx >= 0
            ? prev.conversations.map((c, i) => (i === idx ? { ...c, ...normalizedConv } : c))
            : [normalizedConv, ...prev.conversations];
      }

      return {
        ...prev,
        conversations: nextConversations,
        messages: nextMessages,
      };
    });
  }, []);

  const upsertUserInState = React.useCallback((updatedUser: User) => {
    setUsers((prev) => {
      const idx = prev.findIndex((u) => u.id === updatedUser.id);
      if (idx < 0) return [...prev, updatedUser];
      return prev.map((u, i) =>
        i === idx
          ? { ...updatedUser, livePresence: updatedUser.livePresence ?? u.livePresence }
          : u,
      );
    });
    setState((prev) => {
      const idx = prev.users.findIndex((u) => u.id === updatedUser.id);
      const existing = idx >= 0 ? prev.users[idx] : undefined;
      const mergedUser: User = {
        ...updatedUser,
        livePresence: updatedUser.livePresence ?? existing?.livePresence,
      };
      const nextUsers =
        idx >= 0
          ? prev.users.map((u, i) => (i === idx ? mergedUser : u))
          : [...prev.users, mergedUser];
      return { ...prev, users: nextUsers };
    });
  }, []);

  const loadScopedState = React.useCallback(async (explicitToken?: string): Promise<Result> => {
    try {
      // Wait for any in-flight save to finish committing to PostgreSQL before fetching
      await pendingSaveRef.current.catch(() => {
        /* already logged by save handler */
      });
      const seqBeforeFetch = clientMutationSeqRef.current;
      let res: { ok?: boolean; data?: AppState; error?: string } | null = null;
      try {
        const httpRes = await fetch("/api/portal/state", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: getPortalAuthHeaders(explicitToken),
        });
        if (httpRes.ok) {
          res = (await httpRes.json()) as { ok?: boolean; data?: AppState; error?: string };
        } else if (httpRes.status === 401) {
          return { ok: false, error: "Unauthorized" };
        } else {
          const errPayload = (await httpRes.json().catch(() => null)) as { error?: string } | null;
          console.error(
            "[Workpulse State Load] /api/portal/state returned HTTP",
            httpRes.status,
            errPayload,
          );
        }
      } catch (fetchErr) {
        console.error("[Workpulse State Load] /api/portal/state fetch failed:", fetchErr);
      }

      if (!res?.ok || !res.data) {
        res = await getScopedPortalState();
      }

      if (res && res.ok && res.data) {
        setDbConnected(true);
        const remote = res.data;
        const activeId = sessionUserIdRef.current;

        if (activeId) {
          const activeUser =
            (remote.users ?? []).find((u) => u.id === activeId) ?? meRef.current ?? null;
          const activeRole = activeUser?.role ?? null;
          const unreadForMe = (remote.notifications ?? []).filter(
            (n) => n.userId === activeId && !n.read,
          );
          if (!hasSeededNotifDiffRef.current) {
            for (const n of unreadForMe) {
              knownUnreadNotifIdsRef.current.add(n.id);
            }
            for (const m of remote.messages ?? []) {
              seenRealtimeMsgIdsRef.current.add(m.id);
            }
            hasSeededNotifDiffRef.current = true;
          } else {
            let newMsgNotif = false;
            let newReminderNotif = false;
            let newOtherNotif = false;
            for (const n of unreadForMe) {
              if (
                !knownUnreadNotifIdsRef.current.has(n.id) &&
                !seenRealtimeNotifIdsRef.current.has(n.id)
              ) {
                knownUnreadNotifIdsRef.current.add(n.id);
                const eventType = inferNotificationEventType(n);
                if (
                  shouldPlayNotificationSoundForRole({
                    role: activeRole,
                    eventType,
                    notificationId: n.id,
                    createdAt: n.at,
                  })
                ) {
                  if (eventType === "message") {
                    newMsgNotif = true;
                  } else if (eventType === "reminder" || eventType === "meeting_reminder") {
                    newReminderNotif = true;
                  } else {
                    newOtherNotif = true;
                  }
                  if (eventType === "meeting_invite" || eventType === "meeting_reminder") {
                    toast(n.title, {
                      description: n.body,
                      duration: eventType === "meeting_reminder" ? 12_000 : 8_000,
                    });
                    window.dispatchEvent(new CustomEvent("workpulse:mom-updated"));
                  }
                }
              }
            }
            if (newReminderNotif) {
              void playReminderSound(activeId);
            } else if (newMsgNotif) {
              void playMessageNotificationSound(activeId);
            } else if (newOtherNotif) {
              void playUpdateNotificationSound(activeId);
            }
          }
        }

        setState((prev) => {
          const remoteTasks = remote.tasks ?? [];
          const remoteTaskIds = new Set(remoteTasks.map((t) => t.id));
          const localUnsyncedTasks =
            clientMutationSeqRef.current > seqBeforeFetch
              ? (prev.tasks ?? []).filter((t) => !remoteTaskIds.has(t.id))
              : [];
          const mergedTasks =
            localUnsyncedTasks.length > 0 ? [...localUnsyncedTasks, ...remoteTasks] : remoteTasks;

          let mergedAttendance = remote.attendance ?? [];
          const bootOpenRec = bootActivePunchInRef.current?.record;
          const prevOpenRec =
            (prev.attendance ?? []).find(
              (a) =>
                a.userId === activeId &&
                Boolean(a.punchIn) &&
                !a.punchOut &&
                a.status !== "week_off",
            ) ?? (bootOpenRec && bootOpenRec.punchIn && !bootOpenRec.punchOut ? bootOpenRec : null);

          if (prevOpenRec && prevOpenRec.punchIn) {
            const openPunchInMs = new Date(prevOpenRec.punchIn).getTime();
            const hasRemoteOpen = mergedAttendance.some(
              (a) =>
                a.userId === prevOpenRec.userId &&
                a.date === prevOpenRec.date &&
                Boolean(a.punchIn) &&
                !a.punchOut,
            );
            const hasNewerClosed = mergedAttendance.some((a) => {
              if (a.userId !== prevOpenRec.userId || a.date !== prevOpenRec.date || !a.punchOut) {
                return false;
              }
              const outMs = new Date(a.punchOut).getTime();
              return (
                Number.isFinite(outMs) && Number.isFinite(openPunchInMs) && outMs > openPunchInMs
              );
            });

            if (!hasRemoteOpen && !hasNewerClosed) {
              const idx = mergedAttendance.findIndex(
                (a) =>
                  a.id === prevOpenRec.id ||
                  (a.userId === prevOpenRec.userId && a.date === prevOpenRec.date),
              );
              mergedAttendance =
                idx >= 0
                  ? mergedAttendance.map((a, i) => (i === idx ? prevOpenRec : a))
                  : [prevOpenRec, ...mergedAttendance];
            }
          }

          return {
            ...remote,
            tasks: mergedTasks,
            attendance: mergedAttendance,
          };
        });
        setBootActivePunchIn((prevBoot) => {
          if (!activeId) return null;
          const today = dateKey(new Date());
          const hasRemoteOpen = (remote.attendance ?? []).some(
            (a) =>
              a.userId === activeId && Boolean(a.punchIn) && !a.punchOut && a.status !== "week_off",
          );
          if (hasRemoteOpen) return null;
          const bootPunchInIso =
            prevBoot?.punchIn ?? prevBoot?.punch_in_time ?? prevBoot?.record?.punchIn ?? null;
          const bootPunchInMs = bootPunchInIso ? new Date(bootPunchInIso).getTime() : NaN;
          const hasNewerRemoteClosedToday = (remote.attendance ?? []).some((a) => {
            if (a.userId !== activeId || a.date !== today || !a.punchOut) return false;
            if (!Number.isFinite(bootPunchInMs)) return true;
            const outMs = new Date(a.punchOut).getTime();
            return Number.isFinite(outMs) && outMs > bootPunchInMs;
          });
          if (hasNewerRemoteClosedToday) return null;
          return prevBoot;
        });
        setUsers((prev) => {
          const remoteUsers = remote.users ?? [];
          if (!activeId || remoteUsers.some((u) => u.id === activeId)) {
            return remoteUsers;
          }
          const preservedSelf =
            prev.find((u) => u.id === activeId) ?? authUserRef.current ?? meRef.current;
          return preservedSelf ? [...remoteUsers, preservedSelf] : remoteUsers;
        });
        setPerms(remote.adminPerms ?? DEFAULT_ADMIN_PERMS);
        if (remote.branding) {
          setBranding({ ...DEFAULT_PORTAL_BRANDING, ...remote.branding });
        }
        loadedFromServerRef.current = true;
        return { ok: true };
      }
      return { ok: false, error: "Unable to load workspace state." };
    } catch (err) {
      console.error("[Workpulse State Load] Error loading scoped state:", err);
      setDbConnected(false);
      return { ok: false, error: errMessage(err, "Unable to load workspace state.") };
    }
  }, []);

  const syncToCloud = React.useCallback(async () => {
    if (!sessionUserId) return;
    try {
      const response = await fetch("/api/portal/state", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...getPortalAuthHeaders(),
        },
        body: JSON.stringify({
          state: {
            attendance: state.attendance,
            tasks: state.tasks,
            leaves: state.leaves,
            leads: state.leads,
            conversations: [],
            messages: [],
            tickets: state.tickets,
            awards: state.awards,
            notifications: state.notifications,
            audit: state.audit,
            eodReports: state.eodReports,
            holidays: state.holidays,
            monthlyReviews: state.monthlyReviews,
            vaultItems: state.vaultItems,
            ticketSeq: state.ticketSeq,
          },
        }),
      });
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (response.ok && res?.ok) {
        setDbConnected(true);
      } else {
        console.error("[Workpulse SyncToCloud] Save failed:", response.status, res);
        setDbConnected(false);
      }
    } catch (err) {
      console.error("[Workpulse SyncToCloud] Network error:", err);
      setDbConnected(false);
    }
  }, [sessionUserId, state]);

  // Load public portal branding + verify active server session via GET /api/auth/me before redirecting
  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = getClientSessionToken();
        const [meRes, publicBrandRes] = await Promise.all([
          fetch("/api/auth/me", {
            method: "GET",
            cache: "no-store",
            credentials: "include",
            headers: getPortalAuthHeaders(token),
          }),
          getPublicPortalBranding().catch(() => null),
        ]);
        if (!alive) return;
        if (publicBrandRes?.ok && publicBrandRes.branding) {
          setBranding({ ...DEFAULT_PORTAL_BRANDING, ...publicBrandRes.branding });
        }

        if (meRes.status === 401) {
          // Only clear session state if no newer login succeeded while /api/auth/me was in-flight
          if (!sessionUserIdRef.current) {
            setClientSessionToken(null);
            setAuthUserRecord(null);
            authUserRef.current = null;
            setModulePermissions({ ...DEFAULT_MEMBER_MODULE_PERMISSIONS });
            clearPortalClientStorage();
          }
          return;
        }

        if (!meRes.ok) {
          // Transient 5xx error: preserve stored token instead of wiping session
          setDbConnected(false);
          return;
        }

        const payload = (await meRes.json()) as {
          ok?: boolean;
          user?: User;
          permissions?: ModulePermissionsMap;
          activePunchIn?: ActivePunchIn | null;
          todayRecord?: AttendanceRecord | null;
          pendingPreviousEod?: PendingPreviousEod | null;
        };

        if (payload.ok && payload.user) {
          const authUser = payload.user;
          setAuthUserRecord(authUser);
          authUserRef.current = authUser;
          setUsers((prev) =>
            prev.some((u) => u.id === authUser.id)
              ? prev.map((u) => (u.id === authUser.id ? authUser : u))
              : [...prev, authUser],
          );
          if (payload.permissions) {
            setModulePermissions(
              resolveEffectivePermissions(authUser.role, payload.permissions, null),
            );
          } else {
            setModulePermissions(
              authUser.role === "super_admin"
                ? createFullPermissionsMap()
                : resolveEffectivePermissions(authUser.role, null, null),
            );
          }

          const seedRecord = payload.activePunchIn?.record ?? payload.todayRecord ?? null;
          setBootActivePunchIn(payload.activePunchIn ?? null);
          if (payload.pendingPreviousEod) {
            setBootPendingPreviousEod(payload.pendingPreviousEod);
            if (payload.pendingPreviousEod.required) {
              setPreviousEodTriggerReason("login");
              setPreviousEodModalOpen(true);
            }
          }
          if (seedRecord) {
            setState((prev) => ({
              ...prev,
              attendance: prev.attendance.some((a) => a.id === seedRecord.id)
                ? prev.attendance.map((a) => (a.id === seedRecord.id ? seedRecord : a))
                : [seedRecord, ...prev.attendance],
            }));
          }

          sessionUserIdRef.current = authUser.id;
          setSessionUserId(authUser.id);
          await loadScopedState(token ?? undefined);
        } else if (!sessionUserIdRef.current) {
          setClientSessionToken(null);
          setAuthUserRecord(null);
          authUserRef.current = null;
          setModulePermissions({ ...DEFAULT_MEMBER_MODULE_PERMISSIONS });
          clearPortalClientStorage();
        }
      } catch {
        // Network failure: keep any cached session token rather than logging out
        setDbConnected(false);
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadScopedState]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const handleRefreshState = () => {
      if (sessionUserIdRef.current) {
        void loadScopedState();
      }
    };
    window.addEventListener("workpulse:refresh-state", handleRefreshState);
    return () => {
      window.removeEventListener("workpulse:refresh-state", handleRefreshState);
    };
  }, [loadScopedState]);

  // Periodic activity heartbeat for live login / online status visibility (never triggers auto-logout)
  React.useEffect(() => {
    if (!sessionUserId || typeof window === "undefined") return;
    const sendHeartbeat = () => {
      void fetch("/api/auth/ping", {
        method: "POST",
        credentials: "include",
        headers: getPortalAuthHeaders(),
      }).catch(() => {
        /* ignore transient heartbeat error */
      });
    };
    const interval = window.setInterval(sendHeartbeat, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        sendHeartbeat();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [sessionUserId]);

  React.useEffect(() => {
    applyPortalBrandingToDocument(branding);
  }, [branding]);

  // Real-time Server-Sent Events (SSE) subscription for instant chat, notifications & profile sync
  React.useEffect(() => {
    if (!sessionUserId || typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }

    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let backoffMs = 2000;
    let hadDisconnect = false;

    const connect = () => {
      if (closed) return;
      const token = getClientSessionToken();
      const streamUrl = token
        ? `/api/realtime/stream?token=${encodeURIComponent(token)}`
        : "/api/realtime/stream";

      source = new EventSource(streamUrl, { withCredentials: true });

      source.addEventListener("ready", () => {
        backoffMs = 2000;
        if (hadDisconnect) {
          hadDisconnect = false;
          void loadScopedState();
        }
      });

      source.addEventListener("user:created", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as { user?: User };
          if (payload.user) {
            upsertUserInState(payload.user);
            window.dispatchEvent(
              new CustomEvent("workpulse:user-updated", { detail: payload.user }),
            );
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("user:updated", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as { user?: User };
          if (payload.user) {
            upsertUserInState(payload.user);
            window.dispatchEvent(
              new CustomEvent("workpulse:user-updated", { detail: payload.user }),
            );
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("user:deleted", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as { userId?: string };
          if (payload.userId && payload.userId !== sessionUserId) {
            setUsers((prev) => prev.filter((u) => u.id !== payload.userId));
            setState((prev) => ({
              ...prev,
              users: prev.users.filter((u) => u.id !== payload.userId),
            }));
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("conversation:upsert", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            conversation?: Conversation;
          };
          if (payload.conversation) {
            upsertConversationInState(payload.conversation);
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("message:new", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            message?: Message;
            conversation?: Conversation;
          };
          if (payload.message) {
            const msg = payload.message;
            const isIncomingNew =
              msg.senderId !== sessionUserId && !seenRealtimeMsgIdsRef.current.has(msg.id);
            seenRealtimeMsgIdsRef.current.add(msg.id);
            upsertMessageInState(msg, payload.conversation);
            if (isIncomingNew) {
              void playMessageNotificationSound(sessionUserId);
              if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted" &&
                document.hidden
              ) {
                try {
                  new Notification(payload.conversation?.name || "New Message in Workpulse", {
                    body: msg.body || "Sent an attachment",
                    tag: `workpulse-msg-${msg.id}`,
                  });
                } catch {
                  /* ignore browser notification error */
                }
              }
            }
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("messages:read", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            userId?: string;
            messageIds?: string[];
          };
          if (
            payload.userId &&
            Array.isArray(payload.messageIds) &&
            payload.messageIds.length > 0
          ) {
            const readerId = payload.userId;
            const idSet = new Set(payload.messageIds);
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                idSet.has(m.id) && !m.readBy?.includes(readerId)
                  ? { ...m, readBy: [...(m.readBy ?? []), readerId] }
                  : m,
              ),
            }));
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("notification:new", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            notification?: AppNotification;
          };
          const notif = payload.notification;
          if (notif && notif.userId === sessionUserId) {
            const isFresh = !seenRealtimeNotifIdsRef.current.has(notif.id);
            seenRealtimeNotifIdsRef.current.add(notif.id);
            knownUnreadNotifIdsRef.current.add(notif.id);
            setState((prev) =>
              prev.notifications.some((n) => n.id === notif.id)
                ? prev
                : { ...prev, notifications: [notif, ...prev.notifications] },
            );
            if (isFresh && !notif.read) {
              const eventType = inferNotificationEventType(notif);
              if (
                shouldPlayNotificationSoundForRole({
                  role: meRef.current?.role ?? null,
                  eventType,
                  notificationId: notif.id,
                  createdAt: notif.at,
                })
              ) {
                if (eventType === "reminder" || eventType === "meeting_reminder") {
                  void playReminderSound(sessionUserId);
                } else if (eventType === "message") {
                  void playMessageNotificationSound(sessionUserId);
                } else {
                  void playUpdateNotificationSound(sessionUserId);
                }
                if (eventType === "meeting_invite" || eventType === "meeting_reminder") {
                  toast(notif.title, {
                    description: notif.body,
                    duration: eventType === "meeting_reminder" ? 12_000 : 8_000,
                  });
                  window.dispatchEvent(new CustomEvent("workpulse:mom-updated"));
                }
              }
            }
          }
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("portal:updated", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            actorId?: string;
            areas?: string[];
          };
          if (payload.actorId && payload.actorId === sessionUserId) {
            return;
          }
          if (payload.areas?.includes("permissions")) {
            void refreshPermissions();
          }
          if (payload.areas?.includes("mom") || payload.areas?.includes("meetings")) {
            window.dispatchEvent(new CustomEvent("workpulse:mom-updated"));
          }
          window.dispatchEvent(new CustomEvent("workpulse:portal-updated", { detail: payload }));
          if (portalRefreshTimerRef.current) {
            window.clearTimeout(portalRefreshTimerRef.current);
          }
          portalRefreshTimerRef.current = window.setTimeout(() => {
            portalRefreshTimerRef.current = null;
            void loadScopedState();
          }, 250);
        } catch {
          /* ignore malformed event */
        }
      });

      source.addEventListener("shift:auto-logged-out", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            userId?: string;
            eodStatus?: "submitted" | "still_working";
            completedCount?: number;
            shiftedCount?: number;
            nextWorkingDay?: string;
          };
          if (!payload.userId || payload.userId !== sessionUserId) return;

          const summaryMsg =
            payload.eodStatus === "still_working"
              ? `Shift hours + grace period completed. Today's EOD was marked "Still working" and ${payload.shiftedCount ?? 0} task(s) moved to ${payload.nextWorkingDay ?? "next working day"}.`
              : `Shift hours + grace period completed. Auto-submitted EOD with ${payload.completedCount ?? 0} completed task(s) and shifted ${payload.shiftedCount ?? 0} pending task(s) to ${payload.nextWorkingDay ?? "next working day"}.`;

          toast.info(summaryMsg, { duration: 8000 });
          loadedFromServerRef.current = false;
          const logoutHeaders = getPortalAuthHeaders();
          setClientSessionToken(null);
          setAuthUserRecord(null);
          authUserRef.current = null;
          void fetch("/api/auth/logout", {
            method: "POST",
            credentials: "include",
            headers: logoutHeaders,
          }).catch(() => {
            /* ignore */
          });
          clearPortalClientStorage(sessionUserId);
          setBootActivePunchIn(null);
          sessionUserIdRef.current = null;
          setSessionUserId(null);
          setUsers([]);
          setModulePermissions({ ...DEFAULT_MEMBER_MODULE_PERMISSIONS });
          setState(createEmptyState());
        } catch {
          /* ignore malformed event */
        }
      });

      source.onerror = () => {
        if (closed) return;
        hadDisconnect = true;
        source?.close();
        source = null;
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        const delay = backoffMs;
        backoffMs = Math.min(15_000, Math.round(backoffMs * 1.6));
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (portalRefreshTimerRef.current) {
        window.clearTimeout(portalRefreshTimerRef.current);
        portalRefreshTimerRef.current = null;
      }
      source?.close();
    };
  }, [
    sessionUserId,
    loadScopedState,
    refreshPermissions,
    upsertUserInState,
    upsertConversationInState,
    upsertMessageInState,
  ]);

  // Persist scoped updates back to server whenever client-initiated state mutations occur.
  // Vault, Messages, Leads, and Support Tickets are persisted directly to their dedicated PostgreSQL tables via REST endpoints.
  React.useEffect(() => {
    if (!sessionUserId || !loadedFromServerRef.current) return;
    if (clientMutationSeqRef.current <= lastSavedSeqRef.current) return;
    lastSavedSeqRef.current = clientMutationSeqRef.current;

    const token = (getClientSessionToken() ?? "").trim();
    const savePromise = (async () => {
      try {
        const response = await fetch("/api/portal/state", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({
            state: {
              attendance: state.attendance,
              tasks: state.tasks,
              leaves: state.leaves,
              leads: [],
              conversations: [],
              messages: [],
              tickets: [],
              awards: state.awards,
              notifications: state.notifications,
              audit: state.audit,
              eodReports: state.eodReports,
              holidays: state.holidays,
              monthlyReviews: state.monthlyReviews,
              vaultItems: [],
              ticketSeq: state.ticketSeq,
            },
          }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (response.ok && res?.ok) {
          setDbConnected(true);
        } else {
          console.error("[Workpulse Auto-Save] /api/portal/state error:", response.status, res);
          setDbConnected(false);
        }
      } catch (err) {
        console.error("[Workpulse Auto-Save] Network error:", err);
        setDbConnected(false);
      }
    })();

    pendingSaveRef.current = pendingSaveRef.current
      .catch(() => {
        /* ignore prior error */
      })
      .then(() => savePromise);
  }, [
    state.attendance,
    state.tasks,
    state.leaves,
    state.awards,
    state.notifications,
    state.audit,
    state.eodReports,
    state.holidays,
    state.monthlyReviews,
    state.ticketSeq,
    sessionUserId,
  ]);

  const refreshAccounts = React.useCallback(async () => {
    if (!sessionUserId) return;
    const [, , usersPayload] = await Promise.all([
      loadScopedState(),
      refreshPermissions(),
      fetch("/api/users", {
        method: "GET",
        cache: "no-store",
        credentials: "include",
        headers: getPortalAuthHeaders(),
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ ok?: boolean; users?: User[] }>) : null))
        .catch(() => null),
    ]);
    if (usersPayload?.ok && Array.isArray(usersPayload.users) && usersPayload.users.length > 0) {
      const latestUsers = usersPayload.users;
      const activeId = sessionUserIdRef.current;
      const mergeWithPreservedSelf = (existingUsers: User[]) => {
        if (!activeId || latestUsers.some((u) => u.id === activeId)) {
          return latestUsers;
        }
        const preservedSelf =
          existingUsers.find((u) => u.id === activeId) ?? authUserRef.current ?? meRef.current;
        return preservedSelf ? [...latestUsers, preservedSelf] : latestUsers;
      };
      setUsers((prev) => mergeWithPreservedSelf(prev));
      setState((prev) => ({
        ...prev,
        users: mergeWithPreservedSelf(prev.users ?? []),
      }));
    }
  }, [sessionUserId, loadScopedState, refreshPermissions]);

  const refreshTasks = React.useCallback(async (explicitToken?: string): Promise<Task[] | null> => {
    const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
    try {
      const response = await fetch("/api/tasks", {
        method: "GET",
        cache: "no-store",
        credentials: "include",
        headers: {
          ...(token ? getPortalAuthHeaders(token) : {}),
        },
      });
      if (!response.ok) return null;
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        tasks?: Task[];
      } | null;
      if (res?.ok && Array.isArray(res.tasks)) {
        const remoteTasks = res.tasks;
        setDbConnected(true);
        setState((prev) => ({
          ...prev,
          tasks: remoteTasks,
        }));
        return remoteTasks;
      }
      return null;
    } catch (err) {
      console.error("[Workpulse Tasks API] Failed to refresh tasks:", err);
      return null;
    }
  }, []);

  const persistSingleTaskToServer = React.useCallback(
    async (task: Task): Promise<Result & { task?: Task }> => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/tasks", {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ task }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          task?: Task;
          error?: string;
        } | null;
        if (response.ok && res?.ok && res.task) {
          const confirmedTask = res.task;
          setDbConnected(true);
          setState((prev) => {
            const exists = prev.tasks.some((t) => t.id === confirmedTask.id);
            const nextTasks = exists
              ? prev.tasks.map((t) => (t.id === confirmedTask.id ? confirmedTask : t))
              : [confirmedTask, ...prev.tasks];
            return { ...prev, tasks: nextTasks };
          });
          return { ok: true, task: confirmedTask };
        }
        console.error("[Workpulse Tasks API] Failed to persist task:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Failed to save task to database. Please try again.",
        };
      } catch (err) {
        console.error("[Workpulse Tasks API] Network error persisting task:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error saving task to database."),
        };
      }
    },
    [],
  );

  const updateTaskStatusOnServer = React.useCallback(
    async (
      taskId: string,
      input: {
        status: Task["status"];
        action?: "approve" | "request_changes" | "reject" | "submit_proof";
        weeklyAction?: Task["weeklyAction"] | null;
        completedAt?: string | null;
        dueDate?: string;
        plannedDate?: string;
        comment?: string;
      },
    ): Promise<Result & { task?: Task }> => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
          method: "PATCH",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          task?: Task;
          error?: string;
        } | null;
        if (response.ok && res?.ok && res.task) {
          const confirmedTask = res.task;
          setDbConnected(true);
          setState((prev) => {
            const exists = prev.tasks.some((t) => t.id === confirmedTask.id);
            const nextTasks = exists
              ? prev.tasks.map((t) => (t.id === confirmedTask.id ? confirmedTask : t))
              : [confirmedTask, ...prev.tasks];
            return { ...prev, tasks: nextTasks };
          });
          return { ok: true, task: confirmedTask };
        }
        console.error("[Workpulse Tasks API] Failed to update task status:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Failed to update task status in database. Please try again.",
        };
      } catch (err) {
        console.error("[Workpulse Tasks API] Network error updating task status:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error updating task status in database."),
        };
      }
    },
    [],
  );

  const refreshVaultItems = React.useCallback(
    async (explicitToken?: string): Promise<VaultItem[] | null> => {
      const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/vault", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: {
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
        });
        if (!response.ok) return null;
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          vaultItems?: VaultItem[];
          items?: VaultItem[];
        } | null;
        const items = res?.vaultItems ?? res?.items;
        if (res?.ok && Array.isArray(items)) {
          setDbConnected(true);
          setState((prev) => ({
            ...prev,
            vaultItems: items,
          }));
          return items;
        }
        return null;
      } catch (err) {
        console.error("[Workpulse Vault API] Failed to refresh vault items:", err);
        return null;
      }
    },
    [],
  );

  const refreshLeads = React.useCallback(
    async (explicitToken?: string): Promise<LeadDataset[] | null> => {
      const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/leads", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: {
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
        });
        if (!response.ok) return null;
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          leads?: LeadDataset[];
        } | null;
        if (res?.ok && Array.isArray(res.leads)) {
          setDbConnected(true);
          setState((prev) => ({
            ...prev,
            leads: res.leads!,
          }));
          return res.leads;
        }
        return null;
      } catch (err) {
        console.error("[Workpulse Leads API] Failed to refresh leads:", err);
        return null;
      }
    },
    [],
  );

  const refreshSupportTickets = React.useCallback(
    async (explicitToken?: string): Promise<Ticket[] | null> => {
      const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/support-tickets", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: {
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
        });
        if (!response.ok) return null;
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          tickets?: Ticket[];
          supportTickets?: Ticket[];
        } | null;
        const tickets = res?.supportTickets ?? res?.tickets;
        if (res?.ok && Array.isArray(tickets)) {
          setDbConnected(true);
          setState((prev) => ({
            ...prev,
            tickets,
          }));
          return tickets;
        }
        return null;
      } catch (err) {
        console.error("[Workpulse Tickets API] Failed to refresh support tickets:", err);
        return null;
      }
    },
    [],
  );

  const refreshMessages = React.useCallback(
    async (
      explicitToken?: string,
    ): Promise<{ conversations: Conversation[]; messages: Message[] } | null> => {
      const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/messages", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: {
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
        });
        if (!response.ok) return null;
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          conversations?: Conversation[];
          messages?: Message[];
        } | null;
        if (res?.ok && Array.isArray(res.conversations) && Array.isArray(res.messages)) {
          setDbConnected(true);
          setState((prev) => ({
            ...prev,
            conversations: res.conversations!,
            messages: res.messages!,
          }));
          return { conversations: res.conversations, messages: res.messages };
        }
        return null;
      } catch (err) {
        console.error("[Workpulse Messages API] Failed to refresh messages:", err);
        return null;
      }
    },
    [],
  );

  const persistSingleVaultItemToServer = React.useCallback(
    async (
      item: VaultItem,
    ): Promise<Result & { item?: VaultItem; deliveredRecipientsCount?: number }> => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/vault", {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ item }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          item?: VaultItem;
          vaultItem?: VaultItem;
          deliveredRecipientsCount?: number;
          error?: string;
        } | null;
        const confirmedItem = res?.item ?? res?.vaultItem;
        if (response.ok && res?.ok && confirmedItem) {
          setDbConnected(true);
          setState((prev) => {
            const list = prev.vaultItems ?? [];
            const exists = list.some((v) => v.id === confirmedItem.id);
            const nextVaults = exists
              ? list.map((v) => (v.id === confirmedItem.id ? confirmedItem : v))
              : [confirmedItem, ...list];
            return { ...prev, vaultItems: nextVaults };
          });
          return {
            ok: true,
            item: confirmedItem,
            deliveredRecipientsCount: res.deliveredRecipientsCount ?? 0,
          };
        }
        console.error("[Workpulse Vault API] Failed to persist vault item:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Failed to save vault item to database. Please try again.",
        };
      } catch (err) {
        console.error("[Workpulse Vault API] Network error persisting vault item:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error saving vault item to database."),
        };
      }
    },
    [],
  );

  const unlockVaultItemOnServer = React.useCallback(
    async (
      id: string,
      passcode: string,
      markChecked = true,
    ): Promise<
      Result & {
        verified?: boolean;
        verifyClientSide?: boolean;
        vaultItem?: VaultItem;
        unlockedData?: {
          username: string;
          secretValue: string;
          url: string;
          notes: string;
        } | null;
      }
    > => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch(`/api/vault/${encodeURIComponent(id)}/unlock`, {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ passcode, markChecked }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          verified?: boolean;
          verifyClientSide?: boolean;
          vaultItem?: VaultItem;
          unlockedData?: {
            username: string;
            secretValue: string;
            url: string;
            notes: string;
          } | null;
          error?: string;
        } | null;

        if (!response.ok || !res?.ok) {
          return {
            ok: false,
            error:
              res?.error ||
              "Incorrect passcode. Check your Direct Messages for the exact vault passcode.",
          };
        }

        const updatedVault = res.vaultItem;
        if (updatedVault) {
          setState((prev) => ({
            ...prev,
            vaultItems: (prev.vaultItems ?? []).map((v) =>
              v.id === updatedVault.id ? updatedVault : v,
            ),
            notifications: (prev.notifications ?? []).map((n) =>
              n.userId === sessionUserId && n.href === `/vault?check=${updatedVault.id}`
                ? { ...n, read: true }
                : n,
            ),
          }));
        }

        return {
          ok: true,
          verified: Boolean(res.verified),
          verifyClientSide: Boolean(res.verifyClientSide),
          vaultItem: updatedVault,
          unlockedData: res.unlockedData ?? null,
        };
      } catch (err) {
        return {
          ok: false,
          error: errMessage(err, "Network error unlocking vault item."),
        };
      }
    },
    [sessionUserId],
  );

  const deleteSingleVaultItemFromServer = React.useCallback(async (id: string): Promise<Result> => {
    const token = (getClientSessionToken() ?? "").trim();
    try {
      const response = await fetch(`/api/vault/${encodeURIComponent(id)}`, {
        method: "DELETE",
        cache: "no-store",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? getPortalAuthHeaders(token) : {}),
        },
        body: JSON.stringify({ id }),
      });
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        success?: boolean;
        error?: string;
      } | null;
      if (response.ok && res?.ok) {
        setDbConnected(true);
        setState((prev) => ({
          ...prev,
          vaultItems: (prev.vaultItems ?? []).filter((v) => v.id !== id),
        }));
        return { ok: true };
      }
      return {
        ok: false,
        error: res?.error || "Failed to delete vault item from database.",
      };
    } catch (err) {
      return {
        ok: false,
        error: errMessage(err, "Network error deleting vault item."),
      };
    }
  }, []);

  const persistSingleLeadToServer = React.useCallback(
    async (lead: LeadDataset): Promise<Result & { lead?: LeadDataset }> => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/leads", {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ lead }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          lead?: LeadDataset;
          error?: string;
        } | null;
        if (response.ok && res?.ok && res.lead) {
          const confirmedLead = res.lead;
          setDbConnected(true);
          setState((prev) => {
            const list = prev.leads ?? [];
            const exists = list.some((l) => l.id === confirmedLead.id);
            const nextLeads = exists
              ? list.map((l) => (l.id === confirmedLead.id ? confirmedLead : l))
              : [confirmedLead, ...list];
            return { ...prev, leads: nextLeads };
          });
          return { ok: true, lead: confirmedLead };
        }
        console.error("[Workpulse Leads API] Failed to persist lead:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Failed to save lead dataset to database. Please try again.",
        };
      } catch (err) {
        console.error("[Workpulse Leads API] Network error persisting lead:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error saving lead dataset to database."),
        };
      }
    },
    [],
  );

  const deleteSingleLeadFromServer = React.useCallback(async (id: string): Promise<Result> => {
    const token = (getClientSessionToken() ?? "").trim();
    try {
      const response = await fetch(`/api/leads/${encodeURIComponent(id)}`, {
        method: "DELETE",
        cache: "no-store",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? getPortalAuthHeaders(token) : {}),
        },
        body: JSON.stringify({ id }),
      });
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        success?: boolean;
        error?: string;
      } | null;
      if (response.ok && res?.ok) {
        setDbConnected(true);
        setState((prev) => ({
          ...prev,
          leads: (prev.leads ?? []).filter((l) => l.id !== id),
        }));
        return { ok: true };
      }
      return {
        ok: false,
        error: res?.error || "Failed to delete lead dataset from database.",
      };
    } catch (err) {
      return {
        ok: false,
        error: errMessage(err, "Network error deleting lead dataset."),
      };
    }
  }, []);

  const persistSingleTicketToServer = React.useCallback(
    async (ticket: Ticket): Promise<Result & { ticket?: Ticket }> => {
      const token = (getClientSessionToken() ?? "").trim();
      try {
        const response = await fetch("/api/support-tickets", {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ ticket }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          ticket?: Ticket;
          supportTicket?: Ticket;
          error?: string;
        } | null;
        const confirmedTicket = res?.ticket ?? res?.supportTicket;
        if (response.ok && res?.ok && confirmedTicket) {
          setDbConnected(true);
          setState((prev) => {
            const list = prev.tickets ?? [];
            const exists = list.some((t) => t.id === confirmedTicket.id);
            const nextTickets = exists
              ? list.map((t) => (t.id === confirmedTicket.id ? confirmedTicket : t))
              : [confirmedTicket, ...list];
            const numericPart = Number(confirmedTicket.code.replace(/[^0-9]/g, "")) || 0;
            const nextTicketSeq = Math.max(prev.ticketSeq || 1000, numericPart);
            return { ...prev, tickets: nextTickets, ticketSeq: nextTicketSeq };
          });
          return { ok: true, ticket: confirmedTicket };
        }
        console.error("[Workpulse Tickets API] Failed to persist ticket:", response.status, res);
        return {
          ok: false,
          error:
            errMessage(
              res?.error,
              "Failed to save support ticket to database. Please try again.",
            ) || "Failed to save support ticket to database. Please try again.",
        };
      } catch (err) {
        console.error("[Workpulse Tickets API] Network error persisting ticket:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error saving support ticket to database."),
        };
      }
    },
    [],
  );

  const deleteSingleTicketFromServer = React.useCallback(async (id: string): Promise<Result> => {
    const token = (getClientSessionToken() ?? "").trim();
    try {
      const response = await fetch(`/api/support-tickets/${encodeURIComponent(id)}`, {
        method: "DELETE",
        cache: "no-store",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? getPortalAuthHeaders(token) : {}),
        },
        body: JSON.stringify({ id }),
      });
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        success?: boolean;
        error?: string;
      } | null;
      if (response.ok && res?.ok) {
        setDbConnected(true);
        setState((prev) => ({
          ...prev,
          tickets: (prev.tickets ?? []).filter((t) => t.id !== id),
        }));
        return { ok: true };
      }
      return {
        ok: false,
        error: res?.error || "Failed to delete support ticket from database.",
      };
    } catch (err) {
      return {
        ok: false,
        error: errMessage(err, "Network error deleting support ticket."),
      };
    }
  }, []);

  const update = React.useCallback(
    (fn: (draft: AppState) => void) => {
      if (loadedFromServerRef.current) {
        clientMutationSeqRef.current += 1;
      }
      setState((prev) => {
        const draft = JSON.parse(JSON.stringify(prev)) as AppState;
        fn(draft);

        // Detect newly created or modified tasks, vault items, leads, and tickets and immediately persist them
        if (sessionUserIdRef.current && loadedFromServerRef.current) {
          const prevTaskMap = new Map((prev.tasks ?? []).map((t) => [t.id, JSON.stringify(t)]));
          for (const nextTask of draft.tasks ?? []) {
            const prevSerialized = prevTaskMap.get(nextTask.id);
            if (!prevSerialized || prevSerialized !== JSON.stringify(nextTask)) {
              const taskPromise = persistSingleTaskToServer(nextTask);
              pendingSaveRef.current = pendingSaveRef.current
                .catch(() => {
                  /* ignore prior error */
                })
                .then(() => taskPromise);
            }
          }

          const prevVaultMap = new Map(
            (prev.vaultItems ?? []).map((v) => [v.id, JSON.stringify(v)]),
          );
          for (const nextVault of draft.vaultItems ?? []) {
            const prevSerialized = prevVaultMap.get(nextVault.id);
            if (!prevSerialized || prevSerialized !== JSON.stringify(nextVault)) {
              const vaultPromise = persistSingleVaultItemToServer(nextVault);
              pendingSaveRef.current = pendingSaveRef.current
                .catch(() => {
                  /* ignore prior error */
                })
                .then(() => vaultPromise);
            }
          }

          const prevLeadMap = new Map((prev.leads ?? []).map((l) => [l.id, JSON.stringify(l)]));
          for (const nextLead of draft.leads ?? []) {
            const prevSerialized = prevLeadMap.get(nextLead.id);
            if (!prevSerialized || prevSerialized !== JSON.stringify(nextLead)) {
              const leadPromise = persistSingleLeadToServer(nextLead);
              pendingSaveRef.current = pendingSaveRef.current
                .catch(() => {
                  /* ignore prior error */
                })
                .then(() => leadPromise);
            }
          }

          const prevTicketMap = new Map((prev.tickets ?? []).map((t) => [t.id, JSON.stringify(t)]));
          for (const nextTicket of draft.tickets ?? []) {
            const prevSerialized = prevTicketMap.get(nextTicket.id);
            if (!prevSerialized || prevSerialized !== JSON.stringify(nextTicket)) {
              const ticketPromise = persistSingleTicketToServer(nextTicket);
              pendingSaveRef.current = pendingSaveRef.current
                .catch(() => {
                  /* ignore prior error */
                })
                .then(() => ticketPromise);
            }
          }
        }

        return draft;
      });
    },
    [
      persistSingleTaskToServer,
      persistSingleVaultItemToServer,
      persistSingleLeadToServer,
      persistSingleTicketToServer,
    ],
  );

  const log = React.useCallback(
    (action: string, detail: string) => {
      update((d) => {
        if (!sessionUserId) return;
        d.audit.unshift({ id: uid(), actorId: sessionUserId, action, detail, at: nowIso() });
      });
    },
    [sessionUserId, update],
  );

  const notify = React.useCallback(
    (userId: string, title: string, body: string, href?: string) => {
      update((d) => {
        const n: AppNotification = {
          id: uid(),
          userId,
          title,
          body,
          at: nowIso(),
          read: false,
          href,
        };
        d.notifications.unshift(n);
      });
    },
    [update],
  );

  const allUsers = React.useMemo<User[]>(() => {
    const byId = new Map<string, User>();
    for (const u of state.users ?? []) {
      if (u && typeof u.id === "string" && u.id) {
        byId.set(u.id, u);
      }
    }
    for (const u of users) {
      if (u && typeof u.id === "string" && u.id) {
        byId.set(u.id, u);
      }
    }
    return Array.from(byId.values());
  }, [state.users, users]);

  const merged: AppState = { ...state, users: allUsers, adminPerms, sessionUserId };
  const me =
    allUsers.find((u) => u.id === sessionUserId) ??
    (sessionUserId && authUserRecord?.id === sessionUserId ? authUserRecord : null);
  meRef.current = me;

  const activePunchIn = React.useMemo<ActivePunchIn | null>(() => {
    if (!me) return null;
    const today = dateKey(new Date());
    const userAtt = merged.attendance.filter((a) => a.userId === me.id);
    const todayOpen = userAtt.find((a) => {
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pOut = a.punchOut ?? a.punch_out_time ?? null;
      const pInKey = pIn ? dateKey(new Date(pIn)) : null;
      return (
        (a.date === today || pInKey === today) && Boolean(pIn) && !pOut && a.status !== "week_off"
      );
    });
    const effectivePunchIn = todayOpen?.punchIn ?? todayOpen?.punch_in_time ?? null;
    if (todayOpen && effectivePunchIn) {
      const normalizedOpenRec: AttendanceRecord = {
        ...todayOpen,
        punchIn: effectivePunchIn,
        punchOut: null,
        punch_in_time: effectivePunchIn,
        punch_out_time: null,
      };
      const punchInMs = new Date(effectivePunchIn).getTime();
      const elapsedMs = Number.isFinite(punchInMs) ? Math.max(0, Date.now() - punchInMs) : 0;
      return {
        id: normalizedOpenRec.id,
        date: normalizedOpenRec.date,
        punchIn: effectivePunchIn,
        elapsedMs,
        workMode: me.workMode ?? "WFO",
        matchedOfficeName: normalizedOpenRec.matchedOfficeName ?? null,
        geofenceStatus: normalizedOpenRec.geofenceStatus ?? null,
        lateMinutes:
          typeof normalizedOpenRec.lateMinutes === "number" ? normalizedOpenRec.lateMinutes : 0,
        requiredLogoutAt: normalizedOpenRec.requiredLogoutAt ?? null,
        record: normalizedOpenRec,
        punch_in_time: effectivePunchIn,
        elapsed_seconds: Math.floor(elapsedMs / 1000),
        work_mode: me.workMode ?? "WFO",
        office_name: normalizedOpenRec.matchedOfficeName ?? null,
        late_minutes:
          typeof normalizedOpenRec.lateMinutes === "number" ? normalizedOpenRec.lateMinutes : 0,
        required_logout_at: normalizedOpenRec.requiredLogoutAt ?? null,
      };
    }
    if (bootActivePunchIn) {
      const bootIn =
        bootActivePunchIn.punchIn ??
        bootActivePunchIn.punch_in_time ??
        bootActivePunchIn.record?.punchIn ??
        null;
      const bootDate = bootActivePunchIn.date || (bootIn ? dateKey(new Date(bootIn)) : null);
      if (bootDate === today) {
        return bootActivePunchIn;
      }
    }
    return null;
  }, [me, merged.attendance, bootActivePunchIn]);

  const pendingPreviousEod = React.useMemo<PendingPreviousEod>(() => {
    const emptyEod: PendingPreviousEod = {
      required: false,
      missingDate: null,
      punchInTime: null,
      punchOutTime: null,
      autoLoggedOut: false,
    };
    if (!me || me.role === "super_admin") {
      return emptyEod;
    }

    const today = dateKey(new Date());
    const isSubmittedEodForDate = (targetDate: string) =>
      merged.eodReports.some(
        (r) =>
          r.userId === me.id &&
          r.date === targetDate &&
          r.autoLoggedOut !== true &&
          r.status !== "still_working" &&
          Boolean((r.worked && r.worked.trim()) || (r.completed && r.completed.trim())),
      );

    // Check most recent prior-day shift in state.attendance
    const priorShifts = merged.attendance
      .filter((a) => {
        if (a.userId !== me.id) return false;
        const pIn = a.punchIn ?? a.punch_in_time ?? null;
        if (!pIn) return false;
        if (
          a.status === "week_off" ||
          a.status === "leave" ||
          a.status === "holiday" ||
          a.status === "absent"
        ) {
          return false;
        }
        const effDate =
          a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : dateKey(new Date(pIn));
        return Boolean(effDate && effDate < today);
      })
      .sort((a, b) => {
        const aIn = a.punchIn ?? a.punch_in_time ?? "";
        const bIn = b.punchIn ?? b.punch_in_time ?? "";
        const aDate =
          a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : aIn ? dateKey(new Date(aIn)) : "";
        const bDate =
          b.date && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : bIn ? dateKey(new Date(bIn)) : "";
        return bDate.localeCompare(aDate) || bIn.localeCompare(aIn);
      });

    if (priorShifts.length > 0) {
      const mostRecentPrior = priorShifts[0]!;
      const pIn = mostRecentPrior.punchIn ?? mostRecentPrior.punch_in_time ?? null;
      const pOut = mostRecentPrior.punchOut ?? mostRecentPrior.punch_out_time ?? null;
      const missingDate =
        mostRecentPrior.date && /^\d{4}-\d{2}-\d{2}$/.test(mostRecentPrior.date)
          ? mostRecentPrior.date
          : pIn
            ? dateKey(new Date(pIn))
            : null;
      if (missingDate && !isSubmittedEodForDate(missingDate)) {
        const placeholderEod = merged.eodReports.find(
          (r) => r.userId === me.id && r.date === missingDate,
        );
        return {
          required: true,
          missingDate,
          punchInTime: pIn,
          punchOutTime: pOut,
          autoLoggedOut: Boolean(
            mostRecentPrior.autoLoggedOut ||
            !pOut ||
            placeholderEod?.autoLoggedOut === true ||
            placeholderEod?.status === "still_working",
          ),
          hours: typeof mostRecentPrior.hours === "number" ? mostRecentPrior.hours : 0,
        };
      }
      if (missingDate && isSubmittedEodForDate(missingDate)) {
        return emptyEod;
      }
    }

    if (
      bootPendingPreviousEod?.required &&
      bootPendingPreviousEod.missingDate &&
      !isSubmittedEodForDate(bootPendingPreviousEod.missingDate)
    ) {
      return bootPendingPreviousEod;
    }

    return emptyEod;
  }, [me, merged.attendance, merged.eodReports, bootPendingPreviousEod]);

  React.useEffect(() => {
    if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
      setPreviousEodModalOpen(true);
    } else {
      setPreviousEodModalOpen(false);
    }
  }, [pendingPreviousEod.required, pendingPreviousEod.missingDate]);

  const effectiveModulePermissions = React.useMemo<ModulePermissionsMap>(() => {
    if (!me) return DEFAULT_MEMBER_MODULE_PERMISSIONS;
    if (me.role === "super_admin") return createFullPermissionsMap();
    if (me.role === "admin") {
      return {
        ...modulePermissions,
        user_management: {
          view: true,
          edit: Boolean(modulePermissions.user_management?.edit),
        },
      };
    }
    return modulePermissions;
  }, [me, modulePermissions]);

  const canViewModule = React.useCallback(
    (moduleKey: ModuleKey) => {
      if (!me) return false;
      if (me.role === "super_admin") return true;
      if (me.role === "admin" && moduleKey === "user_management") return true;
      return Boolean(effectiveModulePermissions[moduleKey]?.view);
    },
    [me, effectiveModulePermissions],
  );

  const canEditModule = React.useCallback(
    (moduleKey: ModuleKey) => {
      if (!me) return false;
      if (me.role === "super_admin") return true;
      const perm = effectiveModulePermissions[moduleKey];
      return Boolean(perm?.view && perm?.edit);
    },
    [me, effectiveModulePermissions],
  );

  const markNotificationRead = React.useCallback(
    (notificationId: string) => {
      update((d) => {
        const item = d.notifications.find((n) => n.id === notificationId);
        if (item) item.read = true;
      });
    },
    [update],
  );

  const markAllNotificationsRead = React.useCallback(() => {
    if (!sessionUserId) return;
    update((d) => {
      d.notifications.forEach((n) => {
        if (n.userId === sessionUserId) n.read = true;
      });
    });
  }, [sessionUserId, update]);

  const clearNotification = React.useCallback(
    (notificationId: string) => {
      update((d) => {
        d.notifications = d.notifications.filter((n) => n.id !== notificationId);
      });
    },
    [update],
  );

  const clearAllNotifications = React.useCallback(() => {
    if (!sessionUserId) return;
    update((d) => {
      d.notifications = d.notifications.filter((n) => n.userId !== sessionUserId);
    });
  }, [sessionUserId, update]);

  const markModuleRead = React.useCallback(
    (route: string) => {
      if (!sessionUserId) return;
      const isMeetingsRoute =
        route === "/meetings" ||
        route === "/mom" ||
        route.startsWith("/meetings/") ||
        route.startsWith("/mom/");
      update((d) => {
        d.notifications.forEach((n) => {
          if (n.userId !== sessionUserId) return;
          if (isMeetingsRoute) {
            if (n.href?.startsWith("/meetings") || n.href?.startsWith("/mom")) {
              n.read = true;
            }
          } else if (n.href?.startsWith(route)) {
            n.read = true;
          }
        });
      });
    },
    [sessionUserId, update],
  );

  const unreadCounts = React.useMemo(() => {
    if (!me) return {};

    const userConvIds = new Set(
      merged.conversations
        .filter((c) => c.kind === "announcement" || c.participantIds?.includes(me.id))
        .map((c) => c.id),
    );

    const unreadMessages = merged.messages.filter(
      (m) =>
        userConvIds.has(m.conversationId) &&
        m.senderId !== me.id &&
        (!m.readBy || !m.readBy.includes(me.id)),
    ).length;

    const unreadMsgNotifs = merged.notifications.filter(
      (n) => n.userId === me.id && !n.read && n.href?.startsWith("/messages"),
    ).length;

    const messagesCount = Math.max(unreadMessages, unreadMsgNotifs);

    const isAdmin = me.role !== "member";

    const actionableTasks = merged.tasks.filter((t) => {
      if (isAdmin && t.status === "submitted") return true;
      if (
        t.assigneeId === me.id &&
        (t.status === "assigned" || t.status === "revision_requested")
      ) {
        return true;
      }
      return false;
    }).length;

    const unreadTaskNotifs = merged.notifications.filter(
      (n) => n.userId === me.id && !n.read && n.href?.startsWith("/tasks"),
    ).length;

    const tasksCount = Math.max(actionableTasks, unreadTaskNotifs);

    const pendingLeaves = isAdmin
      ? merged.leaves.filter((l) => l.status === "pending").length
      : merged.leaves.filter((l) => l.userId === me.id && l.status === "pending").length;

    const unreadLeaveNotifs = merged.notifications.filter(
      (n) => n.userId === me.id && !n.read && n.href?.startsWith("/leave"),
    ).length;

    const leaveCount = Math.max(pendingLeaves, unreadLeaveNotifs);

    const isAgent = me.role === "super_admin" || me.role === "admin";
    const actionableTickets = merged.tickets.filter((t) => {
      if (isAgent) {
        return t.status === "created" || t.status === "open";
      }
      return t.createdById === me.id && (t.status === "waiting_employee" || t.status === "open");
    }).length;

    const unreadTicketNotifs = merged.notifications.filter(
      (n) => n.userId === me.id && !n.read && n.href?.startsWith("/tickets"),
    ).length;

    const ticketsCount = Math.max(actionableTickets, unreadTicketNotifs);

    const uncheckedVaults = (merged.vaultItems ?? []).filter(
      (v) =>
        (v.recipientId === me.id || (v.sharedWithUserIds ?? []).includes(me.id)) &&
        !v.checkedByRecipient,
    ).length;
    const unreadVaultNotifs = merged.notifications.filter(
      (n) => n.userId === me.id && !n.read && n.href?.startsWith("/vault"),
    ).length;
    const vaultCount = Math.max(uncheckedVaults, unreadVaultNotifs);

    const unreadMeetingsNotifs = merged.notifications.filter(
      (n) =>
        n.userId === me.id &&
        !n.read &&
        (n.href?.startsWith("/meetings") || n.href?.startsWith("/mom")),
    ).length;

    return {
      "/messages": messagesCount,
      "/tasks": tasksCount,
      "/leave": leaveCount,
      "/tickets": ticketsCount,
      "/vault": vaultCount,
      "/meetings": unreadMeetingsNotifs,
      "/mom": unreadMeetingsNotifs,
    };
  }, [
    me,
    merged.conversations,
    merged.messages,
    merged.notifications,
    merged.tasks,
    merged.leaves,
    merged.tickets,
    merged.vaultItems,
  ]);

  const value: Ctx = {
    state: merged,
    adminPerms,
    me,
    activePunchIn,
    pendingPreviousEod,
    previousEodModalOpen,
    setPreviousEodModalOpen,
    previousEodTriggerReason,
    openPreviousEodModal,
    submitEodReport: async (input) => {
      try {
        const token = (getClientSessionToken() ?? "").trim();
        const response = await fetch("/api/eod", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          eodReport?: EodReport;
          pendingPreviousEod?: PendingPreviousEod;
          error?: string;
        } | null;

        if (!response.ok || (!res?.ok && !res?.success) || !res?.eodReport) {
          console.error("[Workpulse EOD API] Failed to submit EOD:", response.status, res);
          return {
            ok: false,
            error: res?.error || "Failed to save EOD report to database. Please try again.",
          };
        }

        const confirmedEod: EodReport = {
          ...res.eodReport,
          status: "submitted",
          autoLoggedOut: false,
        };
        setDbConnected(true);
        setState((prev) => {
          const existingIdx = prev.eodReports.findIndex(
            (r) =>
              r.id === confirmedEod.id ||
              (r.userId === confirmedEod.userId && r.date === confirmedEod.date),
          );
          const nextEods =
            existingIdx >= 0
              ? prev.eodReports.map((r, idx) => (idx === existingIdx ? confirmedEod : r))
              : [confirmedEod, ...prev.eodReports];
          return {
            ...prev,
            eodReports: nextEods,
          };
        });

        if (res.pendingPreviousEod) {
          setBootPendingPreviousEod(res.pendingPreviousEod);
          if (!res.pendingPreviousEod.required) {
            setPreviousEodModalOpen(false);
          }
        } else {
          setBootPendingPreviousEod({
            required: false,
            missingDate: null,
            punchInTime: null,
            punchOutTime: null,
            autoLoggedOut: false,
          });
          setPreviousEodModalOpen(false);
        }

        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("workpulse:portal-updated", {
              detail: { actorId: me?.id, areas: ["eod", "attendance", "leaderboard"] },
            }),
          );
        }

        return {
          ok: true,
          eodReport: confirmedEod,
          pendingPreviousEod: res.pendingPreviousEod,
        };
      } catch (err) {
        console.error("[Workpulse EOD API] Network error submitting EOD:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error while saving EOD report."),
        };
      }
    },
    ready,
    isAuthLoading: !ready,
    isAuthenticated: Boolean(sessionUserId && me),
    dbConnected,
    syncToCloud,
    update,
    refreshTasks,
    refreshVaultItems,
    refreshLeads,
    refreshSupportTickets,
    refreshMessages,
    createTask: async (task: Task) => {
      const savePromise = persistSingleTaskToServer(task);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => savePromise);
      const result = await savePromise;
      if (result.ok) {
        void refreshTasks();
        window.dispatchEvent(new CustomEvent("workpulse:portal-updated"));
      }
      return result;
    },
    updateTaskStatus: async (taskId, input) => {
      const savePromise = updateTaskStatusOnServer(taskId, input);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => savePromise);
      const result = await savePromise;
      if (result.ok) {
        void refreshTasks();
        window.dispatchEvent(new CustomEvent("workpulse:portal-updated"));
      }
      return result;
    },
    saveVaultItem: async (item: VaultItem) => {
      const savePromise = persistSingleVaultItemToServer(item);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => savePromise);
      const result = await savePromise;
      if (result.ok) {
        void refreshVaultItems();
        if ((result.deliveredRecipientsCount ?? 0) > 0) {
          void refreshMessages();
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("workpulse:portal-updated", {
                detail: { actorId: me?.id, areas: ["vault", "messages", "notifications"] },
              }),
            );
          }
        }
      }
      return result;
    },
    unlockVaultItem: unlockVaultItemOnServer,
    deleteVaultItem: async (id: string) => {
      const delPromise = deleteSingleVaultItemFromServer(id);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => delPromise);
      const result = await delPromise;
      if (result.ok) {
        void refreshVaultItems();
      }
      return result;
    },
    saveLead: async (lead: LeadDataset) => {
      const savePromise = persistSingleLeadToServer(lead);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => savePromise);
      const result = await savePromise;
      if (result.ok) {
        void refreshLeads();
      }
      return result;
    },
    deleteLead: async (id: string) => {
      const delPromise = deleteSingleLeadFromServer(id);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => delPromise);
      const result = await delPromise;
      if (result.ok) {
        void refreshLeads();
      }
      return result;
    },
    saveTicket: async (ticket: Ticket) => {
      const savePromise = persistSingleTicketToServer(ticket);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => savePromise);
      const result = await savePromise;
      if (result.ok) {
        void refreshSupportTickets();
      }
      return result;
    },
    deleteTicket: async (id: string) => {
      const delPromise = deleteSingleTicketFromServer(id);
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {
          /* ignore prior error */
        })
        .then(() => delPromise);
      const result = await delPromise;
      if (result.ok) {
        void refreshSupportTickets();
      }
      return result;
    },

    login: async (identifier, password) => {
      const cleanId = identifier.trim();
      if (!cleanId || !password) {
        return { ok: false, error: "Enter your username or email and password." };
      }

      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier: cleanId, password }),
        });

        let res: {
          ok?: boolean;
          user?: User;
          permissions?: ModulePermissionsMap;
          token?: string;
          sessionToken?: string;
          pendingPreviousEod?: PendingPreviousEod | null;
          error?: string;
        } | null = null;
        try {
          res = (await response.json()) as {
            ok?: boolean;
            user?: User;
            permissions?: ModulePermissionsMap;
            token?: string;
            sessionToken?: string;
            pendingPreviousEod?: PendingPreviousEod | null;
            error?: string;
          };
        } catch {
          res = null;
        }

        if (!response.ok || !res?.ok || !res.user) {
          const fallback =
            response.status >= 500
              ? "Unable to sign in right now. Please try again in a moment."
              : "Invalid username/email or password.";
          return {
            ok: false,
            error: sanitizeAuthBannerError(res?.error, fallback),
          };
        }

        const authUser = res.user;
        const resolvedToken = (res.token ?? res.sessionToken ?? "").trim() || null;
        if (typeof window !== "undefined") {
          try {
            window.sessionStorage.removeItem("sace_vision_dismissed");
            window.sessionStorage.removeItem(`sace_vision_dismissed_${authUser.id}`);
          } catch {
            /* ignore */
          }
        }
        // Persist signed session token for Bearer / x-sace-session fallback (iframe-safe) & seed user synchronously
        setClientSessionToken(resolvedToken);
        setAuthUserRecord(authUser);
        authUserRef.current = authUser;
        setUsers((prev) =>
          prev.some((u) => u.id === authUser.id)
            ? prev.map((u) => (u.id === authUser.id ? authUser : u))
            : [...prev, authUser],
        );
        setState((prev) => ({
          ...prev,
          sessionUserId: authUser.id,
          users: prev.users.some((u) => u.id === authUser.id)
            ? prev.users.map((u) => (u.id === authUser.id ? authUser : u))
            : [...prev.users, authUser],
        }));
        if (res.permissions) {
          setModulePermissions(resolveEffectivePermissions(authUser.role, res.permissions, null));
        } else {
          setModulePermissions(resolveEffectivePermissions(authUser.role, null, null));
        }
        if (res.pendingPreviousEod) {
          setBootPendingPreviousEod(res.pendingPreviousEod);
          if (res.pendingPreviousEod.required) {
            setPreviousEodTriggerReason("login");
            setPreviousEodModalOpen(true);
          }
        }
        sessionUserIdRef.current = authUser.id;
        setSessionUserId(authUser.id);
        setReady(true);

        await loadScopedState(resolvedToken ?? undefined);

        return { ok: true };
      } catch {
        return { ok: false, error: "Unable to sign in right now. Please try again in a moment." };
      }
    },

    setupInitialAdmin: async ({ fullName, email, password }) => {
      try {
        const response = await fetch("/api/auth/setup-admin", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            password,
          }),
        });

        let res: {
          ok?: boolean;
          user?: User;
          permissions?: ModulePermissionsMap;
          token?: string;
          sessionToken?: string;
          error?: string;
        } | null = null;
        try {
          res = (await response.json()) as {
            ok?: boolean;
            user?: User;
            permissions?: ModulePermissionsMap;
            token?: string;
            sessionToken?: string;
            error?: string;
          };
        } catch {
          res = null;
        }

        if (!response.ok || !res?.ok || !res.user) {
          return {
            ok: false,
            error: sanitizeAuthBannerError(
              res?.error,
              "Unable to create the Super Admin account right now.",
            ),
          };
        }

        const authUser = res.user;
        const resolvedToken = (res.token ?? res.sessionToken ?? "").trim() || null;
        setClientSessionToken(resolvedToken);
        setAuthUserRecord(authUser);
        authUserRef.current = authUser;
        setUsers((prev) =>
          prev.some((u) => u.id === authUser.id)
            ? prev.map((u) => (u.id === authUser.id ? authUser : u))
            : [...prev, authUser],
        );
        setState((prev) => ({
          ...prev,
          sessionUserId: authUser.id,
          users: prev.users.some((u) => u.id === authUser.id)
            ? prev.users.map((u) => (u.id === authUser.id ? authUser : u))
            : [...prev.users, authUser],
        }));
        setModulePermissions(
          res.permissions
            ? resolveEffectivePermissions(authUser.role, res.permissions, null)
            : createFullPermissionsMap(),
        );
        sessionUserIdRef.current = authUser.id;
        setSessionUserId(authUser.id);
        setReady(true);

        await loadScopedState(resolvedToken ?? undefined);
        return { ok: true };
      } catch {
        return {
          ok: false,
          error: "Unable to create the Super Admin account right now. Please try again.",
        };
      }
    },

    logout: async () => {
      const activeId = sessionUserId;
      try {
        await pendingSaveRef.current;
      } catch {
        /* ignore */
      }
      loadedFromServerRef.current = false;
      const logoutHeaders = getPortalAuthHeaders();
      setClientSessionToken(null);
      setAuthUserRecord(null);
      authUserRef.current = null;
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "include",
          headers: logoutHeaders,
        });
      } catch {
        try {
          await logoutPortal();
        } catch {
          /* ignore */
        }
      }
      try {
        await supabase.auth.signOut();
      } catch {
        /* ignore */
      }
      clearPortalClientStorage(activeId);
      seenRealtimeMsgIdsRef.current.clear();
      seenRealtimeNotifIdsRef.current.clear();
      knownUnreadNotifIdsRef.current.clear();
      hasSeededNotifDiffRef.current = false;
      setBootActivePunchIn(null);
      setBootPendingPreviousEod(null);
      setPreviousEodModalOpen(false);
      sessionUserIdRef.current = null;
      setSessionUserId(null);
      setUsers([]);
      setModulePermissions({ ...DEFAULT_MEMBER_MODULE_PERMISSIONS });
      setState(createEmptyState());
    },

    punchInWithLocation: async (source = "dashboard") => {
      if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
        openPreviousEodModal("punch_in");
        return {
          ok: false,
          error: `Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`,
        };
      }

      const activeConfig = state.officeGeofence ?? DEFAULT_OFFICE_GEOFENCE;
      const userBypassesGeofence = !isGeoFencingEnabled(me, activeConfig);
      const isEmbeddedPreviewIframe =
        typeof window !== "undefined" &&
        (() => {
          try {
            return window.self !== window.top;
          } catch {
            return true;
          }
        })();

      try {
        const coords = await requestCurrentPosition().catch((geoErr) => {
          if (userBypassesGeofence || isEmbeddedPreviewIframe) {
            return {
              latitude: activeConfig.latitude,
              longitude: activeConfig.longitude,
              accuracyMeters: 5,
            };
          }
          throw geoErr;
        });
        const clientEval = evaluateGeofence(coords.latitude, coords.longitude, activeConfig);
        const token = (getClientSessionToken() ?? "").trim();
        const todayClientKey = dateKey(new Date());

        const httpRes = await fetch("/api/attendance/punch-in", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracyMeters: coords.accuracyMeters,
            source,
            clientDateKey: todayClientKey,
          }),
        });

        const serverRes = (await httpRes.json().catch(() => null)) as {
          ok?: boolean;
          success?: boolean;
          allowed?: boolean;
          status?: GeofenceStatus;
          distanceMeters?: number;
          radiusMeters?: number;
          officeName?: string;
          lateMinutes?: number;
          requiredLogoutAt?: string | null;
          record?: AttendanceRecord;
          attendance?: AttendanceRecord;
          activePunchIn?: ActivePunchIn;
          missingDate?: string;
          pendingPreviousEod?: PendingPreviousEod;
          error?: string;
        } | null;

        if (
          !httpRes.ok ||
          (!serverRes?.ok && !serverRes?.success) ||
          serverRes?.allowed === false
        ) {
          if (httpRes.status === 403 && (serverRes?.pendingPreviousEod || serverRes?.missingDate)) {
            if (serverRes.pendingPreviousEod) {
              setBootPendingPreviousEod(serverRes.pendingPreviousEod);
            }
            openPreviousEodModal("punch_in");
            return {
              ok: false,
              error:
                serverRes?.error ??
                `Please submit your EOD report for ${serverRes?.missingDate ?? "your previous shift"} before punching in for today.`,
            };
          }
          console.error(
            "[Workpulse Punch-In] /api/attendance/punch-in error:",
            httpRes.status,
            serverRes,
          );
          return {
            ok: false,
            status: serverRes?.status ?? clientEval.status,
            distanceMeters: serverRes?.distanceMeters ?? clientEval.distanceMeters,
            radiusMeters: serverRes?.radiusMeters ?? activeConfig.radiusMeters,
            officeName: serverRes?.officeName ?? activeConfig.officeName,
            latitude: coords.latitude,
            longitude: coords.longitude,
            error:
              serverRes?.error ??
              "Access Denied: You are outside the office premises. Please move closer to punch in.",
          };
        }

        const rawConfirmedRecord =
          serverRes.record ?? serverRes.attendance ?? serverRes.activePunchIn?.record ?? null;
        const confirmedRecord: AttendanceRecord | null = rawConfirmedRecord
          ? {
              ...rawConfirmedRecord,
              punchIn:
                rawConfirmedRecord.punchIn ??
                rawConfirmedRecord.punch_in_time ??
                serverRes.activePunchIn?.punchIn ??
                serverRes.activePunchIn?.punch_in_time ??
                new Date().toISOString(),
              punchOut: rawConfirmedRecord.punchOut ?? rawConfirmedRecord.punch_out_time ?? null,
              punch_in_time:
                rawConfirmedRecord.punchIn ??
                rawConfirmedRecord.punch_in_time ??
                serverRes.activePunchIn?.punchIn ??
                serverRes.activePunchIn?.punch_in_time ??
                new Date().toISOString(),
              punch_out_time:
                rawConfirmedRecord.punchOut ?? rawConfirmedRecord.punch_out_time ?? null,
            }
          : null;

        // Immediately synchronize React state with the confirmed PostgreSQL record and activePunchIn
        // before any background refresh so the header button and dashboard timer update immediately.
        if (serverRes.activePunchIn) {
          const effectivePunchIn =
            serverRes.activePunchIn.punchIn ??
            serverRes.activePunchIn.punch_in_time ??
            confirmedRecord?.punchIn ??
            new Date().toISOString();
          setBootActivePunchIn({
            ...serverRes.activePunchIn,
            punchIn: effectivePunchIn,
            punch_in_time: effectivePunchIn,
            record: confirmedRecord ?? serverRes.activePunchIn.record,
          });
        } else if (confirmedRecord?.punchIn) {
          setBootActivePunchIn({
            id: confirmedRecord.id,
            date: confirmedRecord.date,
            punchIn: confirmedRecord.punchIn,
            elapsedMs: 0,
            workMode: me?.workMode === "WFH" ? "WFH" : "WFO",
            matchedOfficeName:
              confirmedRecord.matchedOfficeName ?? serverRes.officeName ?? activeConfig.officeName,
            geofenceStatus: confirmedRecord.geofenceStatus ?? serverRes.status ?? null,
            lateMinutes: confirmedRecord.lateMinutes ?? serverRes.lateMinutes ?? 0,
            requiredLogoutAt:
              confirmedRecord.requiredLogoutAt ?? serverRes.requiredLogoutAt ?? null,
            record: confirmedRecord,
            punch_in_time: confirmedRecord.punchIn,
            elapsed_seconds: 0,
            work_mode: me?.workMode === "WFH" ? "WFH" : "WFO",
            office_name:
              confirmedRecord.matchedOfficeName ?? serverRes.officeName ?? activeConfig.officeName,
            late_minutes: confirmedRecord.lateMinutes ?? serverRes.lateMinutes ?? 0,
            required_logout_at:
              confirmedRecord.requiredLogoutAt ?? serverRes.requiredLogoutAt ?? null,
          });
        }

        if (confirmedRecord) {
          setState((prev) => {
            const existingIdx = prev.attendance.findIndex(
              (a) =>
                a.id === confirmedRecord.id ||
                (a.userId === confirmedRecord.userId && a.date === confirmedRecord.date),
            );
            const nextAttendance =
              existingIdx >= 0
                ? prev.attendance.map((a, idx) => (idx === existingIdx ? confirmedRecord : a))
                : [confirmedRecord, ...prev.attendance];
            return {
              ...prev,
              attendance: nextAttendance,
            };
          });
        }

        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("workpulse:portal-updated", {
              detail: { actorId: me?.id, areas: ["attendance", "leaderboard"] },
            }),
          );
        }

        return {
          ok: true,
          status: serverRes.status,
          distanceMeters: serverRes.distanceMeters,
          radiusMeters: serverRes.radiusMeters,
          officeName: serverRes.officeName,
          latitude: coords.latitude,
          longitude: coords.longitude,
          lateMinutes: serverRes.lateMinutes ?? 0,
          requiredLogoutAt: serverRes.requiredLogoutAt ?? null,
        };
      } catch (err) {
        console.error("[Workpulse Punch-In] Unexpected error:", err);
        return {
          ok: false,
          error: errMessage(
            err,
            "Unable to verify your GPS location. Please enable location permissions.",
          ),
        };
      }
    },

    punchOutWithEod: async (input) => {
      try {
        const token = (getClientSessionToken() ?? "").trim();
        const todayClientKey = input?.clientDateKey ?? dateKey(new Date());
        const response = await fetch("/api/attendance/punch-out", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({
            clientDateKey: todayClientKey,
            eodReport: input?.eodReport,
          }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          record?: AttendanceRecord | null;
          eodReport?: EodReport | null;
          error?: string;
        } | null;
        if (!response.ok || !res?.ok) {
          console.error(
            "[Workpulse Punch-Out] /api/attendance/punch-out error:",
            response.status,
            res,
          );
          return {
            ok: false,
            error: res?.error || "Unable to record punch-out. Please try again.",
          };
        }

        setBootActivePunchIn(null);
        setState((prev) => {
          let nextAttendance = prev.attendance;
          if (res.record) {
            const confirmedRecord: AttendanceRecord = {
              ...res.record,
              punchIn: res.record.punchIn ?? res.record.punch_in_time ?? null,
              punchOut: res.record.punchOut ?? res.record.punch_out_time ?? null,
              punch_in_time: res.record.punchIn ?? res.record.punch_in_time ?? null,
              punch_out_time: res.record.punchOut ?? res.record.punch_out_time ?? null,
            };
            const idx = nextAttendance.findIndex(
              (a) =>
                a.id === confirmedRecord.id ||
                (a.userId === confirmedRecord.userId && a.date === confirmedRecord.date),
            );
            nextAttendance =
              idx >= 0
                ? nextAttendance.map((a, i) => (i === idx ? confirmedRecord : a))
                : [confirmedRecord, ...nextAttendance];
          }
          let nextEods = prev.eodReports;
          if (res.eodReport) {
            const confirmedEod = res.eodReport;
            const eodIdx = nextEods.findIndex(
              (r) =>
                r.id === confirmedEod.id ||
                (r.userId === confirmedEod.userId && r.date === confirmedEod.date),
            );
            nextEods =
              eodIdx >= 0
                ? nextEods.map((r, i) => (i === eodIdx ? confirmedEod : r))
                : [confirmedEod, ...nextEods];
          }
          return {
            ...prev,
            attendance: nextAttendance,
            eodReports: nextEods,
          };
        });

        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("workpulse:portal-updated", {
              detail: { actorId: me?.id, areas: ["attendance", "eod", "leaderboard"] },
            }),
          );
        }

        return {
          ok: true,
          record: res.record ?? null,
          eodReport: res.eodReport ?? null,
        };
      } catch (err) {
        console.error("[Workpulse Punch-Out] Network error:", err);
        return {
          ok: false,
          error: errMessage(err, "Network error while punching out."),
        };
      }
    },

    saveOfficeGeofence: async (config) => {
      try {
        const token = (getClientSessionToken() ?? "").trim();
        const response = await fetch("/api/settings", {
          method: "PUT",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({
            ...config,
            geoFencingEnabled: config.geoFencingEnabled ?? config.enabled,
            fixedShiftEnabled: config.fixedShiftEnabled ?? false,
          }),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          config?: OfficeGeofenceConfig;
          settings?: AppState["companySettings"];
          error?: string;
        } | null;
        if (response.ok && res?.ok) {
          setState((prev) => ({
            ...prev,
            ...(res.config ? { officeGeofence: res.config } : {}),
            ...(res.settings ? { companySettings: res.settings } : {}),
          }));
          await loadScopedState();
          return { ok: true };
        }
        console.error("[Workpulse Geofence Settings] Save error:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Could not save office location settings.",
        };
      } catch (err) {
        console.error("[Workpulse Geofence Settings] Network error:", err);
        return { ok: false, error: errMessage(err, "Could not save office location settings.") };
      }
    },

    branding,

    savePortalBranding: async (config) => {
      try {
        const token = (getClientSessionToken() ?? "").trim();
        const response = await fetch("/api/settings/branding", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(config),
        });
        const res = (await response.json().catch(() => null)) as {
          ok?: boolean;
          branding?: PortalBrandingConfig;
          error?: string;
        } | null;
        if (response.ok && res?.ok && res.branding) {
          setBranding({ ...DEFAULT_PORTAL_BRANDING, ...res.branding });
          setState((prev) => ({ ...prev, branding: res.branding! }));
          await loadScopedState();
          return { ok: true };
        }
        console.error("[Workpulse Branding Settings] Save error:", response.status, res);
        return {
          ok: false,
          error: res?.error || "Could not save branding settings.",
        };
      } catch (err) {
        console.error("[Workpulse Branding Settings] Network error:", err);
        return { ok: false, error: errMessage(err, "Could not save branding settings.") };
      }
    },

    createAccount: async (input) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/users", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          user?: User;
          error?: string;
        };
        if (!response.ok || !res.ok) {
          return { ok: false, error: res.error || "Could not create account." };
        }
        if (res.user) {
          const createdUser = res.user;
          setUsers((prev) =>
            prev.some((u) => u.id === createdUser.id)
              ? prev.map((u) => (u.id === createdUser.id ? createdUser : u))
              : [...prev, createdUser],
          );
          setState((prev) => ({
            ...prev,
            users: prev.users.some((u) => u.id === createdUser.id)
              ? prev.users.map((u) => (u.id === createdUser.id ? createdUser : u))
              : [...prev.users, createdUser],
          }));
        }
        await loadScopedState();
        return { ok: true, ...(res.user ? { user: res.user } : {}) };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not create account.") };
      }
    },

    saveUser: async (input) => {
      try {
        const token = getClientSessionToken();
        const isSelfUpdate = input.userId === sessionUserIdRef.current;
        const targetEndpoint = isSelfUpdate
          ? "/api/profile"
          : `/api/users/${encodeURIComponent(input.userId)}`;
        const response = await fetch(targetEndpoint, {
          method: "PUT",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          user?: User;
          error?: string;
        };
        if (!response.ok || !res.ok) {
          return { ok: false, error: res.error || "Could not save profile changes." };
        }
        if (res.user) {
          const updatedUser = res.user;
          // Merge updated fields safely without clearing auth tokens, sessionUserId, or active punch-in
          upsertUserInState(updatedUser);
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("workpulse:user-updated", { detail: updatedUser }),
            );
          }
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not save profile changes.") };
      }
    },

    deleteAccount: async (userId: string) => {
      if (!me || (me.role !== "super_admin" && me.role !== "admin")) {
        return { ok: false, error: "Only a Super Admin or Admin can delete an account." };
      }
      if (userId === me.id || userId === "u-hakeem" || userId === "u-superadmin") {
        return {
          ok: false,
          error: "You cannot delete your own or the primary Super Admin account.",
        };
      }

      const target = users.find((u) => u.id === userId);
      const name = target ? target.fullName : userId;

      try {
        const token = getClientSessionToken();
        const response = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
          method: "DELETE",
          credentials: "include",
          headers: {
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
        });
        const res = (await response.json()) as { ok?: boolean; error?: string };
        if (!response.ok || !res.ok) {
          return { ok: false, error: res.error || "Could not delete account." };
        }
        await loadScopedState();
        log("account_deleted", `${name} (${userId}) was permanently deleted`);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not delete account.") };
      }
    },

    refreshAccounts,

    can: (perm) => {
      if (!me) return false;
      if (me.role === "super_admin") return SUPER_ADMIN_PERMS.includes(perm);
      if (me.role === "admin") return adminPerms.includes(perm) && perm !== "manage_admins";
      return false;
    },

    modulePermissions: effectiveModulePermissions,
    canViewModule,
    canEditModule,
    refreshPermissions,

    setAdminPerms: (perms) => {
      void saveAdminPermsFn({ data: { perms } })
        .then(() => setPerms(perms))
        .catch(() => void loadScopedState());
    },

    visibleUsers: () => {
      if (!me) return [];
      const isHiddenSuperAdmin = (u: User) =>
        u.id === "u-superadmin" ||
        u.email?.trim().toLowerCase() === "superadmin@sace.com" ||
        u.username?.trim().toLowerCase() === "superadmin@sace.com";
      if (me.role === "super_admin" || me.role === "admin") {
        return allUsers.filter((u) => !isHiddenSuperAdmin(u));
      }
      return [me];
    },

    attendanceStatus: (userId, date) => {
      const REQUIRED_SHIFT_HOURS = 9;
      const DAY_NAMES = [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
      ];
      // For calendar tile dates (created via new Date(year, month, day)), format YYYY-MM-DD from the date's calendar year/month/day
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      const todayStr = dateKey(new Date());
      const targetUser = allUsers.find((u) => u.id === userId);
      const wd = date.getDay();
      const dayName = DAY_NAMES[wd] ?? "";
      const isUserWeekOff =
        targetUser && Array.isArray(targetUser.weekOffs) && targetUser.weekOffs.length > 0
          ? targetUser.weekOffs.some(
              (w) => String(w).toLowerCase() === dayName.toLowerCase() || Number(w) === wd,
            )
          : wd === 0 || wd === 6;

      const isHoliday = (merged.holidays || []).some((h) => h.date === key);
      if (isHoliday) return "holiday";

      const leave = merged.leaves.find(
        (l) =>
          l.userId === userId && l.status === "approved" && key >= l.startDate && key <= l.endDate,
      );
      if (leave) return leave.type === "casual" ? "casual_leave" : "sick_leave";

      // Match attendance records for (userId, key) normalized to Asia/Kolkata (IST)
      const matchingRecords = merged.attendance.filter((a) => {
        if (a.userId !== userId) return false;
        const pIn = a.punchIn ?? a.punch_in_time ?? null;
        const pOut = a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt ?? null;
        if (pIn && pIn.includes("T") && !Number.isNaN(Date.parse(pIn))) {
          const pInDate = dateKey(new Date(pIn));
          if (pInDate === key) return true;
          if (key === todayStr && !pOut && a.status !== "week_off") return true;
        }
        if (a.date === key) return true;
        if (
          pOut &&
          pOut.includes("T") &&
          !Number.isNaN(Date.parse(pOut)) &&
          dateKey(new Date(pOut)) === key
        ) {
          return true;
        }
        return false;
      });

      const isFlexibleShift = !isFixedShiftEnabled(
        targetUser,
        merged.companySettings ?? merged.officeGeofence,
      );

      const rec =
        matchingRecords.find(
          (a) =>
            Boolean(a.punchIn ?? a.punch_in_time) &&
            !(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) &&
            a.status !== "week_off",
        ) ??
        matchingRecords.find(
          (a) =>
            Boolean(a.punchIn ?? a.punch_in_time) ||
            Boolean(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) ||
            Boolean(a.autoLoggedOut) ||
            (a.hours ?? 0) > 0 ||
            a.status === "present" ||
            a.status === "in_progress" ||
            a.status === "late",
        ) ??
        matchingRecords[0];

      const matchingEod = (merged.eodReports || []).find((r) => {
        if (r.userId !== userId) return false;
        if (r.date === key) return true;
        if (
          r.autoLoggedOut &&
          r.submittedAt &&
          !Number.isNaN(Date.parse(r.submittedAt)) &&
          dateKey(new Date(r.submittedAt)) === key
        ) {
          return true;
        }
        return false;
      });

      if (rec || matchingEod) {
        const pIn = rec ? (rec.punchIn ?? rec.punch_in_time ?? null) : null;
        const pOut = rec ? (rec.punchOut ?? rec.punch_out_time ?? rec.autoLogoutAt ?? null) : null;
        const hasActivity =
          Boolean(pIn) ||
          Boolean(pOut) ||
          Boolean(rec?.autoLoggedOut) ||
          (rec?.hours ?? 0) > 0 ||
          rec?.status === "present" ||
          rec?.status === "in_progress" ||
          rec?.status === "late" ||
          Boolean(matchingEod);

        if (!hasActivity && rec) {
          if (rec.status === "week_off") return "week_off";
          if (rec.status === "casual_leave" || rec.status === "sick_leave") return rec.status;
          if (rec.status === "absent") return "absent";
        }

        if (hasActivity) {
          let actualHours = Math.max(
            typeof rec?.hours === "number" ? rec.hours : 0,
            typeof matchingEod?.hours === "number" ? matchingEod.hours : 0,
          );
          if (pIn && !pOut) {
            const inMs = new Date(pIn).getTime();
            if (Number.isFinite(inMs)) {
              const liveHours = Math.max(0, (Date.now() - inMs) / 3_600_000);
              actualHours = Math.max(actualHours, liveHours);
            }
          } else if (pIn && pOut) {
            const inMs = new Date(pIn).getTime();
            const outMs = new Date(pOut).getTime();
            if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs >= inMs) {
              const spanHours = (outMs - inMs) / 3_600_000;
              actualHours = Math.max(actualHours, spanHours);
            }
          }
          if (matchingEod && actualHours <= 0) {
            actualHours = REQUIRED_SHIFT_HOURS;
          }

          if (isFlexibleShift) {
            // Flexible Shift: never mark as Late based on punch-in clock time;
            // show In Progress / Active while open or < 9h, and Present once >= 9h logged.
            if (actualHours >= REQUIRED_SHIFT_HOURS) {
              return "present";
            }
            return "in_progress";
          }

          const lateMins = typeof rec?.lateMinutes === "number" ? rec.lateMinutes : 0;
          const isOnTimePunchIn = Boolean(pIn) && lateMins <= 0;

          // Present (Green): when the employee punched in on time OR completed their >= 9h shift (or has a completed EOD/present record)
          if (
            actualHours >= REQUIRED_SHIFT_HOURS ||
            isOnTimePunchIn ||
            (!pIn && (rec?.status === "present" || Boolean(matchingEod)))
          ) {
            return "present";
          }
          // Late / In-Progress (Yellow): when they punched in past the grace period and have < 9 hours — never mark a day with attendance/EOD activity as Absent
          return "late";
        }
      }

      if (isUserWeekOff) return "week_off";

      if (key > todayStr) return "week_off";

      // If today is an active workday and the user has logged in today (before punching in), mark as In-Progress (flexible) or Late / In-Progress (fixed) rather than Absent
      if (key === todayStr && targetUser) {
        const lastLoginKey = targetUser.lastLoginAt
          ? dateKey(new Date(targetUser.lastLoginAt))
          : null;
        const lastActiveKey = targetUser.lastActiveAt
          ? dateKey(new Date(targetUser.lastActiveAt))
          : null;
        if (lastLoginKey === todayStr || lastActiveKey === todayStr) {
          return isFlexibleShift ? "in_progress" : "late";
        }
      }

      return "absent";
    },

    notify,
    markNotificationRead,
    markAllNotificationsRead,
    clearNotification,
    clearAllNotifications,
    markModuleRead,
    unreadCounts,
    log,
    myPresence: me ? (merged.userPresence?.[me.id] ?? null) : null,
    updatePresence: async (input) => {
      try {
        const res = await updateMyPresence({ data: input });
        if (res.ok && res.presence) {
          const saved = res.presence;
          setState((prev) => ({
            ...prev,
            userPresence: {
              ...(prev.userPresence ?? {}),
              [saved.userId]: saved,
            },
          }));
          return { ok: true, presence: saved };
        }
        return { ok: false, error: "Could not update presence." };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not update presence.") };
      }
    },
    sendChatMessage: async (input) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/messages", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          message?: Message;
          conversation?: Conversation;
          error?: string;
        };
        if (!response.ok || !res.ok || !res.message) {
          return { ok: false, error: errMessage(res.error, "Could not send message.") };
        }
        upsertMessageInState(res.message, res.conversation);
        return { ok: true, message: res.message, conversation: res.conversation };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not send message.") };
      }
    },
    startDirectChat: async (targetUserId) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/conversations", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ kind: "direct", targetUserId }),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          conversation?: Conversation;
          existed?: boolean;
          error?: string;
        };
        if (!response.ok || !res.ok || !res.conversation) {
          return { ok: false, error: res.error || "Could not start direct chat." };
        }
        upsertConversationInState(res.conversation);
        return { ok: true, conversation: res.conversation, existed: res.existed };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not start direct chat.") };
      }
    },
    createGroupChannel: async (input) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/conversations", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ kind: "group", ...input }),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          conversation?: Conversation;
          message?: Message;
          error?: string;
        };
        if (!response.ok || !res.ok || !res.conversation) {
          return { ok: false, error: res.error || "Could not create team channel." };
        }
        upsertConversationInState(res.conversation);
        if (res.message) upsertMessageInState(res.message, res.conversation);
        return { ok: true, conversation: res.conversation, message: res.message };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not create team channel.") };
      }
    },
    createAnnouncement: async (input) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/conversations", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify({ kind: "announcement", ...input }),
        });
        const res = (await response.json()) as {
          ok?: boolean;
          conversation?: Conversation;
          message?: Message;
          error?: string;
        };
        if (!response.ok || !res.ok || !res.conversation) {
          return { ok: false, error: res.error || "Could not publish announcement." };
        }
        upsertConversationInState(res.conversation);
        if (res.message) upsertMessageInState(res.message, res.conversation);
        return { ok: true, conversation: res.conversation, message: res.message };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not publish announcement.") };
      }
    },
    addChannelMember: async (conversationId, userId) => {
      try {
        const token = getClientSessionToken();
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/members`,
          {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              ...(token ? getPortalAuthHeaders(token) : {}),
            },
            body: JSON.stringify({ userId }),
          },
        );
        const res = (await response.json()) as {
          ok?: boolean;
          conversation?: Conversation;
          message?: Message;
          error?: string;
        };
        if (!response.ok || !res.ok || !res.conversation) {
          return { ok: false, error: res.error || "Could not add teammate to channel." };
        }
        upsertConversationInState(res.conversation);
        if (res.message) upsertMessageInState(res.message, res.conversation);
        return { ok: true, conversation: res.conversation, message: res.message };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not add teammate to channel.") };
      }
    },
    markMessagesRead: async (input) => {
      const readerId = sessionUserIdRef.current;
      if (!readerId) return { ok: false, error: "Not authenticated" };

      setState((prev) => ({
        ...prev,
        messages: prev.messages.map((m) => {
          if (!input.markAll && input.conversationId && m.conversationId !== input.conversationId) {
            return m;
          }
          if (m.readBy?.includes(readerId)) return m;
          return { ...m, readBy: [...(m.readBy ?? []), readerId] };
        }),
        notifications: input.markAll
          ? prev.notifications.map((n) =>
              n.userId === readerId && n.href?.startsWith("/messages") ? { ...n, read: true } : n,
            )
          : prev.notifications,
      }));

      try {
        const token = getClientSessionToken();
        const response = await fetch("/api/messages/read", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? getPortalAuthHeaders(token) : {}),
          },
          body: JSON.stringify(input),
        });
        const res = (await response.json()) as { ok?: boolean; error?: string };
        return response.ok && res.ok
          ? { ok: true }
          : { ok: false, error: res.error || "Could not mark messages read." };
      } catch (err) {
        return { ok: false, error: errMessage(err, "Could not mark messages read.") };
      }
    },
    reset: () => {
      setClientSessionToken(null);
      setAuthUserRecord(null);
      authUserRef.current = null;
      clearPortalClientStorage(sessionUserId);
      loadedFromServerRef.current = false;
      setState(createEmptyState());
      setUsers([]);
      setModulePermissions({ ...DEFAULT_MEMBER_MODULE_PERMISSIONS });
      sessionUserIdRef.current = null;
      setSessionUserId(null);
    },
  };

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp() {
  const ctx = React.useContext(AppCtx);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

export const newId = uid;
export const isoNow = nowIso;
export { dateKey };
export async function askAddyAssistant(
  messages: { role: "user" | "assistant"; content: string }[],
  context?: string,
) {
  return askAddy({ data: { messages, context } });
}
export type {
  AppState,
  AttendanceRecord,
  GeofenceStatus,
  LeadDataset,
  LeaveRequest,
  Message,
  OfficeGeofenceConfig,
  RecognitionAward,
  Task,
  TaskProof,
  Ticket,
  User,
  VaultItem,
};
