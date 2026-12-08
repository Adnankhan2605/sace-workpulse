import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, CalendarDays, CalendarRange, Download, Edit3, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { AppShell, EmptyState, Initials, PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { dateKey, useApp } from "@/lib/store";
import { fmtDateTime } from "@/lib/format";
import {
  EOD_PERIODS,
  downloadEodPdf,
  eodPeriodLabel,
  filterEodByDateRange,
  filterEodByPeriod,
  formatCustomDateRangeLabel,
  periodRangeLabel,
  type EodPeriod,
} from "@/lib/eod";
import { EodLogoutDialog } from "@/components/eod-logout-dialog";
import type { EodReport } from "@/lib/types";

export const Route = createFileRoute("/eod")({
  head: () => ({
    meta: [
      { title: "EOD Reports — SACE Portal" },
      {
        name: "description",
        content:
          "Daily, weekly, monthly and quarterly end-of-day reports with PDF download for an individual or the whole team.",
      },
      { property: "og:title", content: "EOD Reports — SACE Portal" },
      {
        property: "og:description",
        content: "End-of-day work reports across the SACE team, downloadable as PDF.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <EodPage />
    </AppShell>
  ),
});

function EodPage() {
  const { state, me, visibleUsers, can, canEditModule } = useApp();
  const isAdmin = can("view_all_eod");
  const canEditEod = canEditModule("eod");
  const [period, setPeriod] = React.useState<EodPeriod>("all");
  const [personId, setPersonId] = React.useState<string>(isAdmin ? "all" : (me?.id ?? "all"));
  const [fromDate, setFromDate] = React.useState<string>("");
  const [toDate, setToDate] = React.useState<string>("");
  const [writeDialogOpen, setWriteDialogOpen] = React.useState(false);
  const [writeInitialDate, setWriteInitialDate] = React.useState<string | null>(null);
  const [editingReport, setEditingReport] = React.useState<EodReport | null>(null);

  const todayKey = dateKey(new Date());
  const yesterdayKey = React.useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return dateKey(d);
  }, []);

  React.useEffect(() => {
    if (me && !isAdmin && personId === "all") {
      setPersonId(me.id);
    }
  }, [me, isAdmin, personId]);

  const missingMyPriorDates = React.useMemo(() => {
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
    return Array.from(dates).sort((a, b) => b.localeCompare(a));
  }, [me, state.attendance, state.eodReports, todayKey]);

  if (!me) return null;

  const openWriteForDate = (targetDate: string | null) => {
    setWriteInitialDate(targetDate);
    setWriteDialogOpen(true);
  };

  const scopeUsers = isAdmin ? visibleUsers() : [me];
  const scopeIds = scopeUsers.map((u) => u.id);

  const inScope = state.eodReports.filter(
    (r) => scopeIds.includes(r.userId) && (personId === "all" || r.userId === personId),
  );

  const hasCustomDates = Boolean(fromDate.trim() || toDate.trim());
  const isInvalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);

  // When a custom From/To date range is selected, filter inclusively across inScope records;
  // otherwise apply the quick period filter.
  const reports = isInvalidDateRange
    ? []
    : hasCustomDates
      ? filterEodByDateRange(
          period === "all" ? inScope : filterEodByPeriod(inScope, period),
          fromDate,
          toDate,
        )
      : filterEodByPeriod(inScope, period);

  const customRangeText = formatCustomDateRangeLabel(fromDate, toDate);
  const range = customRangeText ?? periodRangeLabel(period);

  const personName =
    personId === "all"
      ? "All team members"
      : (scopeUsers.find((u) => u.id === personId)?.fullName ?? "");

  // Aggregate metrics
  const totalHours = reports.reduce((acc, r) => acc + (r.hours || 0), 0);
  const uniqueContributors = new Set(reports.map((r) => r.userId)).size;

  const handleDownloadPdf = () => {
    if (isInvalidDateRange) {
      toast.error("Invalid date range: 'From Date' must be on or before 'To Date'.");
      return;
    }
    const headerPeriod = customRangeText
      ? `Custom Range (${customRangeText})`
      : eodPeriodLabel(period);
    downloadEodPdf({
      title: `${headerPeriod} EOD — ${personName}`,
      subtitle: `${range} · ${reports.length} report${reports.length === 1 ? "" : "s"}`,
      reports,
      users: state.users,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  };

  return (
    <>
      <PageHeader
        title="EOD Reports"
        description={
          isAdmin
            ? "End-of-day reports submitted across team members. Working hours are auto-calculated from punch in/out. Easily review, edit, write previous-date reports, or download PDF summaries."
            : "Your daily end-of-day reports. View logged hours, write reports for today or previous dates, edit past reports, or export as PDF."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canEditEod && (
              <>
                <Button
                  size="sm"
                  onClick={() => openWriteForDate(todayKey)}
                  className="gap-1.5 shadow-sm"
                >
                  <Plus className="h-4 w-4" /> Write today&apos;s EOD
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openWriteForDate(missingMyPriorDates[0] ?? yesterdayKey)}
                  className="gap-1.5 border-[#5B00A3]/35 text-[#5B00A3] hover:bg-[#5B00A3]/10 dark:border-purple-400/35 dark:text-purple-300"
                >
                  <CalendarDays className="h-4 w-4" /> Write previous date EOD
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={isInvalidDateRange}
              onClick={handleDownloadPdf}
            >
              <Download className="h-4 w-4" /> Download PDF
            </Button>
          </div>
        }
      />

      {/* Missing Previous Shift EOD Reports Banner */}
      {canEditEod && missingMyPriorDates.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-semibold">
                You have {missingMyPriorDates.length} previous shift date
                {missingMyPriorDates.length === 1 ? "" : "s"} without a submitted EOD report:
              </p>
              <p className="text-[11px] opacity-90">
                Click any date below to write and submit that day&apos;s EOD report.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {missingMyPriorDates.slice(0, 6).map((d) => (
              <Button
                key={d}
                size="sm"
                onClick={() => openWriteForDate(d)}
                className="h-7 px-2.5 text-xs bg-[#5B00A3] hover:bg-[#4a0085] text-white"
              >
                <CalendarDays className="h-3.5 w-3.5 mr-1" />
                Write {d} EOD
              </Button>
            ))}
          </div>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <p className="text-xs font-medium text-muted-foreground">Total Reports</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-foreground">{reports.length}</p>
        </div>
        <div className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <p className="text-xs font-medium text-muted-foreground">Total Hours Logged</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-primary">
            {Math.round(totalHours * 10) / 10}h
          </p>
        </div>
        <div className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <p className="text-xs font-medium text-muted-foreground">Avg Shift Length</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-foreground">
            {reports.length > 0 ? Math.round((totalHours / reports.length) * 10) / 10 : 0}h
          </p>
        </div>
        <div className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <p className="text-xs font-medium text-muted-foreground">Team Contributors</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-foreground">
            {uniqueContributors}
          </p>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-border/80 bg-card/60 p-3.5">
        <Select
          value={period}
          onValueChange={(v) => {
            setPeriod(v as EodPeriod);
          }}
        >
          <SelectTrigger className="w-44 h-9 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EOD_PERIODS.map((p) => (
              <SelectItem key={p} value={p}>
                {eodPeriodLabel(p)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isAdmin && (
          <Select value={personId} onValueChange={setPersonId}>
            <SelectTrigger className="w-56 h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All team members</SelectItem>
              {scopeUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.fullName} ({u.designation})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* Custom From – To Date Range Pickers */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-background/80 px-2.5 py-1.5">
          <CalendarRange className="h-3.5 w-3.5 text-primary shrink-0" />
          <label
            htmlFor="eod-from-date"
            className="text-[11px] font-semibold text-muted-foreground"
          >
            From:
          </label>
          <Input
            id="eod-from-date"
            type="date"
            value={fromDate}
            max={toDate || undefined}
            onChange={(e) => setFromDate(e.target.value)}
            className="h-7 w-36 text-xs px-2"
            aria-label="From Date"
          />
          <label htmlFor="eod-to-date" className="text-[11px] font-semibold text-muted-foreground">
            To:
          </label>
          <Input
            id="eod-to-date"
            type="date"
            value={toDate}
            min={fromDate || undefined}
            onChange={(e) => setToDate(e.target.value)}
            className="h-7 w-36 text-xs px-2"
            aria-label="To Date"
          />
          {hasCustomDates && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setFromDate("");
                setToDate("");
              }}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1"
              title="Clear custom date range"
            >
              <X className="h-3 w-3" /> Clear
            </Button>
          )}
        </div>

        <span className="self-center text-xs font-medium text-muted-foreground bg-muted/60 px-2.5 py-1 rounded-md">
          {range}
        </span>
      </div>

      {isInvalidDateRange && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs font-medium text-destructive"
        >
          Invalid date range: <strong>From Date ({fromDate})</strong> cannot be later than{" "}
          <strong>To Date ({toDate})</strong>. Please select a valid date range.
        </div>
      )}

      {reports.length === 0 ? (
        <EmptyState
          title="No EOD reports found for this filter"
          hint={
            hasCustomDates
              ? "No EOD records match the selected From–To date range. Try adjusting or clearing the date filter."
              : "Try selecting 'All Reports' or click 'Write previous date EOD' to create a report for any past date."
          }
          action={
            canEditEod ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => openWriteForDate(todayKey)} className="gap-1.5">
                  <Plus className="h-4 w-4" /> Write today&apos;s EOD
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openWriteForDate(missingMyPriorDates[0] ?? yesterdayKey)}
                  className="gap-1.5"
                >
                  <CalendarDays className="h-4 w-4" /> Write previous date EOD
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          {reports.map((r) => {
            const u = state.users.find((x) => x.id === r.userId);
            const canEdit =
              canEditEod &&
              (me?.role === "super_admin" || me?.role === "admin" || me?.id === r.userId);
            const linkedTasks = (r.taskIds ?? [])
              .map((id) => state.tasks.find((t) => t.id === id))
              .filter(Boolean);

            return (
              <Card key={r.id} className="rounded-2xl transition hover:border-primary/30">
                <CardContent className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
                    <div className="flex items-center gap-3">
                      <Initials name={u?.fullName ?? "?"} color={u?.avatarColor} size={36} />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-foreground">
                            {u?.fullName ?? "Unknown"}
                          </p>
                          <Badge variant="outline" className="text-[10px] uppercase font-mono">
                            {u?.department}
                          </Badge>
                          {r.status === "still_working" && (
                            <Badge
                              variant="outline"
                              className="border-amber-500/40 bg-amber-500/10 text-[10px] font-semibold text-amber-700 dark:text-amber-400"
                            >
                              Still working (EOD Pending)
                            </Badge>
                          )}
                          {r.autoLoggedOut && (
                            <Badge
                              variant="outline"
                              className="border-primary/40 bg-primary/10 text-[10px] font-semibold text-primary"
                            >
                              Auto Logged Out
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {r.date} ·{" "}
                          <span className="font-semibold text-primary">{r.hours}h logged</span> ·
                          submitted {fmtDateTime(r.submittedAt)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {canEdit && (r.status === "still_working" || r.autoLoggedOut) && (
                        <Button
                          size="sm"
                          onClick={() => openWriteForDate(r.date)}
                          className="h-8 gap-1 text-xs bg-[#5B00A3] hover:bg-[#4a0085] text-white"
                        >
                          <Edit3 className="h-3.5 w-3.5" /> Submit {r.date} EOD
                        </Button>
                      )}
                      {canEdit && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditingReport(r)}
                          className="h-8 gap-1 text-xs text-muted-foreground hover:text-foreground"
                        >
                          <Edit3 className="h-3.5 w-3.5" /> Edit
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          downloadEodPdf({
                            title: `EOD ${r.date} — ${u?.fullName ?? "Report"}`,
                            subtitle: `Single day report`,
                            reports: [r],
                            users: state.users,
                          })
                        }
                        className="h-8 gap-1 text-xs"
                      >
                        <Download className="h-3.5 w-3.5" /> PDF
                      </Button>
                    </div>
                  </div>

                  <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
                    <div className="rounded-lg bg-muted/30 p-3">
                      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Worked On
                      </dt>
                      <dd className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-foreground">
                        {r.worked || "—"}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-muted/30 p-3">
                      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Completed
                      </dt>
                      <dd className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-foreground">
                        {r.completed || "—"}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-muted/30 p-3">
                      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Blockers & Dependencies
                      </dt>
                      <dd className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-foreground">
                        {r.blockers ? (
                          <span className="text-amber-600 dark:text-amber-400">{r.blockers}</span>
                        ) : (
                          <span className="text-muted-foreground">None reported</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {linkedTasks.length > 0 && (
                    <div className="mt-3.5 flex flex-wrap items-center gap-1.5 pt-2 text-xs text-muted-foreground">
                      <span className="font-medium">Deliverables referenced:</span>
                      {linkedTasks.map((t) => (
                        <Badge key={t!.id} variant="secondary" className="text-[11px]">
                          ✓ {t!.title}
                        </Badge>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* New Report Dialog (Supports Today or Any Previous Date) */}
      {canEditEod && (
        <EodLogoutDialog
          open={writeDialogOpen}
          onOpenChange={setWriteDialogOpen}
          mode="write"
          initialDate={writeInitialDate}
          onDone={() => setWriteDialogOpen(false)}
        />
      )}

      {/* Edit Existing Report Dialog */}
      {canEditEod && editingReport && (
        <EodLogoutDialog
          open={!!editingReport}
          onOpenChange={(open) => {
            if (!open) setEditingReport(null);
          }}
          mode="edit"
          reportToEdit={editingReport}
          onDone={() => setEditingReport(null)}
        />
      )}
    </>
  );
}
