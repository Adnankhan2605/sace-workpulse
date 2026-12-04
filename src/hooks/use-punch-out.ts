import * as React from "react";
import { toast } from "sonner";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "@/lib/eod-helpers";
import { fmtTime } from "@/lib/format";
import {
  formatMinutesDuration,
  getEffectiveLogoutConstraint,
  type LogoutConstraint,
} from "@/lib/geofence";
import { dateKey, useApp } from "@/lib/store";
import type { AttendanceRecord } from "@/lib/types";

export interface PunchOutGuardState {
  todayRecord: AttendanceRecord | undefined;
  isPunchedIn: boolean;
  isPunchedOut: boolean;
  canPunchOut: boolean;
  canPunchOutByTasks: boolean;
  logoutConstraint: LogoutConstraint;
  handlePunchOutClick: () => void;
}

/**
 * Shared hook that evaluates whether the current user has an active open shift today,
 * enforces any late-arrival carryover logout constraint, and opens the EOD & Punch-Out dialog.
 * Always prioritizes an open shift (`!a.punchOut`) on today's date so refreshing the tab
 * never misidentifies an active session as closed.
 */
export function usePunchOutGuard(onOpenEod?: () => void): PunchOutGuardState {
  const { me, state, activePunchIn } = useApp();
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const todayKey = dateKey(new Date(nowMs));

  // Prioritize any active open shift record (!a.punchOut) for today before falling back to a closed record
  const todayRecord = React.useMemo<AttendanceRecord | undefined>(() => {
    if (!me) return undefined;
    if (
      activePunchIn?.record &&
      activePunchIn.record.userId === me.id &&
      activePunchIn.record.punchIn &&
      !activePunchIn.record.punchOut
    ) {
      return activePunchIn.record;
    }
    const openToday = state.attendance.find(
      (a) =>
        a.userId === me.id &&
        a.date === todayKey &&
        Boolean(a.punchIn) &&
        !a.punchOut &&
        a.status !== "week_off",
    );
    if (openToday) return openToday;

    const anyOpen = state.attendance
      .filter(
        (a) => a.userId === me.id && Boolean(a.punchIn) && !a.punchOut && a.status !== "week_off",
      )
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
    if (anyOpen) return anyOpen;

    return state.attendance.find((a) => a.userId === me.id && a.date === todayKey);
  }, [me, activePunchIn, state.attendance, todayKey]);

  const isPunchedIn = Boolean(
    (todayRecord &&
      todayRecord.status !== "week_off" &&
      todayRecord.punchIn &&
      !todayRecord.punchOut) ||
    (activePunchIn && (activePunchIn.punchIn || activePunchIn.punch_in_time)),
  );

  const isPunchedOut = Boolean(!isPunchedIn && todayRecord?.punchIn && todayRecord?.punchOut);

  React.useEffect(() => {
    if (!isPunchedIn) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [isPunchedIn]);

  const completedToday = React.useMemo(
    () => getTodaysCompletedTasks(state.tasks, me?.id, todayKey),
    [state.tasks, me?.id, todayKey],
  );

  const assignedToday = React.useMemo(
    () => getTodaysAssignedTasks(state.tasks, me?.id, todayKey),
    [state.tasks, me?.id, todayKey],
  );

  const canPunchOutByTasks = assignedToday.length === 0 || completedToday.length > 0;

  const logoutConstraint = React.useMemo(
    () => getEffectiveLogoutConstraint(todayRecord, state.officeGeofence, nowMs),
    [todayRecord, state.officeGeofence, nowMs],
  );

  const canPunchOut = isPunchedIn && canPunchOutByTasks && !logoutConstraint.blocked;

  const handlePunchOutClick = React.useCallback(() => {
    if (logoutConstraint.blocked && logoutConstraint.requiredLogoutAt) {
      const remMins = Math.max(1, Math.ceil(logoutConstraint.remainingMs / 60_000));
      toast.error(
        `Late shift carryover (+${formatMinutesDuration(logoutConstraint.lateMinutes)}): You can punch out at ${fmtTime(logoutConstraint.requiredLogoutAt)} (${formatMinutesDuration(remMins)} remaining).`,
      );
      return;
    }
    onOpenEod?.();
  }, [logoutConstraint, onOpenEod]);

  return {
    todayRecord,
    isPunchedIn,
    isPunchedOut,
    canPunchOut,
    canPunchOutByTasks,
    logoutConstraint,
    handlePunchOutClick,
  };
}
