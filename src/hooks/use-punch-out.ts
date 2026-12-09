import * as React from "react";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "@/lib/eod-helpers";
import { getEffectiveLogoutConstraint, type LogoutConstraint } from "@/lib/geofence";
import { dateKey, useApp } from "@/lib/store";
import type { AttendanceRecord, PendingPreviousEod } from "@/lib/types";

export interface PunchOutGuardState {
  todayRecord: AttendanceRecord | undefined;
  isPunchedIn: boolean;
  isPunchedOut: boolean;
  canPunchOut: boolean;
  canPunchOutByTasks: boolean;
  logoutConstraint: LogoutConstraint;
  pendingPreviousEod: PendingPreviousEod;
  handlePunchOutClick: () => void;
}

/**
 * Shared hook that evaluates whether the current user has an active open shift today,
 * computes informational late-by timing, and immediately opens the EOD & Punch-Out dialog
 * without blocking early or late punch-outs.
 * Always prioritizes an open shift (`!a.punchOut`) on today's date so refreshing the tab
 * never misidentifies an active session as closed.
 */
export function usePunchOutGuard(onOpenEod?: () => void): PunchOutGuardState {
  const { me, state, activePunchIn, pendingPreviousEod } = useApp();
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const todayKey = dateKey(new Date(nowMs));

  // Prioritize any active open shift record (!a.punchOut) for today before falling back to a closed record
  const todayRecord = React.useMemo<AttendanceRecord | undefined>(() => {
    if (!me) return undefined;
    const activeRec = activePunchIn?.record;
    const activeRecPunchIn =
      activeRec?.punchIn ??
      activeRec?.punch_in_time ??
      activePunchIn?.punchIn ??
      activePunchIn?.punch_in_time ??
      null;
    const activeRecPunchOut = activeRec?.punchOut ?? activeRec?.punch_out_time ?? null;
    const activeRecDate =
      activeRec?.date ||
      activePunchIn?.date ||
      (activeRecPunchIn ? dateKey(new Date(activeRecPunchIn)) : null);

    if (
      activeRec &&
      activeRec.userId === me.id &&
      activeRecPunchIn &&
      !activeRecPunchOut &&
      activeRecDate === todayKey
    ) {
      return {
        ...activeRec,
        punchIn: activeRecPunchIn,
        punchOut: null,
        punch_in_time: activeRecPunchIn,
        punch_out_time: null,
      };
    }

    const openToday = state.attendance.find((a) => {
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pOut = a.punchOut ?? a.punch_out_time ?? null;
      const pInKey = pIn ? dateKey(new Date(pIn)) : null;
      return (
        a.userId === me.id &&
        (a.date === todayKey || pInKey === todayKey) &&
        Boolean(pIn) &&
        !pOut &&
        a.status !== "week_off"
      );
    });
    if (openToday) {
      const pIn = openToday.punchIn ?? openToday.punch_in_time ?? null;
      return {
        ...openToday,
        punchIn: pIn,
        punchOut: null,
        punch_in_time: pIn,
        punch_out_time: null,
      };
    }

    const closedToday = state.attendance.find((a) => {
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      const pInKey = pIn ? dateKey(new Date(pIn)) : null;
      return a.userId === me.id && (a.date === todayKey || pInKey === todayKey);
    });
    if (closedToday) {
      return {
        ...closedToday,
        punchIn: closedToday.punchIn ?? closedToday.punch_in_time ?? null,
        punchOut: closedToday.punchOut ?? closedToday.punch_out_time ?? null,
        punch_in_time: closedToday.punchIn ?? closedToday.punch_in_time ?? null,
        punch_out_time: closedToday.punchOut ?? closedToday.punch_out_time ?? null,
      };
    }
    return undefined;
  }, [me, activePunchIn, state.attendance, todayKey]);

  const isPunchedIn = Boolean(
    (todayRecord &&
      todayRecord.status !== "week_off" &&
      (todayRecord.punchIn ?? todayRecord.punch_in_time) &&
      !(todayRecord.punchOut ?? todayRecord.punch_out_time)) ||
    (activePunchIn && (activePunchIn.punchIn || activePunchIn.punch_in_time)),
  );

  const isPunchedOut = Boolean(
    !isPunchedIn &&
    (todayRecord?.punchIn ?? todayRecord?.punch_in_time) &&
    (todayRecord?.punchOut ?? todayRecord?.punch_out_time),
  );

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
    () =>
      getEffectiveLogoutConstraint(todayRecord, state.officeGeofence, nowMs, {
        shiftStartTime: me?.shiftStartTime,
        shiftEndTime: me?.shiftEndTime,
        fixedShift: me?.fixedShift,
        fixedShiftEnabled: me?.fixedShiftEnabled,
      }),
    [
      todayRecord,
      state.officeGeofence,
      nowMs,
      me?.shiftStartTime,
      me?.shiftEndTime,
      me?.fixedShift,
      me?.fixedShiftEnabled,
    ],
  );

  // Punch-out is never blocked by late arrival or shift duration timers
  const canPunchOut = isPunchedIn;

  const handlePunchOutClick = React.useCallback(() => {
    onOpenEod?.();
  }, [onOpenEod]);

  return {
    todayRecord,
    isPunchedIn,
    isPunchedOut,
    canPunchOut,
    canPunchOutByTasks,
    logoutConstraint,
    pendingPreviousEod,
    handlePunchOutClick,
  };
}
