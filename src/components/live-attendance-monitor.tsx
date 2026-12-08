import * as React from "react";
import {
  Activity,
  CheckCircle2,
  Clock,
  FileCheck2,
  LogIn,
  LogOut,
  Search,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Initials } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "@/lib/eod-helpers";
import { elapsed, fmtRelativeTime, fmtTime, getRecordActualHours, hoursLabel } from "@/lib/format";
import type { OwnerEmployeeAnalytics } from "@/lib/owner.schemas";
import { dateKey, useApp } from "@/lib/store";
import type { AttendanceRecord, Task, WorkMode } from "@/lib/types";
import { cn } from "@/lib/utils";

type LiveSessionState = "punched_in" | "online" | "punched_out" | "offline";

interface LiveMonitorRow {
  id: string;
  fullName: string;
  designation: string;
  department: string;
  avatarColor: string;
  avatarUrl?: string | null;
  workMode: WorkMode;
  sessionState: LiveSessionState;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  punchIn: string | null;
  punchOut: string | null;
  isOpenShift: boolean;
  activeHours: number;
  taskProofCount: number;
  assignedTaskCount: number;
  eodSubmitted: boolean;
  updatedAt?: string | null;
}

const ONLINE_WINDOW_MS = 3 * 60 * 1000;

const SESSION_BADGE: Record<
  LiveSessionState,
  { label: string; className: string; dotClass: string }
> = {
  punched_in: {
    label: "Punched In",
    className: "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    dotClass: "bg-emerald-500 animate-pulse",
  },
  online: {
    label: "Online / Logged In",
    className: "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300",
    dotClass: "bg-sky-500",
  },
  punched_out: {
    label: "Punched Out",
    className: "border-indigo-500/30 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
    dotClass: "bg-indigo-500",
  },
  offline: {
    label: "Offline",
    className: "border-border bg-muted/60 text-muted-foreground",
    dotClass: "bg-muted-foreground/50",
  },
};

function isRecentlyActive(lastActiveAt: string | null | undefined, nowMs: number): boolean {
  if (!lastActiveAt) return false;
  const ts = new Date(lastActiveAt).getTime();
  return !Number.isNaN(ts) && nowMs - ts <= ONLINE_WINDOW_MS;
}

function getLatestTodayOrOpenAttendance(
  records: AttendanceRecord[],
  todayStr: string,
): AttendanceRecord | null {
  const openShift = records
    .filter(
      (a) =>
        Boolean(a.punchIn ?? a.punch_in_time) &&
        !(a.punchOut ?? a.punch_out_time) &&
        a.status !== "week_off",
    )
    .sort((a, b) => {
      const aIn = a.punchIn ?? a.punch_in_time ?? "";
      const bIn = b.punchIn ?? b.punch_in_time ?? "";
      return new Date(bIn).getTime() - new Date(aIn).getTime();
    })[0];
  if (openShift) {
    const pIn = openShift.punchIn ?? openShift.punch_in_time ?? null;
    return {
      ...openShift,
      punchIn: pIn,
      punchOut: null,
      punch_in_time: pIn,
      punch_out_time: null,
    };
  }
  const todayRec =
    records.find((a) => {
      if (a.date === todayStr) return true;
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      return pIn ? dateKey(new Date(pIn)) === todayStr : false;
    }) ?? null;
  if (!todayRec) return null;
  return {
    ...todayRec,
    punchIn: todayRec.punchIn ?? todayRec.punch_in_time ?? null,
    punchOut: todayRec.punchOut ?? todayRec.punch_out_time ?? null,
    punch_in_time: todayRec.punchIn ?? todayRec.punch_in_time ?? null,
    punch_out_time: todayRec.punchOut ?? todayRec.punch_out_time ?? null,
  };
}

export function LiveAttendanceMonitor({
  employees,
  onSelectEmployee,
  className,
}: {
  employees?: OwnerEmployeeAnalytics[];
  onSelectEmployee?: (userId: string) => void;
  className?: string;
}) {
  const { me, state, activePunchIn, visibleUsers, refreshAccounts } = useApp();
  const [search, setSearch] = React.useState("");
  const [departmentFilter, setDepartmentFilter] = React.useState("all");
  const [statusFilter, setStatusFilter] = React.useState<"all" | LiveSessionState>("all");
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [recentUpdates, setRecentUpdates] = React.useState<Record<string, string>>({});

  const isLeadership = me?.role === "admin" || me?.role === "super_admin";

  React.useEffect(() => {
    if (!isLeadership) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    const syncTimer = window.setInterval(() => {
      void refreshAccounts();
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(syncTimer);
    };
  }, [isLeadership, refreshAccounts]);

  React.useEffect(() => {
    if (!isLeadership || typeof window === "undefined") return;
    const handleUserUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: string }>).detail;
      setNowMs(Date.now());
      if (detail?.id) {
        const ts = new Date().toISOString();
        setRecentUpdates((prev) => ({ ...prev, [detail.id!]: ts }));
      }
    };
    const handlePortalUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ actorId?: string; areas?: string[] }>).detail;
      setNowMs(Date.now());
      if (detail?.actorId) {
        const ts = new Date().toISOString();
        setRecentUpdates((prev) => ({ ...prev, [detail.actorId!]: ts }));
      }
      void refreshAccounts();
    };
    window.addEventListener("workpulse:user-updated", handleUserUpdated);
    window.addEventListener("workpulse:portal-updated", handlePortalUpdated);
    return () => {
      window.removeEventListener("workpulse:user-updated", handleUserUpdated);
      window.removeEventListener("workpulse:portal-updated", handlePortalUpdated);
    };
  }, [isLeadership, refreshAccounts]);

  const todayStr = dateKey(new Date(nowMs));

  const rows = React.useMemo<LiveMonitorRow[]>(() => {
    if (!isLeadership) return [];
    const liveUsersById = new Map(visibleUsers().map((u) => [u.id, u]));

    const buildFromIds = () => {
      if (employees && employees.length > 0) {
        return employees
          .filter(
            (e) =>
              e.active !== false &&
              e.id !== "u-superadmin" &&
              e.email?.trim().toLowerCase() !== "superadmin@sace.com" &&
              e.username?.trim().toLowerCase() !== "superadmin@sace.com",
          )
          .map<LiveMonitorRow>((emp) => {
            const liveUser = liveUsersById.get(emp.id);
            const userAttendance = state.attendance.filter((a) => a.userId === emp.id);
            const liveAtt =
              (me?.id === emp.id && activePunchIn?.record ? activePunchIn.record : null) ??
              getLatestTodayOrOpenAttendance(userAttendance, todayStr);
            const punchIn =
              liveAtt?.punchIn ??
              liveAtt?.punch_in_time ??
              (me?.id === emp.id
                ? (activePunchIn?.punchIn ?? activePunchIn?.punch_in_time)
                : null) ??
              emp.todayPunchIn ??
              null;
            const punchOut =
              liveAtt?.punchOut ?? liveAtt?.punch_out_time ?? emp.todayPunchOut ?? null;
            const isOpenShift = Boolean(punchIn && !punchOut);
            const lastLoginAt = liveUser?.lastLoginAt ?? emp.lastLoginAt ?? null;
            const lastActiveAt = liveUser?.lastActiveAt ?? emp.lastActiveAt ?? null;

            const userTasksFromState = state.tasks.filter((t) => t.assigneeId === emp.id);
            const taskSource: Task[] =
              userTasksFromState.length > 0 ? userTasksFromState : (emp.recentTasks ?? []);
            const completedTasks = getTodaysCompletedTasks(taskSource, emp.id, todayStr);
            const assignedTasks = getTodaysAssignedTasks(taskSource, emp.id, todayStr);

            const hasStateEod = state.eodReports.some(
              (r) =>
                r.userId === emp.id &&
                r.date === todayStr &&
                Boolean(r.worked?.trim() && r.completed?.trim()),
            );
            const eodSubmitted = hasStateEod || emp.eodSubmittedToday;

            let sessionState: LiveSessionState = "offline";
            if (isOpenShift) {
              sessionState = "punched_in";
            } else if (isRecentlyActive(lastActiveAt, nowMs)) {
              sessionState = "online";
            } else if (punchIn && punchOut) {
              sessionState = "punched_out";
            }

            const activeHours = liveAtt
              ? getRecordActualHours(liveAtt, nowMs)
              : punchIn
                ? getRecordActualHours({ punchIn, punchOut }, nowMs)
                : 0;

            return {
              id: emp.id,
              fullName: liveUser?.fullName ?? emp.fullName,
              designation: liveUser?.designation ?? emp.designation,
              department: liveUser?.department ?? emp.department,
              avatarColor: liveUser?.avatarColor ?? emp.avatarColor,
              avatarUrl: liveUser?.avatarUrl ?? emp.avatarUrl ?? null,
              workMode: (liveUser?.workMode ?? emp.workMode ?? "WFO") as WorkMode,
              sessionState,
              lastLoginAt,
              lastActiveAt,
              punchIn,
              punchOut,
              isOpenShift,
              activeHours,
              taskProofCount: completedTasks.length,
              assignedTaskCount: assignedTasks.length,
              eodSubmitted,
              updatedAt: recentUpdates[emp.id] ?? null,
            };
          });
      }

      return visibleUsers()
        .filter(
          (u) =>
            u.active !== false &&
            u.id !== "u-superadmin" &&
            u.email?.trim().toLowerCase() !== "superadmin@sace.com" &&
            u.username?.trim().toLowerCase() !== "superadmin@sace.com",
        )
        .map<LiveMonitorRow>((u) => {
          const userAttendance = state.attendance.filter((a) => a.userId === u.id);
          const att =
            (me?.id === u.id && activePunchIn?.record ? activePunchIn.record : null) ??
            getLatestTodayOrOpenAttendance(userAttendance, todayStr);
          const punchIn =
            att?.punchIn ??
            att?.punch_in_time ??
            (me?.id === u.id ? (activePunchIn?.punchIn ?? activePunchIn?.punch_in_time) : null) ??
            null;
          const punchOut = att?.punchOut ?? att?.punch_out_time ?? null;
          const isOpenShift = Boolean(punchIn && !punchOut);
          const lastLoginAt = u.lastLoginAt ?? null;
          const lastActiveAt = u.lastActiveAt ?? null;

          const completedTasks = getTodaysCompletedTasks(state.tasks, u.id, todayStr);
          const assignedTasks = getTodaysAssignedTasks(state.tasks, u.id, todayStr);
          const eodSubmitted = state.eodReports.some(
            (r) =>
              r.userId === u.id &&
              r.date === todayStr &&
              Boolean(r.worked?.trim() && r.completed?.trim()),
          );

          let sessionState: LiveSessionState = "offline";
          if (isOpenShift) {
            sessionState = "punched_in";
          } else if (isRecentlyActive(lastActiveAt, nowMs)) {
            sessionState = "online";
          } else if (punchIn && punchOut) {
            sessionState = "punched_out";
          }

          return {
            id: u.id,
            fullName: u.fullName,
            designation: u.designation || "Team Member",
            department: u.department || "General",
            avatarColor: u.avatarColor || "#5B00A3",
            avatarUrl: u.avatarUrl ?? null,
            workMode: (u.workMode ?? "WFO") as WorkMode,
            sessionState,
            lastLoginAt,
            lastActiveAt,
            punchIn,
            punchOut,
            isOpenShift,
            activeHours: att
              ? getRecordActualHours(att, nowMs)
              : punchIn
                ? getRecordActualHours({ punchIn, punchOut }, nowMs)
                : 0,
            taskProofCount: completedTasks.length,
            assignedTaskCount: assignedTasks.length,
            eodSubmitted,
            updatedAt: recentUpdates[u.id] ?? null,
          };
        });
    };

    const order: Record<LiveSessionState, number> = {
      punched_in: 0,
      online: 1,
      punched_out: 2,
      offline: 3,
    };

    return buildFromIds().sort((a, b) => {
      const diff = order[a.sessionState] - order[b.sessionState];
      if (diff !== 0) return diff;
      return a.fullName.localeCompare(b.fullName);
    });
  }, [
    activePunchIn,
    employees,
    isLeadership,
    me?.id,
    nowMs,
    recentUpdates,
    state.attendance,
    state.eodReports,
    state.tasks,
    todayStr,
    visibleUsers,
  ]);

  if (!isLeadership) {
    return null;
  }

  const departments = Array.from(new Set(rows.map((r) => r.department).filter(Boolean))).sort();

  const counts = rows.reduce(
    (acc, r) => {
      acc[r.sessionState] += 1;
      return acc;
    },
    { punched_in: 0, online: 0, punched_out: 0, offline: 0 },
  );

  const filteredRows = rows.filter((r) => {
    if (departmentFilter !== "all" && r.department !== departmentFilter) return false;
    if (statusFilter !== "all" && r.sessionState !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        r.fullName.toLowerCase().includes(q) ||
        r.designation.toLowerCase().includes(q) ||
        r.department.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <Card className={cn("border-border bg-card shadow-xs", className)}>
      <CardHeader className="border-b border-border/60 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Activity className="h-4 w-4 text-emerald-500" />
              Live Team Login & Attendance Monitor
              <Badge
                variant="outline"
                className="ml-1 border-emerald-500/30 bg-emerald-500/10 text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300"
              >
                Real-Time
              </Badge>
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Live session activity, punch-in/out timestamps, active shift hours, task proof, and
              daily EOD status across your team.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className={cn(
                "rounded-md border px-2.5 py-1 font-medium transition-colors",
                statusFilter === "all"
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              All ({rows.length})
            </button>
            <button
              type="button"
              onClick={() =>
                setStatusFilter((prev) => (prev === "punched_in" ? "all" : "punched_in"))
              }
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
                statusFilter === "punched_in"
                  ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Punched In ({counts.punched_in})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter((prev) => (prev === "online" ? "all" : "online"))}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
                statusFilter === "online"
                  ? "border-sky-500/40 bg-sky-500/12 text-sky-700 dark:text-sky-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <Wifi className="h-3 w-3 text-sky-500" />
              Online ({counts.online})
            </button>
            <button
              type="button"
              onClick={() =>
                setStatusFilter((prev) => (prev === "punched_out" ? "all" : "punched_out"))
              }
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
                statusFilter === "punched_out"
                  ? "border-indigo-500/40 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <LogOut className="h-3 w-3 text-indigo-500" />
              Punched Out ({counts.punched_out})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter((prev) => (prev === "offline" ? "all" : "offline"))}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
                statusFilter === "offline"
                  ? "border-border bg-muted text-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <WifiOff className="h-3 w-3" />
              Offline ({counts.offline})
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search employee or role..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          {departments.length > 1 && (
            <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
              <SelectTrigger className="h-8 w-[180px] text-xs">
                <SelectValue placeholder="All departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {departments.map((dept) => (
                  <SelectItem key={dept} value={dept}>
                    {dept}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {filteredRows.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-muted-foreground">
            No employees match the selected live status or search filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border/60 bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Employee</th>
                  <th className="px-3 py-2.5 font-semibold">Session Status</th>
                  <th className="px-3 py-2.5 font-semibold">Mode</th>
                  <th className="px-3 py-2.5 font-semibold">Login Time</th>
                  <th className="px-3 py-2.5 font-semibold">Punch In</th>
                  <th className="px-3 py-2.5 font-semibold">Punch Out</th>
                  <th className="px-3 py-2.5 font-semibold">Active Hours</th>
                  <th className="px-3 py-2.5 font-semibold">Task Proof</th>
                  <th className="px-4 py-2.5 font-semibold">Daily EOD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredRows.map((row) => {
                  const badge = SESSION_BADGE[row.sessionState];
                  const isJustUpdated =
                    row.updatedAt && nowMs - new Date(row.updatedAt).getTime() <= 120_000;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => onSelectEmployee?.(row.id)}
                      className={cn(
                        "transition-colors hover:bg-muted/30",
                        onSelectEmployee ? "cursor-pointer" : "",
                      )}
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <Initials
                            name={row.fullName}
                            color={row.avatarColor}
                            src={row.avatarUrl}
                            size={32}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-semibold text-foreground">
                                {row.fullName}
                              </span>
                              {isJustUpdated && (
                                <span
                                  title="Profile or status recently updated"
                                  className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                                >
                                  <Sparkles className="h-2.5 w-2.5" />
                                  Updated
                                </span>
                              )}
                            </div>
                            <p className="truncate text-[11px] text-muted-foreground">
                              {row.designation} · {row.department}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            badge.className,
                          )}
                        >
                          <span className={cn("h-1.5 w-1.5 rounded-full", badge.dotClass)} />
                          {badge.label}
                        </span>
                        {row.lastActiveAt && (
                          <p className="mt-0.5 text-[10px] text-muted-foreground">
                            Active {fmtRelativeTime(row.lastActiveAt)}
                          </p>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <Badge
                          variant="outline"
                          className="h-5 px-1.5 text-[10px] font-semibold uppercase"
                        >
                          {row.workMode}
                        </Badge>
                      </td>

                      <td className="px-3 py-2.5 tabular-nums text-foreground">
                        <div className="inline-flex items-center gap-1">
                          <LogIn className="h-3 w-3 text-muted-foreground" />
                          <span>{fmtTime(row.lastLoginAt)}</span>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 tabular-nums font-medium text-foreground">
                        {fmtTime(row.punchIn)}
                      </td>

                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                        {fmtTime(row.punchOut)}
                      </td>

                      <td className="px-3 py-2.5 tabular-nums">
                        {row.isOpenShift && row.punchIn ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                            <Clock className="h-3 w-3" />
                            {elapsed(row.punchIn, nowMs)}
                          </span>
                        ) : row.activeHours > 0 ? (
                          <span className="font-medium text-foreground">
                            {hoursLabel(row.activeHours)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        {row.taskProofCount > 0 ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                            <FileCheck2 className="h-3.5 w-3.5" />
                            {row.taskProofCount} submitted
                          </span>
                        ) : row.assignedTaskCount === 0 ? (
                          <span className="text-muted-foreground">No tasks due</span>
                        ) : (
                          <span className="font-medium text-amber-700 dark:text-amber-300">
                            Pending ({row.assignedTaskCount})
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-2.5">
                        {row.eodSubmitted ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Submitted
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Pending</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
