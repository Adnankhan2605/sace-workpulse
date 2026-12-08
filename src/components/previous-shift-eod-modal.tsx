import * as React from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Lock,
  Sparkles,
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
import {
  buildEodPrefillFromTasks,
  getTodaysAssignedTasks,
  getTodaysCompletedTasks,
} from "@/lib/eod-helpers";
import { fmtTime } from "@/lib/format";
import { useApp } from "@/lib/store";
import {
  formatTaskStatusLabel,
  isTaskCompletedStatus,
  isTaskWaitingForApprovalStatus,
} from "@/lib/types";

export function PreviousShiftEodModal() {
  const {
    me,
    state,
    pendingPreviousEod,
    previousEodModalOpen,
    previousEodTriggerReason,
    submitEodReport,
  } = useApp();

  const missingDate = pendingPreviousEod.missingDate ?? "";
  const isOpen = Boolean(
    me &&
    me.role !== "super_admin" &&
    pendingPreviousEod.required &&
    missingDate &&
    (previousEodModalOpen || pendingPreviousEod.required),
  );

  const existingPlaceholderEod = React.useMemo(() => {
    if (!me || !missingDate) return undefined;
    return state.eodReports.find((r) => r.userId === me.id && r.date === missingDate);
  }, [state.eodReports, me, missingDate]);

  const completedTasksOnShift = React.useMemo(
    () => (missingDate ? getTodaysCompletedTasks(state.tasks, me?.id, missingDate) : []),
    [state.tasks, me?.id, missingDate],
  );

  const assignedTasksOnShift = React.useMemo(
    () => (missingDate ? getTodaysAssignedTasks(state.tasks, me?.id, missingDate) : []),
    [state.tasks, me?.id, missingDate],
  );

  const referenceTasks = React.useMemo(() => {
    const map = new Map<string, (typeof state.tasks)[number]>();
    for (const t of assignedTasksOnShift) map.set(t.id, t);
    for (const t of completedTasksOnShift) map.set(t.id, t);
    return Array.from(map.values());
  }, [assignedTasksOnShift, completedTasksOnShift, state]);

  const defaultHours = React.useMemo(() => {
    if (
      typeof pendingPreviousEod.hours === "number" &&
      Number.isFinite(pendingPreviousEod.hours) &&
      pendingPreviousEod.hours > 0
    ) {
      return Number(pendingPreviousEod.hours.toFixed(1));
    }
    if (pendingPreviousEod.punchInTime && pendingPreviousEod.punchOutTime) {
      const diffHrs =
        (new Date(pendingPreviousEod.punchOutTime).getTime() -
          new Date(pendingPreviousEod.punchInTime).getTime()) /
        3_600_000;
      if (Number.isFinite(diffHrs) && diffHrs > 0) {
        return Number(Math.min(16, Math.max(0.5, diffHrs)).toFixed(1));
      }
    }
    return 8;
  }, [pendingPreviousEod.hours, pendingPreviousEod.punchInTime, pendingPreviousEod.punchOutTime]);

  const [worked, setWorked] = React.useState("");
  const [tasksStatus, setTasksStatus] = React.useState("");
  const [blockers, setBlockers] = React.useState("");
  const [hours, setHours] = React.useState<number>(8);
  const [showReferenceTasks, setShowReferenceTasks] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const seededDateRef = React.useRef<string>("");

  React.useEffect(() => {
    if (!isOpen || !missingDate) return;
    if (seededDateRef.current === missingDate) return;
    seededDateRef.current = missingDate;

    setHours(defaultHours);
    if (completedTasksOnShift.length > 0) {
      const auto = buildEodPrefillFromTasks(completedTasksOnShift, missingDate);
      setWorked(auto.workedText);
      setTasksStatus(auto.completedText);
      setBlockers("");
    } else if (referenceTasks.length > 0) {
      const lines = referenceTasks.map((t) => `• ${t.title} (${formatTaskStatusLabel(t.status)})`);
      setWorked(
        `Worked on ${referenceTasks.length} scheduled task(s) during the ${missingDate} shift.`,
      );
      setTasksStatus(lines.join("\n"));
      setBlockers("");
    } else {
      setWorked("");
      setTasksStatus("");
      setBlockers("");
    }
  }, [isOpen, missingDate, defaultHours, completedTasksOnShift, referenceTasks]);

  if (!isOpen || !me || !missingDate) return null;

  const handleAutoFillFromTasks = () => {
    if (completedTasksOnShift.length > 0) {
      const auto = buildEodPrefillFromTasks(completedTasksOnShift, missingDate);
      setWorked(auto.workedText);
      setTasksStatus(auto.completedText);
      toast.success(
        `Auto-filled from ${completedTasksOnShift.length} completed task(s) on ${missingDate}.`,
      );
      return;
    }
    if (referenceTasks.length > 0) {
      const lines = referenceTasks.map((t) => `• ${t.title} — ${formatTaskStatusLabel(t.status)}`);
      setWorked(`Worked on ${referenceTasks.length} assigned task(s) for ${missingDate}.`);
      setTasksStatus(lines.join("\n"));
      toast.success(`Auto-filled from ${referenceTasks.length} task(s) on ${missingDate}.`);
      return;
    }
    toast.info(`No tasks were recorded for ${missingDate} to auto-fill.`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleanWorked = worked.trim();
    const cleanTasksStatus = tasksStatus.trim();
    const cleanBlockers = blockers.trim();

    if (!cleanWorked && !cleanTasksStatus) {
      toast.error(
        `Please fill in your Work Completed / Summary and Tasks Status for ${missingDate}.`,
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitEodReport({
        id: existingPlaceholderEod?.id,
        date: missingDate,
        worked: cleanWorked || cleanTasksStatus,
        completed: cleanTasksStatus || cleanWorked,
        tasksStatus: cleanTasksStatus || cleanWorked,
        blockers: cleanBlockers || "None",
        hours: Number.isFinite(hours) && hours > 0 ? hours : defaultHours,
        taskIds: referenceTasks.map((t) => t.id),
      });

      if (!res.ok) {
        toast.error(res.error || `Unable to submit EOD report for ${missingDate}.`);
        return;
      }

      toast.success(
        `EOD report for ${missingDate} submitted! Your Punch In button for today's shift is now unlocked.`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={() => {
        // Non-dismissible until previous shift EOD is submitted
        toast.warning(
          `You were auto-logged out on ${missingDate} without submitting your EOD. Please submit it now to continue.`,
        );
      }}
    >
      <DialogContent
        className="max-w-xl max-h-[92vh] overflow-y-auto [&>button]:hidden"
        onEscapeKeyDown={(ev) => ev.preventDefault()}
        onPointerDownOutside={(ev) => ev.preventDefault()}
        onInteractOutside={(ev) => ev.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <Badge className="bg-amber-500/15 text-amber-800 border border-amber-500/30 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 mr-1 text-amber-600" />
              Mandatory Previous Shift EOD Gate
            </Badge>
            <Badge variant="outline" className="font-mono text-xs border-purple-300 text-[#5B00A3]">
              <Lock className="h-3 w-3 mr-1" />
              Shift Date: {missingDate}
            </Badge>
          </div>
          <DialogTitle className="flex items-center gap-2 text-lg pt-1">
            <FileText className="h-5 w-5 text-[#5B00A3]" />
            Pending EOD Report ({missingDate})
          </DialogTitle>
          <DialogDescription>
            {previousEodTriggerReason === "logout" || pendingPreviousEod.autoLoggedOut
              ? `You were auto-logged out on ${missingDate} without submitting your EOD. Please submit it now to continue.`
              : `Your previous shift on ${missingDate} closed without a submitted EOD report. Please submit your ${missingDate} EOD report before punching in for today or logging out.`}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Prominent Warning Banner */}
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-amber-900">
                  You were auto-logged out on {missingDate} without submitting your EOD. Please
                  submit it now to continue.
                </p>
                <p className="text-[11px] text-amber-800/90">
                  Today&apos;s <strong>Punch in</strong> and manual <strong>Logout</strong> remain
                  locked until your <strong>{missingDate}</strong> EOD report is saved.
                </p>
              </div>
            </div>
          </div>

          {/* Locked Date & Shift Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-border bg-muted/40 p-3">
            <div className="space-y-1">
              <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5 text-[#5B00A3]" />
                Report Date (Locked)
              </Label>
              <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-semibold text-foreground">
                <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span>{missingDate}</span>
                <span className="ml-auto text-[10px] font-medium text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded">
                  Previous Shift
                </span>
              </div>
            </div>

            <div className="space-y-1">
              <Label
                htmlFor="prev-eod-hours"
                className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1"
              >
                <Clock className="h-3.5 w-3.5 text-[#5B00A3]" />
                Shift Hours Logged
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="prev-eod-hours"
                  type="number"
                  step="0.5"
                  min={0.5}
                  max={16}
                  value={hours}
                  onChange={(e) => setHours(Number(e.target.value))}
                  className="h-9 bg-background"
                />
                {pendingPreviousEod.punchInTime && (
                  <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                    In: {fmtTime(pendingPreviousEod.punchInTime)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Reference Tasks Toggle & Auto-fill */}
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-muted/30">
              <button
                type="button"
                onClick={() => setShowReferenceTasks((v) => !v)}
                className="flex items-center gap-2 text-xs font-semibold text-foreground hover:text-[#5B00A3] transition-colors"
              >
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>
                  View Tasks from {missingDate} ({referenceTasks.length})
                </span>
                {showReferenceTasks ? (
                  <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </button>
              {referenceTasks.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px]"
                  onClick={handleAutoFillFromTasks}
                >
                  <Sparkles className="h-3 w-3 mr-1 text-[#5B00A3]" />
                  Auto-fill from tasks
                </Button>
              )}
            </div>

            {showReferenceTasks && (
              <div className="border-t border-border px-3.5 py-2.5 max-h-36 overflow-y-auto space-y-1.5 bg-background">
                {referenceTasks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No tasks were scheduled or completed under {missingDate}. Please enter your work
                    summary below.
                  </p>
                ) : (
                  referenceTasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-2 text-xs py-1 border-b border-border/50 last:border-0"
                    >
                      <span className="truncate font-medium text-foreground">• {t.title}</span>
                      <Badge
                        variant="outline"
                        className={
                          isTaskCompletedStatus(t.status)
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700 text-[10px]"
                            : isTaskWaitingForApprovalStatus(t.status)
                              ? "border-purple-300 bg-purple-50 text-purple-700 text-[10px]"
                              : "border-amber-300 bg-amber-50 text-amber-800 text-[10px]"
                        }
                      >
                        {formatTaskStatusLabel(t.status)}
                      </Badge>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Work Completed / Summary */}
          <div className="space-y-1.5">
            <Label htmlFor="prev-eod-worked">
              Work Completed / Summary ({missingDate}) <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="prev-eod-worked"
              rows={3}
              required
              value={worked}
              onChange={(e) => setWorked(e.target.value)}
              placeholder={`Summarize the work you completed during your ${missingDate} shift...`}
            />
          </div>

          {/* Tasks Status */}
          <div className="space-y-1.5">
            <Label htmlFor="prev-eod-tasks-status">
              Tasks Status & Deliverables <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="prev-eod-tasks-status"
              rows={3}
              required
              value={tasksStatus}
              onChange={(e) => setTasksStatus(e.target.value)}
              placeholder="List completed deliverables, submitted proofs, or in-progress tasks..."
            />
          </div>

          {/* Blockers / Next Steps */}
          <div className="space-y-1.5">
            <Label htmlFor="prev-eod-blockers">Blockers / Next Steps</Label>
            <Textarea
              id="prev-eod-blockers"
              rows={2}
              value={blockers}
              onChange={(e) => setBlockers(e.target.value)}
              placeholder="Any blockers, dependencies, or carryover notes (optional)..."
            />
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="submit"
              disabled={submitting || (!worked.trim() && !tasksStatus.trim())}
              className="w-full sm:w-auto bg-[#5B00A3] hover:bg-[#4a0085] text-white font-semibold"
            >
              <CheckCircle2 className="h-4 w-4 mr-1.5" />
              {submitting ? `Submitting ${missingDate} EOD...` : `Submit ${missingDate} EOD`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
