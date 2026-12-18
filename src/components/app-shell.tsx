import * as React from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  AlertTriangle,
  Bell,
  CalendarDays,
  CalendarHeart,
  Check,
  CheckCheck,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Crown,
  Eye,
  FileBarChart,
  FileSignature,
  FileText,
  Fingerprint,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  PanelLeft,
  PanelLeftClose,
  MessageSquare,
  Plane,
  Radio,
  ScrollText,
  Settings,
  ShieldCheck,
  Trash2,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useApp, type Perm, dateKey } from "@/lib/store";
import { getModuleKeyForRoute, type ModuleKey } from "@/lib/permissions";
import {
  isPortalNotificationSoundEnabled,
  playUpdateNotificationSound,
  setPortalNotificationSoundEnabled,
  unlockReminderAudio,
} from "@/lib/reminder-sound";
import { resolveEffectiveLogoSrc } from "@/lib/branding";
import {
  formatDistanceMeters,
  formatMinutesDuration,
  formatShiftTime12h,
  isFixedShiftEnabled,
} from "@/lib/geofence";
import { usePunchOutGuard } from "@/hooks/use-punch-out";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SaceLogo } from "@/components/sace-logo";
import type { Role } from "@/lib/types";
import { EodLogoutDialog } from "@/components/eod-logout-dialog";
import { PreviousShiftEodModal } from "@/components/previous-shift-eod-modal";
import { fmtRelativeTime, fmtTime } from "@/lib/format";
import { DualTimezoneClock } from "@/components/dual-timezone-clock";
import { BattalionNavItem } from "@/components/battalion-nav-item";
import { PresenceSetupModal } from "@/components/presence-setup-modal";
import {
  PRESENCE_SESSION_KEY,
  formatRemainingTime,
  getPresenceStatusTone,
  isPresenceExpired,
} from "@/lib/battalion";

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: Role[];
  perm?: Perm;
  moduleKey?: ModuleKey;
}

const NAV: NavItem[] = [
  {
    to: "/dashboard",
    label: "DASHBOARD",
    icon: LayoutDashboard,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "dashboard",
  },
  {
    to: "/owner-dashboard",
    label: "Owner's Dashboard",
    icon: Crown,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "owner_dashboard",
  },
  {
    to: "/tasks",
    label: "Tasks",
    icon: ClipboardList,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "tasks",
  },
  {
    to: "/eod",
    label: "EOD Reports",
    icon: FileText,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "eod",
  },
  {
    to: "/meetings",
    label: "Meetings",
    icon: FileSignature,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "mom",
  },
  {
    to: "/attendance",
    label: "Attendance",
    icon: CalendarDays,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "attendance",
  },
  {
    to: "/leave",
    label: "Leave Requests",
    icon: Plane,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "leave",
  },
  {
    to: "/holidays",
    label: "Holidays",
    icon: CalendarHeart,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "leave",
  },
  {
    to: "/reviews",
    label: "Monthly Reviews",
    icon: ClipboardCheck,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "tasks",
  },
  {
    to: "/leads",
    label: "Leads",
    icon: Fingerprint,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "dashboard",
  },
  {
    to: "/messages",
    label: "Messages",
    icon: MessageSquare,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "messages_tickets",
  },
  {
    to: "/tickets",
    label: "Support Tickets",
    icon: LifeBuoy,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "messages_tickets",
  },
  {
    to: "/vault",
    label: "Vault",
    icon: Lock,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "vault",
  },
  {
    to: "/leaderboard",
    label: "Leaderboard",
    icon: Trophy,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "dashboard",
  },
  {
    to: "/team",
    label: "Team & Accounts",
    icon: Users,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "user_management",
  },
  {
    to: "/reports",
    label: "Progress Reports",
    icon: FileBarChart,
    roles: ["super_admin", "admin"],
    perm: "view_reports",
    moduleKey: "eod",
  },
  {
    to: "/audit",
    label: "Audit Logs",
    icon: ScrollText,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "audit",
  },
  {
    to: "/roles",
    label: "Roles & Permissions",
    icon: ShieldCheck,
    roles: ["super_admin", "admin"],
  },
  {
    to: "/settings",
    label: "Settings",
    icon: Settings,
    roles: ["super_admin", "admin", "member"],
    moduleKey: "settings_integrations",
  },
];

export function roleLabel(role: Role) {
  return role === "super_admin" ? "Super Admin" : role === "admin" ? "Admin" : "Team Member";
}

export function Initials({
  name,
  color,
  size = 36,
  src,
}: {
  name: string;
  color?: string | undefined;
  size?: number | undefined;
  src?: string | null | undefined;
}) {
  const initials = name
    .split(" ")
    .slice(0, 2)
    .map((p) => p[0])
    .join("");
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-primary-foreground"
      style={{
        width: size,
        height: size,
        background: color ?? "var(--brand-purple)",
        fontSize: size / 2.8,
      }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  description,
  icon: Icon,
  action,
}: {
  title: string;
  hint?: string | undefined;
  description?: string | undefined;
  icon?: React.ComponentType<{ className?: string }> | undefined;
  action?: React.ReactNode | undefined;
}) {
  const subtitle = hint ?? description;
  return (
    <div className="rounded-2xl border border-dashed border-border bg-card/60 p-10 text-center">
      {Icon ? (
        <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <Icon className="h-5 w-5" />
        </div>
      ) : null}
      <p className="font-medium text-foreground">{title}</p>
      {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function NoAccess() {
  return (
    <div className="rounded-2xl border border-border bg-card p-10 text-center">
      <ShieldCheck className="mx-auto h-8 w-8 text-muted-foreground" />
      <p className="mt-3 font-semibold text-foreground">You don't have access to this page</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Ask your Super Admin if you believe this is a mistake.
      </p>
    </div>
  );
}

function getNotificationModuleIcon(href?: string) {
  if (!href) return Bell;
  if (href.startsWith("/messages")) return MessageSquare;
  if (href.startsWith("/meetings") || href.startsWith("/mom")) return FileSignature;
  if (href.startsWith("/tasks")) return ClipboardList;
  if (href.startsWith("/leave")) return Plane;
  if (href.startsWith("/tickets")) return LifeBuoy;
  if (href.startsWith("/attendance")) return CalendarDays;
  if (href.startsWith("/vault")) return Lock;
  return Bell;
}

function getNotificationModuleColor(href?: string) {
  if (!href) return "bg-purple-500/15 text-purple-600 dark:text-purple-400";
  if (href.startsWith("/messages")) return "bg-purple-500/15 text-purple-600 dark:text-purple-400";
  if (href.startsWith("/meetings") || href.startsWith("/mom"))
    return "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400";
  if (href.startsWith("/tasks")) return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  if (href.startsWith("/leave")) return "bg-blue-500/15 text-blue-600 dark:text-blue-400";
  if (href.startsWith("/tickets")) return "bg-rose-500/15 text-rose-600 dark:text-rose-400";
  if (href.startsWith("/attendance"))
    return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
  if (href.startsWith("/vault")) return "bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400";
  return "bg-primary/15 text-primary";
}

function NotificationBell() {
  const {
    state,
    me,
    markNotificationRead,
    markAllNotificationsRead,
    clearNotification,
    clearAllNotifications,
  } = useApp();
  const [filter, setFilter] = React.useState<"all" | "unread">("all");
  const [open, setOpen] = React.useState(false);
  const [soundOn, setSoundOn] = React.useState(true);

  React.useEffect(() => {
    setSoundOn(isPortalNotificationSoundEnabled(me?.id));
    const onPrefChange = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled?: boolean; userId?: string | null }>).detail;
      if (!detail || detail.userId === me?.id || !detail.userId) {
        setSoundOn(isPortalNotificationSoundEnabled(me?.id));
      }
    };
    window.addEventListener("workpulse:portal-sound-pref", onPrefChange);
    return () => window.removeEventListener("workpulse:portal-sound-pref", onPrefChange);
  }, [me?.id]);

  const toggleNotificationSound = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !soundOn;
    setPortalNotificationSoundEnabled(next, me?.id);
    setSoundOn(next);
    if (next) {
      await unlockReminderAudio();
      void playUpdateNotificationSound(me?.id);
      toast.success("Notification sounds enabled");
    } else {
      toast.info("Notification sounds muted");
    }
  };

  const mine = state.notifications.filter((n) => n.userId === me?.id);
  const unreadList = mine.filter((n) => !n.read);
  const unreadTotal = unreadList.length;

  const displayList = filter === "unread" ? unreadList : mine;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-9 w-9 rounded-xl hover:bg-muted/80 text-foreground transition-transform active:scale-95"
          aria-label="Notifications"
          title={
            unreadTotal > 0
              ? `${unreadTotal} unread notification${unreadTotal > 1 ? "s" : ""}`
              : "Notifications"
          }
        >
          <Bell className="h-5 w-5 text-foreground/80" />
          {unreadTotal > 0 && (
            <span
              className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white ring-2 ring-background animate-in zoom-in-75 duration-150 tabular-nums shadow-xs"
              aria-label={`${unreadTotal} unread notifications`}
            >
              {unreadTotal > 9 ? "9+" : unreadTotal}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-80 sm:w-96 p-0 rounded-2xl shadow-2xl border-border bg-card overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-3">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold text-foreground">Notifications</h4>
            {unreadTotal > 0 ? (
              <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                {unreadTotal} new
              </span>
            ) : (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                All caught up
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleNotificationSound}
              className={cn(
                "h-7 w-7",
                soundOn ? "text-[#5B00A3] hover:text-[#5B00A3]" : "text-muted-foreground",
              )}
              title={
                soundOn
                  ? "Notification sounds ON (click to mute)"
                  : "Notification sounds muted (click to turn on)"
              }
              aria-label={soundOn ? "Mute notification sounds" : "Enable notification sounds"}
            >
              {soundOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            </Button>
            {unreadTotal > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  markAllNotificationsRead();
                  toast.success("All notifications marked as read");
                }}
                className="h-7 px-2 text-xs text-primary hover:text-primary gap-1"
                title="Mark all notifications as read"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Mark all read
              </Button>
            )}
            {mine.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                onClick={(e) => {
                  e.stopPropagation();
                  clearAllNotifications();
                  toast.success("All notifications cleared");
                }}
                className="h-7 w-7 text-muted-foreground hover:text-destructive"
                title="Clear all notifications"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        {/* Filter buttons */}
        <div className="flex items-center gap-1 border-b border-border/60 bg-card px-3 py-1.5 text-xs">
          <button
            onClick={() => setFilter("all")}
            className={cn(
              "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
              filter === "all"
                ? "bg-primary/10 text-primary font-semibold"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            All ({mine.length})
          </button>
          <button
            onClick={() => setFilter("unread")}
            className={cn(
              "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
              filter === "unread"
                ? "bg-primary/10 text-primary font-semibold"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Unread ({unreadTotal})
          </button>
        </div>

        {/* List of notifications */}
        <div className="max-h-[380px] overflow-y-auto divide-y divide-border/40 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
          {displayList.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted/60 text-muted-foreground mb-2">
                <CheckCircle2 className="h-6 w-6 text-emerald-500" />
              </div>
              <p className="text-sm font-semibold text-foreground">You're all caught up!</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {filter === "unread"
                  ? "No unread notifications right now."
                  : "No notifications across your portal modules."}
              </p>
            </div>
          ) : (
            displayList.map((n) => {
              const Icon = getNotificationModuleIcon(n.href);
              const colorClass = getNotificationModuleColor(n.href);
              const [hrefPath, hrefQuery] = (n.href ?? "/dashboard").split("?");
              const searchParams = hrefQuery
                ? Object.fromEntries(new URLSearchParams(hrefQuery).entries())
                : undefined;
              const isVaultNotif = hrefPath === "/vault";
              return (
                <div
                  key={n.id}
                  className={cn(
                    "group relative flex items-start gap-3 p-3 transition-colors hover:bg-muted/40",
                    !n.read && "bg-primary/5",
                  )}
                >
                  <div
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl",
                      colorClass,
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <Link
                    to={hrefPath || "/dashboard"}
                    {...(searchParams ? { search: searchParams as never } : {})}
                    onClick={() => {
                      markNotificationRead(n.id);
                      setOpen(false);
                    }}
                    className="min-w-0 flex-1 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <p
                        className={cn(
                          "text-xs truncate",
                          !n.read ? "font-bold text-foreground" : "font-medium text-foreground/90",
                        )}
                      >
                        {n.title}
                      </p>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {fmtRelativeTime(n.at)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                      {n.body}
                    </p>
                    {isVaultNotif && (
                      <span className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-[#8A007E] to-purple-700 px-2.5 py-0.5 text-[11px] font-semibold text-white shadow-xs">
                        Check
                      </span>
                    )}
                  </Link>
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    {!n.read && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          markNotificationRead(n.id);
                        }}
                        className="h-6 w-6 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-primary transition-colors"
                        title="Mark as read"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        clearNotification(n.id);
                      }}
                      className="h-6 w-6 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-destructive transition-colors"
                      title="Remove notification"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {!n.read && (
                    <span
                      className="absolute left-1 top-4 h-1.5 w-1.5 rounded-full bg-rose-500"
                      aria-hidden
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HeaderPunchStatus({ onOpenEod }: { onOpenEod: () => void }) {
  const {
    state,
    me,
    activePunchIn,
    pendingPreviousEod,
    openPreviousEodModal,
    punchInWithLocation,
    canViewModule,
    canEditModule,
  } = useApp();
  const [punchBusy, setPunchBusy] = React.useState(false);
  const todayKey = dateKey(new Date());
  const rec =
    activePunchIn?.record ??
    state.attendance.find((a) => {
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pInKey = pIn ? dateKey(new Date(pIn)) : null;
      return a.userId === me?.id && (a.date === todayKey || pInKey === todayKey);
    });

  const {
    todayRecord,
    isPunchedIn,
    isPunchedOut,
    canPunchOut,
    canPunchOutByTasks,
    logoutConstraint,
    handlePunchOutClick,
  } = usePunchOutGuard(onOpenEod);

  if (!canViewModule("attendance")) {
    return null;
  }
  const canEditAttendance = canEditModule("attendance");

  const effectivePunchInIso =
    todayRecord?.punchIn ??
    todayRecord?.punch_in_time ??
    rec?.punchIn ??
    rec?.punch_in_time ??
    activePunchIn?.punchIn ??
    activePunchIn?.punch_in_time ??
    null;

  const effectivePunchOutIso =
    todayRecord?.punchOut ??
    todayRecord?.punch_out_time ??
    rec?.punchOut ??
    rec?.punch_out_time ??
    null;

  const handleQuickPunchIn = async () => {
    if (punchBusy || !canEditAttendance) return;
    if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
      toast.warning(
        `Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`,
      );
      openPreviousEodModal("punch_in");
      return;
    }
    setPunchBusy(true);
    const res = await punchInWithLocation("header");
    setPunchBusy(false);

    if (!res.ok) {
      const distInfo =
        typeof res.distanceMeters === "number" && typeof res.radiusMeters === "number"
          ? ` (${formatDistanceMeters(res.distanceMeters)} away · limit ${formatDistanceMeters(res.radiusMeters)})`
          : "";
      toast.error(
        `${res.error ?? "Access Denied: You are outside the office premises. Please move closer to punch in."}${distInfo}`,
      );
      return;
    }

    const lateNote =
      isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence) &&
      res.lateMinutes &&
      res.lateMinutes > 0
        ? ` You are late by ${formatMinutesDuration(res.lateMinutes)} (shift starts ${formatShiftTime12h(me?.shiftStartTime || state.officeGeofence?.shiftStartTime)}).`
        : "";
    toast.success(
      (typeof res.distanceMeters === "number"
        ? `Punched in (${res.status} · ${formatDistanceMeters(res.distanceMeters)} from ${res.officeName ?? "office"}).`
        : "Punched in successfully. Have a great workday!") + lateNote,
    );
  };

  if (isPunchedIn) {
    const isFlexibleShift = !isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence);
    return (
      <div className="flex items-center gap-2">
        <Link
          to="/attendance"
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 transition-colors"
        >
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
          <span>Punched in • {fmtTime(effectivePunchInIso)}</span>
          {isFlexibleShift ? (
            <span
              className="border-l border-emerald-500/30 pl-1.5 text-[11px] font-medium text-teal-700 dark:text-teal-300"
              title={`Flexible Shift • 9h/day Target (Punched in at ${fmtTime(effectivePunchInIso)})`}
            >
              Flexible • 9h/day
            </span>
          ) : logoutConstraint.lateMinutes > 0 ? (
            <span
              className="border-l border-emerald-500/30 pl-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums"
              title={`You are late by ${formatMinutesDuration(logoutConstraint.lateMinutes)} (Punched in at ${fmtTime(effectivePunchInIso)})`}
            >
              Late by {formatMinutesDuration(logoutConstraint.lateMinutes)}
            </span>
          ) : null}
        </Link>
        {canEditAttendance && (
          <Button
            size="sm"
            variant="outline"
            onClick={handlePunchOutClick}
            className="h-8 gap-1 text-xs border-border"
            title={
              !isFlexibleShift && logoutConstraint.lateMinutes > 0
                ? `Punch out and submit End-of-Day report (Late by ${formatMinutesDuration(logoutConstraint.lateMinutes)})`
                : canPunchOut && canPunchOutByTasks
                  ? "Punch out and submit End-of-Day report"
                  : "Punch out and submit End-of-Day report"
            }
          >
            <LogOut className="h-3.5 w-3.5" /> Punch out
          </Button>
        )}
      </div>
    );
  }

  if (isPunchedOut) {
    return (
      <Link
        to="/attendance"
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors"
      >
        <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />
        <span>Out at {fmtTime(effectivePunchOutIso)}</span>
      </Link>
    );
  }

  if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => openPreviousEodModal("punch_in")}
          className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 transition-colors"
          title={`Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`}
        >
          <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
          <span>Submit Previous EOD First ({pendingPreviousEod.missingDate})</span>
        </button>
        {canEditAttendance && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              toast.warning(
                `Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`,
              );
              openPreviousEodModal("punch_in");
            }}
            className="h-8 gap-1.5 text-xs border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20"
            title={`Punch-in is locked until your ${pendingPreviousEod.missingDate} EOD report is submitted.`}
          >
            <Lock className="h-3.5 w-3.5" />
            Punch in (Locked)
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Link
        to="/attendance"
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 transition-colors"
      >
        <span className="h-2 w-2 rounded-full bg-amber-500" />
        <span>Not punched in</span>
      </Link>
      {canEditAttendance && (
        <Button
          size="sm"
          disabled={punchBusy}
          onClick={handleQuickPunchIn}
          className="h-8 gap-1.5 text-xs shadow-xs"
        >
          {punchBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <LogIn className="h-3.5 w-3.5" />
          )}
          {punchBusy ? "Locating..." : "Punch in"}
        </Button>
      )}
    </div>
  );
}

const SIDEBAR_KEY = "sace-sidebar-open";

function HeaderPresencePill({ onClick }: { onClick: () => void }) {
  const { myPresence } = useApp();
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const expired = isPresenceExpired(myPresence, nowMs);
  const statusLabel = myPresence && !expired ? myPresence.status : "Set status";
  const remaining =
    myPresence && !expired ? formatRemainingTime(myPresence.availableUntil, nowMs) : null;
  const tone = myPresence
    ? getPresenceStatusTone(myPresence.status, expired)
    : "border-[#8A007E]/35 bg-[#5B00A3]/10 text-[#5B00A3] dark:border-purple-400/35 dark:bg-purple-500/15 dark:text-purple-200";

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "hidden md:inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors hover:opacity-90 whitespace-nowrap",
        tone,
      )}
      title={
        myPresence && !expired
          ? `Live: ${myPresence.status} · Available for ${myPresence.availableFor} (${remaining}). Click to update.`
          : "Click to set your live availability & status"
      }
    >
      <Radio className="h-3.5 w-3.5 shrink-0" />
      <span className="max-w-[120px] truncate">{statusLabel}</span>
      {remaining && (
        <span className="border-l border-current/25 pl-1.5 text-[11px] tabular-nums opacity-85">
          {remaining}
        </span>
      )}
    </button>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    me,
    ready,
    isAuthLoading,
    isAuthenticated,
    can,
    canViewModule,
    canEditModule,
    unreadCounts,
    markModuleRead,
    branding,
    pendingPreviousEod,
    openPreviousEodModal,
  } = useApp();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [eodOpen, setEodOpen] = React.useState(false);
  const [presenceModalOpen, setPresenceModalOpen] = React.useState(false);
  const [isMandatoryPresencePrompt, setIsMandatoryPresencePrompt] = React.useState(false);
  const { isPunchedIn, handlePunchOutClick: handleSidebarPunchOut } = usePunchOutGuard(() =>
    setEodOpen(true),
  );

  const canViewBattalion = canViewModule("battalion");
  const canEditBattalion = canEditModule("battalion");

  React.useEffect(() => {
    if (!ready || !me || !canViewBattalion || !canEditBattalion) return;
    if (pendingPreviousEod.required) return;
    try {
      const alreadySet = window.sessionStorage.getItem(PRESENCE_SESSION_KEY);
      if (!alreadySet) {
        setIsMandatoryPresencePrompt(true);
        setPresenceModalOpen(true);
      }
    } catch {
      // Ignore storage access restrictions
    }
  }, [ready, me, canViewBattalion, canEditBattalion, pendingPreviousEod.required]);

  React.useEffect(() => {
    if (localStorage.getItem(SIDEBAR_KEY) === "closed") setSidebarOpen(false);
  }, []);

  React.useEffect(() => {
    if (pathname && markModuleRead) {
      markModuleRead(pathname);
    }
  }, [pathname, markModuleRead]);

  const toggleSidebar = () => {
    setSidebarOpen((v) => {
      const next = !v;
      localStorage.setItem(SIDEBAR_KEY, next ? "open" : "closed");
      return next;
    });
  };

  React.useEffect(() => {
    if (!isAuthLoading && ready && !isAuthenticated) {
      void navigate({ to: "/login", replace: true });
    }
  }, [isAuthLoading, ready, isAuthenticated, navigate]);

  if (isAuthLoading || !ready || !isAuthenticated || !me) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-[#5B00A3]" />
        <p className="text-sm font-medium text-muted-foreground">
          {isAuthLoading || !ready ? "Verifying session…" : "Redirecting to sign in…"}
        </p>
      </div>
    );
  }

  const items = NAV.filter((i) => {
    if (!i.roles.includes(me.role)) return false;
    if (i.to === "/roles") {
      return me.role === "super_admin" || canViewModule("user_management");
    }
    if (i.to === "/owner-dashboard") {
      return canViewModule("owner_dashboard") || canViewModule("companies_initiatives");
    }
    if (i.moduleKey && !canViewModule(i.moduleKey)) {
      return false;
    }
    if (i.perm && me.role === "admin" && i.to === "/reports" && !can(i.perm)) {
      return false;
    }
    return true;
  });

  const routeModule = getModuleKeyForRoute(pathname);
  const isOwnerRoute = pathname === "/owner-dashboard" || pathname.startsWith("/owner-dashboard/");
  const isRolesRoute = pathname === "/roles" || pathname.startsWith("/roles/");
  const canViewCurrentRoute = isRolesRoute
    ? me.role === "super_admin" || canViewModule("user_management")
    : isOwnerRoute
      ? canViewModule("owner_dashboard") || canViewModule("companies_initiatives")
      : routeModule
        ? canViewModule(routeModule)
        : true;
  const canEditCurrentRoute = isRolesRoute
    ? me.role === "super_admin" || canEditModule("user_management")
    : isOwnerRoute
      ? canEditModule("owner_dashboard") || canEditModule("companies_initiatives")
      : routeModule
        ? canEditModule(routeModule)
        : true;
  const showViewOnlyBanner =
    canViewCurrentRoute && Boolean(routeModule) && !isRolesRoute && !canEditCurrentRoute;

  const effectiveLogo = resolveEffectiveLogoSrc(branding?.logoUrl);
  const orgName = branding?.organisationName?.trim() || "WORKPULSE";

  const sidebar = (
    <div className="flex h-full w-64 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex items-center justify-between px-4 py-5 border-b border-sidebar-border">
        <div className="flex items-center space-x-3 overflow-hidden">
          {effectiveLogo && (
            <div className="flex-shrink-0 bg-white px-3 py-1.5 rounded-xl shadow-md flex items-center justify-center h-9 max-w-[110px]">
              <img src={effectiveLogo} alt={orgName} className="h-full w-auto object-contain" />
            </div>
          )}

          {/* Brand Title */}
          <div className="min-w-0">
            <span className="text-white font-extrabold text-xs tracking-tight uppercase truncate block">
              {branding?.organisationName &&
              branding.organisationName !== "South Australian College of English"
                ? orgName
                : "WORKPULSE"}
            </span>
          </div>
        </div>

        {/* Sidebar Collapse / Toggle Button */}
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-purple-300 hover:text-white hover:bg-purple-800/50 transition-colors flex-shrink-0"
          onClick={toggleSidebar}
          aria-label="Toggle Sidebar"
          title="Toggle Sidebar"
        >
          <PanelLeftClose className="h-4 w-4" />
        </Button>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
        {items.map((item) => {
          const active =
            pathname === item.to ||
            (item.to === "/meetings" &&
              (pathname === "/mom" ||
                pathname.startsWith("/mom/") ||
                pathname.startsWith("/meetings/")));
          const badgeCount = unreadCounts[item.to] ?? 0;
          return (
            <React.Fragment key={item.to}>
              <Link
                to={item.to}
                className={cn(
                  "group flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150",
                  active
                    ? "bg-sidebar-primary text-sidebar-primary-foreground font-semibold shadow-xs"
                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <item.icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-transform group-hover:scale-105",
                      active ? "text-sidebar-primary-foreground" : "text-sidebar-foreground/70",
                    )}
                  />
                  <span className="truncate">{item.label}</span>
                </div>
                {badgeCount > 0 && (
                  <span
                    className={cn(
                      "ml-auto flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums shadow-xs transition-colors",
                      active
                        ? "bg-sidebar-primary-foreground text-sidebar-primary font-extrabold"
                        : "bg-rose-500 text-white shadow-rose-950/40",
                    )}
                    title={`${badgeCount} unread or pending`}
                  >
                    {badgeCount > 99 ? "99+" : badgeCount}
                  </span>
                )}
              </Link>
              {item.to === "/dashboard" && canViewBattalion && (
                <BattalionNavItem active={pathname === "/battalion"} />
              )}
            </React.Fragment>
          );
        })}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <button
          onClick={() => {
            if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
              toast.error(
                `You were auto-logged out on ${pendingPreviousEod.missingDate} without submitting your EOD. Please submit it now to continue.`,
              );
              openPreviousEodModal("logout");
              return;
            }
            if (isPunchedIn && canEditModule("attendance") && canEditModule("eod")) {
              handleSidebarPunchOut();
              return;
            }
            void navigate({ to: "/logout", replace: true });
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        >
          <LogOut className="h-4 w-4" /> Log out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background">
      {sidebarOpen && (
        <aside className="h-full w-64 shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
          {sidebar}
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-border bg-background/85 px-4 py-3 backdrop-blur sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            className="shrink-0"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-5 w-5" />
            ) : (
              <PanelLeft className="h-5 w-5" />
            )}
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{me.fullName}</p>
            <p className="truncate text-xs text-muted-foreground">
              {roleLabel(me.role)} · {me.designation}
            </p>
          </div>
          <DualTimezoneClock variant="compact" className="hidden lg:flex" />
          {canViewBattalion && (
            <HeaderPresencePill
              onClick={() => {
                if (!canEditBattalion) {
                  toast.info(
                    "View-Only Access: Live availability editing is disabled for your account.",
                  );
                  return;
                }
                setIsMandatoryPresencePrompt(false);
                setPresenceModalOpen(true);
              }}
            />
          )}
          <HeaderPunchStatus onOpenEod={() => setEodOpen(true)} />
          <NotificationBell />
          <Link to="/settings" aria-label="Profile settings">
            <Initials name={me.fullName} color={me.avatarColor} src={me.avatarUrl} />
          </Link>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {!canViewCurrentRoute ? (
            <NoAccess />
          ) : (
            <>
              {showViewOnlyBanner && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-purple-200 bg-purple-50/80 px-4 py-2.5 text-xs text-[#5B00A3]">
                  <div className="flex items-center gap-2 font-medium">
                    <span className="inline-flex items-center gap-1 rounded-md bg-[#5B00A3] px-2 py-0.5 text-[11px] font-semibold text-white">
                      <Eye className="h-3 w-3" />
                      View-Only Access
                    </span>
                    <span>
                      You can inspect this module, while creating, editing, approving, and deleting
                      actions are disabled.
                    </span>
                  </div>
                </div>
              )}
              {children}
            </>
          )}
        </main>
      </div>
      <PreviousShiftEodModal />
      <PresenceSetupModal
        open={presenceModalOpen}
        onOpenChange={(nextOpen) => {
          setPresenceModalOpen(nextOpen);
          if (!nextOpen) {
            setIsMandatoryPresencePrompt(false);
          }
        }}
        isMandatoryLoginPrompt={isMandatoryPresencePrompt}
      />
      <EodLogoutDialog
        open={eodOpen}
        onOpenChange={setEodOpen}
        onDone={async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          void navigate({ to: "/logout", replace: true });
        }}
      />
    </div>
  );
}
