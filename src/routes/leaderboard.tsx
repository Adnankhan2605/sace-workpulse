import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Award,
  CalendarCheck2,
  CheckCircle2,
  Crown,
  Medal,
  RefreshCw,
  ShieldCheck,
  Trophy,
} from "lucide-react";
import { AppShell, EmptyState, Initials, PageHeader } from "@/components/app-shell";
import { StatCard } from "@/components/portal-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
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
import { useApp, newId } from "@/lib/store";
import { monthKey } from "@/lib/format";
import { getClientSessionToken } from "@/lib/portal-session-client";
import {
  isTaskCompletedStatus,
  isTaskWaitingForApprovalStatus,
  type LeaderboardEntry,
  type RecognitionAward,
} from "@/lib/types";

export const Route = createFileRoute("/leaderboard")({
  head: () => ({
    meta: [
      { title: "Leaderboard — SACE Portal" },
      {
        name: "description",
        content: "Recognition wall and performance leaderboard for the SACE team.",
      },
      { property: "og:title", content: "Leaderboard — SACE Portal" },
      { property: "og:description", content: "Celebrate top performers, awards and consistency." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <LeaderboardPage />
    </AppShell>
  ),
});

const AWARD_TYPES = [
  "Employee of the Month",
  "Star Employee",
  "Most Improved",
  "Team Player",
  "Best Attendance",
  "Highest Task Completion",
  "Client Champion",
  "Innovation Award",
];

function sortLeaderboardEntries(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  return [...entries].sort((a, b) => {
    if (b.tasksDone !== a.tasksDone) return b.tasksDone - a.tasksDone;
    if (b.daysPresent !== a.daysPresent) return b.daysPresent - a.daysPresent;
    const hoursDiff = (b.totalActiveHours ?? 0) - (a.totalActiveHours ?? 0);
    if (Math.abs(hoursDiff) > 0.001) return hoursDiff;
    if (b.score !== a.score) return b.score - a.score;
    return a.fullName.localeCompare(b.fullName);
  });
}

function LeaderboardPage() {
  const { state, can, canEditModule } = useApp();
  const canNominate = can("manage_recognition") && canEditModule("dashboard");
  const [serverEntries, setServerEntries] = React.useState<LeaderboardEntry[] | null>(null);
  const [serverAwards, setServerAwards] = React.useState<RecognitionAward[] | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);

  const fetchLeaderboard = React.useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const token = (getClientSessionToken() ?? "").trim();
      const response = await fetch("/api/leaderboard", {
        method: "GET",
        cache: "no-store",
        credentials: "include",
        headers: {
          ...(token ? { "x-sace-session": token } : {}),
        },
      });
      if (!response.ok) return;
      const res = (await response.json().catch(() => null)) as {
        ok?: boolean;
        leaderboard?: LeaderboardEntry[];
        entries?: LeaderboardEntry[];
        awards?: RecognitionAward[];
      } | null;
      const nextEntries = Array.isArray(res?.leaderboard)
        ? res.leaderboard
        : Array.isArray(res?.entries)
          ? res.entries
          : null;
      if (res?.ok && nextEntries) {
        setServerEntries(nextEntries);
        if (Array.isArray(res.awards)) {
          setServerAwards(res.awards);
        }
      }
    } catch {
      /* ignore background fetch error; fallback to computed rows */
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void fetchLeaderboard(false);
  }, [fetchLeaderboard, state.users.length, state.tasks, state.attendance, state.awards]);

  React.useEffect(() => {
    const onPortalUpdated = () => {
      void fetchLeaderboard(false);
    };
    window.addEventListener("workpulse:portal-updated", onPortalUpdated);
    window.addEventListener("workpulse:user-updated", onPortalUpdated);
    return () => {
      window.removeEventListener("workpulse:portal-updated", onPortalUpdated);
      window.removeEventListener("workpulse:user-updated", onPortalUpdated);
    };
  }, [fetchLeaderboard]);

  const fallbackEntries = React.useMemo<LeaderboardEntry[]>(() => {
    const list = state.users
      .filter((u) => u.active && u.id !== "u-superadmin" && u.email !== "superadmin@sace.com")
      .map((u) => {
        const userTasks = state.tasks.filter((t) => t.assigneeId === u.id);
        const tasksDone = userTasks.filter((t) => isTaskCompletedStatus(t.status)).length;
        const waitingApprovalCount = userTasks.filter((t) =>
          isTaskWaitingForApprovalStatus(t.status),
        ).length;
        const distinctPresentDates = new Set<string>();
        let totalActiveHours = 0;
        for (const a of state.attendance) {
          if (a.userId !== u.id || !a.date) continue;
          const isNonWorking =
            a.status === "absent" ||
            a.status === "week_off" ||
            a.status === "casual_leave" ||
            a.status === "sick_leave" ||
            a.status === "holiday";
          const isPresentDay =
            Boolean(a.punchIn) ||
            (typeof a.hours === "number" && a.hours > 0) ||
            a.status === "present" ||
            a.status === "late";
          if (isPresentDay) {
            distinctPresentDates.add(a.date);
          }
          if (!isNonWorking && typeof a.hours === "number" && a.hours > 0) {
            totalActiveHours += a.hours;
          }
        }
        const daysPresent = distinctPresentDates.size;
        const awardsCount = state.awards.filter((a) => a.userId === u.id).length;
        const score = tasksDone * 10 + daysPresent * 3 + awardsCount * 15;
        return {
          userId: u.id,
          fullName: u.fullName,
          username: u.username,
          designation: u.designation,
          department: u.department,
          role: u.role,
          avatarColor: u.avatarColor,
          avatarUrl: u.avatarUrl,
          departmentHeadId: u.departmentHeadId ?? null,
          isDepartmentHead: Boolean(u.isDepartmentHead),
          daysPresent,
          tasksDone,
          totalTasks: userTasks.length,
          waitingApprovalCount,
          totalActiveHours: Math.round(totalActiveHours * 100) / 100,
          awardsCount,
          score,
        };
      });
    return sortLeaderboardEntries(list);
  }, [state.users, state.tasks, state.attendance, state.awards]);

  const rows = React.useMemo<LeaderboardEntry[]>(() => {
    const authoritativeEntries =
      serverEntries && serverEntries.length > 0
        ? serverEntries
        : Array.isArray(state.leaderboard) && state.leaderboard.length > 0
          ? state.leaderboard
          : null;

    if (!authoritativeEntries || authoritativeEntries.length === 0) {
      return fallbackEntries;
    }

    const mergedById = new Map<string, LeaderboardEntry>();
    for (const entry of authoritativeEntries) {
      const latestUser = state.users.find((u) => u.id === entry.userId);
      mergedById.set(
        entry.userId,
        latestUser
          ? {
              ...entry,
              fullName: latestUser.fullName,
              designation: latestUser.designation,
              department: latestUser.department,
              avatarColor: latestUser.avatarColor,
              avatarUrl: latestUser.avatarUrl,
              departmentHeadId: latestUser.departmentHeadId ?? entry.departmentHeadId ?? null,
              isDepartmentHead: Boolean(latestUser.isDepartmentHead ?? entry.isDepartmentHead),
            }
          : entry,
      );
    }

    for (const fb of fallbackEntries) {
      if (!mergedById.has(fb.userId)) {
        mergedById.set(fb.userId, fb);
      }
    }

    return sortLeaderboardEntries(Array.from(mergedById.values()));
  }, [serverEntries, state.leaderboard, fallbackEntries, state.users]);

  const waitingApprovalByUserId = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const t of state.tasks) {
      if (isTaskWaitingForApprovalStatus(t.status)) {
        map.set(t.assigneeId, (map.get(t.assigneeId) ?? 0) + 1);
      }
    }
    return map;
  }, [state.tasks]);

  const allAwards = serverAwards ?? state.awards;
  const featured = allAwards.filter((a) => a.featured);

  return (
    <>
      <PageHeader
        title="Leaderboard & Recognition"
        description="Organization-wide performance rankings across every department — celebrating consistency, attendance, and task delivery."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void fetchLeaderboard(true)}
              disabled={refreshing}
              className="gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            {canNominate ? (
              <NominateDialog onPublished={() => void fetchLeaderboard(false)} />
            ) : null}
          </div>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Top performer" value={rows[0]?.fullName ?? "—"} icon={Crown} />
        <StatCard label="Active members ranked" value={rows.length} icon={Trophy} accent="purple" />
        <StatCard label="Featured awards" value={featured.length} icon={Award} accent="teal" />
      </div>

      {featured.length > 0 && (
        <div className="mb-6 grid gap-4 md:grid-cols-2">
          {featured.map((a) => {
            const u = state.users.find((x) => x.id === a.userId);
            const entry = rows.find((x) => x.userId === a.userId);
            return (
              <Card key={a.id} className="rounded-2xl border-primary/30 bg-primary/5">
                <CardContent className="flex gap-4 p-5">
                  <Initials
                    name={u?.fullName ?? entry?.fullName ?? "?"}
                    color={u?.avatarColor ?? entry?.avatarColor}
                    size={48}
                  />
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                      {a.type}
                    </p>
                    <p className="font-semibold">{u?.fullName ?? entry?.fullName}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{a.reason}</p>
                    {a.quote ? <p className="mt-2 text-sm italic">“{a.quote}”</p> : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState title="No team data yet" />
      ) : (
        <Card className="rounded-2xl">
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-5 py-3">#</th>
                  <th className="px-5 py-3">Member</th>
                  <th className="px-5 py-3">Department</th>
                  <th className="px-5 py-3">Days Present</th>
                  <th className="px-5 py-3">Tasks Done</th>
                  <th className="px-5 py-3">Awards</th>
                  <th className="px-5 py-3">Score</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.userId} className="border-t border-border hover:bg-muted/20">
                    <td className="px-5 py-3 font-semibold">
                      {i < 3 ? (
                        <span className="inline-flex items-center gap-1 text-primary">
                          <Medal className="h-4 w-4" /> #{i + 1}
                        </span>
                      ) : (
                        `#${i + 1}`
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <span className="flex items-center gap-3">
                        <Initials
                          name={r.fullName}
                          color={r.avatarColor}
                          avatarUrl={r.avatarUrl}
                          size={32}
                        />
                        <span>
                          <span className="flex items-center gap-1.5 font-medium">
                            {r.fullName}
                            {r.isDepartmentHead ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-purple-600 dark:text-purple-300">
                                <ShieldCheck className="h-3 w-3" /> Dept Head
                              </span>
                            ) : null}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {r.designation}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="px-5 py-3 text-xs text-muted-foreground">{r.department}</td>
                    <td className="px-5 py-3">
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                        <CalendarCheck2 className="h-3.5 w-3.5" />
                        {r.daysPresent} {r.daysPresent === 1 ? "day" : "days"}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/25 bg-blue-500/10 px-2.5 py-1 text-xs font-semibold text-blue-700 dark:text-blue-300 tabular-nums">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {r.tasksDone} {r.tasksDone === 1 ? "task" : "tasks"}
                          <span className="text-[11px] font-normal text-muted-foreground">
                            / {r.totalTasks}
                          </span>
                        </span>
                        {(() => {
                          const waitingCount =
                            r.waitingApprovalCount ?? waitingApprovalByUserId.get(r.userId) ?? 0;
                          return waitingCount > 0 ? (
                            <span className="inline-flex items-center rounded-lg border border-purple-500/25 bg-purple-500/10 px-2 py-0.5 text-[11px] font-medium text-purple-700 dark:text-purple-300 tabular-nums">
                              {waitingCount} Waiting for Approval
                            </span>
                          ) : null;
                        })()}
                      </div>
                    </td>
                    <td className="px-5 py-3 tabular-nums">{r.awardsCount}</td>
                    <td className="px-5 py-3 font-semibold text-primary tabular-nums">{r.score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </>
  );
}

function NominateDialog({ onPublished }: { onPublished?: () => void }) {
  const { state, me, update, notify, log } = useApp();
  const [open, setOpen] = React.useState(false);
  const people = state.users.filter(
    (u) => u.active && u.id !== "u-superadmin" && u.email !== "superadmin@sace.com",
  );
  const [userId, setUserId] = React.useState(people[0]?.id ?? "");
  const [type, setType] = React.useState(AWARD_TYPES[0]!);
  const [reason, setReason] = React.useState("");
  const [quote, setQuote] = React.useState("");

  React.useEffect(() => {
    if (!userId && people[0]?.id) {
      setUserId(people[0].id);
    }
  }, [people, userId]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Trophy className="mr-1 h-4 w-4" /> Give recognition
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Recognise a team member</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!userId) return;
            update((d) => {
              d.awards.unshift({
                id: newId(),
                userId,
                type,
                period: monthKey(new Date()),
                reason: reason.trim(),
                nominatedById: me!.id,
                quote: quote.trim() || undefined,
                featured: true,
              });
            });
            const name = state.users.find((u) => u.id === userId)?.fullName ?? "Team member";
            notify(
              userId,
              `You received: ${type}`,
              reason.trim() || "Congratulations!",
              "/leaderboard",
            );
            log("recognition", `${type} → ${name}`);
            toast.success(`${name} recognised`);
            setReason("");
            setQuote("");
            setOpen(false);
            onPublished?.();
          }}
        >
          <div className="space-y-2">
            <Label>Team member</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {people.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.fullName} · {u.department}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Award</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AWARD_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reason">Reason</Label>
            <Textarea
              id="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="quote">Quote (optional)</Label>
            <Input id="quote" value={quote} onChange={(e) => setQuote(e.target.value)} />
          </div>
          <Button type="submit" className="w-full">
            Publish recognition
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
