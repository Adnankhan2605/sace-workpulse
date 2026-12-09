import * as React from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill } from "@/components/portal-ui";
import {
  buildEodPrefillFromTasks,
  getTodaysAssignedTasks,
  getTodaysCompletedTasks,
} from "@/lib/eod-helpers";
import { fmtTime, getRecordActualHours, hoursLabel } from "@/lib/format";
import {
  formatMinutesDuration,
  getEffectiveLogoutConstraint,
  isFixedShiftEnabled,
} from "@/lib/geofence";
import { dateKey, isoNow, newId, useApp } from "@/lib/store";
import {
  formatTaskStatusLabel,
  isTaskCompletedStatus,
  isTaskWaitingForApprovalStatus,
  type EodReport,
} from "@/lib/types";

export interface EodLogoutDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "logout" | "write" | "edit";
  reportToEdit?: EodReport | null;
  initialDate?: string | null;
  onDone?: () => void | Promise<void>;
}

export function EodLogoutDialog({
  open,
  onOpenChange,
  mode = "logout",
  reportToEdit = null,
  initialDate = null,
  onDone,
}: EodLogoutDialogProps) {
  const { me, state, activePunchIn, punchOutWithEod, submitEodReport, log } = useApp();
  const todayKey = dateKey(new Date());
  const yesterdayKey = React.useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return dateKey(d);
  }, []);

  const [selectedDate, setSelectedDate] = React.useState<string>(
    reportToEdit?.date ?? initialDate ?? todayKey,
  );

  React.useEffect(() => {
    if (!open) return;
    if (reportToEdit?.date) {
      setSelectedDate(reportToEdit.date);
    } else if (initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)) {
      setSelectedDate(initialDate);
    } else {
      setSelectedDate(todayKey);
    }
  }, [open, reportToEdit?.date, initialDate, todayKey]);

  const targetDate =
    mode === "logout" ? todayKey : (reportToEdit?.date ?? (selectedDate || todayKey));

  // Detect any previous shift dates where the user punched in but hasn't submitted an EOD report yet
  const missingPriorDates = React.useMemo(() => {
    if (!me) return [];
    const submittedDates = new Set(
      state.eodReports
        .filter(
          (r) =>
            r.userId === me.id &&
            r.autoLoggedOut !== true &&
            r.status !== "still_working" &&
            Boolean((r.worked && r.worked.trim()) || (r.completed && r.completed.trim())),
        )
        .map((r) => r.date),
    );
    const dates = new Set<string>();
    for (const a of state.attendance) {
      if (a.userId !== me.id) continue;
      const pIn = a.punchIn ?? a.punch_in_time ?? null;
      if (!pIn) continue;
      if (
        a.status === "week_off" ||
        a.status === "leave" ||
        a.status === "holiday" ||
        a.status === "absent"
      ) {
        continue;
      }
      const effDate =
        a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : dateKey(new Date(pIn));
      if (effDate && effDate < todayKey && !submittedDates.has(effDate)) {
        dates.add(effDate);
      }
    }
    return Array.from(dates)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 6);
  }, [me, state.attendance, state.eodReports, todayKey]);

  const existingEod = React.useMemo(
    () =>
      reportToEdit ??
      (me ? state.eodReports.find((r) => r.userId === me.id && r.date === targetDate) : undefined),
    [reportToEdit, state.eodReports, me, targetDate],
  );

  const isPlaceholderExistingEod = Boolean(
    existingEod && (existingEod.autoLoggedOut || existingEod.status === "still_working"),
  );

  // Look up attendance record for the selected targetDate
  const targetAttendance = React.useMemo(() => {
    if (!me) return undefined;
    if (
      targetDate === todayKey &&
      activePunchIn?.record &&
      activePunchIn.record.userId === me.id &&
      activePunchIn.record.punchIn &&
      !activePunchIn.record.punchOut
    ) {
      return activePunchIn.record;
    }
    return (
      state.attendance.find((a) => {
        if (a.userId !== me.id || a.status === "week_off") return false;
        const pIn = a.punchIn ?? a.punch_in_time ?? null;
        const pInKey = pIn ? dateKey(new Date(pIn)) : null;
        return (a.date === targetDate || pInKey === targetDate) && Boolean(pIn) && !a.punchOut;
      }) ??
      state.attendance.find((a) => {
        if (a.userId !== me.id) return false;
        const pIn = a.punchIn ?? a.punch_in_time ?? null;
        const pInKey = pIn ? dateKey(new Date(pIn)) : null;
        return a.date === targetDate || pInKey === targetDate;
      })
    );
  }, [me, activePunchIn, state.attendance, targetDate, todayKey]);

  const isActivelyPunchedIn = Boolean(
    targetDate === todayKey &&
    targetAttendance &&
    targetAttendance.status !== "week_off" &&
    targetAttendance.punchIn &&
    !targetAttendance.punchOut,
  );

  const completedToday = React.useMemo(
    () => getTodaysCompletedTasks(state.tasks, me?.id, targetDate),
    [state.tasks, me?.id, targetDate],
  );

  const assignedToday = React.useMemo(
    () => getTodaysAssignedTasks(state.tasks, me?.id, targetDate),
    [state.tasks, me?.id, targetDate],
  );

  const prefill = React.useMemo(
    () => buildEodPrefillFromTasks(completedToday, targetDate),
    [completedToday, targetDate],
  );

  const computedHours = React.useMemo(() => {
    if (targetAttendance?.punchIn) {
      const hrs = getRecordActualHours(targetAttendance);
      if (Number.isFinite(hrs) && hrs > 0) {
        return Math.min(16, Math.max(0.5, Math.round(hrs * 10) / 10));
      }
    }
    return 9;
  }, [targetAttendance]);

  const [worked, setWorked] = React.useState("");
  const [completed, setCompleted] = React.useState("");
  const [blockers, setBlockers] = React.useState("");
  const [hours, setHours] = React.useState<string>("");
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    if (existingEod && !isPlaceholderExistingEod) {
      setWorked(existingEod.worked ?? prefill.workedText ?? "");
      setCompleted(existingEod.completed ?? prefill.completedText ?? "");
      setBlockers(existingEod.blockers ?? "");
      setHours(existingEod.hours !== undefined ? String(existingEod.hours) : String(computedHours));
    } else {
      setWorked(prefill.workedText ?? "");
      setCompleted(prefill.completedText ?? "");
      setBlockers("");
      setHours(String(computedHours));
    }
  }, [
    open,
    targetDate,
    existingEod,
    isPlaceholderExistingEod,
    prefill.workedText,
    prefill.completedText,
    computedHours,
  ]);

  if (!me) return null;

  const shouldPunchOutOnSubmit = mode === "logout" && isActivelyPunchedIn;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanWorked = worked.trim();
    const cleanCompleted = completed.trim();
    if (!cleanWorked || !cleanCompleted) {
      toast.error(`Please fill in what you worked on and what you completed on ${targetDate}.`);
      return;
    }

    const numericHours = Number(hours);
    const resolvedHours =
      Number.isFinite(numericHours) && numericHours > 0 ? numericHours : computedHours;

    const eodPayload: EodReport = {
      id: existingEod?.id ?? newId(),
      userId: me.id,
      date: targetDate,
      worked: cleanWorked,
      completed: cleanCompleted,
      blockers: blockers.trim() || "None",
      hours: resolvedHours,
      taskIds: completedToday.map((t) => t.id),
      submittedAt: isoNow(),
      status: "submitted",
      autoLoggedOut: false,
    };

    setSubmitting(true);
    try {
      if (shouldPunchOutOnSubmit) {
        const res = await punchOutWithEod({
          clientDateKey: todayKey,
          eodReport: eodPayload,
        });
        if (!res.ok) {
          toast.error(res.error || "Unable to record punch-out. Please try again.");
          return;
        }
        log("Punched out & EOD submitted", `${targetDate} (${resolvedHours}h)`);
        toast.success("EOD report submitted & shift punched out!");
      } else {
        const res = await submitEodReport({
          id: eodPayload.id,
          date: targetDate,
          worked: cleanWorked,
          completed: cleanCompleted,
          tasksStatus: cleanCompleted,
          blockers: blockers.trim() || "None",
          hours: resolvedHours,
          taskIds: completedToday.map((t) => t.id),
        });
        if (!res.ok) {
          toast.error(res.error || "Unable to save EOD report to database. Please try again.");
          return;
        }
        log(mode === "edit" ? "EOD updated" : "EOD submitted", `${targetDate} (${resolvedHours}h)`);
        toast.success(
          mode === "edit"
            ? `EOD report for ${targetDate} updated!`
            : `EOD report for ${targetDate} submitted!`,
        );
      }

      onOpenChange(false);
      await onDone?.();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
              <ClipboardCheck className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle className="text-lg">
                {shouldPunchOutOnSubmit
                  ? "Submit EOD Report & Punch Out"
                  : mode === "edit"
                    ? `Edit End-of-Day (EOD) Report (${targetDate})`
                    : targetDate < todayKey
                      ? `Write Previous Date EOD Report (${targetDate})`
                      : "Submit End-of-Day (EOD) Report"}
              </DialogTitle>
              <DialogDescription>
                {targetDate} · Summarize your work, completed deliverables, and blockers.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Date Picker for Write Mode (Today or Previous Dates) */}
          {mode === "write" && (
            <div className="rounded-xl border border-border bg-muted/40 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label
                  htmlFor="eod-report-date-picker"
                  className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5"
                >
                  <CalendarDays className="h-3.5 w-3.5 text-primary" />
                  Select Report Date (Today or Previous Date)
                </Label>
                {existingEod && !isPlaceholderExistingEod && (
                  <Badge
                    variant="outline"
                    className="border-amber-500/40 bg-amber-500/10 text-amber-800 text-[10px]"
                  >
                    Report already exists for {targetDate} (will update)
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="eod-report-date-picker"
                  type="date"
                  value={targetDate}
                  max={todayKey}
                  onChange={(e) => {
                    if (e.target.value) {
                      setSelectedDate(e.target.value);
                    }
                  }}
                  className="h-9 w-44 bg-background text-xs font-semibold"
                />
                <Button
                  type="button"
                  size="sm"
                  variant={targetDate === todayKey ? "default" : "outline"}
                  className="h-8 text-xs"
                  onClick={() => setSelectedDate(todayKey)}
                >
                  Today ({todayKey})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={targetDate === yesterdayKey ? "default" : "outline"}
                  className="h-8 text-xs"
                  onClick={() => setSelectedDate(yesterdayKey)}
                >
                  Yesterday ({yesterdayKey})
                </Button>
              </div>

              {missingPriorDates.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                    Missing EOD shifts:
                  </span>
                  {missingPriorDates.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setSelectedDate(d)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        targetDate === d
                          ? "border-[#5B00A3] bg-[#5B00A3] text-white"
                          : "border-amber-500/40 bg-amber-500/10 text-amber-900 hover:bg-amber-500/20"
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Verified Completed Tasks for Selected Date */}
          <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                Tasks Completed / Proof Submitted on {targetDate} ({completedToday.length} of{" "}
                {assignedToday.length})
              </p>
              <Link
                to="/tasks"
                onClick={() => onOpenChange(false)}
                className="text-xs text-primary hover:underline inline-flex items-center gap-1"
              >
                Go to Tasks <ExternalLink className="h-3 w-3" />
              </Link>
            </div>

            {completedToday.length === 0 ? (
              <div className="rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-xs text-warning flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  No tasks have proof submitted for {targetDate} yet. Attach proof on your completed
                  tasks or summarize your progress below.
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {completedToday.map((t) => {
                    const isWaiting = isTaskWaitingForApprovalStatus(t.status);
                    const isFinalDone = isTaskCompletedStatus(t.status);
                    return (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-card border border-border/70 px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-medium truncate">{t.title}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <StatusPill
                            value={
                              isWaiting
                                ? "waiting_for_approval"
                                : isFinalDone
                                  ? "completed"
                                  : t.status
                            }
                            label={formatTaskStatusLabel(t.status)}
                          />
                          <span className="text-[11px] text-muted-foreground font-medium">
                            {t.proofs.length} proof{t.proofs.length === 1 ? "" : "s"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {completedToday.some((t) => isTaskWaitingForApprovalStatus(t.status)) && (
                  <p className="text-[11px] text-purple-700 dark:text-purple-300">
                    Tasks marked <strong>Waiting for Approval</strong> are awaiting Admin / Super
                    Admin approval and are not counted as final Completed deliverables yet.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 rounded-xl border border-border bg-card/50 p-3 flex items-center gap-3">
              <Clock className="h-4 w-4 text-primary shrink-0" />
              <div className="text-xs space-y-0.5">
                <p className="text-muted-foreground">Shift Timestamp ({targetDate})</p>
                <p className="font-medium">
                  {targetAttendance?.punchIn
                    ? `Punched in at ${fmtTime(targetAttendance.punchIn)}`
                    : `No punch-in recorded for ${targetDate}`}
                  {targetAttendance?.punchOut
                    ? ` · Punched out at ${fmtTime(targetAttendance.punchOut)}`
                    : shouldPunchOutOnSubmit
                      ? " · Punch-out will be recorded now"
                      : ""}
                </p>
                {targetAttendance?.punchIn &&
                  (() => {
                    const isFlexibleShift = !isFixedShiftEnabled(
                      me,
                      state.companySettings ?? state.officeGeofence,
                    );
                    const lateMins = isFlexibleShift
                      ? 0
                      : getEffectiveLogoutConstraint(
                          targetAttendance,
                          state.officeGeofence,
                          undefined,
                          me,
                        ).lateMinutes;
                    const actualWorkedLabel = hoursLabel(getRecordActualHours(targetAttendance));
                    return (
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        Worked so far:{" "}
                        <strong className="text-foreground">{actualWorkedLabel}</strong> / 9h target
                        {isFlexibleShift ? (
                          <span className="ml-2 font-medium text-teal-600 dark:text-teal-400">
                            · Flexible Shift • 9h/day Target
                          </span>
                        ) : lateMins > 0 ? (
                          <span className="ml-2 font-semibold text-amber-700 dark:text-amber-300">
                            · Late by {formatMinutesDuration(lateMins)}
                          </span>
                        ) : null}
                      </p>
                    );
                  })()}
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Hours Logged</Label>
              <Input
                type="number"
                min={0.5}
                max={16}
                step={0.25}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs">
                What did you work on ({targetDate === todayKey ? "today" : targetDate})? *
              </Label>
              {prefill.workedText && worked !== prefill.workedText && (
                <button
                  type="button"
                  onClick={() => {
                    setWorked(prefill.workedText);
                    if (!completed.trim() && prefill.completedText) {
                      setCompleted(prefill.completedText);
                    }
                  }}
                  className="text-[11px] text-primary hover:underline"
                >
                  Auto-fill from tasks
                </button>
              )}
            </div>
            <Textarea
              rows={3}
              required
              value={worked}
              onChange={(e) => setWorked(e.target.value)}
              placeholder="List tasks, client calls, and key activities worked on today…"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">What did you complete? *</Label>
            <Textarea
              rows={3}
              required
              value={completed}
              onChange={(e) => setCompleted(e.target.value)}
              placeholder="Summarize completed deliverables and outcomes achieved…"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Blockers / Escalations</Label>
            <Textarea
              rows={2}
              value={blockers}
              onChange={(e) => setBlockers(e.target.value)}
              placeholder="Dependencies, approvals needed, or 'None'"
            />
          </div>

          <DialogFooter className="gap-2 sm:justify-between pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting} className="gap-1.5">
              <Send className="h-4 w-4" />
              {submitting
                ? "Submitting…"
                : shouldPunchOutOnSubmit
                  ? "Submit EOD & Punch Out"
                  : mode === "edit"
                    ? "Save Changes"
                    : "Submit EOD Report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
