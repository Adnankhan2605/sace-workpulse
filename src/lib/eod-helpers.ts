import { isTaskCompletedStatus, isTaskWaitingForApprovalStatus, type Task } from "./types";

const DONE_OR_SUBMITTED_STATUSES = new Set<Task["status"]>([
  "waiting_for_approval",
  "submitted",
  "approved",
  "completed",
]);

/**
 * Returns tasks assigned to `userId` that have either:
 * - at least one proof submitted on `dateStr` (yyyy-MM-dd), OR
 * - reached waiting_for_approval / approved / completed state for `dateStr`.
 */
export function getTodaysCompletedTasks(
  tasks: Task[],
  userId: string | undefined,
  dateStr: string,
): Task[] {
  if (!userId) return [];

  return tasks.filter((t) => {
    if (t.assigneeId !== userId) return false;
    const hasProofToday = (t.proofs ?? []).some((p) => p.submittedAt.slice(0, 10) === dateStr);
    const isDoneOrWaitingStatus = DONE_OR_SUBMITTED_STATUSES.has(t.status);
    const isForDate =
      t.dueDate === dateStr ||
      t.startDate === dateStr ||
      (t.completedAt ? t.completedAt.slice(0, 10) === dateStr : false);
    return hasProofToday || (isDoneOrWaitingStatus && isForDate);
  });
}

/**
 * Returns only tasks explicitly approved/completed (never unapproved Waiting for Approval tasks).
 */
export function getTodaysFinalCompletedTasks(
  tasks: Task[],
  userId: string | undefined,
  dateStr: string,
): Task[] {
  return getTodaysCompletedTasks(tasks, userId, dateStr).filter((t) =>
    isTaskCompletedStatus(t.status),
  );
}

/**
 * Returns tasks assigned to `userId` that are active or scheduled for `dateStr`,
 * so we can distinguish between "tasks pending proof" vs "zero tasks assigned today".
 */
export function getTodaysAssignedTasks(
  tasks: Task[],
  userId: string | undefined,
  dateStr: string,
): Task[] {
  if (!userId) return [];

  return tasks.filter((t) => {
    if (t.assigneeId !== userId) return false;
    const isForDate =
      t.dueDate === dateStr ||
      t.startDate === dateStr ||
      (t.plannedDate ? t.plannedDate === dateStr : false);
    const isActivePending =
      t.status === "pending" ||
      t.status === "assigned" ||
      t.status === "in_progress" ||
      t.status === "revision_requested";
    return isForDate || isActivePending;
  });
}

/**
 * Formats completed/proof-submitted tasks into editable EOD pre-fill text
 * for "What did you work on today?" and "What did you complete?".
 */
export function buildEodPrefillFromTasks(
  tasks: Task[],
  dateStr: string,
): { workedText: string; completedText: string } {
  if (tasks.length === 0) {
    return { workedText: "", completedText: "" };
  }

  const workedLines = tasks.map((t) => {
    const desc = t.description?.trim();
    const proofToday = (t.proofs ?? [])
      .filter((p) => p.submittedAt.slice(0, 10) === dateStr)
      .at(-1);
    const note = proofToday?.note?.trim();
    const statusSuffix = isTaskWaitingForApprovalStatus(t.status) ? " [Waiting for Approval]" : "";

    if (desc && note && desc !== note) {
      return `• ${t.title}${statusSuffix}: ${desc} (${note})`;
    }
    if (desc) {
      return `• ${t.title}${statusSuffix}: ${desc}`;
    }
    if (note) {
      return `• ${t.title}${statusSuffix}: ${note}`;
    }
    return `• ${t.title}${statusSuffix}`;
  });

  const completedLines = tasks.map((t) => {
    const proofToday = (t.proofs ?? [])
      .filter((p) => p.submittedAt.slice(0, 10) === dateStr)
      .at(-1);
    const note = proofToday?.note?.trim();
    const statusTag = isTaskWaitingForApprovalStatus(t.status) ? " [Waiting for Approval]" : "";
    return note ? `• ${t.title}${statusTag} — ${note}` : `• ${t.title}${statusTag}`;
  });

  return {
    workedText: workedLines.join("\n"),
    completedText: completedLines.join("\n"),
  };
}
