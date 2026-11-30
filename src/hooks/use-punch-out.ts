import * as React from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useApp, dateKey } from "@/lib/store";
import { isMonthlyReviewDayToday } from "@/lib/cadence";
import { getTodaysAssignedTasks, getTodaysCompletedTasks } from "@/lib/eod-helpers";
import {
  formatMinutesDuration,
  getEffectiveLogoutConstraint,
  type LogoutConstraint,
} from "@/lib/geofence";
import { fmtTime } from "@/lib/format";

export const PUNCH_OUT_TASK_PROOF_ERROR =
  "Submit today's task proof/update and write your daily EOD report before punching out.";

/**
 * Unified punch-out validation hook used across Header, Sidebar Logout,
 * Member Dashboard, and Attendance Hub so every trigger enforces identical
 * late shift carry-over, task-completion/proof, EOD report, and monthly-review gates.
 */
export function usePunchOutGuard(onOpenEod: () => void) {
  const { state, me, activePunchIn } = useApp();
  const navigate = useNavigate();
  const todayKey = dateKey(new Date());
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const record =
    activePunchIn?.record ??
    state.attendance.find((a) => a.userId === me?.id && a.date === todayKey) ??
    state.attendance.find(
      (a) => a.userId === me?.id && Boolean(a.punchIn) && !a.punchOut && a.status !== "week_off",
    );
  const isPunchedIn = !!(record?.punchIn && !record?.punchOut);
  const isPunchedOut = !!(record?.punchIn && record?.punchOut);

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

  const hasEodToday = React.useMemo(
    () =>
      state.eodReports.some(
        (r) =>
          r.userId === me?.id &&
          r.date === todayKey &&
          r.worked.trim().length >= 2 &&
          r.completed.trim().length >= 2,
      ),
    [state.eodReports, me?.id, todayKey],
  );

  const logoutConstraint: LogoutConstraint = React.useMemo(
    () => getEffectiveLogoutConstraint(record, state.officeGeofence, nowMs),
    [record, state.officeGeofence, nowMs],
  );

  const isSuperAdmin = me?.role === "super_admin";
  const canPunchOutByTasks =
    isSuperAdmin || completedToday.length > 0 || assignedToday.length === 0;
  const canPunchOut = canPunchOutByTasks && !logoutConstraint.blocked;

  const handlePunchOutClick = React.useCallback(() => {
    if (!me) return false;

    const liveConstraint = getEffectiveLogoutConstraint(record, state.officeGeofence, Date.now());
    if (liveConstraint.blocked && liveConstraint.requiredLogoutAt) {
      const remainingMins = Math.max(1, Math.ceil(liveConstraint.remainingMs / 60_000));
      toast.error(
        `Late arrival carry-over (+${formatMinutesDuration(liveConstraint.lateMinutes)}): Your logout time is shifted to ${fmtTime(liveConstraint.requiredLogoutAt)}. You can punch out in ${formatMinutesDuration(remainingMins)}.`,
      );
      return false;
    }

    const now = new Date();
    const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const isReviewDay = isMonthlyReviewDayToday(state.holidays || []);
    const hasSubmittedReview = (state.monthlyReviews || []).some(
      (r) => r.userId === me.id && r.monthKey === currentMonthKey,
    );

    if (isReviewDay && !hasSubmittedReview) {
      toast.error(
        "Monthly Review Required: You must submit your Monthly Review & Reflection for this month before punching out today!",
      );
      void navigate({ to: "/reviews" });
      return false;
    }

    onOpenEod();
    return true;
  }, [me, record, state.officeGeofence, state.holidays, state.monthlyReviews, navigate, onOpenEod]);

  return {
    isPunchedIn,
    isPunchedOut,
    isSuperAdmin,
    isAdminOrSuperAdmin: isSuperAdmin,
    canPunchOut,
    canPunchOutByTasks,
    hasEodToday,
    assignedTodayCount: assignedToday.length,
    logoutConstraint,
    completedToday,
    completedTodayCount: completedToday.length,
    handlePunchOutClick,
  };
}
