import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CalendarCheck,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  FileCheck2,
  ListChecks,
  Loader2,
  MapPin,
  Plane,
  Search,
  Send,
  Square,
  UserCheck,
  Users,
} from "lucide-react";
import { AppShell, EmptyState, Initials, PageHeader } from "@/components/app-shell";
import { StatCard, StatusPill } from "@/components/portal-ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApp, dateKey, newId } from "@/lib/store";
import { EodLogoutDialog } from "@/components/eod-logout-dialog";
import { LiveAttendanceMonitor } from "@/components/live-attendance-monitor";
import { usePunchOutGuard } from "@/hooks/use-punch-out";
import {
  formatDistanceMeters,
  formatMinutesDuration,
  formatShiftTime12h,
  getEffectiveLogoutConstraint,
  isFixedShiftEnabled,
} from "@/lib/geofence";
import {
  fmtTime,
  getRecordActualHours,
  hoursLabel,
  titleCase,
  toSafeDate,
  toSafeIsoStringOrNow,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  AttendanceRecord,
  AttendanceStatus,
  CompanyHoliday,
  Task,
  TaskProof,
  User,
} from "@/lib/types";
import { toast } from "sonner";

export const Route = createFileRoute("/attendance")({
  head: () => ({
    meta: [
      { title: "Attendance — SACE Portal" },
      {
        name: "description",
        content:
          "Attendance calendar with punch times, working hours, leave, holidays and week offs.",
      },
      { property: "og:title", content: "Attendance — SACE Portal" },
      {
        property: "og:description",
        content: "Attendance calendar with punch times, working hours, holidays and leave.",
      },
    ],
  }),
  component: () => (
    <AppShell>
      <AttendancePage />
    </AppShell>
  ),
});

const DAY_NAMES_FULL = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function isUserScheduledWeekOff(u: User | undefined, d: Date): boolean {
  const wd = d.getDay();
  const dayName = DAY_NAMES_FULL[wd] ?? "";
  if (u && Array.isArray(u.weekOffs) && u.weekOffs.length > 0) {
    return u.weekOffs.some(
      (w) => String(w).toLowerCase() === dayName.toLowerCase() || Number(w) === wd,
    );
  }
  return wd === 0 || wd === 6;
}

const DOT: Record<AttendanceStatus, string> = {
  present: "bg-success/12 border-success/30",
  in_progress: "bg-teal-500/12 border-teal-500/35",
  late: "bg-warning/15 border-warning/35",
  casual_leave: "bg-brand-purple/12 border-brand-purple/30",
  sick_leave: "bg-info/12 border-info/30",
  absent: "bg-destructive/10 border-destructive/25",
  week_off: "bg-muted border-border",
  holiday: "bg-amber-500/15 border-amber-500/40 text-amber-500",
};

function AttendancePage() {
  const {
    state,
    me,
    activePunchIn,
    pendingPreviousEod,
    openPreviousEodModal,
    visibleUsers,
    attendanceStatus,
    punchInWithLocation,
    update,
    notify,
    canEditModule,
  } = useApp();
  const canEditAttendance = canEditModule("attendance");
  const isAdmin = me?.role !== "member";
  const [activeTab, setActiveTab] = React.useState<"daily" | "calendar">(
    isAdmin ? "daily" : "calendar",
  );
  const [selectedUserId, setSelectedUserId] = React.useState<string>(
    isAdmin ? "all" : (me?.id ?? ""),
  );
  const [dailyDate, setDailyDate] = React.useState(() => dateKey(new Date()));
  const [cursor, setCursor] = React.useState(() => new Date());
  const [selectedDay, setSelectedDay] = React.useState<Date | null>(null);
  const [dailySearch, setDailySearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [deptFilter, setDeptFilter] = React.useState("all");
  const [selectedUserIds, setSelectedUserIds] = React.useState<string[]>([]);
  const [eodOpen, setEodOpen] = React.useState(false);
  const [punchBusy, setPunchBusy] = React.useState(false);
  const [geofenceError, setGeofenceError] = React.useState<{
    message: string;
    distanceMeters?: number;
    radiusMeters?: number;
  } | null>(null);
  const { canPunchOut, canPunchOutByTasks, logoutConstraint, handlePunchOutClick } =
    usePunchOutGuard(() => setEodOpen(true));

  React.useEffect(() => {
    if (me && !selectedUserId) {
      setSelectedUserId(me.role !== "member" ? "all" : me.id);
    }
  }, [me, selectedUserId]);

  const cursorMonthKey = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
  React.useEffect(() => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("workpulse:refresh-state"));
    }
  }, [activeTab, selectedUserId, cursorMonthKey]);

  if (!me) return null;

  const todayKey = dateKey(new Date());
  const myRecordToday =
    activePunchIn?.record ??
    state.attendance.find((a) => {
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pInKey = pIn ? dateKey(new Date(pIn)) : null;
      return a.userId === me.id && (a.date === todayKey || pInKey === todayKey);
    });
  const myPunchInToday =
    myRecordToday?.punchIn ??
    myRecordToday?.punch_in_time ??
    activePunchIn?.punchIn ??
    activePunchIn?.punch_in_time ??
    null;
  const myPunchOutToday = myRecordToday?.punchOut ?? myRecordToday?.punch_out_time ?? null;
  const isPunchedIn =
    (Boolean(myPunchInToday) && !myPunchOutToday) ||
    Boolean(activePunchIn?.punch_in_time || activePunchIn?.punchIn);

  // Punch actions for active user (enforces geofence + backend audit trail)
  const punchIn = async () => {
    if (myPunchInToday || punchBusy) return;
    if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
      toast.warning(
        `Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`,
      );
      openPreviousEodModal("punch_in");
      return;
    }
    setPunchBusy(true);
    setGeofenceError(null);

    const res = await punchInWithLocation("attendance");
    setPunchBusy(false);

    if (!res.ok) {
      const msg =
        res.error ??
        "Access Denied: You are outside the office premises. Please move closer to punch in.";
      setGeofenceError({
        message: msg,
        ...(res.distanceMeters !== undefined ? { distanceMeters: res.distanceMeters } : {}),
        ...(res.radiusMeters !== undefined ? { radiusMeters: res.radiusMeters } : {}),
      });
      toast.error(msg);
      return;
    }

    setGeofenceError(null);
    const lateInfo =
      isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence) &&
      res.lateMinutes &&
      res.lateMinutes > 0
        ? ` You are late by ${formatMinutesDuration(res.lateMinutes)} (shift starts ${formatShiftTime12h(me?.shiftStartTime || state.officeGeofence?.shiftStartTime)}).`
        : "";
    toast.success(
      (typeof res.distanceMeters === "number"
        ? `Punched in (${res.status} · ${formatDistanceMeters(res.distanceMeters)} from ${res.officeName ?? "office"}).`
        : "Punched in. Your daily attendance is now active.") + lateInfo,
    );
  };

  // Team scope (exclude hidden system Super Admin account)
  const teamMembers = visibleUsers().filter(
    (u) =>
      u.id !== "u-superadmin" &&
      u.email?.trim().toLowerCase() !== "superadmin@sace.com" &&
      u.username?.trim().toLowerCase() !== "superadmin@sace.com",
  );
  const departments = Array.from(new Set(teamMembers.map((u) => u.department).filter(Boolean)));

  // Selected daily date calculations
  const parsedDaily = new Date(`${dailyDate}T00:00:00`);
  const isDailyToday = dailyDate === todayKey;
  const isDailyWeekend = parsedDaily.getDay() === 0 || parsedDaily.getDay() === 6;

  const roster = teamMembers.map((u) => {
    const matchingRecs = state.attendance.filter((a) => {
      if (a.userId !== u.id) return false;
      if (a.date === dailyDate) return true;
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      if (pIn && dateKey(new Date(pIn)) === dailyDate) return true;
      return false;
    });
    const rawRec =
      (isDailyToday && u.id === me.id && activePunchIn?.record ? activePunchIn.record : null) ??
      matchingRecs.find(
        (a) =>
          Boolean(a.punchIn ?? a.punch_in_time) &&
          !(a.punchOut ?? a.punch_out_time) &&
          a.status !== "week_off",
      ) ??
      matchingRecs.find((a) => Boolean(a.punchIn ?? a.punch_in_time)) ??
      matchingRecs[0];
    const rec = rawRec
      ? {
          ...rawRec,
          punchIn: rawRec.punchIn ?? rawRec.punch_in_time ?? null,
          punchOut: rawRec.punchOut ?? rawRec.punch_out_time ?? null,
        }
      : undefined;
    const status = attendanceStatus(u.id, parsedDaily);
    const proofsCount = state.tasks.filter(
      (t) =>
        t.assigneeId === u.id && t.proofs.some((p) => p.submittedAt.slice(0, 10) === dailyDate),
    ).length;
    const leave = state.leaves.find(
      (l) =>
        l.userId === u.id &&
        l.status === "approved" &&
        dailyDate >= l.startDate &&
        dailyDate <= l.endDate,
    );
    const isCurrentlyWorking = Boolean(rec?.punchIn && !rec?.punchOut);

    return {
      user: u,
      record: rec,
      status,
      leave,
      proofsCount,
      isCurrentlyWorking,
    };
  });

  const filteredRoster = roster.filter((item) => {
    if (
      dailySearch &&
      !item.user.fullName.toLowerCase().includes(dailySearch.toLowerCase()) &&
      !item.user.designation.toLowerCase().includes(dailySearch.toLowerCase()) &&
      !item.user.email.toLowerCase().includes(dailySearch.toLowerCase())
    ) {
      return false;
    }
    if (deptFilter !== "all" && item.user.department !== deptFilter) return false;
    if (statusFilter !== "all") {
      if (statusFilter === "working" && !item.isCurrentlyWorking) return false;
      if (statusFilter === "completed" && (!item.record?.punchOut || item.isCurrentlyWorking))
        return false;
      if (
        statusFilter === "leave" &&
        item.status !== "casual_leave" &&
        item.status !== "sick_leave"
      )
        return false;
      if (statusFilter === "absent" && item.status !== "absent") return false;
      if (statusFilter === "in_progress" && item.status !== "in_progress") return false;
      if (statusFilter === "late" && item.status !== "late") return false;
      if (
        statusFilter === "present" &&
        item.status !== "present" &&
        item.status !== "late" &&
        item.status !== "in_progress"
      )
        return false;
    }
    return true;
  });

  const totalMembers = teamMembers.length;
  const workingNow = roster.filter((r) => r.isCurrentlyWorking).length;
  const completedToday = roster.filter((r) => r.record?.punchOut && !r.isCurrentlyWorking).length;
  const onLeaveCount = roster.filter(
    (r) => r.status === "casual_leave" || r.status === "sick_leave",
  ).length;
  const absentCount = roster.filter((r) => r.status === "absent").length;

  // Bulk Selection Handlers
  const filteredIds = filteredRoster.map((r) => r.user.id);
  const isAllFilteredSelected =
    filteredIds.length > 0 && filteredIds.every((id) => selectedUserIds.includes(id));

  const toggleSelectUser = (id: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSelectAll = (mode: "all_filtered" | "all_team" | "working" | "absent" | "none") => {
    switch (mode) {
      case "all_filtered":
        setSelectedUserIds(filteredIds);
        toast.info(`Selected ${filteredIds.length} members`);
        break;
      case "all_team":
        setSelectedUserIds(teamMembers.map((u) => u.id));
        toast.info(`Selected all ${teamMembers.length} team members`);
        break;
      case "working": {
        const workingIds = roster.filter((r) => r.isCurrentlyWorking).map((r) => r.user.id);
        setSelectedUserIds(workingIds);
        toast.info(`Selected ${workingIds.length} currently working members`);
        break;
      }
      case "absent": {
        const absentIds = roster.filter((r) => r.status === "absent").map((r) => r.user.id);
        setSelectedUserIds(absentIds);
        toast.info(`Selected ${absentIds.length} absent members`);
        break;
      }
      case "none":
        setSelectedUserIds([]);
        break;
    }
  };

  // Bulk Actions
  const handleBulkMarkPresent = () => {
    if (!isAdmin) {
      toast.error("Admin access required.");
      return;
    }
    if (selectedUserIds.length === 0) return;
    update((d) => {
      selectedUserIds.forEach((uid) => {
        const existing = d.attendance.find((a) => a.userId === uid && a.date === dailyDate);
        if (existing) {
          existing.status = "present";
          if (!existing.punchIn) existing.punchIn = `${dailyDate}T09:00:00`;
          if (!existing.punchOut) existing.punchOut = `${dailyDate}T18:00:00`;
          existing.hours = 9;
        } else {
          d.attendance.push({
            id: newId(),
            userId: uid,
            date: dailyDate,
            punchIn: `${dailyDate}T09:00:00`,
            punchOut: `${dailyDate}T18:00:00`,
            hours: 9,
            status: "present",
          });
        }
      });
    });
    toast.success(`Marked ${selectedUserIds.length} members as Present (9h Full Shift)`);
    setSelectedUserIds([]);
  };

  const handleBulkMarkWeekOff = () => {
    if (!isAdmin) {
      toast.error("Admin access required.");
      return;
    }
    if (selectedUserIds.length === 0) return;
    update((d) => {
      selectedUserIds.forEach((uid) => {
        const existing = d.attendance.find((a) => a.userId === uid && a.date === dailyDate);
        if (existing) {
          existing.status = "week_off";
          existing.hours = 0;
          existing.punchIn = null;
          existing.punchOut = null;
        } else {
          d.attendance.push({
            id: newId(),
            userId: uid,
            date: dailyDate,
            punchIn: null,
            punchOut: null,
            hours: 0,
            status: "week_off",
          });
        }
      });
    });
    toast.success(`Marked ${selectedUserIds.length} members for Week Off`);
    setSelectedUserIds([]);
  };

  const handleBulkSendReminder = () => {
    if (!isAdmin) {
      toast.error("Admin access required.");
      return;
    }
    if (selectedUserIds.length === 0) return;
    selectedUserIds.forEach((uid) => {
      notify(
        uid,
        "Attendance Punch Reminder",
        `Please ensure your punch in / punch out for ${dailyDate} is up to date.`,
        "/attendance",
      );
    });
    toast.success(`Sent attendance reminder notification to ${selectedUserIds.length} members`);
    setSelectedUserIds([]);
  };

  // Calendar Target User (when selectedUserId === "all" for Admin/Super Admin, fallback to me for single-user helpers)
  const target =
    selectedUserId === "all" ? me! : (state.users.find((u) => u.id === selectedUserId) ?? me!);
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = first.getDay();

  const calendarDateKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const resolveUserDateAttendanceRecord = (
    userId: string,
    key: string,
  ): AttendanceRecord | undefined => {
    const matching = state.attendance.filter((a) => {
      if (a.userId !== userId) return false;
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pOut = a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt ?? null;
      if (pIn && pIn.includes("T") && !Number.isNaN(Date.parse(pIn))) {
        const pInDate = dateKey(new Date(pIn));
        if (pInDate === key) return true;
        if (key === todayKey && !pOut && a.status !== "week_off") return true;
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
    const rawRec =
      matching.find(
        (a) =>
          Boolean(a.punchIn ?? a.punch_in_time) &&
          !(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) &&
          a.status !== "week_off",
      ) ??
      matching.find(
        (a) =>
          Boolean(a.punchIn ?? a.punch_in_time) ||
          Boolean(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) ||
          Boolean(a.autoLoggedOut) ||
          (a.hours ?? 0) > 0 ||
          a.status === "present" ||
          a.status === "in_progress" ||
          a.status === "late",
      ) ??
      matching[0];

    const matchingEod = (state.eodReports || []).find((r) => {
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

    if (!rawRec && !matchingEod) return undefined;

    const resolvedUser = state.users.find((u) => u.id === userId);
    const isFlexUser = !isFixedShiftEnabled(
      resolvedUser,
      state.companySettings ?? state.officeGeofence,
    );

    if (rawRec && !matchingEod) {
      return {
        ...rawRec,
        punchIn: rawRec.punchIn ?? rawRec.punch_in_time ?? null,
        punchOut: rawRec.punchOut ?? rawRec.punch_out_time ?? rawRec.autoLogoutAt ?? null,
        ...(isFlexUser ? { lateMinutes: 0 } : {}),
      };
    }

    const eodHours = Number(matchingEod?.hours ?? 0) > 0 ? Number(matchingEod!.hours) : 9;
    const mergedHours = Math.max(rawRec?.hours ?? 0, eodHours);
    const rawOut =
      rawRec?.punchOut ??
      rawRec?.punch_out_time ??
      rawRec?.autoLogoutAt ??
      (matchingEod?.submittedAt &&
      matchingEod.submittedAt.includes("T") &&
      !Number.isNaN(Date.parse(matchingEod.submittedAt)) &&
      dateKey(new Date(matchingEod.submittedAt)) === key
        ? matchingEod.submittedAt
        : `${key}T18:24:00.000Z`);
    const outDate = toSafeDate(rawOut);
    const rawIn =
      rawRec?.punchIn ??
      rawRec?.punch_in_time ??
      toSafeIsoStringOrNow(outDate ? outDate.getTime() - mergedHours * 3_600_000 : null);

    return {
      ...(rawRec ?? {
        id: `att-eod-${userId}-${key}`,
        userId,
        date: key,
      }),
      punchIn: rawIn,
      punchOut: rawOut,
      punch_in_time: rawIn,
      punch_out_time: rawOut,
      hours: mergedHours,
      ...(isFlexUser ? { lateMinutes: 0 } : {}),
      status: mergedHours >= 9 ? "present" : isFlexUser ? "in_progress" : "late",
      autoLoggedOut: Boolean(rawRec?.autoLoggedOut || matchingEod?.autoLoggedOut),
      autoLogoutAt: rawRec?.autoLogoutAt ?? (matchingEod?.autoLoggedOut ? rawOut : null),
    };
  };

  const recordFor = (d: Date) => resolveUserDateAttendanceRecord(target.id, calendarDateKey(d));

  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;
  const monthRecords = state.attendance.filter((a) => {
    if (a.userId !== target.id) return false;
    if (a.date.startsWith(monthPrefix)) return true;
    const pIn = a.punchIn ?? a.punch_in_time ?? null;
    return pIn ? dateKey(new Date(pIn)).startsWith(monthPrefix) : false;
  });
  let totalHours = 0;

  let workingDays = 0;
  let holidayWeekdays = 0;
  let presentDays = 0;
  let inProgressDays = 0;
  let lateDays = 0;
  let absents = 0;
  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(year, month, i);
    const isWorkday = !isUserScheduledWeekOff(target, d);
    const dKey = calendarDateKey(d);
    const isHoliday = (state.holidays || []).some((h: CompanyHoliday) => h.date === dKey);
    if (isWorkday) {
      if (isHoliday) {
        holidayWeekdays++;
      } else {
        workingDays++;
      }
    }
    const st = attendanceStatus(target.id, d);
    if (st === "present") presentDays++;
    if (st === "in_progress") inProgressDays++;
    if (st === "late") lateDays++;
    if (st === "absent") absents++;
    const dayRec = recordFor(d);
    if (dayRec) {
      totalHours += getRecordActualHours(dayRec);
    }
  }

  // 9-hour shift target per working day (deduct 9h per holiday falling on a scheduled workday)
  const holidayDeductedHours = holidayWeekdays * 9;
  const expectedHours = Math.max(0, workingDays * 9);
  const remainingHours = Math.max(0, expectedHours - totalHours);
  const surplusHours = Math.max(0, totalHours - expectedHours);
  const attendanceRate =
    expectedHours > 0 ? Math.min(100, Math.round((totalHours / expectedHours) * 100)) : 0;

  const selectedRecord = selectedDay ? recordFor(selectedDay) : null;
  const selectedHoliday = selectedDay
    ? (state.holidays || []).find((h: CompanyHoliday) => h.date === calendarDateKey(selectedDay))
    : null;
  const selectedTasks = selectedDay
    ? state.tasks.filter(
        (t) =>
          t.assigneeId === target.id &&
          t.proofs.some((p) => p.submittedAt.slice(0, 10) === calendarDateKey(selectedDay)),
      )
    : [];
  const selectedLeave = selectedDay
    ? state.leaves.find(
        (l) =>
          l.userId === target.id &&
          l.status === "approved" &&
          calendarDateKey(selectedDay) >= l.startDate &&
          calendarDateKey(selectedDay) <= l.endDate,
      )
    : null;

  return (
    <>
      <PageHeader
        title="Attendance Hub"
        description={
          isAdmin
            ? "Monitor real-time daily team attendance, punch times, working hours, and individual employee records."
            : "Track your daily punch status, working hours, leave calendar, and submitted task proofs."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!canEditAttendance ? (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground">
                <Eye className="h-3.5 w-3.5" /> Attendance View-Only
              </span>
            ) : !myPunchInToday && pendingPreviousEod.required && pendingPreviousEod.missingDate ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openPreviousEodModal("punch_in")}
                className="gap-2 border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 font-semibold shadow-sm"
                title={`Please submit your EOD report for ${pendingPreviousEod.missingDate} before punching in for today.`}
              >
                <AlertTriangle className="h-4 w-4 text-rose-600" />
                Submit Previous EOD ({pendingPreviousEod.missingDate}) First
              </Button>
            ) : !myPunchInToday ? (
              <Button size="sm" disabled={punchBusy} onClick={punchIn} className="gap-2 shadow-sm">
                {punchBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <MapPin className="h-4 w-4" />
                )}
                {punchBusy ? "Verifying GPS..." : "Punch in today"}
              </Button>
            ) : isPunchedIn ? (
              <Button
                size="sm"
                variant="destructive"
                onClick={handlePunchOutClick}
                className="gap-2"
                title={
                  isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence) &&
                  logoutConstraint.lateMinutes > 0
                    ? `Punch out and submit End-of-Day report (Late by ${formatMinutesDuration(logoutConstraint.lateMinutes)})`
                    : canPunchOut
                      ? "Punch out and submit End-of-Day report"
                      : "Punch out and submit End-of-Day report"
                }
              >
                <Clock className="h-4 w-4" /> Punch out
              </Button>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground">
                <CalendarCheck className="h-3.5 w-3.5 text-success" /> Today complete (
                {hoursLabel(getRecordActualHours(myRecordToday))})
              </span>
            )}
          </div>
        }
      />

      {pendingPreviousEod.required && pendingPreviousEod.missingDate && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-semibold">
                You were auto-logged out on {pendingPreviousEod.missingDate} without submitting your
                EOD. Please submit it now to continue.
              </p>
              <p className="text-[11px] opacity-90">
                Please submit your EOD report for {pendingPreviousEod.missingDate} before punching
                in for today.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => openPreviousEodModal("punch_in")}
            className="bg-[#5B00A3] hover:bg-[#4a0085] text-white text-xs h-8 shrink-0"
          >
            Submit {pendingPreviousEod.missingDate} EOD Now
          </Button>
        </div>
      )}

      {geofenceError && !myRecordToday?.punchIn && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 p-3.5 text-xs text-destructive"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">{geofenceError.message}</p>
            {typeof geofenceError.distanceMeters === "number" &&
              typeof geofenceError.radiusMeters === "number" && (
                <p className="text-[11px] opacity-90 tabular-nums">
                  Current distance: {formatDistanceMeters(geofenceError.distanceMeters)} · Allowed
                  office radius: {formatDistanceMeters(geofenceError.radiusMeters)}
                </p>
              )}
          </div>
        </div>
      )}

      {isPunchedIn && !isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence) ? (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-900 dark:text-teal-200 tabular-nums"
        >
          <span>Flexible Shift • 9h/day Target · Punched in at {fmtTime(myPunchInToday)}.</span>
          <span className="font-semibold shrink-0">Punch in &amp; out anytime</span>
        </div>
      ) : isPunchedIn &&
        isFixedShiftEnabled(me, state.companySettings ?? state.officeGeofence) &&
        logoutConstraint.lateMinutes > 0 ? (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 tabular-nums"
        >
          <span>
            Late by {formatMinutesDuration(logoutConstraint.lateMinutes)} (Punched in at{" "}
            {fmtTime(myPunchInToday)} · Shift starts{" "}
            {formatShiftTime12h(me?.shiftStartTime || state.officeGeofence?.shiftStartTime)}).
          </span>
          <span className="font-semibold shrink-0">Informational only · Punch out anytime</span>
        </div>
      ) : null}

      {isPunchedIn && !canPunchOutByTasks && (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200"
        >
          <span>
            Complete today&apos;s task proof/update and daily EOD report before punching out.
          </span>
          <Link
            to="/tasks"
            className="font-semibold text-amber-900 dark:text-amber-300 underline-offset-2 hover:underline shrink-0"
          >
            Go to tasks
          </Link>
        </div>
      )}

      {isAdmin ? (
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as "daily" | "calendar")}
          className="space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
            <TabsList className="grid grid-cols-2 w-72">
              <TabsTrigger value="daily" className="gap-1.5">
                <UserCheck className="h-4 w-4" /> Daily Roster
              </TabsTrigger>
              <TabsTrigger value="calendar" className="gap-1.5">
                <CalendarDays className="h-4 w-4" /> Monthly View
              </TabsTrigger>
            </TabsList>

            {activeTab === "daily" && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Previous day"
                  onClick={() => {
                    const prev = new Date(parsedDaily);
                    prev.setDate(prev.getDate() - 1);
                    setDailyDate(dateKey(prev));
                  }}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Input
                  type="date"
                  value={dailyDate}
                  onChange={(e) => e.target.value && setDailyDate(e.target.value)}
                  className="w-40 text-xs font-medium"
                />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Next day"
                  onClick={() => {
                    const next = new Date(parsedDaily);
                    next.setDate(next.getDate() + 1);
                    setDailyDate(dateKey(next));
                  }}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                {dailyDate !== todayKey && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDailyDate(todayKey)}
                    className="text-xs"
                  >
                    Today
                  </Button>
                )}
              </div>
            )}
          </div>

          <TabsContent value="daily" className="space-y-6 m-0">
            {/* Daily Stat Cards */}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <StatCard
                label="Total Team"
                value={totalMembers}
                icon={Users}
                hint={`${parsedDaily.toLocaleDateString([], { month: "short", day: "numeric", weekday: "short" })}`}
              />
              <StatCard
                label="Working Now"
                value={workingNow}
                icon={UserCheck}
                accent="teal"
                hint={isDailyToday ? "Active punch-in" : "Punched in on date"}
              />
              <StatCard
                label="Completed Day"
                value={completedToday}
                icon={CalendarCheck}
                accent="success"
              />
              <StatCard
                label="On Leave"
                value={onLeaveCount}
                icon={Plane}
                accent="purple"
                hint="Approved leave"
              />
              <StatCard
                label={isDailyWeekend ? "Week Off" : "Absent / Not in"}
                value={isDailyWeekend ? totalMembers : absentCount}
                icon={Clock}
                {...(isDailyWeekend ? { accent: "teal" as const } : {})}
              />
            </div>

            {isAdmin && <LiveAttendanceMonitor />}

            {/* Daily Controls & Select All Dropdown */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                {/* Select All Dropdown */}
                {canEditAttendance && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-9 gap-1.5 text-xs font-medium"
                      >
                        <ListChecks className="h-4 w-4 text-primary" />
                        <span>
                          {selectedUserIds.length > 0
                            ? `Selected (${selectedUserIds.length})`
                            : "Select All / Filtered"}
                        </span>
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground ml-0.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-56">
                      <DropdownMenuLabel className="text-xs">
                        Batch Selection Options
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => handleSelectAll("all_filtered")}
                        className="text-xs cursor-pointer"
                      >
                        <CheckSquare className="h-3.5 w-3.5 mr-2 text-primary" />
                        Select All Filtered ({filteredRoster.length})
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => handleSelectAll("all_team")}
                        className="text-xs cursor-pointer"
                      >
                        <Users className="h-3.5 w-3.5 mr-2" />
                        Select All Team ({teamMembers.length})
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => handleSelectAll("working")}
                        className="text-xs cursor-pointer"
                      >
                        <UserCheck className="h-3.5 w-3.5 mr-2 text-teal-600" />
                        Select Currently Working ({workingNow})
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => handleSelectAll("absent")}
                        className="text-xs cursor-pointer"
                      >
                        <Clock className="h-3.5 w-3.5 mr-2 text-destructive" />
                        Select Absent ({absentCount})
                      </DropdownMenuItem>
                      {selectedUserIds.length > 0 && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onClick={() => handleSelectAll("none")}
                            className="text-xs text-muted-foreground cursor-pointer"
                          >
                            <Square className="h-3.5 w-3.5 mr-2" />
                            Deselect All
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                <div className="relative min-w-[180px] max-w-xs flex-1">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search employee or role…"
                    value={dailySearch}
                    onChange={(e) => setDailySearch(e.target.value)}
                    className="pl-9 text-xs h-9"
                  />
                </div>
                <Select value={deptFilter} onValueChange={setDeptFilter}>
                  <SelectTrigger className="w-36 text-xs h-9">
                    <SelectValue placeholder="Department" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Departments</SelectItem>
                    {departments.map((d) => (
                      <SelectItem key={d} value={d}>
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-36 text-xs h-9">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Statuses</SelectItem>
                    <SelectItem value="working">Currently Working</SelectItem>
                    <SelectItem value="completed">Completed Day</SelectItem>
                    <SelectItem value="present">Present (≥ 9h)</SelectItem>
                    <SelectItem value="in_progress">In Progress / Active (&lt; 9h)</SelectItem>
                    <SelectItem value="late">Late (&lt; 9h)</SelectItem>
                    <SelectItem value="leave">On Leave</SelectItem>
                    <SelectItem value="absent">Absent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">
                Showing {filteredRoster.length} of {totalMembers} members
              </p>
            </div>

            {/* Bulk Action Toolbar when items are selected */}
            {canEditAttendance && selectedUserIds.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs">
                <div className="flex items-center gap-2">
                  <Badge
                    variant="default"
                    className="bg-primary text-primary-foreground font-semibold"
                  >
                    {selectedUserIds.length} selected
                  </Badge>
                  <span className="text-muted-foreground">Batch actions for chosen employees:</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleBulkMarkPresent}
                    className="h-8 text-xs gap-1"
                  >
                    <Check className="h-3.5 w-3.5 text-success" /> Mark Full Day Present
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleBulkMarkWeekOff}
                    className="h-8 text-xs gap-1"
                  >
                    <Clock className="h-3.5 w-3.5" /> Mark Week Off
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleBulkSendReminder}
                    className="h-8 text-xs gap-1"
                  >
                    <Send className="h-3.5 w-3.5 text-primary" /> Send Punch Reminder
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedUserIds([])}
                    className="h-8 text-xs text-muted-foreground"
                  >
                    Clear Selection
                  </Button>
                </div>
              </div>
            )}

            {/* Daily Roster Table */}
            <Card className="rounded-2xl overflow-hidden border">
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wider text-muted-foreground">
                      <tr>
                        {canEditAttendance && (
                          <th className="w-10 px-4 py-3.5 text-center">
                            <input
                              type="checkbox"
                              checked={isAllFilteredSelected}
                              onChange={(e) =>
                                handleSelectAll(e.target.checked ? "all_filtered" : "none")
                              }
                              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                              title="Select / Deselect all filtered rows"
                            />
                          </th>
                        )}
                        <th className="px-4 py-3.5 font-semibold">Employee</th>
                        <th className="px-4 py-3.5 font-semibold">Department</th>
                        <th className="px-4 py-3.5 font-semibold">Punch In</th>
                        <th className="px-4 py-3.5 font-semibold">Punch Out</th>
                        <th className="px-4 py-3.5 font-semibold">Hours</th>
                        <th className="px-4 py-3.5 font-semibold">Status</th>
                        <th className="px-4 py-3.5 font-semibold">Proofs</th>
                        <th className="px-5 py-3.5 text-right font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredRoster.length === 0 ? (
                        <tr>
                          <td
                            colSpan={canEditAttendance ? 9 : 8}
                            className="py-10 text-center text-muted-foreground"
                          >
                            No team members match the search and filter criteria.
                          </td>
                        </tr>
                      ) : (
                        filteredRoster.map(
                          ({ user, record, status, leave, proofsCount, isCurrentlyWorking }) => {
                            const isSelected = selectedUserIds.includes(user.id);
                            return (
                              <tr
                                key={user.id}
                                className={cn(
                                  "transition-colors hover:bg-muted/40 group",
                                  isSelected && "bg-primary/5 hover:bg-primary/10",
                                )}
                              >
                                {canEditAttendance && (
                                  <td className="w-10 px-4 py-4 text-center">
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => toggleSelectUser(user.id)}
                                      className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                                    />
                                  </td>
                                )}
                                <td className="px-4 py-4">
                                  <div className="flex items-center gap-3">
                                    <Initials
                                      name={user.fullName}
                                      color={user.avatarColor}
                                      src={user.avatarUrl}
                                      size={36}
                                    />
                                    <div className="min-w-0">
                                      <p className="font-semibold text-foreground truncate">
                                        {user.fullName}
                                        {user.id === me!.id && (
                                          <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">
                                            (You)
                                          </span>
                                        )}
                                      </p>
                                      <p className="text-xs text-muted-foreground truncate">
                                        {user.designation}
                                        {!isFixedShiftEnabled(
                                          user,
                                          state.companySettings ?? state.officeGeofence,
                                        ) ? (
                                          <span className="ml-1.5 text-[11px] font-medium text-teal-600 dark:text-teal-400">
                                            · Flexible • 9h/day
                                          </span>
                                        ) : null}
                                      </p>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-4 py-4 text-xs font-medium text-muted-foreground">
                                  {user.department || "General"}
                                </td>
                                <td className="px-4 py-4 text-xs tabular-nums">
                                  {record?.punchIn ? (
                                    <div className="space-y-0.5">
                                      <span className="font-semibold text-foreground block">
                                        {fmtTime(record.punchIn)}
                                      </span>
                                      {isFixedShiftEnabled(
                                        user,
                                        state.companySettings ?? state.officeGeofence,
                                      ) &&
                                        (() => {
                                          const recLateMins = getEffectiveLogoutConstraint(
                                            record,
                                            state.officeGeofence,
                                            undefined,
                                            user,
                                          ).lateMinutes;
                                          return recLateMins > 0 ? (
                                            <span className="block text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                              Late by {formatMinutesDuration(recLateMins)}
                                            </span>
                                          ) : null;
                                        })()}
                                      {record.geofenceStatus && (
                                        <span className="text-[11px] text-muted-foreground">
                                          {record.geofenceStatus}
                                          {typeof record.punchInDistanceMeters === "number"
                                            ? ` · ${formatDistanceMeters(record.punchInDistanceMeters)}`
                                            : ""}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-muted-foreground">—</span>
                                  )}
                                </td>
                                <td className="px-4 py-4 text-xs tabular-nums">
                                  {record?.punchOut ? (
                                    <span className="font-semibold text-foreground">
                                      {fmtTime(record.punchOut)}
                                    </span>
                                  ) : isCurrentlyWorking ? (
                                    <span className="inline-flex items-center gap-1 text-teal-600 dark:text-teal-400 font-medium animate-pulse">
                                      <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
                                      Active
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground">—</span>
                                  )}
                                </td>
                                <td className="px-4 py-4 text-xs tabular-nums font-medium">
                                  {record?.punchIn
                                    ? record?.punchOut
                                      ? `${hoursLabel(getRecordActualHours(record))} / 9h`
                                      : "In progress"
                                    : "0h 0m"}
                                </td>
                                <td className="px-4 py-4">
                                  {isCurrentlyWorking ? (
                                    getRecordActualHours(record) >= 9 ? (
                                      <StatusPill value="present" label="Present (≥ 9h)" />
                                    ) : !isFixedShiftEnabled(
                                        user,
                                        state.companySettings ?? state.officeGeofence,
                                      ) ? (
                                      <StatusPill
                                        value="active_shift"
                                        label="In Progress / Active"
                                      />
                                    ) : (
                                      <StatusPill value="late" label="Working (< 9h)" />
                                    )
                                  ) : record?.punchOut ? (
                                    getRecordActualHours(record) >= 9 ? (
                                      <StatusPill value="present" label="Present (≥ 9h)" />
                                    ) : !isFixedShiftEnabled(
                                        user,
                                        state.companySettings ?? state.officeGeofence,
                                      ) ? (
                                      <StatusPill value="active_shift" label="In Progress (< 9h)" />
                                    ) : (
                                      <StatusPill value="late" label="Late (< 9h)" />
                                    )
                                  ) : leave ? (
                                    <StatusPill
                                      value={
                                        leave.type === "casual" ? "casual_leave" : "sick_leave"
                                      }
                                      label={`${titleCase(leave.type)} Leave`}
                                    />
                                  ) : status === "in_progress" ? (
                                    <StatusPill value="active_shift" label="In Progress / Active" />
                                  ) : status === "late" ? (
                                    <StatusPill value="late" label="Late (< 9h)" />
                                  ) : (
                                    <StatusPill value={status} />
                                  )}
                                </td>
                                <td className="px-4 py-4 text-xs">
                                  {proofsCount > 0 ? (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 font-medium text-primary">
                                      <FileCheck2 className="h-3 w-3" />
                                      {proofsCount} {proofsCount === 1 ? "proof" : "proofs"}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground text-xs">0</span>
                                  )}
                                </td>
                                <td className="px-5 py-4 text-right">
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 gap-1.5 text-xs"
                                    onClick={() => {
                                      setSelectedUserId(user.id);
                                      setActiveTab("calendar");
                                    }}
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    Calendar
                                  </Button>
                                </td>
                              </tr>
                            );
                          },
                        )
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="calendar" className="space-y-6 m-0">
            {/* Calendar View Component */}
            <AttendanceCalendarView
              target={target}
              selectedUserId={selectedUserId}
              setSelectedUserId={setSelectedUserId}
              visibleUsers={teamMembers}
              cursor={cursor}
              setCursor={setCursor}
              selectedDay={selectedDay}
              setSelectedDay={setSelectedDay}
              canSeeOthers={isAdmin}
              year={year}
              month={month}
              first={first}
              daysInMonth={daysInMonth}
              lead={lead}
              monthRecords={monthRecords}
              totalHours={totalHours}
              expectedHours={expectedHours}
              remainingHours={remainingHours}
              surplusHours={surplusHours}
              attendanceRate={attendanceRate}
              presentDays={presentDays}
              inProgressDays={inProgressDays}
              lateDays={lateDays}
              workingDays={workingDays}
              holidayWeekdays={holidayWeekdays}
              holidayDeductedHours={holidayDeductedHours}
              absents={absents}
              recordFor={recordFor}
              attendanceStatus={attendanceStatus}
              state={state}
              selectedRecord={selectedRecord}
              selectedHoliday={selectedHoliday}
              selectedTasks={selectedTasks}
              selectedLeave={selectedLeave}
            />
          </TabsContent>
        </Tabs>
      ) : (
        <AttendanceCalendarView
          target={target}
          selectedUserId={selectedUserId}
          setSelectedUserId={setSelectedUserId}
          visibleUsers={teamMembers}
          cursor={cursor}
          setCursor={setCursor}
          selectedDay={selectedDay}
          setSelectedDay={setSelectedDay}
          canSeeOthers={false}
          year={year}
          month={month}
          first={first}
          daysInMonth={daysInMonth}
          lead={lead}
          monthRecords={monthRecords}
          totalHours={totalHours}
          expectedHours={expectedHours}
          remainingHours={remainingHours}
          surplusHours={surplusHours}
          attendanceRate={attendanceRate}
          presentDays={presentDays}
          inProgressDays={inProgressDays}
          lateDays={lateDays}
          workingDays={workingDays}
          holidayWeekdays={holidayWeekdays}
          holidayDeductedHours={holidayDeductedHours}
          absents={absents}
          recordFor={recordFor}
          attendanceStatus={attendanceStatus}
          state={state}
          selectedRecord={selectedRecord}
          selectedHoliday={selectedHoliday}
          selectedTasks={selectedTasks}
          selectedLeave={selectedLeave}
        />
      )}

      <EodLogoutDialog open={eodOpen} onOpenChange={setEodOpen} mode="logout" onDone={() => {}} />
    </>
  );
}

interface CalendarViewProps {
  target: User;
  selectedUserId: string;
  setSelectedUserId: (id: string) => void;
  visibleUsers: User[];
  cursor: Date;
  setCursor: (d: Date) => void;
  selectedDay: Date | null;
  setSelectedDay: (d: Date | null) => void;
  canSeeOthers: boolean;
  year: number;
  month: number;
  first: Date;
  daysInMonth: number;
  lead: number;
  monthRecords: AttendanceRecord[];
  totalHours: number;
  expectedHours: number;
  remainingHours: number;
  surplusHours: number;
  attendanceRate: number;
  presentDays: number;
  inProgressDays: number;
  lateDays: number;
  workingDays: number;
  holidayWeekdays: number;
  holidayDeductedHours: number;
  absents: number;
  recordFor: (d: Date) => AttendanceRecord | undefined;
  attendanceStatus: (id: string, d: Date) => AttendanceStatus;
  state: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  selectedRecord: AttendanceRecord | null | undefined;
  selectedHoliday: CompanyHoliday | null | undefined;
  selectedTasks: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  selectedLeave: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function AttendanceCalendarView(props: CalendarViewProps) {
  const {
    target,
    selectedUserId,
    setSelectedUserId,
    visibleUsers,
    cursor,
    setCursor,
    selectedDay,
    setSelectedDay,
    canSeeOthers,
    year,
    month,
    first,
    daysInMonth,
    lead,
    monthRecords,
    totalHours,
    expectedHours,
    remainingHours,
    surplusHours,
    attendanceRate,
    presentDays,
    inProgressDays,
    lateDays,
    workingDays,
    holidayWeekdays,
    holidayDeductedHours,
    absents,
    recordFor,
    attendanceStatus,
    state,
    selectedRecord,
    selectedHoliday,
    selectedTasks,
    selectedLeave,
  } = props;

  const isAllStaffMode = canSeeOthers && selectedUserId === "all";
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;
  const todayIstKey = dateKey(new Date());

  const allStaffMonthlyRows = React.useMemo(() => {
    if (!canSeeOthers) return [];
    return visibleUsers
      .filter(
        (u) =>
          u.active !== false &&
          u.id !== "u-superadmin" &&
          u.email?.trim().toLowerCase() !== "superadmin@sace.com" &&
          u.username?.trim().toLowerCase() !== "superadmin@sace.com",
      )
      .map((u) => {
        let uPresent = 0;
        let uInProgress = 0;
        let uLate = 0;
        let uAbsent = 0;
        let uLeave = 0;
        let uHours = 0;
        let uWorkingDays = 0;
        const dailyStatuses: {
          day: number;
          date: Date;
          status: AttendanceStatus;
          hours: number;
        }[] = [];

        for (let i = 1; i <= daysInMonth; i++) {
          const d = new Date(year, month, i);
          const dKey = `${monthPrefix}-${String(i).padStart(2, "0")}`;
          const isWorkday = !isUserScheduledWeekOff(u, d);
          const isHoliday = (state.holidays || []).some((h: CompanyHoliday) => h.date === dKey);
          if (isWorkday && !isHoliday) {
            uWorkingDays++;
          }
          const st = attendanceStatus(u.id, d);
          if (st === "present") uPresent++;
          else if (st === "in_progress") uInProgress++;
          else if (st === "late") uLate++;
          else if (st === "absent") uAbsent++;
          else if (st === "casual_leave" || st === "sick_leave") uLeave++;

          const matching = (state.attendance as AttendanceRecord[]).filter((a) => {
            if (a.userId !== u.id) return false;
            const pIn = a.punchIn ?? a.punch_in_time ?? null;
            const pOut = a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt ?? null;
            if (pIn && pIn.includes("T") && !Number.isNaN(Date.parse(pIn))) {
              const pInDate = dateKey(new Date(pIn));
              if (pInDate === dKey) return true;
              if (dKey === todayIstKey && !pOut && a.status !== "week_off") return true;
            }
            if (a.date === dKey) return true;
            if (
              pOut &&
              pOut.includes("T") &&
              !Number.isNaN(Date.parse(pOut)) &&
              dateKey(new Date(pOut)) === dKey
            ) {
              return true;
            }
            return false;
          });
          const rec =
            matching.find(
              (a) =>
                Boolean(a.punchIn ?? a.punch_in_time) &&
                !(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) &&
                a.status !== "week_off",
            ) ??
            matching.find(
              (a) =>
                Boolean(a.punchIn ?? a.punch_in_time) ||
                Boolean(a.punchOut ?? a.punch_out_time ?? a.autoLogoutAt) ||
                Boolean(a.autoLoggedOut) ||
                (a.hours ?? 0) > 0 ||
                a.status === "present" ||
                a.status === "in_progress" ||
                a.status === "late",
            ) ??
            matching[0];
          const matchingEod = (state.eodReports || []).find(
            (r) =>
              r.userId === u.id &&
              (r.date === dKey ||
                (r.autoLoggedOut &&
                  r.submittedAt &&
                  !Number.isNaN(Date.parse(r.submittedAt)) &&
                  dateKey(new Date(r.submittedAt)) === dKey)),
          );
          const dayHours = Math.max(
            rec ? getRecordActualHours(rec) : 0,
            matchingEod ? (Number(matchingEod.hours ?? 0) > 0 ? Number(matchingEod.hours) : 9) : 0,
          );
          uHours += dayHours;
          dailyStatuses.push({
            day: i,
            date: d,
            status: st,
            hours: dayHours,
          });
        }

        const uExpectedHours = Math.max(0, uWorkingDays * 9);
        return {
          user: u,
          present: uPresent,
          inProgress: uInProgress,
          late: uLate,
          absent: uAbsent,
          leave: uLeave,
          totalHours: uHours,
          workingDays: uWorkingDays,
          expectedHours: uExpectedHours,
          remainingHours: Math.max(0, uExpectedHours - uHours),
          surplusHours: Math.max(0, uHours - uExpectedHours),
          dailyStatuses,
        };
      });
  }, [
    canSeeOthers,
    visibleUsers,
    daysInMonth,
    year,
    month,
    monthPrefix,
    attendanceStatus,
    state.attendance,
    state.eodReports,
    state.holidays,
    todayIstKey,
  ]);

  const targetIsFlexible = !isFixedShiftEnabled(
    target,
    state.companySettings ?? state.officeGeofence,
  );
  const targetProgressPct =
    expectedHours > 0 ? Math.min(100, Math.round((totalHours / expectedHours) * 100)) : 0;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        {canSeeOthers && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Viewing Staff:
            </span>
            <Select value={selectedUserId} onValueChange={setSelectedUserId}>
              <SelectTrigger className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  All Staff Members ({visibleUsers.filter((u) => u.active !== false).length})
                </SelectItem>
                {visibleUsers.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.fullName} ({u.department || "General"})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!isAllStaffMode && (
              <Button
                variant="outline"
                size="sm"
                className="text-xs h-9"
                onClick={() => setSelectedUserId("all")}
              >
                <Users className="h-3.5 w-3.5 mr-1.5" />
                View All Staff Matrix
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {!isAllStaffMode &&
            (targetIsFlexible ? (
              <Badge
                variant="outline"
                className="border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300 text-[11px] font-semibold"
              >
                Flexible Shift • 9h/day Target
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[11px] font-medium tabular-nums">
                Shift:{" "}
                {formatShiftTime12h(target.shiftStartTime || state.officeGeofence?.shiftStartTime)}{" "}
                – {formatShiftTime12h(target.shiftEndTime || state.officeGeofence?.shiftEndTime)}
              </Badge>
            ))}
          <Badge variant="outline" className="text-[11px] font-medium">
            9-Hour Rule: Present (≥ 9h) ·{" "}
            {!isAllStaffMode && targetIsFlexible
              ? "In Progress / Active (< 9h)"
              : "In Progress / Late (< 9h)"}{" "}
            · Absent (No Login/Punch)
          </Badge>
        </div>
      </div>

      {isAllStaffMode ? (
        <Card className="rounded-2xl overflow-hidden border">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 border-b border-border/60">
            <div>
              <CardTitle className="text-base">
                {first.toLocaleDateString([], { month: "long", year: "numeric" })} — All-Staff
                Monthly Attendance Calendar
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Inspect every staff member&apos;s monthly attendance against the 9h/working-day
                target. Click any staff row to inspect their individual daily calendar.
              </p>
            </div>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous month"
                onClick={() => setCursor(new Date(year, month - 1, 1))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="Next month"
                onClick={() => setCursor(new Date(year, month + 1, 1))}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-semibold sticky left-0 bg-muted/95 z-10 min-w-[200px]">
                      Staff Member
                    </th>
                    <th className="px-3 py-3 font-semibold text-center">Present (≥9h)</th>
                    <th className="px-3 py-3 font-semibold text-center">Active / Late (&lt;9h)</th>
                    <th className="px-3 py-3 font-semibold text-center">Absent</th>
                    <th className="px-3 py-3 font-semibold text-center">Leave</th>
                    <th className="px-3 py-3 font-semibold text-center">Hours / Target</th>
                    <th className="px-4 py-3 font-semibold min-w-[420px]">
                      Monthly Day-by-Day Strip (1–{daysInMonth})
                    </th>
                    <th className="px-4 py-3 font-semibold text-right">Calendar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {allStaffMonthlyRows.map((row) => {
                    const rowFlex = !isFixedShiftEnabled(
                      row.user,
                      state.companySettings ?? state.officeGeofence,
                    );
                    return (
                      <tr
                        key={row.user.id}
                        onClick={() => setSelectedUserId(row.user.id)}
                        className="cursor-pointer transition-colors hover:bg-muted/30"
                      >
                        <td className="px-4 py-3 sticky left-0 bg-card/95 z-10">
                          <div className="flex items-center gap-2.5">
                            <Initials
                              name={row.user.fullName}
                              color={row.user.avatarColor}
                              src={row.user.avatarUrl}
                              size={30}
                            />
                            <div className="min-w-0">
                              <p className="font-semibold text-foreground truncate">
                                {row.user.fullName}
                              </p>
                              <p className="text-[11px] text-muted-foreground truncate">
                                {row.user.designation} · {row.user.department || "General"}
                                {rowFlex ? (
                                  <span className="ml-1 font-medium text-teal-600 dark:text-teal-400">
                                    · Flexible • 9h/day
                                  </span>
                                ) : null}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-center font-semibold text-success tabular-nums">
                          {row.present}
                        </td>
                        <td
                          className={cn(
                            "px-3 py-3 text-center font-semibold tabular-nums",
                            rowFlex ? "text-teal-600 dark:text-teal-400" : "text-warning",
                          )}
                        >
                          {row.inProgress + row.late}
                        </td>
                        <td className="px-3 py-3 text-center font-semibold text-destructive tabular-nums">
                          {row.absent}
                        </td>
                        <td className="px-3 py-3 text-center font-semibold text-brand-purple tabular-nums">
                          {row.leave}
                        </td>
                        <td className="px-3 py-3 text-center font-medium tabular-nums">
                          <div>
                            {hoursLabel(row.totalHours)} / {hoursLabel(row.expectedHours)}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {row.surplusHours > 0
                              ? `+${hoursLabel(row.surplusHours)} surplus`
                              : `${hoursLabel(row.remainingHours)} left`}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1 flex-wrap">
                            {row.dailyStatuses.map((ds) => {
                              const dotBg =
                                ds.status === "present"
                                  ? "bg-success text-white"
                                  : ds.status === "in_progress"
                                    ? "bg-teal-500 text-white"
                                    : ds.status === "late"
                                      ? "bg-warning text-black"
                                      : ds.status === "absent"
                                        ? "bg-destructive/80 text-white"
                                        : ds.status === "casual_leave" || ds.status === "sick_leave"
                                          ? "bg-brand-purple text-white"
                                          : ds.status === "holiday"
                                            ? "bg-amber-500 text-black"
                                            : "bg-muted text-muted-foreground";
                              const statusLabel =
                                ds.status === "in_progress"
                                  ? "In Progress / Active"
                                  : titleCase(ds.status);
                              return (
                                <span
                                  key={ds.day}
                                  title={`Day ${ds.day}: ${statusLabel}${ds.hours > 0 ? ` (${hoursLabel(ds.hours)})` : ""}`}
                                  className={cn(
                                    "inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-semibold tabular-nums",
                                    dotBg,
                                  )}
                                >
                                  {ds.day}
                                </span>
                              );
                            })}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs gap-1"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedUserId(row.user.id);
                            }}
                          >
                            <Eye className="h-3.5 w-3.5" /> Inspect
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="border-t border-border/60 px-4 py-3 flex flex-wrap gap-2">
              {(
                [
                  "present",
                  "in_progress",
                  "late",
                  "casual_leave",
                  "sick_leave",
                  "absent",
                  "week_off",
                  "holiday",
                ] as AttendanceStatus[]
              ).map((s) =>
                s === "in_progress" ? (
                  <StatusPill key={s} value="active_shift" label="In Progress / Active" />
                ) : (
                  <StatusPill key={s} value={s} />
                ),
              )}
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard
              label="Present (≥ 9h)"
              value={presentDays}
              hint={`${presentDays} of ${workingDays} working days`}
              accent="success"
            />
            {targetIsFlexible ? (
              <StatCard
                label="In Progress / Active"
                value={inProgressDays}
                hint="Punched in or < 9h worked"
                accent="teal"
              />
            ) : (
              <StatCard
                label="Late / Active (< 9h)"
                value={lateDays + inProgressDays}
                hint="Logged in or < 9h shift"
                accent="warning"
              />
            )}
            <StatCard
              label="Monthly target"
              value={hoursLabel(expectedHours)}
              hint={`${workingDays} working days × 9h/day${holidayDeductedHours > 0 ? ` (-${holidayDeductedHours}h holidays)` : ""}`}
              accent="purple"
            />
            <StatCard
              label="Total hours worked"
              value={hoursLabel(totalHours)}
              hint={
                expectedHours > 0
                  ? surplusHours > 0
                    ? `+${hoursLabel(surplusHours)} surplus · ${attendanceRate}%`
                    : `${hoursLabel(remainingHours)} remaining · ${attendanceRate}%`
                  : undefined
              }
              accent="teal"
            />
            <StatCard label="Absent days" value={absents} accent="primary" />
          </div>

          <Card className="rounded-2xl border-border/70">
            <CardContent className="p-4 sm:p-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">
                    Monthly Target Progress ({workingDays} working days × 9h)
                  </span>
                  {targetIsFlexible ? (
                    <span className="rounded-full bg-teal-500/12 px-2 py-0.5 text-[11px] font-medium text-teal-700 dark:text-teal-300">
                      Flexible Shift • No lateness penalty
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3 tabular-nums text-muted-foreground">
                  <span>
                    Target: <strong className="text-foreground">{hoursLabel(expectedHours)}</strong>
                  </span>
                  <span>
                    Worked: <strong className="text-foreground">{hoursLabel(totalHours)}</strong>
                  </span>
                  <span
                    className={cn(
                      "font-semibold",
                      surplusHours > 0 ? "text-success" : "text-foreground",
                    )}
                  >
                    {surplusHours > 0
                      ? `Surplus: +${hoursLabel(surplusHours)}`
                      : `Remaining: ${hoursLabel(remainingHours)}`}
                  </span>
                </div>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full transition-all",
                    surplusHours > 0 || targetProgressPct >= 100
                      ? "bg-success"
                      : targetIsFlexible
                        ? "bg-teal-500"
                        : "bg-primary",
                  )}
                  style={{ width: `${targetProgressPct}%` }}
                />
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-2xl">
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">
                {first.toLocaleDateString([], { month: "long", year: "numeric" })} —{" "}
                {target.fullName}
              </CardTitle>
              <div className="flex gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Previous month"
                  onClick={() => setCursor(new Date(year, month - 1, 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Next month"
                  onClick={() => setCursor(new Date(year, month + 1, 1))}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-muted-foreground sm:gap-2">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div key={d} className="py-1">
                    {d}
                  </div>
                ))}
              </div>
              <div className="mt-1 grid grid-cols-7 gap-1 sm:gap-2">
                {Array.from({ length: lead }).map((_, i) => (
                  <div key={`lead-${i}`} />
                ))}
                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const d = new Date(year, month, i + 1);
                  const status = attendanceStatus(target.id, d);
                  const rec = recordFor(d);
                  const isToday = dateKey(d) === dateKey(new Date());
                  const holiday = (state.holidays || []).find(
                    (h: CompanyHoliday) => h.date === dateKey(d),
                  );
                  const proofCount = state.tasks.filter(
                    (t: Task) =>
                      t.assigneeId === target.id &&
                      t.proofs.some((p: TaskProof) => p.submittedAt.slice(0, 10) === dateKey(d)),
                  ).length;
                  const actualHrs = rec ? getRecordActualHours(rec) : 0;
                  return (
                    <button
                      key={dateKey(d)}
                      onClick={() => setSelectedDay(d)}
                      className={cn(
                        "min-h-16 rounded-xl border p-1.5 text-left transition-colors hover:brightness-95 sm:min-h-24 sm:p-2",
                        DOT[status],
                        isToday && "ring-2 ring-primary",
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">{i + 1}</span>
                        {holiday && (
                          <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-500 uppercase tracking-tight">
                            Holiday
                          </span>
                        )}
                      </div>
                      <span className="mt-1 block text-[10px] leading-tight text-muted-foreground sm:text-xs">
                        {status === "holiday" ? (
                          <span className="font-semibold text-amber-500 truncate block">
                            {holiday?.name || "Company Holiday"}
                          </span>
                        ) : status === "present" ? (
                          `${fmtTime(rec?.punchIn)}–${rec?.punchOut ? fmtTime(rec.punchOut) : "Active"}`
                        ) : status === "in_progress" || status === "late" ? (
                          rec?.punchIn ? (
                            `${fmtTime(rec.punchIn)}–${rec.punchOut ? fmtTime(rec.punchOut) : "Active"}`
                          ) : (
                            "Logged In (< 9h)"
                          )
                        ) : status === "week_off" ? (
                          holiday ? (
                            <span className="text-amber-500 font-medium">
                              Holiday ({holiday.name})
                            </span>
                          ) : (
                            "Week off"
                          )
                        ) : (
                          titleCase(status)
                        )}
                      </span>
                      {(status === "present" || status === "in_progress" || status === "late") && (
                        <span className="mt-0.5 hidden text-[10px] text-muted-foreground sm:block">
                          {holiday ? (
                            <span className="text-amber-500 font-medium">
                              Holiday Worked · {hoursLabel(actualHrs)}
                            </span>
                          ) : targetIsFlexible ? (
                            status === "in_progress" ? (
                              <span className="text-teal-700 dark:text-teal-300 font-medium">
                                {hoursLabel(actualHrs)} / 9h ·{" "}
                                {rec && !rec.punchOut ? "Active" : "In Progress"}
                              </span>
                            ) : (
                              `${hoursLabel(actualHrs)} · ${proofCount} proof${proofCount === 1 ? "" : "s"}`
                            )
                          ) : (
                            (() => {
                              const cellLateMins = rec
                                ? getEffectiveLogoutConstraint(
                                    rec,
                                    state.officeGeofence,
                                    undefined,
                                    target,
                                  ).lateMinutes
                                : 0;
                              if (cellLateMins > 0) {
                                return `${hoursLabel(actualHrs)} / 9h · Late ${formatMinutesDuration(cellLateMins)}`;
                              }
                              return status === "late" || status === "in_progress"
                                ? `${hoursLabel(actualHrs)} / 9h · ${rec && !rec.punchOut ? "In Progress" : "Late (< 9h)"}`
                                : `${hoursLabel(actualHrs)} · ${proofCount} proof${proofCount === 1 ? "" : "s"}`;
                            })()
                          )}
                        </span>
                      )}
                      {status === "holiday" && (
                        <span className="mt-0.5 hidden text-[10px] text-amber-500/80 sm:block font-medium">
                          9h credited to target
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-5 flex flex-wrap gap-2">
                {(
                  [
                    "present",
                    "in_progress",
                    ...(targetIsFlexible ? [] : (["late"] as AttendanceStatus[])),
                    "casual_leave",
                    "sick_leave",
                    "absent",
                    "week_off",
                    "holiday",
                  ] as AttendanceStatus[]
                ).map((s) =>
                  s === "in_progress" ? (
                    <StatusPill key={s} value="active_shift" label="In Progress / Active" />
                  ) : (
                    <StatusPill key={s} value={s} />
                  ),
                )}
              </div>
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={!!selectedDay} onOpenChange={(o) => !o && setSelectedDay(null)}>
        <DialogContent className="rounded-2xl">
          <DialogHeader>
            <DialogTitle>
              {selectedDay?.toLocaleDateString([], {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </DialogTitle>
          </DialogHeader>
          {selectedDay ? (
            <div className="space-y-3 text-sm">
              {selectedHoliday && (
                <div className="rounded-xl border border-purple-500/30 bg-purple-900/90 p-3 text-xs text-white">
                  <div className="flex items-center justify-between mb-1 font-semibold text-white">
                    <span>🎉 {selectedHoliday.name}</span>
                    <span className="rounded-full bg-purple-800 px-2 py-0.5 text-[10px] text-purple-200">
                      Official Company Holiday
                    </span>
                  </div>
                  {selectedHoliday.description && (
                    <p className="text-purple-100 mt-1">{selectedHoliday.description}</p>
                  )}
                  <p className="mt-1.5 text-[11px] text-purple-200 font-medium">
                    ✨ 9 hours automatically deducted from your monthly target expected hours.
                  </p>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Shift Policy</span>
                <span className="text-xs font-medium text-foreground">
                  {targetIsFlexible
                    ? "Flexible Shift • 9h/day Target"
                    : `Fixed Shift (${formatShiftTime12h(target.shiftStartTime || state.officeGeofence?.shiftStartTime)} – ${formatShiftTime12h(target.shiftEndTime || state.officeGeofence?.shiftEndTime)})`}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Status (9h Target Rule)</span>
                {(() => {
                  const dayStatus = attendanceStatus(target.id, selectedDay);
                  return dayStatus === "in_progress" ? (
                    <StatusPill value="active_shift" label="In Progress / Active" />
                  ) : (
                    <StatusPill value={dayStatus} />
                  );
                })()}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Punch in</span>
                <span>{fmtTime(selectedRecord?.punchIn)}</span>
              </div>
              {!targetIsFlexible &&
                selectedRecord?.punchIn &&
                (() => {
                  const selLateMins = getEffectiveLogoutConstraint(
                    selectedRecord,
                    state.officeGeofence,
                    undefined,
                    target,
                  ).lateMinutes;
                  return selLateMins > 0 ? (
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Late arrival</span>
                      <span className="font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                        Late by {formatMinutesDuration(selLateMins)}
                      </span>
                    </div>
                  ) : null;
                })()}
              {selectedRecord?.geofenceStatus && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Location audit</span>
                  <span className="tabular-nums text-xs font-medium text-foreground">
                    {selectedRecord.geofenceStatus}
                    {typeof selectedRecord.punchInDistanceMeters === "number"
                      ? ` · ${formatDistanceMeters(selectedRecord.punchInDistanceMeters)}`
                      : ""}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Punch out</span>
                <span>{fmtTime(selectedRecord?.punchOut)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Total hours</span>
                <span className="font-semibold text-foreground tabular-nums">
                  {hoursLabel(getRecordActualHours(selectedRecord))} / 9h target
                </span>
              </div>
              {selectedLeave ? (
                <p className="rounded-xl bg-muted p-3 text-xs">
                  {titleCase(selectedLeave.type)} leave approved · {selectedLeave.reason}
                </p>
              ) : null}
              <div>
                <p className="mb-1 text-muted-foreground">Submitted tasks</p>
                {selectedTasks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No proof submitted on this date.</p>
                ) : (
                  selectedTasks.map((t: Task) => (
                    <div key={t.id} className="rounded-lg border border-border p-2 text-xs mb-2">
                      <p className="font-medium">{t.title}</p>
                      {t.proofs.map((p: TaskProof) => (
                        <p key={p.id} className="text-muted-foreground">
                          {titleCase(p.type)}: {p.value}
                        </p>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
