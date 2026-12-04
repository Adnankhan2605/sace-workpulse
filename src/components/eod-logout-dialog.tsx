import * as React from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  Send,
} from "lucide-react";
import { toast } from "sonner";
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
import {
  buildEodPrefillFromTasks,
  getTodaysAssignedTasks,
  getTodaysCompletedTasks,
} from "@/lib/eod-helpers";
import { fmtTime, getRecordActualHours } from "@/lib/format";
import { dateKey, isoNow, newId, useApp } from "@/lib/store";
import type { EodReport } from "@/lib/types";

export interface EodLogoutDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "logout" | "write" | "edit";
  reportToEdit?: EodReport | null;
  onDone?: () => void | Promise<void>;
}

export function EodLogoutDialog({
  open,
  onOpenChange,
  mode = "logout",
  reportToEdit = null,
  onDone,
}: EodLogoutDialogProps) {
  const { me, state, activePunchIn, update, punchOutWithEod, log } = useApp();
  const todayKey = dateKey(new Date());
  const targetDate = reportToEdit?.date ?? todayKey;

  const existingEod = React.useMemo(
    () =>
      reportToEdit ??
      (me ? state.eodReports.find((r) => r.userId === me.id && r.date === targetDate) : undefined),
    [reportToEdit, state.eodReports, me, targetDate],
  );

  // Prioritize active open shift so a user who punched in can always punch out cleanly
  const todayAttendance = React.useMemo(() => {
    if (!me) return undefined;
    if (
      activePunchIn?.record &&
      activePunchIn.record.userId === me.id &&
      activePunchIn.record.punchIn &&
      !activePunchIn.record.punchOut
    ) {
      return activePunchIn.record;
    }
    return (
      state.attendance.find(
        (a) =>
          a.userId === me.id &&
          a.date === todayKey &&
          Boolean(a.punchIn) &&
          !a.punchOut &&
          a.status !== "week_off",
      ) ?? state.attendance.find((a) => a.userId === me.id && a.date === todayKey)
    );
  }, [me, activePunchIn, state.attendance, todayKey]);

  const isActivelyPunchedIn = Boolean(
    todayAttendance &&
    todayAttendance.status !== "week_off" &&
    todayAttendance.punchIn &&
    !todayAttendance.punchOut,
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
    if (todayAttendance?.punchIn) {
      const hrs = getRecordActualHours(todayAttendance);
      return Math.min(16, Math.max(0.5, Math.round(hrs * 10) / 10));
    }
    return 9;
  }, [todayAttendance]);

  const [worked, setWorked] = React.useState("");
  const [completed, setCompleted] = React.useState("");
  const [blockers, setBlockers] = React.useState("");
  const [hours, setHours] = React.useState<string>("");
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setWorked(existingEod?.worked ?? prefill.workedText ?? "");
    setCompleted(existingEod?.completed ?? prefill.completedText ?? "");
    setBlockers(existingEod?.blockers ?? "");
    setHours(existingEod?.hours !== undefined ? String(existingEod.hours) : String(computedHours));
  }, [open, existingEod, prefill.workedText, prefill.completedText, computedHours]);

  if (!me) return null;

  const shouldPunchOutOnSubmit = mode === "logout" && isActivelyPunchedIn;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanWorked = worked.trim();
    const cleanCompleted = completed.trim();
    if (!cleanWorked || !cleanCompleted) {
      toast.error("Please fill in what you worked on and what you completed today.");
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
        update((d) => {
          const idx = d.eodReports.findIndex(
            (r) =>
              r.id === eodPayload.id ||
              (r.userId === eodPayload.userId && r.date === eodPayload.date),
          );
          if (idx >= 0) {
            d.eodReports[idx] = eodPayload;
          } else {
            d.eodReports.unshift(eodPayload);
          }
        });
        log(mode === "edit" ? "EOD updated" : "EOD submitted", `${targetDate} (${resolvedHours}h)`);
        toast.success(mode === "edit" ? "EOD report updated!" : "EOD report submitted!");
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
                    ? "Edit End-of-Day (EOD) Report"
                    : "Submit End-of-Day (EOD) Report"}
              </DialogTitle>
              <DialogDescription>
                {targetDate} · Summarize your work, completed deliverables, and blockers.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Verified Completed Tasks Today */}
          <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                Tasks Completed / Proof Submitted ({completedToday.length} of {assignedToday.length}
                )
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
              <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                {completedToday.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-card border border-border/70 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium truncate">{t.title}</span>
                    <span className="text-[11px] text-success font-medium shrink-0">
                      {t.proofs.length} proof{t.proofs.length === 1 ? "" : "s"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 rounded-xl border border-border bg-card/50 p-3 flex items-center gap-3">
              <Clock className="h-4 w-4 text-primary shrink-0" />
              <div className="text-xs">
                <p className="text-muted-foreground">Shift Timestamp</p>
                <p className="font-medium">
                  {todayAttendance?.punchIn
                    ? `Punched in at ${fmtTime(todayAttendance.punchIn)}`
                    : "No active punch-in recorded"}
                  {todayAttendance?.punchOut
                    ? ` · Punched out at ${fmtTime(todayAttendance.punchOut)}`
                    : shouldPunchOutOnSubmit
                      ? " · Punch-out will be recorded now"
                      : ""}
                </p>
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
              <Label className="text-xs">What did you work on today? *</Label>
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
