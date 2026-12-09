import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db, hasPostgresConfig } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { stripCredentialsFromUsers, toPublicUser } from "./auth.server.ts";
import { buildEodPrefillFromTasks, getTodaysCompletedTasks } from "./eod-helpers.ts";
import {
  DEFAULT_OFFICE_GEOFENCE,
  computeAutoLogoutSchedule,
  formatDateKeyInZone,
  formatTimeInZone,
  isFixedShiftEnabled,
  resolvePortalTimeZone,
} from "./geofence.ts";
import { formatShiftDurationLabel, notifyLeadership } from "./portal-notifications.server.ts";
import { publishToUsers } from "./realtime.server.ts";
import { getUserReportingAdminIds } from "./reporting.ts";
import { createEmptyPortalState } from "./seed.ts";
import {
  WEEKDAYS,
  type AppState,
  type AttendanceRecord,
  type AuditLog,
  type CompanyHoliday,
  type EodReport,
  type OfficeGeofenceConfig,
  type Task,
  type User,
} from "./types.ts";

const PORTAL_STATE_ID = "current_state";
const SWEEP_COOLDOWN_MS = 25_000;

declare global {
  var _workpulseAutoLogoutState:
    | {
        running: boolean;
        lastRunMs: number;
      }
    | undefined;
}

function getAutoLogoutState() {
  if (!global._workpulseAutoLogoutState) {
    global._workpulseAutoLogoutState = { running: false, lastRunMs: 0 };
  }
  return global._workpulseAutoLogoutState;
}

/**
 * Returns the next working YYYY-MM-DD strictly after `fromDateKey`,
 * skipping employee `weekOffs` (default Saturday & Sunday) and `CompanyHoliday` dates.
 */
export function getNextWorkingDayKey(
  fromDateKey: string,
  weekOffs: string[] | null | undefined,
  holidays: CompanyHoliday[] = [],
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((fromDateKey ?? "").trim());
  const baseDate = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    : new Date();

  const offDays = new Set(
    Array.isArray(weekOffs) && weekOffs.length > 0 ? weekOffs : ["Saturday", "Sunday"],
  );
  const holidayDates = new Set(holidays.map((h) => h.date));

  for (let offset = 1; offset <= 60; offset += 1) {
    const candidate = new Date(baseDate.getTime() + offset * 86_400_000);
    const key = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, "0")}-${String(candidate.getUTCDate()).padStart(2, "0")}`;
    const weekdayName = WEEKDAYS[candidate.getUTCDay()];
    if (weekdayName && offDays.has(weekdayName)) continue;
    if (holidayDates.has(key)) continue;
    return key;
  }

  const fallback = new Date(baseDate.getTime() + 86_400_000);
  return `${fallback.getUTCFullYear()}-${String(fallback.getUTCMonth() + 1).padStart(2, "0")}-${String(fallback.getUTCDate()).padStart(2, "0")}`;
}

export async function runAutoLogoutSweep(options?: { force?: boolean }): Promise<{
  processed: number;
}> {
  if (!hasPostgresConfig()) {
    return { processed: 0 };
  }

  const tracker = getAutoLogoutState();
  const nowMs = Date.now();
  if (tracker.running) {
    return { processed: 0 };
  }
  if (!options?.force && nowMs - tracker.lastRunMs < SWEEP_COOLDOWN_MS) {
    return { processed: 0 };
  }

  tracker.running = true;
  tracker.lastRunMs = nowMs;

  try {
    const [stateRows, userRows] = await Promise.all([
      db
        .select()
        .from(schema.portalState)
        .where(eq(schema.portalState.id, PORTAL_STATE_ID))
        .limit(1),
      db.select().from(schema.users),
    ]);

    const current = stateRows[0]?.data as AppState | undefined;
    if (!current) {
      return { processed: 0 };
    }

    const baseState: AppState = {
      ...createEmptyPortalState(),
      ...current,
    };

    const {
      loadAuthoritativeAttendanceFromPostgres,
      loadAuthoritativeEodReportsFromPostgres,
      loadAuthoritativeTasksFromPostgres,
      loadCompanySettingsFromPostgres,
      mergeOfficeGeofenceWithCompanySettings,
      upsertAttendanceToPostgresTable,
      upsertEodReportsToPostgresTable,
      upsertTasksToPostgresTable,
    } = await import("./portal-state.server.ts");

    const companySettings = await loadCompanySettingsFromPostgres(baseState.officeGeofence);
    const config: OfficeGeofenceConfig = mergeOfficeGeofenceWithCompanySettings(
      baseState.officeGeofence,
      companySettings,
    );

    if (config.autoLogoutEnabled === false) {
      return { processed: 0 };
    }

    const portalTz = resolvePortalTimeZone(config.portalTimeZone);
    const publicUsers = stripCredentialsFromUsers(userRows.map(toPublicUser));
    const userById = new Map<string, User>(publicUsers.map((u) => [u.id, u]));
    const [authoritativeAttendance, authoritativeEods, authoritativeTasks] = await Promise.all([
      loadAuthoritativeAttendanceFromPostgres(baseState.attendance),
      loadAuthoritativeEodReportsFromPostgres(baseState.eodReports),
      loadAuthoritativeTasksFromPostgres(baseState.tasks),
    ]);
    const nextAttendance: AttendanceRecord[] = [...authoritativeAttendance];
    let nextTasks: Task[] = authoritativeTasks;
    const shiftedTasksToPersist: Task[] = [];
    const closedAttendanceToPersist: AttendanceRecord[] = [];
    const eodReportsToPersist: EodReport[] = [];
    const nextEodReports: EodReport[] = [...authoritativeEods];
    const nextAudit: AuditLog[] = [...(baseState.audit ?? [])];
    const holidays = baseState.holidays ?? [];

    type AutoLogoutEvent = {
      emp: User;
      record: AttendanceRecord;
      eod: EodReport;
      completedCount: number;
      shiftedCount: number;
      nextWorkingDay: string;
      stillWorking: boolean;
    };

    const events: AutoLogoutEvent[] = [];

    for (let i = 0; i < nextAttendance.length; i += 1) {
      const att = nextAttendance[i];
      if (!att || !att.punchIn || att.punchOut || att.status === "week_off") {
        continue;
      }
      if (typeof att.punchIn !== "string" || !att.punchIn.includes("T")) {
        continue;
      }
      const emp = userById.get(att.userId);
      if (!emp || !emp.active) continue;

      const punchInMs = new Date(att.punchIn).getTime();
      if (!Number.isFinite(punchInMs)) continue;

      const schedule = computeAutoLogoutSchedule(att.punchIn, config, emp, att.requiredLogoutAt);
      if (!schedule) continue;

      const deadlineMs = new Date(schedule.autoLogoutAt).getTime();
      const minRequiredElapsedMs =
        (Math.max(540, schedule.shiftDurationMinutes) + schedule.graceMinutes) * 60_000;
      const elapsedMs = nowMs - punchInMs;

      // Strictly never auto-logout before full 9h+ shift hours + configured grace time
      if (
        !Number.isFinite(deadlineMs) ||
        nowMs < deadlineMs ||
        elapsedMs < minRequiredElapsedMs ||
        elapsedMs > 36 * 3_600_000
      ) {
        continue;
      }

      const totalHours = Math.max(
        0,
        Math.round(((deadlineMs - punchInMs) / 3_600_000) * 100) / 100,
      );

      const canonicalIstDate = formatDateKeyInZone(new Date(att.punchIn), "Asia/Kolkata");
      const isFlexibleEmp = !isFixedShiftEnabled(emp, config);
      const closedRecord: AttendanceRecord = {
        ...att,
        date: canonicalIstDate,
        punchIn: att.punchIn,
        punchOut: schedule.autoLogoutAt,
        punch_in_time: att.punchIn,
        punch_out_time: schedule.autoLogoutAt,
        autoLogoutAt: schedule.autoLogoutAt,
        autoLoggedOut: true,
        hours: totalHours,
        ...(isFlexibleEmp ? { lateMinutes: 0, requiredLogoutAt: null } : {}),
        status: isFlexibleEmp
          ? totalHours >= 9
            ? "present"
            : "in_progress"
          : totalHours >= 9 || (att.lateMinutes ?? 0) <= 0
            ? "present"
            : "late",
      };
      nextAttendance[i] = closedRecord;
      closedAttendanceToPersist.push(closedRecord);

      const nextWorkingDay = getNextWorkingDayKey(canonicalIstDate, emp.weekOffs, holidays);
      const completedToday = getTodaysCompletedTasks(nextTasks, emp.id, canonicalIstDate);
      const completedIds = new Set(completedToday.map((t) => t.id));
      const stillWorking = completedToday.length === 0;

      let shiftedCount = 0;
      nextTasks = nextTasks.map((task) => {
        if (task.assigneeId !== emp.id) return task;
        const normStatus = String(task.status ?? "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_");
        if (normStatus === "completed" || normStatus === "approved" || Boolean(task.completedAt)) {
          return task;
        }
        const isClosedStatus =
          normStatus === "waiting_for_approval" ||
          normStatus === "submitted" ||
          normStatus === "approved" ||
          normStatus === "completed";

        if (!stillWorking && (isClosedStatus || completedIds.has(task.id))) {
          return task;
        }
        if (stillWorking && (normStatus === "approved" || normStatus === "completed")) {
          return task;
        }

        const isDueOrScheduledTodayOrEarlier =
          task.cadence === "today" ||
          task.dueDate <= canonicalIstDate ||
          task.startDate === canonicalIstDate ||
          task.plannedDate === canonicalIstDate;

        if (!isDueOrScheduledTodayOrEarlier) {
          return task;
        }

        shiftedCount += 1;
        const shiftedTask: Task = {
          ...task,
          dueDate: task.dueDate <= canonicalIstDate ? nextWorkingDay : task.dueDate,
          plannedDate: nextWorkingDay,
        };
        shiftedTasksToPersist.push(shiftedTask);
        return shiftedTask;
      });

      const existingEod = nextEodReports.find(
        (r) => r.userId === emp.id && (r.date === canonicalIstDate || r.date === att.date),
      );
      const wasAlreadyManuallySubmitted = Boolean(
        existingEod &&
        existingEod.autoLoggedOut !== true &&
        existingEod.status !== "still_working" &&
        (existingEod.worked?.trim() || existingEod.completed?.trim()),
      );

      let eodReport: EodReport;
      const nowIso = new Date().toISOString();
      if (existingEod && wasAlreadyManuallySubmitted) {
        eodReport = {
          ...existingEod,
          date: canonicalIstDate,
          status: "submitted",
          autoLoggedOut: false,
          hours: existingEod.hours || totalHours,
        };
        const eodIdx = nextEodReports.findIndex((r) => r.id === existingEod.id);
        if (eodIdx >= 0) nextEodReports[eodIdx] = eodReport;
      } else if (stillWorking) {
        eodReport = {
          id: existingEod?.id ?? `eod-${crypto.randomUUID().slice(0, 12)}`,
          userId: emp.id,
          date: canonicalIstDate,
          worked: "Still working",
          completed: "Still working — no tasks or proofs completed before auto-logout",
          blockers:
            shiftedCount > 0
              ? `Auto-logged out after completing shift + ${schedule.graceMinutes}m grace period. All ${shiftedCount} task(s) shifted to next working day (${nextWorkingDay}).`
              : `Auto-logged out after completing shift + ${schedule.graceMinutes}m grace period (marked as Still working).`,
          hours: totalHours,
          taskIds: [],
          submittedAt: nowIso,
          status: "still_working",
          autoLoggedOut: true,
        };
        if (existingEod) {
          const eodIdx = nextEodReports.findIndex((r) => r.id === existingEod.id);
          if (eodIdx >= 0) nextEodReports[eodIdx] = eodReport;
        } else {
          nextEodReports.unshift(eodReport);
        }
      } else {
        const prefill = buildEodPrefillFromTasks(completedToday, canonicalIstDate);
        eodReport = {
          id: existingEod?.id ?? `eod-${crypto.randomUUID().slice(0, 12)}`,
          userId: emp.id,
          date: canonicalIstDate,
          worked: prefill.workedText || "Worked on assigned tasks for the day.",
          completed:
            prefill.completedText ||
            `Completed ${completedToday.length} task(s) before auto-logout.`,
          blockers:
            shiftedCount > 0
              ? `Auto-logged out after completing shift + ${schedule.graceMinutes}m grace period. ${shiftedCount} pending task(s) carried over to next working day (${nextWorkingDay}).`
              : `Auto-logged out automatically after completing shift + ${schedule.graceMinutes}m grace period.`,
          hours: totalHours,
          taskIds: completedToday.map((t) => t.id),
          submittedAt: nowIso,
          status: "still_working",
          autoLoggedOut: true,
        };
        if (existingEod) {
          const eodIdx = nextEodReports.findIndex((r) => r.id === existingEod.id);
          if (eodIdx >= 0) nextEodReports[eodIdx] = eodReport;
        } else {
          nextEodReports.unshift(eodReport);
        }
      }
      eodReportsToPersist.push(eodReport);

      nextAudit.unshift({
        id: `aud-${crypto.randomUUID().slice(0, 12)}`,
        actorId: emp.id,
        action: "auto_logged_out",
        detail: `${emp.fullName} auto-logged out at ${formatTimeInZone(schedule.autoLogoutAt, portalTz)} (${schedule.graceMinutes}m grace). EOD: ${wasAlreadyManuallySubmitted ? "Submitted" : "Pending manual EOD"}; ${completedToday.length} completed, ${shiftedCount} shifted to ${nextWorkingDay}.`,
        at: nowIso,
      });

      events.push({
        emp,
        record: closedRecord,
        eod: eodReport,
        completedCount: completedToday.length,
        shiftedCount,
        nextWorkingDay,
        stillWorking,
      });
    }

    if (events.length === 0) {
      return { processed: 0 };
    }

    if (closedAttendanceToPersist.length > 0) {
      await upsertAttendanceToPostgresTable(closedAttendanceToPersist);
    }
    if (eodReportsToPersist.length > 0) {
      await upsertEodReportsToPostgresTable(eodReportsToPersist);
    }
    if (shiftedTasksToPersist.length > 0) {
      await upsertTasksToPostgresTable(shiftedTasksToPersist);
    }

    const updatedState: AppState = {
      ...baseState,
      users: publicUsers,
      attendance: nextAttendance,
      tasks: nextTasks,
      eodReports: nextEodReports,
      audit: nextAudit.slice(0, 5000),
      sessionUserId: null,
    };

    await db
      .insert(schema.portalState)
      .values({ id: PORTAL_STATE_ID, data: updatedState })
      .onConflictDoUpdate({
        target: schema.portalState.id,
        set: { data: updatedState, updatedAt: new Date() },
      });

    // Notify reporting admins & super admins + disconnect employee's open browser session cleanly
    const superAdminIds = publicUsers
      .filter((u) => u.active && u.role === "super_admin")
      .map((u) => u.id);

    for (const ev of events) {
      const reportingAdminIds = getUserReportingAdminIds(ev.emp);
      const inLabel = formatTimeInZone(ev.record.punchIn, portalTz);
      const outLabel = formatTimeInZone(ev.record.punchOut, portalTz);
      const durationLabel = formatShiftDurationLabel(
        ev.record.punchIn,
        ev.record.punchOut,
        ev.record.hours,
      );

      const eodStatusLabel = ev.stillWorking ? "Still working" : "Submitted with completed tasks";
      const message = ev.stillWorking
        ? `${ev.emp.fullName} was auto-logged out at ${outLabel} (${durationLabel}). No tasks completed — all ${ev.shiftedCount} task(s) shifted to ${ev.nextWorkingDay}; today's EOD marked "Still working".`
        : `${ev.emp.fullName} was auto-logged out at ${outLabel} (${durationLabel}). EOD submitted with ${ev.completedCount} completed task(s); ${ev.shiftedCount} pending task(s) shifted to ${ev.nextWorkingDay}.`;

      try {
        await notifyLeadership({
          actorUser: ev.emp,
          eventType: "auto_logout",
          title: `Auto Logged Out: ${ev.emp.fullName}`,
          message,
          link: "/eod",
          extraRecipientIds: reportingAdminIds,
          emailSubject: `[Workpulse] Auto Logged Out — ${ev.emp.fullName} (${outLabel})`,
          emailText: [
            `Automatic Shift Logout & EOD Summary`,
            ``,
            `Employee: ${ev.emp.fullName} (${ev.emp.designation || ev.emp.role} · ${ev.emp.department})`,
            `Shift Date: ${ev.record.date}`,
            `Shift Window: ${inLabel} → ${outLabel} (${durationLabel})`,
            `EOD Status: ${eodStatusLabel}`,
            `Completed Tasks/Proofs: ${ev.completedCount}`,
            `Pending Tasks Shifted to ${ev.nextWorkingDay}: ${ev.shiftedCount}`,
            ``,
            `Worked On: ${ev.eod.worked}`,
            `Completed: ${ev.eod.completed}`,
          ].join("\n"),
          teamsText: `**${ev.emp.fullName}** (${ev.emp.department}) was auto-logged out at **${outLabel}** (${inLabel} → ${outLabel} · **${durationLabel}**). EOD: **${eodStatusLabel}** · ${ev.shiftedCount} task(s) shifted to **${ev.nextWorkingDay}**.`,
        });
      } catch (notifyErr) {
        console.error("[Workpulse AutoLogout] Leadership notify error:", notifyErr);
      }

      try {
        const updateTargets = Array.from(
          new Set([ev.emp.id, ...reportingAdminIds, ...superAdminIds]),
        );
        publishToUsers(updateTargets, "portal:updated", {
          actorId: "system",
          areas: ["attendance", "tasks", "eod"],
        });
        publishToUsers([ev.emp.id], "shift:auto-logged-out", {
          userId: ev.emp.id,
          date: ev.record.date,
          punchOut: ev.record.punchOut,
          eodStatus: ev.eod.status ?? "submitted",
          completedCount: ev.completedCount,
          shiftedCount: ev.shiftedCount,
          nextWorkingDay: ev.nextWorkingDay,
        });
      } catch {
        /* ignore SSE dispatch errors */
      }
    }

    return { processed: events.length };
  } catch (err) {
    console.error("[Workpulse AutoLogout] Sweep error:", err);
    return { processed: 0 };
  } finally {
    tracker.running = false;
  }
}
