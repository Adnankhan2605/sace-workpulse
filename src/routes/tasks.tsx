import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Calendar as CalendarIcon,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  Filter,
  Image as ImageIcon,
  Link as LinkIcon,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  XCircle,
  ZoomIn,
} from "lucide-react";
import { AppShell, EmptyState, Initials, PageHeader } from "@/components/app-shell";
import ProofReviewSection from "@/components/proof-review-section";
import { WeeklyTaskPlanner } from "@/components/weekly-task-planner";
import { isMonitorOnlyForViewer } from "@/lib/reporting";
import {
  isSafeImageSrc,
  sanitizeExternalUrl,
  validateAndNormalizeImage,
  validateProofDocumentFile,
} from "@/lib/security";
import { StatCard, StatusPill } from "@/components/portal-ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApp, dateKey, newId, isoNow } from "@/lib/store";
import { fmtDateTime, titleCase } from "@/lib/format";
import {
  CADENCES,
  cadenceDueDate,
  cadenceLabel,
  formatWorkweekRange,
  getWorkweekDays,
} from "@/lib/cadence";
import {
  formatTaskStatusLabel,
  hasValidTaskProof,
  isTaskCompletedStatus,
  isTaskPendingStatus,
  isTaskWaitingForApprovalStatus,
  type Priority,
  type ProofType,
  type Task,
  type TaskCadence,
  type TaskProof,
  type TaskProofStatus,
  type TaskStatus,
  type User,
} from "@/lib/types";

export const Route = createFileRoute("/tasks")({
  head: () => ({
    meta: [
      { title: "Tasks Hub — SACE Portal" },
      {
        name: "description",
        content: "Team and individual task management, planning, proof of work, and review.",
      },
      { property: "og:title", content: "Tasks Hub — SACE Portal" },
      {
        property: "og:description",
        content: "Self-managed and team task planning with proof of completion.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <TasksPage />
    </AppShell>
  ),
});

function isTaskCompletedOrApproved(task: {
  status?: string;
  completedAt?: string | null;
}): boolean {
  return isTaskCompletedStatus(task.status);
}

function TasksPage() {
  const {
    state,
    me,
    ready,
    visibleUsers,
    createTask,
    updateTaskStatus,
    log,
    canEditModule,
    refreshTasks,
  } = useApp();
  const canEditTasks = canEditModule("tasks");
  const isAdmin = Boolean(me && me.role !== "member");
  const [activeTab, setActiveTab] = React.useState<"team" | "my" | "weekly" | "proofs">(
    isAdmin ? "team" : "my",
  );
  const syncedInitialRoleTabRef = React.useRef<string | null>(null);
  const [highlightedTaskId, setHighlightedTaskId] = React.useState<string | null>(null);
  const [autoOpenReviewTaskId, setAutoOpenReviewTaskId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!me?.id) return;
    if (syncedInitialRoleTabRef.current !== me.id) {
      syncedInitialRoleTabRef.current = me.id;
      setActiveTab(me.role !== "member" ? "team" : "my");
    } else if (me.role === "member" && activeTab === "team") {
      setActiveTab("my");
    }
  }, [me?.id, me?.role, activeTab]);

  React.useEffect(() => {
    if (!ready || !me?.id) return;
    void refreshTasks();
  }, [ready, me?.id, refreshTasks]);

  // Filters
  const [memberFilter, setMemberFilter] = React.useState<string>("all");
  const [statusFilter, setStatusFilter] = React.useState<string>("all");
  const [cadenceFilter, setCadenceFilter] = React.useState<string>("all");
  const [dateFilter, setDateFilter] = React.useState<string>("");
  const [query, setQuery] = React.useState<string>("");
  const [editingTask, setEditingTask] = React.useState<Task | null>(null);
  const [previewProof, setPreviewProof] = React.useState<{
    proof: TaskProof;
    taskTitle: string;
    assigneeName: string;
  } | null>(null);

  // Deep-link support from Admin / Staff notifications: /tasks?reviewTask=<taskId>
  const handledReviewParamRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (typeof window === "undefined" || !me?.id) return;
    const checkReviewQuery = () => {
      const params = new URLSearchParams(window.location.search);
      const reviewId = params.get("reviewTask")?.trim() || "";
      if (!reviewId || handledReviewParamRef.current === reviewId) return;
      const target = state.tasks.find((t) => t.id === reviewId);
      if (!target) return;
      handledReviewParamRef.current = reviewId;
      setActiveTab(me.role !== "member" ? "team" : "my");
      setMemberFilter("all");
      setStatusFilter("all");
      setCadenceFilter("all");
      setDateFilter("");
      setQuery("");
      setHighlightedTaskId(reviewId);
      if (
        me.role !== "member" &&
        (isTaskWaitingForApprovalStatus(target.status) || target.proofs.length > 0)
      ) {
        setAutoOpenReviewTaskId(reviewId);
      }
      window.setTimeout(() => {
        document.getElementById(`task-card-${reviewId}`)?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }, 180);
    };
    checkReviewQuery();
    window.addEventListener("popstate", checkReviewQuery);
    return () => window.removeEventListener("popstate", checkReviewQuery);
  }, [me?.id, me?.role, state.tasks]);

  // All proofs for gallery
  const allProofsWithTask = React.useMemo(() => {
    const list: Array<{ proof: TaskProof; task: Task; user: User | undefined }> = [];
    state.tasks.forEach((t) => {
      const u = state.users.find((user) => user.id === t.assigneeId);
      t.proofs.forEach((p) => {
        list.push({ proof: p, task: t, user: u });
      });
    });
    return list.sort((a, b) => (a.proof.submittedAt < b.proof.submittedAt ? 1 : -1));
  }, [state.tasks, state.users]);

  if (!me) return null;

  const todayKey = dateKey(new Date());
  const allUsers = state.users;
  const teamMembers = me.role === "super_admin" ? state.users : visibleUsers();
  const teamMemberIds = teamMembers.map((u) => u.id);

  // Scope determination
  const rawTasks =
    activeTab === "my" || !isAdmin
      ? state.tasks.filter((t) => t.assigneeId === me.id || (!isAdmin && t.assignedById === me.id))
      : state.tasks.filter(
          (t) =>
            isAdmin ||
            teamMemberIds.length === 0 ||
            teamMemberIds.includes(t.assigneeId) ||
            t.assigneeId === me.id ||
            t.assignedById === me.id,
        );

  const filteredTasks = rawTasks.filter((t) => {
    if (activeTab !== "my" && memberFilter !== "all" && t.assigneeId !== memberFilter) {
      return false;
    }
    if (statusFilter === "overdue") {
      if (!(t.dueDate < todayKey && !isTaskCompletedOrApproved(t))) return false;
    } else if (statusFilter === "pending") {
      if (!isTaskPendingStatus(t.status)) return false;
    } else if (statusFilter === "waiting_for_approval") {
      if (!isTaskWaitingForApprovalStatus(t.status)) return false;
    } else if (statusFilter === "completed") {
      if (!isTaskCompletedOrApproved(t)) return false;
    } else if (statusFilter !== "all" && t.status !== statusFilter) {
      return false;
    }
    if (cadenceFilter !== "all" && t.cadence !== cadenceFilter) {
      return false;
    }
    if (dateFilter && t.dueDate !== dateFilter) {
      return false;
    }
    if (query) {
      const q = query.toLowerCase();
      const assignee = state.users.find((u) => u.id === t.assigneeId);
      const matchTitle = t.title.toLowerCase().includes(q);
      const matchDesc = t.description.toLowerCase().includes(q);
      const matchAssignee = assignee?.fullName.toLowerCase().includes(q);
      if (!matchTitle && !matchDesc && !matchAssignee) return false;
    }
    return true;
  });

  // Metrics for team
  const totalCount = rawTasks.length;
  const inProgressCount = rawTasks.filter((t) => t.status === "in_progress").length;
  const waitingApprovalCount = rawTasks.filter((t) =>
    isTaskWaitingForApprovalStatus(t.status),
  ).length;
  const completedCount = rawTasks.filter((t) => isTaskCompletedOrApproved(t)).length;
  const overdueCount = rawTasks.filter(
    (t) => t.dueDate < todayKey && !isTaskCompletedOrApproved(t),
  ).length;

  return (
    <>
      <PageHeader
        title={isAdmin ? "Tasks & Deliverables" : "My Tasks"}
        description={
          isAdmin
            ? "Super Admins and Admins can assign tasks to any team member, review submitted completion proofs, and monitor execution."
            : "Plan your tasks, upload completion proofs, and track status approvals."
        }
        actions={
          canEditTasks ? (
            <div className="flex flex-wrap items-center gap-2">
              <NewTaskDialog
                defaultAssigneeId={me!.id}
                teamMembers={teamMembers}
                canAssignOthers={isAdmin}
                onTaskCreated={(createdTask) => {
                  if (isAdmin && createdTask.assigneeId !== me!.id && activeTab === "my") {
                    setActiveTab("team");
                  }
                  if (memberFilter !== "all" && memberFilter !== createdTask.assigneeId) {
                    setMemberFilter("all");
                  }
                  if (statusFilter !== "all" && statusFilter !== createdTask.status) {
                    setStatusFilter("all");
                  }
                  if (cadenceFilter !== "all" && cadenceFilter !== createdTask.cadence) {
                    setCadenceFilter("all");
                  }
                  if (dateFilter && dateFilter !== createdTask.dueDate) {
                    setDateFilter("");
                  }
                }}
              />
            </div>
          ) : undefined
        }
      />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <Tabs
          value={activeTab}
          onValueChange={(v) => {
            setActiveTab(v as typeof activeTab);
            if (v === "my") setMemberFilter("all");
          }}
        >
          <TabsList className={`grid w-full sm:w-auto ${isAdmin ? "grid-cols-4" : "grid-cols-3"}`}>
            {isAdmin && (
              <TabsTrigger value="team" className="gap-1.5 text-xs whitespace-nowrap">
                <Users className="h-4 w-4" /> Team Tasks
              </TabsTrigger>
            )}
            <TabsTrigger value="my" className="gap-1.5 text-xs whitespace-nowrap">
              <UserCheck className="h-4 w-4" /> My Tasks
            </TabsTrigger>
            <TabsTrigger value="weekly" className="gap-1.5 text-xs whitespace-nowrap">
              <CalendarIcon className="h-4 w-4" /> Weekly (Mon–Fri)
            </TabsTrigger>
            <TabsTrigger value="proofs" className="gap-1.5 text-xs whitespace-nowrap">
              <FileCheck2 className="h-4 w-4" /> Proofs Gallery
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Overview Stat Cards (shown for Team, My, and Proofs tabs; Weekly tab renders its own Mon-Fri strip) */}
      {activeTab !== "weekly" && (
        <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard label="Total Tasks" value={totalCount} icon={CalendarCheck} />
          <StatCard label="In Progress" value={inProgressCount} icon={Clock} accent="teal" />
          <StatCard
            label="Waiting for Approval"
            value={waitingApprovalCount}
            icon={FileCheck2}
            accent="purple"
            hint="Proofs awaiting admin approval"
          />
          <StatCard label="Completed" value={completedCount} icon={CheckCircle2} accent="success" />
          <StatCard
            label="Overdue"
            value={overdueCount}
            hint={overdueCount > 0 ? "Requires attention" : "On schedule"}
          />
        </div>
      )}

      {/* Tab Content */}
      {activeTab === "weekly" ? (
        <WeeklyTaskPlanner
          isAdmin={isAdmin}
          teamMembers={teamMembers}
          onEditTask={(t) => setEditingTask(t)}
        />
      ) : activeTab === "proofs" ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Uploaded Completion Proofs ({allProofsWithTask.length})
            </h2>
            <span className="text-xs text-muted-foreground">
              Inspect screenshots, verification files, and links uploaded across tasks
            </span>
          </div>

          {allProofsWithTask.length === 0 ? (
            <EmptyState
              title="No completion proofs uploaded yet"
              hint="When team members submit tasks with image screenshots, links, or documents, they will appear here for one-click review."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {allProofsWithTask.map(({ proof, task, user }) => {
                const isImage =
                  proof.type === "image" ||
                  proof.value.startsWith("data:image") ||
                  proof.value.includes("images.unsplash.com") ||
                  /\.(jpg|jpeg|png|webp|gif)/i.test(proof.value);

                return (
                  <Card
                    key={proof.id}
                    className="overflow-hidden rounded-2xl transition hover:border-primary/40 hover:shadow-md"
                  >
                    {/* Visual Media Preview */}
                    {isImage ? (
                      <div
                        className="relative h-44 w-full cursor-pointer bg-muted/40 overflow-hidden group"
                        onClick={() =>
                          setPreviewProof({
                            proof,
                            taskTitle: task.title,
                            assigneeName: user?.fullName ?? "Team Member",
                          })
                        }
                      >
                        <img
                          src={proof.value}
                          alt={task.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white font-medium text-xs gap-1">
                          <ZoomIn className="h-4 w-4" /> Click to enlarge proof
                        </div>
                        <Badge className="absolute top-2 right-2 bg-black/60 backdrop-blur-sm text-[10px] text-white border-none">
                          Screenshot / Image
                        </Badge>
                      </div>
                    ) : proof.type === "link" ? (
                      <div className="h-28 bg-primary/5 p-4 flex flex-col justify-between border-b border-border/50">
                        <div className="flex items-center gap-2 text-primary font-medium text-xs">
                          <LinkIcon className="h-4 w-4 shrink-0" /> Verified Web Link
                        </div>
                        {sanitizeExternalUrl(proof.value) ? (
                          <a
                            href={sanitizeExternalUrl(proof.value)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-foreground font-mono truncate underline hover:text-primary flex items-center gap-1"
                          >
                            {proof.value} <ExternalLink className="h-3 w-3 inline shrink-0" />
                          </a>
                        ) : (
                          <span className="text-xs text-destructive font-mono truncate">
                            Blocked unsafe URL
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="h-28 bg-muted/30 p-4 flex flex-col justify-between border-b border-border/50">
                        <div className="flex items-center gap-2 text-foreground font-medium text-xs">
                          <FileText className="h-4 w-4 text-muted-foreground shrink-0" /> Uploaded
                          Document
                        </div>
                        <p className="text-xs font-mono text-muted-foreground truncate bg-background p-1.5 rounded border">
                          {proof.value}
                        </p>
                      </div>
                    )}

                    <CardContent className="p-4 space-y-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <StatusPill
                            value={task.status}
                            label={formatTaskStatusLabel(task.status)}
                          />
                          <span className="text-[10px] text-muted-foreground">
                            {fmtDateTime(proof.submittedAt)}
                          </span>
                        </div>
                        <h4 className="mt-2 text-sm font-semibold text-foreground line-clamp-1">
                          {task.title}
                        </h4>
                        {proof.note && (
                          <p className="mt-1 text-xs text-muted-foreground line-clamp-2 italic">
                            &quot;{proof.note}&quot;
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-border/60">
                        <div className="flex items-center gap-2">
                          <Initials
                            name={user?.fullName ?? "?"}
                            color={user?.avatarColor}
                            src={user?.avatarUrl}
                            size={24}
                          />
                          <span className="text-xs font-medium text-foreground">
                            {user?.fullName ?? "Unknown"}
                          </span>
                        </div>

                        {isAdmin && canEditTasks && isTaskWaitingForApprovalStatus(task.status) && (
                          <TaskActions
                            task={task}
                            isAdmin={isAdmin}
                            isAssignedToMe={task.assigneeId === me!.id}
                            compact
                            onPreviewProof={(p, title, name) =>
                              setPreviewProof({ proof: p, taskTitle: title, assigneeName: name })
                            }
                          />
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Task List Mode (Team or My) */
        <>
          {/* Filter Toolbar */}
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <div className="relative min-w-[200px] max-w-xs flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-9 text-xs"
                placeholder={activeTab === "team" ? "Search title or assignee…" : "Search tasks…"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search tasks"
              />
            </div>

            {activeTab === "team" && (
              <Select value={memberFilter} onValueChange={setMemberFilter}>
                <SelectTrigger className="w-48 text-xs">
                  <SelectValue placeholder="All Members" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Team Members</SelectItem>
                  {teamMembers.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.fullName} {u.id === me!.id ? "(You)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-48 text-xs">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                {[
                  "all",
                  "pending",
                  "in_progress",
                  "waiting_for_approval",
                  "completed",
                  "overdue",
                ].map((s) => (
                  <SelectItem key={s} value={s}>
                    {s === "all" ? "All statuses" : formatTaskStatusLabel(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={cadenceFilter} onValueChange={setCadenceFilter}>
              <SelectTrigger className="w-36 text-xs">
                <SelectValue placeholder="Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                {CADENCES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {cadenceLabel(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-36 text-xs"
                placeholder="Due date filter"
                title="Filter by target due date"
              />
              {dateFilter && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDateFilter("")}
                  className="h-9 px-2 text-xs text-muted-foreground"
                >
                  Clear date
                </Button>
              )}
            </div>
          </div>

          {/* Task List */}
          {filteredTasks.length === 0 ? (
            <EmptyState
              title="No tasks match the criteria"
              hint="Try adjusting the search or filters, or click '+ New task' to create a task."
            />
          ) : (
            <div className="space-y-4">
              {filteredTasks.map((task) => {
                const isDone = isTaskCompletedOrApproved(task);
                const isWaitingApproval = isTaskWaitingForApprovalStatus(task.status);
                const overdue = task.dueDate < todayKey && !isDone && !isWaitingApproval;
                const displayStatus = isDone
                  ? "completed"
                  : isWaitingApproval
                    ? "waiting_for_approval"
                    : overdue
                      ? "overdue"
                      : task.status;
                const assignee = state.users.find((u) => u.id === task.assigneeId);
                const approver = task.approvedBy
                  ? state.users.find((u) => u.id === task.approvedBy)
                  : undefined;
                const isAssignedToMe = task.assigneeId === me!.id;
                const canEditTask = canEditTasks && (isAdmin || task.assignedById === me!.id);

                return (
                  <Card
                    id={`task-card-${task.id}`}
                    key={task.id}
                    className={`rounded-2xl transition-shadow hover:shadow-sm ${
                      highlightedTaskId === task.id
                        ? "ring-2 ring-primary border-primary/50 shadow-md"
                        : ""
                    }`}
                  >
                    <CardContent className="p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 mb-1.5">
                            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {cadenceLabel(task.cadence)} task
                            </span>
                            <span className="text-muted-foreground text-xs">·</span>
                            <span className="text-xs text-muted-foreground">
                              Target date:{" "}
                              <strong className="text-foreground tabular-nums">
                                {task.dueDate}
                              </strong>
                            </span>
                            {task.plannedDate && task.plannedDate !== task.dueDate && (
                              <>
                                <span className="text-muted-foreground text-xs">·</span>
                                <span className="text-xs text-muted-foreground">
                                  Planned:{" "}
                                  <strong className="text-foreground tabular-nums">
                                    {task.plannedDate}
                                  </strong>
                                </span>
                              </>
                            )}
                            <span className="text-muted-foreground text-xs">·</span>
                            <span className="text-xs text-muted-foreground">
                              Required Proof: <strong>{titleCase(task.requiredProof)}</strong>
                            </span>
                          </div>
                          <h3 className="text-base font-semibold text-foreground">{task.title}</h3>
                          {task.description && (
                            <p className="mt-1 text-sm text-muted-foreground">{task.description}</p>
                          )}

                          {activeTab === "team" && assignee && (
                            <div className="mt-3 flex items-center gap-2 text-xs">
                              <Initials
                                name={assignee.fullName}
                                color={assignee.avatarColor}
                                src={assignee.avatarUrl}
                                size={22}
                              />
                              <span className="font-medium text-foreground">
                                {assignee.fullName}
                              </span>
                              <span className="text-muted-foreground">
                                ({assignee.designation})
                              </span>
                            </div>
                          )}

                          {isDone && (approver || task.approvedAt) && (
                            <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                Approved by {approver?.fullName ?? "Admin"}
                                {task.approvedAt ? ` · ${fmtDateTime(task.approvedAt)}` : ""}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {canEditTask && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditingTask(task)}
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                            >
                              <Edit3 className="h-3.5 w-3.5 mr-1" /> Edit
                            </Button>
                          )}
                          <StatusPill value={task.priority} />
                          <StatusPill
                            value={displayStatus}
                            label={formatTaskStatusLabel(displayStatus)}
                          />
                        </div>
                      </div>

                      {/* Submitted Proofs Display with Visual Thumbnail & Individual Proof Status */}
                      {task.proofs.length > 0 && (
                        <div className="mt-4 space-y-2.5 rounded-xl border border-border/80 bg-muted/30 p-3.5">
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-semibold uppercase tracking-wide text-foreground flex items-center gap-1.5">
                              <FileCheck2 className="h-3.5 w-3.5 text-primary" /> Submitted
                              Completion Proof ({task.proofs.length})
                            </p>
                            <span className="text-[11px] text-muted-foreground">
                              Click on image/link to inspect
                            </span>
                          </div>

                          <div className="grid gap-2 sm:grid-cols-2">
                            {task.proofs.map((p) => {
                              const proofSrc = p.url || p.value;
                              const isImage =
                                p.type === "image" ||
                                proofSrc.startsWith("data:image") ||
                                proofSrc.includes("images.unsplash.com") ||
                                /\.(jpg|jpeg|png|webp|gif)/i.test(proofSrc);
                              const effectiveProofStatus: TaskProofStatus =
                                p.status ??
                                (task.status === "approved"
                                  ? "approved"
                                  : task.status === "rejected"
                                    ? "rejected"
                                    : task.status === "revision_requested"
                                      ? "revision_requested"
                                      : "pending");

                              return (
                                <div
                                  key={p.id}
                                  className="rounded-lg border border-border bg-card p-2.5 text-xs shadow-xs"
                                >
                                  <div className="flex items-start gap-2.5">
                                    {isImage ? (
                                      <div
                                        className="relative h-12 w-12 shrink-0 cursor-pointer overflow-hidden rounded border border-border group"
                                        onClick={() =>
                                          setPreviewProof({
                                            proof: p,
                                            taskTitle: task.title,
                                            assigneeName: assignee?.fullName ?? "Member",
                                          })
                                        }
                                      >
                                        <img
                                          src={proofSrc}
                                          alt={p.fileName || "Proof"}
                                          className="h-full w-full object-cover group-hover:opacity-80"
                                        />
                                        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 group-hover:opacity-100">
                                          <ZoomIn className="h-3 w-3 text-white" />
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-primary/10 text-primary">
                                        {p.type === "link" ? (
                                          <LinkIcon className="h-4 w-4" />
                                        ) : (
                                          <FileText className="h-4 w-4" />
                                        )}
                                      </div>
                                    )}

                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center justify-between gap-1">
                                        <div className="flex items-center gap-1.5">
                                          <Badge
                                            variant="outline"
                                            className="text-[10px] uppercase font-mono"
                                          >
                                            {p.type} proof
                                          </Badge>
                                          <span
                                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                              effectiveProofStatus === "approved"
                                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                                : effectiveProofStatus === "rejected"
                                                  ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                                                  : effectiveProofStatus === "revision_requested"
                                                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                                    : "bg-purple-500/15 text-purple-600 dark:text-purple-300"
                                            }`}
                                          >
                                            {effectiveProofStatus === "revision_requested"
                                              ? "Re-upload"
                                              : titleCase(effectiveProofStatus)}
                                          </span>
                                        </div>
                                        <span className="text-[10px] text-muted-foreground">
                                          {fmtDateTime(p.submittedAt)}
                                        </span>
                                      </div>

                                      {p.fileName && (
                                        <p className="mt-1 truncate text-[11px] font-semibold text-foreground">
                                          {p.fileName}
                                        </p>
                                      )}

                                      {p.type === "link" ? (
                                        sanitizeExternalUrl(proofSrc) ? (
                                          <a
                                            href={sanitizeExternalUrl(proofSrc)!}
                                            className="mt-1 block truncate text-primary underline"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {proofSrc}
                                          </a>
                                        ) : (
                                          <span className="mt-1 block truncate text-destructive font-mono">
                                            Blocked unsafe URL
                                          </span>
                                        )
                                      ) : isImage ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setPreviewProof({
                                              proof: p,
                                              taskTitle: task.title,
                                              assigneeName: assignee?.fullName ?? "Member",
                                            })
                                          }
                                          className="mt-1 text-left font-medium text-foreground hover:underline text-xs"
                                        >
                                          Click to view screenshot
                                        </button>
                                      ) : proofSrc.startsWith("data:") ? (
                                        <a
                                          href={proofSrc}
                                          download={p.fileName || "proof-document"}
                                          className="mt-1 inline-flex items-center gap-1 font-medium text-primary underline text-xs"
                                        >
                                          <Download className="h-3 w-3" /> Download{" "}
                                          {p.fileName || "document"}
                                        </a>
                                      ) : (
                                        <p className="mt-1 font-mono text-muted-foreground truncate">
                                          {p.value}
                                        </p>
                                      )}

                                      {p.note && (
                                        <p className="mt-1 text-[11px] text-muted-foreground">
                                          Note: {p.note}
                                        </p>
                                      )}

                                      {isAdmin && canEditTasks && (
                                        <div className="mt-2 flex items-center gap-1.5 border-t border-border/60 pt-1.5">
                                          <span className="text-[10px] text-muted-foreground">
                                            Item review:
                                          </span>
                                          {(
                                            [
                                              { label: "Accept", status: "approved" },
                                              { label: "Re-upload", status: "revision_requested" },
                                              { label: "Reject", status: "rejected" },
                                            ] as const
                                          ).map((opt) => (
                                            <button
                                              key={opt.status}
                                              type="button"
                                              onClick={() => {
                                                void (async () => {
                                                  const updatedProofs = (task.proofs ?? []).map(
                                                    (pr) =>
                                                      pr.id === p.id
                                                        ? { ...pr, status: opt.status }
                                                        : pr,
                                                  );
                                                  const res = await createTask({
                                                    ...task,
                                                    proofs: updatedProofs,
                                                  });
                                                  if (!res.ok) {
                                                    toast.error(
                                                      res.error || "Failed to save proof review.",
                                                    );
                                                    return;
                                                  }
                                                  toast.success(
                                                    `Proof item marked as ${opt.label}`,
                                                  );
                                                })();
                                              }}
                                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                                                effectiveProofStatus === opt.status
                                                  ? "bg-primary text-primary-foreground"
                                                  : "bg-muted text-muted-foreground hover:text-foreground"
                                              }`}
                                            >
                                              {opt.label}
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {isAdmin && task.proofs.length > 0 && (
                        <ProofReviewSection
                          task={task}
                          disabled={!canEditTasks}
                          onStatusChange={(newStatus) => {
                            if (!canEditTasks) return;
                            if (!isAdmin) {
                              toast.error("Admin privileges required to review task proofs.");
                              return;
                            }
                            void (async () => {
                              const isAccept = newStatus === "Accepted";
                              const isReject = newStatus === "Rejected";
                              const res = await updateTaskStatus(task.id, {
                                action: isAccept
                                  ? "approve"
                                  : isReject
                                    ? "reject"
                                    : "request_changes",
                                status: isAccept ? "completed" : "in_progress",
                                ...(isAccept
                                  ? {
                                      completedAt: task.completedAt || isoNow(),
                                      weeklyAction: "done" as const,
                                    }
                                  : {
                                      completedAt: null,
                                      weeklyAction: "rework" as const,
                                    }),
                              });
                              if (!res.ok) {
                                toast.error(res.error || "Failed to update task status.");
                                return;
                              }
                              log("Task review status updated", `${task.title} → ${newStatus}`);
                              toast.success(
                                isAccept
                                  ? "Task approved and marked Completed."
                                  : "Changes requested — task returned to In Progress.",
                              );
                            })();
                          }}
                        />
                      )}

                      {/* Task Actions */}
                      <TaskActions
                        task={task}
                        isAdmin={isAdmin}
                        isAssignedToMe={isAssignedToMe}
                        autoOpenReview={autoOpenReviewTaskId === task.id}
                        onAutoReviewConsumed={() => setAutoOpenReviewTaskId(null)}
                        onPreviewProof={(p, title, name) =>
                          setPreviewProof({ proof: p, taskTitle: title, assigneeName: name })
                        }
                      />
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Edit Task Dialog */}
      {editingTask && (
        <EditTaskDialog
          task={editingTask}
          open={!!editingTask}
          onOpenChange={(open) => {
            if (!open) setEditingTask(null);
          }}
          teamMembers={teamMembers}
        />
      )}

      {/* Lightbox Image Preview Dialog */}
      {previewProof && (
        <Dialog open={!!previewProof} onOpenChange={(open) => !open && setPreviewProof(null)}>
          <DialogContent className="max-w-3xl rounded-2xl p-6">
            <DialogHeader>
              <DialogTitle className="text-base">{previewProof.taskTitle}</DialogTitle>
              <DialogDescription>
                Proof submitted by {previewProof.assigneeName} on{" "}
                {fmtDateTime(previewProof.proof.submittedAt)}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-2 space-y-4">
              <div className="flex justify-center rounded-xl bg-black/90 p-2 overflow-hidden max-h-[60vh]">
                <img
                  src={previewProof.proof.value}
                  alt="Full proof screenshot"
                  className="max-h-[58vh] max-w-full rounded object-contain"
                />
              </div>
              {previewProof.proof.note && (
                <div className="rounded-lg bg-muted/40 p-3 text-xs">
                  <span className="font-semibold text-foreground">Submitter Note:</span>{" "}
                  <span className="text-muted-foreground">{previewProof.proof.note}</span>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function TaskActions({
  task,
  isAdmin,
  isAssignedToMe,
  compact = false,
  autoOpenReview = false,
  onAutoReviewConsumed,
  onPreviewProof,
}: {
  task: Task;
  isAdmin: boolean;
  isAssignedToMe: boolean;
  compact?: boolean;
  autoOpenReview?: boolean;
  onAutoReviewConsumed?: () => void;
  onPreviewProof?: (proof: TaskProof, taskTitle: string, assigneeName: string) => void;
}) {
  const { updateTaskStatus, log, state, canEditModule } = useApp();
  const canEditTasks = canEditModule("tasks");
  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [reviewNote, setReviewNote] = React.useState("");
  const [reviewStatus, setReviewStatus] = React.useState<"approve" | "request_changes">("approve");
  const [statusBusy, setStatusBusy] = React.useState(false);

  React.useEffect(() => {
    if (autoOpenReview && isAdmin) {
      setReviewOpen(true);
      onAutoReviewConsumed?.();
    }
  }, [autoOpenReview, isAdmin, onAutoReviewConsumed]);

  if (!canEditTasks) return null;

  const assigneeUser = state.users.find((u) => u.id === task.assigneeId);
  const assigneeName = assigneeUser?.fullName ?? "Team Member";
  const isCompletedOrApproved = isTaskCompletedOrApproved(task);
  const isWaitingForApproval = isTaskWaitingForApprovalStatus(task.status);
  const isPendingTask = isTaskPendingStatus(task.status);
  const hasProof = hasValidTaskProof(task.proofs);

  const setStatus = async (
    status: TaskStatus,
    msg: string,
    weeklyAction?: Task["weeklyAction"] | null,
    action?: "approve" | "request_changes" | "reject" | "submit_proof",
  ) => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const isClosing = status === "completed" || status === "approved";
      const res = await updateTaskStatus(task.id, {
        status,
        ...(action ? { action } : {}),
        completedAt: isClosing ? isoNow() : null,
        ...(weeklyAction !== undefined
          ? { weeklyAction }
          : isClosing
            ? { weeklyAction: "done" }
            : {}),
      });
      if (!res.ok) {
        toast.error(res.error || "Failed to update task status in database.");
        return;
      }
      log("Task updated", `${task.title} → ${formatTaskStatusLabel(status)}`);
      toast.success(msg);
    } finally {
      setStatusBusy(false);
    }
  };

  const handleResumeTask = async () => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const res = await updateTaskStatus(task.id, {
        status: "in_progress",
        completedAt: null,
        weeklyAction: "resumed",
      });
      if (!res.ok) {
        toast.error(res.error || "Failed to resume task in database.");
        return;
      }
      log("Task resumed", task.title);
      toast.success("Task resumed");
    } finally {
      setStatusBusy(false);
    }
  };

  const handleReworkTask = async () => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const res = await updateTaskStatus(task.id, {
        status: "revision_requested",
        completedAt: null,
        weeklyAction: "rework",
      });
      if (!res.ok) {
        toast.error(res.error || "Failed to send task for rework.");
        return;
      }
      log("Task queued for rework", task.title);
      toast.success("Task sent for rework");
    } finally {
      setStatusBusy(false);
    }
  };

  const handleApprove = async () => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const res = await updateTaskStatus(task.id, {
        action: "approve",
        status: "completed",
        completedAt: task.completedAt || isoNow(),
        weeklyAction: "done",
        ...(reviewNote.trim() ? { comment: `Approved: ${reviewNote.trim()}` } : {}),
      });
      if (!res.ok) {
        toast.error(res.error || "Failed to approve task.");
        return;
      }
      log("Task approved & completed", task.title);
      toast.success(`"${task.title}" approved and marked Completed.`);
      setReviewNote("");
      setReviewOpen(false);
    } finally {
      setStatusBusy(false);
    }
  };

  const handleRequestChanges = async () => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const trimmed = reviewNote.trim();
      const res = await updateTaskStatus(task.id, {
        action: "request_changes",
        status: "in_progress",
        completedAt: null,
        weeklyAction: "rework",
        ...(trimmed
          ? { comment: `Changes requested: ${trimmed}` }
          : { comment: "Changes requested — returned to In Progress." }),
      });
      if (!res.ok) {
        toast.error(res.error || "Failed to request changes.");
        return;
      }
      log("Task changes requested", task.title);
      toast.success(`Changes requested on "${task.title}" — returned to In Progress.`);
      setReviewNote("");
      setReviewOpen(false);
    } finally {
      setStatusBusy(false);
    }
  };

  const handleSubmitReview = () => {
    if (reviewStatus === "approve") {
      void handleApprove();
    } else {
      void handleRequestChanges();
    }
  };

  const handleEmployeeMarkCompleteClick = () => {
    if (!hasProof) {
      toast.error(
        "Please attach at least one valid proof (screenshot, file, link, or note) before submitting for completion.",
      );
      return;
    }
    void setStatus(
      "waiting_for_approval",
      "Proof submitted — Waiting for Admin Approval.",
      undefined,
      "submit_proof",
    );
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? "mt-0" : "mt-4"}`}>
      {/* Member actions */}
      {isAssignedToMe && !isCompletedOrApproved && !isWaitingForApproval && isPendingTask && (
        <Button
          size="sm"
          variant="outline"
          disabled={statusBusy}
          onClick={() => void setStatus("in_progress", "Task started")}
        >
          Start task
        </Button>
      )}

      {isAssignedToMe && !isCompletedOrApproved && <SubmitProofDialog task={task} />}

      {/* Staff Mark Complete: proof-gated and transitions to Waiting for Approval */}
      {isAssignedToMe && !isAdmin && !isCompletedOrApproved && !isWaitingForApproval && (
        <Button
          size="sm"
          variant={hasProof ? "secondary" : "outline"}
          disabled={statusBusy || !hasProof}
          title={
            hasProof
              ? "Submit attached proof for Admin approval"
              : "Attach proof first before marking complete"
          }
          onClick={handleEmployeeMarkCompleteClick}
          className={!hasProof ? "opacity-60 cursor-not-allowed" : ""}
        >
          {hasProof ? "Submit for Approval" : "Mark as Complete (Proof required)"}
        </Button>
      )}

      {!isAdmin && isWaitingForApproval && (
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-brand-purple/30 bg-brand-purple/10 px-2.5 py-1 text-xs font-medium text-brand-purple">
          <Clock className="h-3.5 w-3.5" />
          Waiting for Admin Approval
        </span>
      )}

      {(isAssignedToMe || isAdmin) && isCompletedOrApproved && (
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={statusBusy}
            onClick={() => void handleResumeTask()}
          >
            Resume
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={statusBusy}
            onClick={() => void handleReworkTask()}
          >
            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Rework
          </Button>
        </>
      )}

      {/* Admin & Super Admin review actions */}
      {isAdmin && !isCompletedOrApproved && (isWaitingForApproval || hasProof) && (
        <>
          <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline" className="gap-1.5 shadow-xs">
                <FileCheck2 className="h-4 w-4" /> Review Proof
              </Button>
            </DialogTrigger>
            <DialogContent className="rounded-2xl max-w-lg overflow-hidden">
              <DialogHeader>
                <DialogTitle>Review Task Proof</DialogTitle>
                <DialogDescription>
                  Inspect proof submitted by {assigneeName} for &quot;{task.title}&quot; and approve
                  or request changes.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
                <div className="rounded-xl bg-muted p-3.5 text-xs space-y-2.5 overflow-hidden">
                  <p className="font-semibold text-foreground">
                    Submitted proof details ({task.proofs.length}):
                  </p>
                  {task.proofs.map((p) => {
                    const proofSrc = p.url || p.value;
                    const isImage =
                      p.type === "image" ||
                      proofSrc.startsWith("data:image") ||
                      proofSrc.includes("images.unsplash.com") ||
                      /\.(jpg|jpeg|png|webp|gif)/i.test(proofSrc);

                    return (
                      <div
                        key={p.id}
                        className="rounded-lg border bg-card p-3 space-y-2 overflow-hidden max-w-full"
                      >
                        <div className="flex items-center justify-between">
                          <Badge variant="outline" className="text-[10px] uppercase font-mono">
                            {p.type} proof
                          </Badge>
                          <span className="text-[10px] text-muted-foreground">
                            {fmtDateTime(p.submittedAt)}
                          </span>
                        </div>

                        {isImage ? (
                          <div
                            className="relative h-28 w-full cursor-pointer overflow-hidden rounded-md border border-border bg-muted/40 group"
                            onClick={() => {
                              setReviewOpen(false);
                              onPreviewProof?.(p, task.title, assigneeName);
                            }}
                          >
                            <img
                              src={proofSrc}
                              alt="Proof thumbnail"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white font-medium text-xs gap-1">
                              <ZoomIn className="h-4 w-4" /> Click to enlarge proof
                            </div>
                          </div>
                        ) : p.type === "link" ? (
                          sanitizeExternalUrl(proofSrc) ? (
                            <a
                              href={sanitizeExternalUrl(proofSrc)!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block text-primary underline truncate text-xs font-mono break-all"
                            >
                              {proofSrc} <ExternalLink className="h-3 w-3 inline shrink-0 ml-1" />
                            </a>
                          ) : (
                            <span className="block text-destructive text-xs font-mono">
                              Blocked unsafe URL
                            </span>
                          )
                        ) : (
                          <p className="text-foreground font-mono text-xs break-all bg-muted/50 p-2 rounded">
                            {p.fileName || p.value}
                          </p>
                        )}

                        {p.note && (
                          <p className="text-muted-foreground text-[11px] italic">Note: {p.note}</p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Admin Decision */}
                <div className="space-y-1.5">
                  <Label htmlFor="review-status-select" className="text-xs">
                    Review Decision
                  </Label>
                  <Select
                    value={reviewStatus}
                    onValueChange={(v) => setReviewStatus(v as "approve" | "request_changes")}
                  >
                    <SelectTrigger id="review-status-select" className="text-xs">
                      <SelectValue placeholder="Select action" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="approve">Approve (Mark Completed)</SelectItem>
                      <SelectItem value="request_changes">
                        Reject / Request Changes (Return to In Progress)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="review-note" className="text-xs">
                    Feedback note (optional)
                  </Label>
                  <Textarea
                    id="review-note"
                    placeholder="Feedback or revision instructions…"
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    rows={3}
                    className="text-xs"
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-border">
                  <Button variant="outline" size="sm" onClick={() => setReviewOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant={reviewStatus === "approve" ? "default" : "destructive"}
                    disabled={statusBusy}
                    onClick={handleSubmitReview}
                  >
                    {reviewStatus === "approve" ? "Approve & Complete" : "Reject / Request Changes"}
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <Button
            size="sm"
            disabled={statusBusy}
            onClick={() => void handleApprove()}
            className="gap-1 bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Approve
          </Button>

          <Button
            size="sm"
            variant="outline"
            disabled={statusBusy}
            onClick={() => {
              setReviewStatus("request_changes");
              setReviewOpen(true);
            }}
            className="gap-1 border-destructive/40 text-destructive hover:bg-destructive/10"
          >
            <XCircle className="h-3.5 w-3.5" /> Reject / Request Changes
          </Button>
        </>
      )}

      {/* Admin/Super Admin manual completion bypass when no proof has been submitted */}
      {isAdmin && !isCompletedOrApproved && !isWaitingForApproval && !hasProof && (
        <Button
          size="sm"
          variant="outline"
          disabled={statusBusy}
          onClick={() =>
            void setStatus("completed", "Task marked Completed by Admin.", "done", "approve")
          }
          className="gap-1"
        >
          <CheckCircle2 className="h-3.5 w-3.5" /> Mark as Complete
        </Button>
      )}
    </div>
  );
}

function SubmitProofDialog({ task }: { task: Task }) {
  const { createTask, log, me, state, notify } = useApp();
  const [open, setOpen] = React.useState(false);
  const [type, setType] = React.useState<"image" | "file" | "link" | "text">(
    task.requiredProof === "any"
      ? "image"
      : (task.requiredProof as "image" | "file" | "link" | "text"),
  );
  const [value, setValue] = React.useState("");
  const [fileName, setFileName] = React.useState("");
  const [note, setNote] = React.useState("");
  const [stagedProofs, setStagedProofs] = React.useState<TaskProof[]>([]);
  const [submitting, setSubmitting] = React.useState(false);

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Could not read file."));
      reader.readAsDataURL(file);
    });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    try {
      if (files.length === 1) {
        const file = files[0]!;
        if (type === "image") {
          const normalized = await validateAndNormalizeImage(file, {
            maxDim: 960,
            quality: 0.78,
          });
          setValue(normalized);
          setFileName(file.name);
        } else {
          const { safeName } = validateProofDocumentFile(file);
          const dataUri = file.size <= 3 * 1024 * 1024 ? await readFileAsDataUrl(file) : safeName;
          setValue(dataUri);
          setFileName(safeName);
        }
        return;
      }

      // When multiple files are selected at once, add all of them directly into the staged queue
      const newlyStaged: TaskProof[] = [];
      for (const file of files) {
        if (type === "image") {
          const normalized = await validateAndNormalizeImage(file, {
            maxDim: 960,
            quality: 0.78,
          });
          newlyStaged.push({
            id: newId(),
            type: "image",
            value: normalized,
            url: normalized,
            fileName: file.name,
            note: note.trim(),
            submittedAt: isoNow(),
            status: "pending",
          });
        } else {
          const { safeName } = validateProofDocumentFile(file);
          const dataUri = file.size <= 3 * 1024 * 1024 ? await readFileAsDataUrl(file) : safeName;
          newlyStaged.push({
            id: newId(),
            type: "file",
            value: dataUri,
            url: dataUri,
            fileName: safeName,
            note: note.trim(),
            submittedAt: isoNow(),
            status: "pending",
          });
        }
      }
      setStagedProofs((prev) => [...prev, ...newlyStaged]);
      setValue("");
      setFileName("");
      e.target.value = "";
      toast.success(`Added ${newlyStaged.length} files to proof queue.`);
    } catch (err) {
      e.target.value = "";
      setValue("");
      setFileName("");
      toast.error(err instanceof Error ? err.message : "Invalid file upload.");
    }
  };

  const buildCurrentProofItem = (): TaskProof | null => {
    const raw = value.trim();
    if (!raw) return null;
    if (type === "link") {
      const safeUrl = sanitizeExternalUrl(raw);
      if (!safeUrl) {
        toast.error("Please enter a valid http:// or https:// URL.");
        return null;
      }
      return {
        id: newId(),
        type: "link",
        value: safeUrl,
        url: safeUrl,
        note: note.trim(),
        submittedAt: isoNow(),
        status: "pending",
      };
    }
    return {
      id: newId(),
      type,
      value: raw,
      url: raw,
      ...(fileName ? { fileName } : {}),
      note: note.trim(),
      submittedAt: isoNow(),
      status: "pending",
    };
  };

  const handleStageCurrent = () => {
    const item = buildCurrentProofItem();
    if (!item) return;
    setStagedProofs((prev) => [...prev, item]);
    setValue("");
    setFileName("");
    setNote("");
  };

  const removeStagedProof = (id: string) => {
    setStagedProofs((prev) => prev.filter((p) => p.id !== id));
  };

  const handleSubmitAllProofs = async () => {
    if (submitting) return;
    const queue = [...stagedProofs];
    if (value.trim()) {
      const currentItem = buildCurrentProofItem();
      if (!currentItem) return;
      queue.push(currentItem);
    }
    if (queue.length === 0) {
      toast.error("Please attach at least one proof file, screenshot, link, or note.");
      return;
    }

    setSubmitting(true);
    try {
      const updatedTask: Task = {
        ...task,
        proofs: [...(task.proofs ?? []), ...queue],
        status: "waiting_for_approval",
        completedAt: null,
        approvedBy: null,
        approvedAt: null,
      };
      const res = await createTask(updatedTask);
      if (!res.ok) {
        toast.error(res.error || "Failed to save proofs to database.");
        return;
      }

      log("Task proof submitted", `${task.title} (${queue.length} proof item(s))`);
      toast.success(
        queue.length === 1
          ? "Proof submitted — Waiting for Admin Approval."
          : `${queue.length} proof items submitted — Waiting for Admin Approval.`,
      );
      setOpen(false);
      setValue("");
      setFileName("");
      setNote("");
      setStagedProofs([]);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5 shadow-sm">
          <FileCheck2 className="h-4 w-4" />
          {task.proofs.length > 0 ? `Add proof (${task.proofs.length})` : "Submit proof"}
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Submit Completion Proof(s)</DialogTitle>
          <DialogDescription>
            Attach one or multiple proof items (screenshots, documents, links, or notes) for &quot;
            {task.title}&quot;.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-1">
          {task.proofs.length > 0 && (
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs">
              <p className="font-semibold text-foreground">
                Previously submitted ({task.proofs.length}):
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {task.proofs.map((p, idx) => (
                  <span
                    key={p.id}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-[11px]"
                  >
                    #{idx + 1} {p.fileName || p.type.toUpperCase()}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label className="text-xs">Proof Type</Label>
            <Select
              value={type}
              onValueChange={(v) => {
                setType(v as typeof type);
                setValue("");
                setFileName("");
              }}
            >
              <SelectTrigger className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="image">Screenshot / Image (Single or Multiple)</SelectItem>
                <SelectItem value="link">URL / Web Link</SelectItem>
                <SelectItem value="file">File / Document (Single or Multiple)</SelectItem>
                <SelectItem value="text">Written Sign-off / Note</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {type === "image" ? (
            <div className="space-y-2">
              <Label htmlFor="proof-file" className="text-xs">
                Upload Screenshot(s) / Image(s) (JPEG, PNG, WebP · select one or multiple files)
              </Label>
              <Input
                id="proof-file"
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleFileUpload(e)}
                className="text-xs"
              />
              {value && isSafeImageSrc(value) && (
                <div className="mt-2 rounded-lg border p-1.5 bg-muted/40 max-h-36 overflow-hidden flex flex-col items-center gap-1">
                  <img src={value} alt="Preview" className="max-h-28 rounded object-contain" />
                  {fileName && (
                    <span className="text-[11px] text-muted-foreground truncate max-w-full">
                      {fileName}
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : type === "file" ? (
            <div className="space-y-2">
              <Label htmlFor="proof-file-doc" className="text-xs">
                Upload Document(s) / File(s) (select one or multiple files)
              </Label>
              <Input
                id="proof-file-doc"
                type="file"
                multiple
                onChange={(e) => void handleFileUpload(e)}
                className="text-xs"
              />
              {fileName && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                  Attached: {fileName}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="proof-value" className="text-xs">
                {type === "link" ? "Document / Delivery URL" : "Sign-off Note"}
              </Label>
              <Input
                id="proof-value"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={
                  type === "link" ? "https://docs.google.com/..." : "Details on what was completed"
                }
                className="text-xs"
              />
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="proof-note" className="text-xs">
              Optional Comments / Context for this proof
            </Label>
            <Textarea
              id="proof-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Any context for your reviewer…"
              rows={2}
              className="text-xs"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!value.trim()}
              onClick={handleStageCurrent}
              className="gap-1.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Add to queue &amp; attach another
            </Button>
            {stagedProofs.length > 0 && (
              <span className="text-xs font-semibold text-primary">
                {stagedProofs.length} item(s) staged
              </span>
            )}
          </div>

          {stagedProofs.length > 0 && (
            <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
              <p className="text-xs font-semibold text-foreground">
                Staged Proofs Ready to Submit ({stagedProofs.length})
              </p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {stagedProofs.map((sp, idx) => (
                  <div
                    key={sp.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px] uppercase font-mono">
                          #{idx + 1} {sp.type}
                        </Badge>
                        <span className="truncate font-medium text-foreground">
                          {sp.fileName ||
                            (sp.type === "image" ? "Screenshot image" : sp.value.slice(0, 48))}
                        </span>
                      </div>
                      {sp.note && (
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          Note: {sp.note}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-destructive"
                      onClick={() => removeStagedProof(sp.id)}
                      aria-label="Remove staged proof"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button
            className="w-full"
            disabled={submitting || (!value.trim() && stagedProofs.length === 0)}
            onClick={() => void handleSubmitAllProofs()}
          >
            {submitting
              ? "Submitting Proof(s)…"
              : stagedProofs.length + (value.trim() ? 1 : 0) > 1
                ? `Submit ${stagedProofs.length + (value.trim() ? 1 : 0)} Proofs for Review`
                : "Submit Proof for Review"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditTaskDialog({
  task,
  open,
  onOpenChange,
  teamMembers,
}: {
  task: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamMembers: User[];
}) {
  const { createTask, log, notify, me } = useApp();
  const isMonitorOnlyTarget = (u: User) => isMonitorOnlyForViewer(u, me);
  const [saving, setSaving] = React.useState(false);
  const [form, setForm] = React.useState({
    title: task.title,
    description: task.description,
    assigneeId: task.assigneeId,
    cadence: task.cadence,
    priority: task.priority,
    dueDate: task.dueDate,
    requiredProof: task.requiredProof,
  });

  React.useEffect(() => {
    setForm({
      title: task.title,
      description: task.description,
      assigneeId: task.assigneeId,
      cadence: task.cadence,
      priority: task.priority,
      dueDate: task.dueDate,
      requiredProof: task.requiredProof,
    });
  }, [task, open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Task &amp; Assignee</DialogTitle>
          <DialogDescription>
            Update deliverables, change deadlines, or reassign to another team member.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <Label className="text-xs">Assignee</Label>
            <Select
              value={form.assigneeId}
              onValueChange={(v) => setForm({ ...form, assigneeId: v })}
            >
              <SelectTrigger className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {teamMembers.map((u) => {
                  const monitorOnly = isMonitorOnlyTarget(u);
                  return (
                    <SelectItem
                      key={u.id}
                      value={u.id}
                      disabled={monitorOnly && u.id !== task.assigneeId}
                    >
                      {u.fullName} ({u.designation}){monitorOnly ? " — Monitor Only" : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-t-title" className="text-xs">
              Title
            </Label>
            <Input
              id="edit-t-title"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-t-desc" className="text-xs">
              Description
            </Label>
            <Textarea
              id="edit-t-desc"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="text-xs"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Cadence</Label>
              <Select
                value={form.cadence}
                onValueChange={(v) => setForm({ ...form, cadence: v as TaskCadence })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CADENCES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {cadenceLabel(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Priority</Label>
              <Select
                value={form.priority}
                onValueChange={(v) => setForm({ ...form, priority: v as Priority })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["low", "medium", "high", "urgent"].map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="edit-t-due" className="text-xs">
                Due Date
              </Label>
              <Input
                id="edit-t-due"
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                className="text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Required Proof</Label>
              <Select
                value={form.requiredProof}
                onValueChange={(v) => setForm({ ...form, requiredProof: v as ProofType })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["any", "image", "file", "link"].map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t">
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!form.title.trim() || saving}
              onClick={() => {
                void (async () => {
                  const wasReassigned = form.assigneeId !== task.assigneeId;
                  const targetUser = teamMembers.find((u) => u.id === form.assigneeId);
                  if (wasReassigned && targetUser && isMonitorOnlyTarget(targetUser)) {
                    toast.error(
                      "Monitor Only authority: you cannot reassign tasks to this team member.",
                    );
                    return;
                  }
                  setSaving(true);
                  try {
                    const updatedTask: Task = {
                      ...task,
                      title: form.title.trim(),
                      description: form.description.trim(),
                      assigneeId: form.assigneeId,
                      cadence: form.cadence,
                      priority: form.priority,
                      dueDate: form.dueDate,
                      plannedDate: form.dueDate,
                      requiredProof: form.requiredProof,
                    };
                    const res = await createTask(updatedTask);
                    if (!res.ok) {
                      toast.error(res.error || "Failed to update task in database.");
                      return;
                    }
                    if (wasReassigned && form.assigneeId !== me!.id) {
                      notify(
                        form.assigneeId,
                        "Task Assigned to You",
                        `${me?.fullName} assigned you: "${form.title}"`,
                        "/tasks",
                      );
                    }
                    log("Task updated", form.title);
                    toast.success("Task updated successfully");
                    onOpenChange(false);
                  } finally {
                    setSaving(false);
                  }
                })();
              }}
            >
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function NewTaskDialog({
  defaultAssigneeId,
  teamMembers,
  canAssignOthers,
  onTaskCreated,
}: {
  defaultAssigneeId: string;
  teamMembers: User[];
  canAssignOthers: boolean;
  onTaskCreated?: (task: Task) => void;
}) {
  const { me, createTask, log, notify } = useApp();
  const isMonitorOnlyTarget = (u: User) => isMonitorOnlyForViewer(u, me);
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [form, setForm] = React.useState({
    title: "",
    description: "",
    assigneeId: defaultAssigneeId,
    cadence: "today" as TaskCadence,
    priority: "medium" as Priority,
    dueDate: cadenceDueDate("today"),
    requiredProof: "any" as ProofType,
  });

  React.useEffect(() => {
    if (defaultAssigneeId && !form.assigneeId) {
      setForm((prev) => ({ ...prev, assigneeId: defaultAssigneeId }));
    }
  }, [defaultAssigneeId, form.assigneeId]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5 shadow-sm">
          <Plus className="h-4 w-4" /> New task
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {canAssignOthers ? "Create / Assign Task" : "Set a task for yourself"}
          </DialogTitle>
          <DialogDescription>
            {canAssignOthers
              ? "Assign a deliverable to yourself or any team member with defined target date and proof requirement."
              : "Define your deliverable for today, this week, month or quarter."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-1">
          {canAssignOthers && (
            <div className="space-y-1.5">
              <Label className="text-xs">Assignee</Label>
              <Select
                value={form.assigneeId}
                onValueChange={(v) => setForm({ ...form, assigneeId: v })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {teamMembers.map((u) => {
                    const monitorOnly = isMonitorOnlyTarget(u);
                    return (
                      <SelectItem key={u.id} value={u.id} disabled={monitorOnly}>
                        {u.fullName} {u.id === me!.id ? "(You)" : `(${u.designation})`}
                        {monitorOnly ? " — Monitor Only" : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="t-title" className="text-xs">
              Title
            </Label>
            <Input
              id="t-title"
              value={form.title}
              placeholder="e.g. Complete client onboarding call"
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="t-desc" className="text-xs">
              Description
            </Label>
            <Textarea
              id="t-desc"
              rows={3}
              placeholder="Context, deliverables, and requirements…"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="text-xs"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Task type</Label>
              <Select
                value={form.cadence}
                onValueChange={(v) =>
                  setForm({
                    ...form,
                    cadence: v as TaskCadence,
                    dueDate: cadenceDueDate(v as TaskCadence),
                  })
                }
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CADENCES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {cadenceLabel(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Priority</Label>
              <Select
                value={form.priority}
                onValueChange={(v) => setForm({ ...form, priority: v as Priority })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["low", "medium", "high", "urgent"].map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label className="text-xs">Schedule for Present or Coming Week (Mon–Fri)</Label>
              <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-2.5">
                {[
                  { label: "Present Week", days: getWorkweekDays(new Date(), 0) },
                  { label: "Coming Week", days: getWorkweekDays(new Date(), 1) },
                ].map((wk) => (
                  <div key={wk.label} className="space-y-1">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {wk.label} ({formatWorkweekRange(wk.days)})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {wk.days.map((d) => (
                        <button
                          key={d.dateKey}
                          type="button"
                          onClick={() =>
                            setForm({
                              ...form,
                              cadence: "weekly",
                              dueDate: d.dateKey,
                            })
                          }
                          className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap tabular-nums ${
                            form.dueDate === d.dateKey
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-card text-foreground border-border hover:border-primary/50"
                          }`}
                        >
                          {d.dayShort} · {d.shortDate}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="t-due" className="text-xs">
                Target date
              </Label>
              <Input
                id="t-due"
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Proof of completion</Label>
              <Select
                value={form.requiredProof}
                onValueChange={(v) => setForm({ ...form, requiredProof: v as ProofType })}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["any", "image", "file", "link"].map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button
            className="w-full mt-2"
            disabled={!form.title.trim() || saving}
            onClick={async () => {
              const resolvedAssigneeId =
                canAssignOthers && form.assigneeId ? form.assigneeId : me!.id;
              const targetUser = teamMembers.find((u) => u.id === resolvedAssigneeId);
              if (targetUser && isMonitorOnlyTarget(targetUser)) {
                toast.error(
                  "Monitor Only authority: you cannot assign new tasks to this team member.",
                );
                return;
              }
              const newTask: Task = {
                id: newId(),
                title: form.title.trim(),
                description: form.description,
                assigneeId: resolvedAssigneeId,
                assignedById: me!.id,
                priority: form.priority,
                status: "assigned",
                cadence: form.cadence,
                startDate: dateKey(new Date()),
                dueDate: form.dueDate,
                plannedDate: form.dueDate,
                requiredProof: form.requiredProof,
                proofs: [],
                comments: [],
              };

              setSaving(true);
              try {
                const res = await createTask(newTask);
                if (!res.ok) {
                  toast.error(res.error || "Unable to save task to database. Please try again.");
                  return;
                }
                const savedTask = res.task ?? newTask;
                onTaskCreated?.(savedTask);
                if (resolvedAssigneeId !== me!.id) {
                  notify(
                    resolvedAssigneeId,
                    "New Task Assigned",
                    `${me?.fullName} assigned you: "${form.title.trim()}"`,
                    "/tasks",
                  );
                }
                log("Task created", form.title.trim());
                toast.success("Task added to plan");
                setOpen(false);
                setForm({ ...form, title: "", description: "" });
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Saving task…" : "Save task"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
