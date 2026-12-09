import * as React from "react";
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Loader2,
  MapPin,
  Pencil,
  RotateCcw,
  ShieldCheck,
  UserPlus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { roleLabel } from "@/components/app-shell";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isUserScheduleConfigured } from "@/lib/accounts.schemas";
import {
  canRoleHaveReportingAdmins,
  getReportingAuthorityForAdmin,
  getUserReportingAdminIds,
} from "@/lib/reporting";
import { PASSWORD_POLICY_ERROR, isStrongPassword } from "@/lib/security";
import { useApp } from "@/lib/store";
import {
  WEEKDAYS,
  WORK_MODE_VALUES,
  type ReportingAdminAuthority,
  type Role,
  type User,
  type WorkMode,
} from "@/lib/types";
import { isFixedShiftEnabled, isGeoFencingEnabled } from "@/lib/geofence";
import { cn } from "@/lib/utils";

const SHORT_DAY_LABEL: Record<string, string> = {
  Sunday: "Sun",
  Monday: "Mon",
  Tuesday: "Tue",
  Wednesday: "Wed",
  Thursday: "Thu",
  Friday: "Fri",
  Saturday: "Sat",
};

export interface SchedulePolicyDraft {
  fixedShiftEnabled: boolean;
  shiftStartTime: string;
  shiftEndTime: string;
  weekOffs: string[];
  casualBalance: number;
  sickBalance: number;
  workMode: WorkMode;
  geoFencingEnabled: boolean;
}

const DEFAULT_SCHEDULE_POLICY_DRAFT: SchedulePolicyDraft = {
  fixedShiftEnabled: false,
  shiftStartTime: "09:30",
  shiftEndTime: "18:30",
  weekOffs: ["Sunday"],
  casualBalance: 12,
  sickBalance: 12,
  workMode: "WFO",
  geoFencingEnabled: true,
};

export function UserPolicyBadge({
  user,
  className,
}: {
  user: Pick<
    User,
    | "shiftStartTime"
    | "shiftEndTime"
    | "fixedShift"
    | "fixedShiftEnabled"
    | "weekOffs"
    | "workMode"
    | "geoFenceMandatory"
    | "geoFencingEnabled"
  >;
  className?: string;
}) {
  const isFixed = isFixedShiftEnabled(user);
  const isFlexible = !isFixed;
  const scheduleSet = isUserScheduleConfigured(user);
  const workMode: WorkMode = user.workMode ?? "WFO";
  const geoEnabled = user.geoFencingEnabled ?? user.geoFenceMandatory ?? true;

  if (!isFlexible && !scheduleSet && workMode === "WFO" && geoEnabled) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground whitespace-nowrap",
          className,
        )}
        title="Fixed Shift (09:30–18:30), WFO, Geo-Fencing On."
      >
        Default Policy
      </span>
    );
  }

  const timeRange = isFlexible
    ? "Flexible Shift • 9h/day Target"
    : user.shiftStartTime || user.shiftEndTime
      ? `${user.shiftStartTime || "09:30"}–${user.shiftEndTime || "18:30"}`
      : "09:30–18:30";

  const weekOffSummary =
    Array.isArray(user.weekOffs) && user.weekOffs.length > 0
      ? `${user.weekOffs.map((d) => SHORT_DAY_LABEL[d] ?? d.slice(0, 3)).join(", ")} off`
      : "No week-off set";

  return (
    <span
      className={cn(
        "inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[#5B00A3]/25 bg-[#5B00A3]/8 px-2 py-0.5 text-[11px] font-medium text-[#2D0029] dark:border-purple-400/30 dark:bg-purple-500/15 dark:text-purple-200 tabular-nums",
        className,
      )}
    >
      <span>{timeRange}</span>
      <span aria-hidden="true">·</span>
      <span>{weekOffSummary}</span>
      <span aria-hidden="true">·</span>
      <span>{workMode}</span>
      <span aria-hidden="true">·</span>
      <span>{geoEnabled ? "Geo-Fencing On" : "Geo-Fencing Off"}</span>
    </span>
  );
}

export function ReportingAuthorityBadge({
  authority,
  className,
}: {
  authority?: ReportingAdminAuthority | null | undefined;
  className?: string | undefined;
}) {
  const isMonitorOnly = authority === "monitor_only";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        isMonitorOnly
          ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300"
          : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
        className,
      )}
      title={
        isMonitorOnly
          ? "Reporting admin can monitor work & attendance only (cannot assign tasks)"
          : "Reporting admin can assign tasks and monitor progress"
      }
    >
      {isMonitorOnly ? "Monitor Only" : "Assign & Monitor"}
    </span>
  );
}

export function ReportingAdminsPicker({
  admins,
  selectedIds,
  authorities,
  excludeUserId,
  onChange,
  compact = false,
  disabled = false,
}: {
  admins: User[];
  selectedIds: string[];
  authorities: Record<string, ReportingAdminAuthority>;
  excludeUserId?: string | undefined;
  onChange: (nextIds: string[], nextAuthorities: Record<string, ReportingAdminAuthority>) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const adminMap = React.useMemo(() => new Map(admins.map((a) => [a.id, a])), [admins]);
  const availableAdmins = React.useMemo(
    () => admins.filter((a) => a.id !== excludeUserId && !selectedIds.includes(a.id)),
    [admins, excludeUserId, selectedIds],
  );

  const handleAdd = (adminId: string) => {
    if (!adminId || selectedIds.includes(adminId) || adminId === excludeUserId) return;
    const nextIds = [...selectedIds, adminId];
    const nextAuth: Record<string, ReportingAdminAuthority> = {
      ...authorities,
      [adminId]: authorities[adminId] ?? "assign_and_monitor",
    };
    onChange(nextIds, nextAuth);
  };

  const handleRemove = (adminId: string) => {
    const nextIds = selectedIds.filter((id) => id !== adminId);
    const nextAuth: Record<string, ReportingAdminAuthority> = {};
    for (const id of nextIds) {
      nextAuth[id] = authorities[id] ?? "assign_and_monitor";
    }
    onChange(nextIds, nextAuth);
  };

  const handleAuthorityChange = (adminId: string, val: ReportingAdminAuthority) => {
    onChange(selectedIds, {
      ...authorities,
      [adminId]: val,
    });
  };

  return (
    <div className="space-y-2">
      <Select
        value=""
        onValueChange={handleAdd}
        disabled={disabled || availableAdmins.length === 0}
      >
        <SelectTrigger className={cn(compact ? "h-8 text-xs" : "text-sm")}>
          <SelectValue
            placeholder={
              availableAdmins.length === 0
                ? selectedIds.length > 0
                  ? "All eligible admins assigned"
                  : "No eligible admins available"
                : selectedIds.length === 0
                  ? "Assign reporting admin(s)…"
                  : `+ Add another reporting admin (${selectedIds.length} assigned)`
            }
          />
        </SelectTrigger>
        <SelectContent>
          {availableAdmins.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.fullName} ({roleLabel(a.role)})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {selectedIds.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">Unassigned — no reporting admin yet.</p>
      ) : (
        <div className="space-y-1.5">
          {selectedIds.map((adminId) => {
            const admin = adminMap.get(adminId);
            const auth = authorities[adminId] ?? "assign_and_monitor";
            return (
              <div
                key={adminId}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25",
                  compact ? "px-2.5 py-1.5" : "px-3 py-2",
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">
                    {admin?.fullName ?? adminId}
                  </p>
                  {admin && (
                    <p className="truncate text-[10px] text-muted-foreground">
                      {roleLabel(admin.role)} · {admin.department}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Select
                    value={auth}
                    onValueChange={(v) =>
                      handleAuthorityChange(adminId, v as ReportingAdminAuthority)
                    }
                    disabled={disabled}
                  >
                    <SelectTrigger className="h-7 w-[155px] text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="assign_and_monitor">Assign &amp; Monitor</SelectItem>
                      <SelectItem value="monitor_only">Monitor Only</SelectItem>
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    onClick={() => handleRemove(adminId)}
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    title="Remove reporting admin"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SchedulePolicyEditorFields({
  value,
  onChange,
  idPrefix = "policy",
  officeRadiusMeters = 100,
}: {
  value: SchedulePolicyDraft;
  onChange: React.Dispatch<React.SetStateAction<SchedulePolicyDraft>>;
  idPrefix?: string;
  officeRadiusMeters?: number;
}) {
  const toggleDay = (day: string) => {
    onChange((prev) => {
      const exists = prev.weekOffs.includes(day);
      return {
        ...prev,
        weekOffs: exists ? prev.weekOffs.filter((d) => d !== day) : [...prev.weekOffs, day],
      };
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
        <div className="min-w-0 space-y-0.5">
          <Label
            htmlFor={`${idPrefix}-geo-fencing`}
            className="text-xs font-semibold text-foreground flex items-center gap-1.5"
          >
            <MapPin className="h-3.5 w-3.5 text-[#8A007E]" />
            Geo-Fencing (Office Location Check)
          </Label>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Require employees to be within the configured office radius ({officeRadiusMeters}m) when
            punching in.
          </p>
        </div>
        <Switch
          id={`${idPrefix}-geo-fencing`}
          checked={value.geoFencingEnabled}
          onCheckedChange={(checked) => onChange((p) => ({ ...p, geoFencingEnabled: checked }))}
          aria-label="Geo-Fencing (Office Location Check)"
        />
      </div>

      <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <Label
              htmlFor={`${idPrefix}-fixed-shift`}
              className="text-xs font-semibold text-foreground"
            >
              Fixed Shift Schedule (9:30 AM Start)
            </Label>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Enforce fixed shift start timing ({value.shiftStartTime || "09:30"}) and late-arrival
              tracking. When OFF, employees can punch in/out anytime toward a 9-hour daily target.
            </p>
          </div>
          <Switch
            id={`${idPrefix}-fixed-shift`}
            checked={value.fixedShiftEnabled}
            onCheckedChange={(checked) =>
              onChange((p) => ({
                ...p,
                fixedShiftEnabled: checked,
                shiftStartTime: p.shiftStartTime || "09:30",
                shiftEndTime: p.shiftEndTime || "18:30",
              }))
            }
            aria-label="Fixed Shift Schedule"
          />
        </div>

        {value.fixedShiftEnabled && (
          <div className="grid gap-3 sm:grid-cols-2 border-t border-border/60 pt-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-shift-start`} className="text-xs font-medium">
                Shift Login Time
              </Label>
              <Input
                id={`${idPrefix}-shift-start`}
                type="time"
                value={value.shiftStartTime}
                onChange={(e) => onChange((p) => ({ ...p, shiftStartTime: e.target.value }))}
                className="h-9 bg-background tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-shift-end`} className="text-xs font-medium">
                Shift Logout Time
              </Label>
              <Input
                id={`${idPrefix}-shift-end`}
                type="time"
                value={value.shiftEndTime}
                onChange={(e) => onChange((p) => ({ ...p, shiftEndTime: e.target.value }))}
                className="h-9 bg-background tabular-nums"
              />
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs font-medium">Week-Off Days</Label>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => {
            const active = value.weekOffs.includes(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() => toggleDay(day)}
                aria-pressed={active}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "border-[#5B00A3] bg-[#5B00A3] text-white"
                    : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
                )}
              >
                {SHORT_DAY_LABEL[day]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-casual-bal`} className="text-xs font-medium">
            Casual Leave Quota (CL)
          </Label>
          <Input
            id={`${idPrefix}-casual-bal`}
            type="number"
            min={0}
            max={365}
            value={value.casualBalance}
            onChange={(e) =>
              onChange((p) => ({
                ...p,
                casualBalance: Math.max(0, Math.min(365, Math.trunc(Number(e.target.value) || 0))),
              }))
            }
            className="h-9 tabular-nums"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-sick-bal`} className="text-xs font-medium">
            Sick Leave Quota (SL)
          </Label>
          <Input
            id={`${idPrefix}-sick-bal`}
            type="number"
            min={0}
            max={365}
            value={value.sickBalance}
            onChange={(e) =>
              onChange((p) => ({
                ...p,
                sickBalance: Math.max(0, Math.min(365, Math.trunc(Number(e.target.value) || 0))),
              }))
            }
            className="h-9 tabular-nums"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs font-medium">Work Mode</Label>
        <div className="grid grid-cols-3 rounded-lg border border-border bg-muted/40 p-1">
          {WORK_MODE_VALUES.map((mode) => {
            const selected = value.workMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() =>
                  onChange((p) => ({
                    ...p,
                    workMode: mode,
                  }))
                }
                aria-pressed={selected}
                className={cn(
                  "rounded-md py-1.5 text-xs font-semibold transition-colors",
                  selected
                    ? "bg-[#5B00A3] text-white shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function CreateUserForm({
  onCreated,
  onCancel,
  idPrefix = "create-user",
}: {
  onCreated?: (user?: User) => void;
  onCancel?: () => void;
  idPrefix?: string;
}) {
  const { state, me, createAccount, log } = useApp();
  const isSuperAdmin = me?.role === "super_admin";
  const admins = React.useMemo(
    () =>
      state.users.filter(
        (u) => u.role !== "member" && u.email.toLowerCase() !== "superadmin@sace.com",
      ),
    [state.users],
  );

  const departmentHeadCandidates = React.useMemo(
    () =>
      state.users
        .filter((u) => u.active && u.email.toLowerCase() !== "superadmin@sace.com")
        .sort(
          (a, b) =>
            Number(Boolean(b.isDepartmentHead)) - Number(Boolean(a.isDepartmentHead)) ||
            a.fullName.localeCompare(b.fullName),
        ),
    [state.users],
  );

  const [busyMode, setBusyMode] = React.useState<"skip" | "schedule" | null>(null);
  const [scheduleExpanded, setScheduleExpanded] = React.useState(false);

  const [core, setCore] = React.useState(() => ({
    fullName: "",
    email: "",
    password: "",
    designation: "",
    department: "",
    role: "member" as Role,
    departmentHeadId: "none",
    isDepartmentHead: false,
    reportingAdminIds: !isSuperAdmin && me?.id ? [me.id] : ([] as string[]),
    reportingAdminAuthorities: (!isSuperAdmin && me?.id
      ? { [me.id]: "assign_and_monitor" }
      : {}) as Record<string, ReportingAdminAuthority>,
  }));

  const companyGeoDefault =
    state.companySettings?.geoFencingEnabled ??
    state.officeGeofence?.geoFencingEnabled ??
    state.officeGeofence?.enabled ??
    true;
  const companyFixedDefault =
    state.companySettings?.fixedShiftEnabled ?? state.officeGeofence?.fixedShiftEnabled ?? false;

  const [policy, setPolicy] = React.useState<SchedulePolicyDraft>(() => ({
    ...DEFAULT_SCHEDULE_POLICY_DRAFT,
    geoFencingEnabled: companyGeoDefault,
    fixedShiftEnabled: companyFixedDefault,
  }));

  const submitAccount = async (skipSchedule: boolean) => {
    const fullName = core.fullName.trim();
    const email = core.email.trim().toLowerCase();

    if (fullName.length < 2) {
      toast.error("Please enter the employee's full name (at least 2 characters).");
      return;
    }
    if (!email || !email.includes("@")) {
      toast.error("Please enter a valid email address.");
      return;
    }
    if (state.users.some((u) => u.email.toLowerCase() === email)) {
      toast.error("An account with that email already exists.");
      return;
    }
    if (!isStrongPassword(core.password)) {
      toast.error(PASSWORD_POLICY_ERROR);
      return;
    }

    const assignedRole: Role = isSuperAdmin ? core.role : "member";
    const supportsReporting = canRoleHaveReportingAdmins(assignedRole);
    const reportingAdminIds = supportsReporting
      ? core.reportingAdminIds.length > 0
        ? core.reportingAdminIds
        : !isSuperAdmin && assignedRole === "member" && me?.id
          ? [me.id]
          : []
      : [];
    const reportingAdminId = reportingAdminIds[0] ?? null;
    const reportingAdminAuthorities: Record<string, ReportingAdminAuthority> = {};
    for (const adminId of reportingAdminIds) {
      reportingAdminAuthorities[adminId] =
        core.reportingAdminAuthorities[adminId] ?? "assign_and_monitor";
    }
    const reportingAdminAuthority: ReportingAdminAuthority =
      reportingAdminIds.length > 0 &&
      reportingAdminIds.every((id) => reportingAdminAuthorities[id] === "monitor_only")
        ? "monitor_only"
        : (reportingAdminAuthorities[reportingAdminIds[0] ?? ""] ?? "assign_and_monitor");

    const departmentHeadId =
      core.departmentHeadId && core.departmentHeadId !== "none" ? core.departmentHeadId : null;

    setBusyMode(skipSchedule ? "skip" : "schedule");
    const res = await createAccount({
      fullName,
      email,
      password: core.password,
      designation: core.designation.trim() || roleLabel(assignedRole),
      department: core.department.trim() || "General",
      role: assignedRole,
      reportingAdminId,
      reportingAdminIds,
      reportingAdminAuthority,
      reportingAdminAuthorities,
      departmentHeadId,
      isDepartmentHead: core.isDepartmentHead,
      avatarColor: assignedRole === "member" ? "var(--brand-gold)" : "var(--brand-purple)",
      skipSchedule,
      ...(skipSchedule
        ? {}
        : {
            fixedShift: policy.fixedShiftEnabled,
            fixedShiftEnabled: policy.fixedShiftEnabled,
            shiftStartTime: policy.fixedShiftEnabled ? policy.shiftStartTime.trim() || null : null,
            shiftEndTime: policy.fixedShiftEnabled ? policy.shiftEndTime.trim() || null : null,
            weekOffs: policy.weekOffs,
            casualBalance: policy.casualBalance,
            sickBalance: policy.sickBalance,
            workMode: policy.workMode,
            geoFenceMandatory: policy.geoFencingEnabled,
            geoFencingEnabled: policy.geoFencingEnabled,
          }),
    });
    setBusyMode(null);

    if (!res.ok) {
      toast.error(res.error ?? "Could not create the account.");
      return;
    }

    log(
      "account_created",
      `${fullName} (${roleLabel(assignedRole)})${
        core.isDepartmentHead ? " · Department Head" : ""
      }${
        skipSchedule
          ? " · default policy"
          : policy.fixedShiftEnabled
            ? " · fixed shift schedule"
            : " · flexible shift timing"
      }`,
    );
    toast.success(
      skipSchedule
        ? `${fullName} created with default attendance policy and can sign in immediately.`
        : `${fullName} created with custom schedule & policy and can sign in immediately.`,
    );

    setCore({
      fullName: "",
      email: "",
      password: "",
      designation: "",
      department: "",
      role: "member",
      departmentHeadId: "none",
      isDepartmentHead: false,
      reportingAdminIds: !isSuperAdmin && me?.id ? [me.id] : [],
      reportingAdminAuthorities: !isSuperAdmin && me?.id ? { [me.id]: "assign_and_monitor" } : {},
    });
    setPolicy({
      ...DEFAULT_SCHEDULE_POLICY_DRAFT,
      geoFencingEnabled: companyGeoDefault,
      fixedShiftEnabled: companyFixedDefault,
    });
    setScheduleExpanded(false);
    onCreated?.(res.user);
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submitAccount(!scheduleExpanded);
      }}
    >
      {/* Core Identity Fields */}
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-name`}>Full name *</Label>
          <Input
            id={`${idPrefix}-name`}
            value={core.fullName}
            onChange={(e) => setCore((f) => ({ ...f, fullName: e.target.value }))}
            placeholder="e.g. Ayesha Khan"
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-email`}>Email *</Label>
          <Input
            id={`${idPrefix}-email`}
            type="email"
            value={core.email}
            onChange={(e) => setCore((f) => ({ ...f, email: e.target.value }))}
            placeholder="name@sacegroup.com"
            required
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${idPrefix}-password`}>Password (min 12 chars) *</Label>
          <Input
            id={`${idPrefix}-password`}
            type="password"
            autoComplete="new-password"
            value={core.password}
            onChange={(e) => setCore((f) => ({ ...f, password: e.target.value }))}
            placeholder="Upper, lower, number & symbol"
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-designation`}>Designation</Label>
          <Input
            id={`${idPrefix}-designation`}
            value={core.designation}
            onChange={(e) => setCore((f) => ({ ...f, designation: e.target.value }))}
            placeholder="Team Member"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-department`}>Team / Department</Label>
          <Input
            id={`${idPrefix}-department`}
            value={core.department}
            onChange={(e) => setCore((f) => ({ ...f, department: e.target.value }))}
            placeholder="e.g. Sales, Engineering, Operations"
          />
        </div>

        {isSuperAdmin && (
          <div className="space-y-1.5">
            <Label>Role</Label>
            <Select
              value={core.role}
              onValueChange={(v) => setCore((f) => ({ ...f, role: v as Role }))}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="super_admin">Super Admin</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="member">Team Member</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-dept-head`}>Department Head</Label>
          <Select
            value={core.departmentHeadId}
            onValueChange={(v) => setCore((f) => ({ ...f, departmentHeadId: v }))}
          >
            <SelectTrigger id={`${idPrefix}-dept-head`}>
              <SelectValue placeholder="Assign a Department Head (optional)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No Department Head Assigned</SelectItem>
              {departmentHeadCandidates.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.fullName} · {u.department}
                  {u.isDepartmentHead ? " (Dept Head)" : ` (${roleLabel(u.role)})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 sm:col-span-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-[#5B00A3]" />
              Designate as Department Head
            </p>
            <p className="text-[11px] text-muted-foreground">
              Mark this user account as a Department Head so team members can be assigned under
              them.
            </p>
          </div>
          <Switch
            checked={core.isDepartmentHead}
            onCheckedChange={(checked) => setCore((f) => ({ ...f, isDepartmentHead: checked }))}
            aria-label="Designate as Department Head"
          />
        </div>

        {canRoleHaveReportingAdmins(isSuperAdmin ? core.role : "member") && admins.length > 0 && (
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Reporting Admins &amp; Task Authority</Label>
            <ReportingAdminsPicker
              admins={admins}
              selectedIds={core.reportingAdminIds}
              authorities={core.reportingAdminAuthorities}
              onChange={(nextIds, nextAuthorities) =>
                setCore((f) => ({
                  ...f,
                  reportingAdminIds: nextIds,
                  reportingAdminAuthorities: nextAuthorities,
                }))
              }
            />
          </div>
        )}
      </div>

      {/* Collapsible / Optional Work Schedule, Leaves & Attendance Policy */}
      <div className="overflow-hidden rounded-xl border border-border bg-muted/25">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <button
            type="button"
            onClick={() => setScheduleExpanded((v) => !v)}
            className="flex flex-1 items-center gap-2 text-left min-w-0"
          >
            {scheduleExpanded ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-[#5B00A3]" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground truncate">
                Work Schedule, Leaves & Attendance Policy (Optional)
              </p>
              <p className="text-xs text-muted-foreground truncate">
                {scheduleExpanded
                  ? "Custom shift times, week-offs, leave quotas, work mode & geofence"
                  : "Using safe defaults (CL 12, SL 12, WFO, Geofence On) · Configure anytime later"}
              </p>
            </div>
          </button>
          <Button
            type="button"
            variant={scheduleExpanded ? "ghost" : "outline"}
            size="sm"
            onClick={() => setScheduleExpanded((v) => !v)}
            className="h-8 shrink-0 text-xs"
          >
            {scheduleExpanded ? "Skip for Now" : "Add Schedule & Policy Details"}
          </Button>
        </div>

        {scheduleExpanded && (
          <div className="border-t border-border bg-card p-4">
            <SchedulePolicyEditorFields
              value={policy}
              onChange={setPolicy}
              idPrefix={`${idPrefix}-sched`}
              officeRadiusMeters={state.officeGeofence?.radiusMeters ?? 100}
            />
          </div>
        )}
      </div>

      {/* Dual Submission Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/60">
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            disabled={busyMode !== null}
            className="mr-auto"
          >
            Cancel
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={busyMode !== null}
          onClick={() => void submitAccount(true)}
          className="gap-1.5"
        >
          {busyMode === "skip" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Create Account & Skip Schedule
        </Button>
        <Button
          type="button"
          disabled={busyMode !== null}
          onClick={() => void submitAccount(false)}
          className="gap-1.5 bg-[#5B00A3] text-white hover:bg-[#490083]"
        >
          {busyMode === "schedule" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <UserPlus className="h-3.5 w-3.5" />
          )}
          Create Account with Schedule
        </Button>
      </div>
    </form>
  );
}

export function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (user?: User) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-[#5B00A3]" />
            Create Team Account
          </DialogTitle>
          <DialogDescription>
            Enter core credentials to onboard immediately. Work schedule, leave quotas, and
            attendance policy are optional and can be skipped or edited anytime later.
          </DialogDescription>
        </DialogHeader>
        <CreateUserForm
          idPrefix="modal-user"
          onCancel={() => onOpenChange(false)}
          onCreated={(u) => {
            onOpenChange(false);
            onCreated?.(u);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

export type EditablePolicyUser = Pick<
  User,
  | "id"
  | "fullName"
  | "email"
  | "designation"
  | "department"
  | "casualBalance"
  | "sickBalance"
  | "shiftStartTime"
  | "shiftEndTime"
  | "fixedShift"
  | "fixedShiftEnabled"
  | "weekOffs"
  | "workMode"
  | "geoFenceMandatory"
  | "geoFencingEnabled"
>;

export function EditUserPolicyDialog({
  user,
  open,
  onOpenChange,
  onSaved,
}: {
  user: EditablePolicyUser | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { state, saveUser, log } = useApp();
  const [saving, setSaving] = React.useState(false);
  const [policy, setPolicy] = React.useState<SchedulePolicyDraft>(DEFAULT_SCHEDULE_POLICY_DRAFT);

  React.useEffect(() => {
    if (!user) return;
    const isFixed = isFixedShiftEnabled(user, state.companySettings ?? state.officeGeofence);
    const isGeo = isGeoFencingEnabled(
      {
        geoFencingEnabled: user.geoFencingEnabled,
        geoFenceMandatory: user.geoFenceMandatory,
      },
      state.companySettings ?? state.officeGeofence,
    );
    setPolicy({
      fixedShiftEnabled: isFixed,
      shiftStartTime: user.shiftStartTime ?? "09:30",
      shiftEndTime: user.shiftEndTime ?? "18:30",
      weekOffs:
        Array.isArray(user.weekOffs) && user.weekOffs.length > 0 ? user.weekOffs : ["Sunday"],
      casualBalance: Number(user.casualBalance ?? 12),
      sickBalance: Number(user.sickBalance ?? 12),
      workMode: user.workMode ?? "WFO",
      geoFencingEnabled: isGeo,
    });
  }, [user, state.companySettings, state.officeGeofence]);

  if (!user) return null;

  const isCurrentlyDefault = !isUserScheduleConfigured(user);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const nextStart = policy.fixedShiftEnabled ? policy.shiftStartTime.trim() || null : null;
    const nextEnd = policy.fixedShiftEnabled ? policy.shiftEndTime.trim() || null : null;
    const res = await saveUser({
      userId: user.id,
      fixedShift: policy.fixedShiftEnabled,
      fixedShiftEnabled: policy.fixedShiftEnabled,
      shiftStartTime: nextStart,
      shiftEndTime: nextEnd,
      weekOffs: policy.weekOffs,
      casualBalance: policy.casualBalance,
      sickBalance: policy.sickBalance,
      workMode: policy.workMode,
      geoFenceMandatory: policy.geoFencingEnabled,
      geoFencingEnabled: policy.geoFencingEnabled,
    });
    setSaving(false);

    if (!res.ok) {
      toast.error(res.error ?? "Could not update schedule & policy.");
      return;
    }

    const timingSummary = policy.fixedShiftEnabled
      ? `${nextStart || "09:30"}–${nextEnd || "18:30"}`
      : "Flexible Shift • 9h/day Target";
    log(
      "policy_updated",
      `${user.fullName}: ${timingSummary}, ${policy.workMode}, Geo-Fencing ${policy.geoFencingEnabled ? "On" : "Off"}`,
    );
    toast.success(`Updated schedule & policy for ${user.fullName}.`);
    onOpenChange(false);
    onSaved?.();
  };

  const handleResetToDefault = async () => {
    const defaultGeo =
      state.companySettings?.geoFencingEnabled ??
      state.officeGeofence?.geoFencingEnabled ??
      state.officeGeofence?.enabled ??
      true;
    const defaultFixed =
      state.companySettings?.fixedShiftEnabled ?? state.officeGeofence?.fixedShiftEnabled ?? false;
    setSaving(true);
    const res = await saveUser({
      userId: user.id,
      fixedShift: defaultFixed,
      fixedShiftEnabled: defaultFixed,
      shiftStartTime: null,
      shiftEndTime: null,
      weekOffs: null,
      workMode: "WFO",
      geoFenceMandatory: defaultGeo,
      geoFencingEnabled: defaultGeo,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error(res.error ?? "Could not reset policy.");
      return;
    }
    log("policy_reset", `${user.fullName}: Reset to Company Default Policy`);
    toast.success(`${user.fullName} set back to Company Default Policy.`);
    onOpenChange(false);
    onSaved?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-[#5B00A3]" />
            Work Schedule & Policy · {user.fullName}
          </DialogTitle>
          <DialogDescription>
            {user.designation} · {user.department}
            {isCurrentlyDefault ? " · Currently using Default Policy" : ""}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSave} className="space-y-4">
          <SchedulePolicyEditorFields
            value={policy}
            onChange={setPolicy}
            idPrefix={`edit-policy-${user.id}`}
            officeRadiusMeters={state.officeGeofence?.radiusMeters ?? 100}
          />
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleResetToDefault()}
              disabled={saving}
              className="gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset to Default Policy
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={saving}
                className="gap-1.5 bg-[#5B00A3] text-white hover:bg-[#490083]"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                Save Policy
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type EditableProfileUser = Pick<
  User,
  | "id"
  | "fullName"
  | "email"
  | "designation"
  | "department"
  | "role"
  | "reportingAdminId"
  | "reportingAdminIds"
  | "reportingAdminAuthority"
  | "reportingAdminAuthorities"
  | "departmentHeadId"
  | "isDepartmentHead"
  | "active"
>;

export function EditUserProfileDialog({
  user,
  open,
  onOpenChange,
  onSaved,
}: {
  user: EditableProfileUser | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { state, me, saveUser, log } = useApp();
  const isSuperAdmin = me?.role === "super_admin";
  const admins = React.useMemo(
    () =>
      state.users.filter(
        (u) => u.role !== "member" && u.email.toLowerCase() !== "superadmin@sace.com",
      ),
    [state.users],
  );
  const departmentHeadCandidates = React.useMemo(
    () =>
      state.users
        .filter(
          (u) => u.active && u.id !== user?.id && u.email.toLowerCase() !== "superadmin@sace.com",
        )
        .sort(
          (a, b) =>
            Number(Boolean(b.isDepartmentHead)) - Number(Boolean(a.isDepartmentHead)) ||
            a.fullName.localeCompare(b.fullName),
        ),
    [state.users, user?.id],
  );

  const [saving, setSaving] = React.useState(false);
  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [designation, setDesignation] = React.useState("");
  const [department, setDepartment] = React.useState("");
  const [role, setRole] = React.useState<Role>("member");
  const [departmentHeadId, setDepartmentHeadId] = React.useState<string>("none");
  const [isDepartmentHead, setIsDepartmentHead] = React.useState(false);
  const [reportingAdminIds, setReportingAdminIds] = React.useState<string[]>([]);
  const [reportingAdminAuthorities, setReportingAdminAuthorities] = React.useState<
    Record<string, ReportingAdminAuthority>
  >({});
  const [active, setActive] = React.useState(true);
  const [password, setPassword] = React.useState("");

  React.useEffect(() => {
    if (!user || !open) return;
    const ids = getUserReportingAdminIds(user);
    const auths: Record<string, ReportingAdminAuthority> = {};
    for (const id of ids) {
      auths[id] = getReportingAuthorityForAdmin(user, id);
    }
    setFullName(user.fullName ?? "");
    setEmail(user.email ?? "");
    setDesignation(user.designation ?? "");
    setDepartment(user.department ?? "General");
    setRole(user.role ?? "member");
    setDepartmentHeadId(user.departmentHeadId || "none");
    setIsDepartmentHead(Boolean(user.isDepartmentHead));
    setReportingAdminIds(ids);
    setReportingAdminAuthorities(auths);
    setActive(user.active ?? true);
    setPassword("");
  }, [user, open]);

  if (!user) return null;

  const isSelf = me?.id === user.id;
  const canEditRole = isSuperAdmin && !isSelf;
  const canEditDeptHead = isSuperAdmin || me?.role === "admin";
  const canEditTeamAndReporting =
    !isSelf &&
    canRoleHaveReportingAdmins(role) &&
    (isSuperAdmin || (me?.role === "admin" && role === "member"));
  const canToggleActive =
    !isSelf && (isSuperAdmin || (me?.role === "admin" && user.role === "member"));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextName = fullName.trim();
    const nextEmail = email.trim().toLowerCase();

    if (nextName.length < 2) {
      toast.error("Full name must be at least 2 characters.");
      return;
    }
    if (!nextEmail || !nextEmail.includes("@")) {
      toast.error("Please enter a valid email address.");
      return;
    }
    if (state.users.some((u) => u.id !== user.id && u.email.toLowerCase() === nextEmail)) {
      toast.error("Another account already uses that email address.");
      return;
    }
    if (password.trim() && !isStrongPassword(password)) {
      toast.error(PASSWORD_POLICY_ERROR);
      return;
    }

    const sanitizedIds = reportingAdminIds.filter((id) => id !== user.id);
    const primaryAuthority: ReportingAdminAuthority =
      sanitizedIds.length > 0 &&
      sanitizedIds.every((id) => reportingAdminAuthorities[id] === "monitor_only")
        ? "monitor_only"
        : (reportingAdminAuthorities[sanitizedIds[0] ?? ""] ?? "assign_and_monitor");

    setSaving(true);
    const res = await saveUser({
      userId: user.id,
      fullName: nextName,
      email: nextEmail,
      designation: designation.trim() || roleLabel(role),
      department: department.trim() || "General",
      ...(canEditRole ? { role } : {}),
      ...(canToggleActive ? { active } : {}),
      ...(canEditDeptHead
        ? {
            departmentHeadId:
              departmentHeadId && departmentHeadId !== "none" && departmentHeadId !== user.id
                ? departmentHeadId
                : null,
            isDepartmentHead,
          }
        : {}),
      ...(canEditTeamAndReporting
        ? {
            reportingAdminId: sanitizedIds[0] ?? null,
            reportingAdminIds: sanitizedIds,
            reportingAdminAuthority: primaryAuthority,
            reportingAdminAuthorities,
          }
        : {}),
      ...(password.trim() ? { password: password.trim() } : {}),
    });
    setSaving(false);

    if (!res.ok) {
      toast.error(res.error ?? "Could not update profile.");
      return;
    }

    log("profile_updated", `Updated profile for ${nextName}`);
    toast.success(`Updated profile for ${nextName}.`);
    onOpenChange(false);
    onSaved?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="h-4 w-4 text-[#5B00A3]" />
            Edit Profile · {user.fullName}
          </DialogTitle>
          <DialogDescription>
            Update account details, team assignment, Department Head, reporting admin, and
            authority. Changes reflect immediately across the portal.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`edit-prof-name-${user.id}`}>Full name *</Label>
              <Input
                id={`edit-prof-name-${user.id}`}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-prof-email-${user.id}`}>Email *</Label>
              <Input
                id={`edit-prof-email-${user.id}`}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-prof-desig-${user.id}`}>Designation</Label>
              <Input
                id={`edit-prof-desig-${user.id}`}
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                placeholder="Role / Title"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-prof-dept-${user.id}`}>Team / Department</Label>
              <Input
                id={`edit-prof-dept-${user.id}`}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="e.g. Sales, Engineering"
              />
            </div>

            {canEditRole && (
              <div className="space-y-1.5">
                <Label>Role</Label>
                <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="super_admin">Super Admin</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="member">Team Member</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {canEditDeptHead && (
              <div className="space-y-1.5">
                <Label htmlFor={`edit-prof-dept-head-${user.id}`}>Department Head</Label>
                <Select value={departmentHeadId} onValueChange={setDepartmentHeadId}>
                  <SelectTrigger id={`edit-prof-dept-head-${user.id}`}>
                    <SelectValue placeholder="Assign a Department Head" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No Department Head Assigned</SelectItem>
                    {departmentHeadCandidates.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.fullName} · {u.department}
                        {u.isDepartmentHead ? " (Dept Head)" : ` (${roleLabel(u.role)})`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {canEditDeptHead && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 sm:col-span-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#5B00A3]" />
                    Designate as Department Head
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Mark this user account as leading their department.
                  </p>
                </div>
                <Switch
                  checked={isDepartmentHead}
                  onCheckedChange={setIsDepartmentHead}
                  aria-label="Designate as Department Head"
                />
              </div>
            )}

            {canEditTeamAndReporting && (
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Reporting Admins &amp; Task Authority</Label>
                <ReportingAdminsPicker
                  admins={admins}
                  selectedIds={reportingAdminIds}
                  authorities={reportingAdminAuthorities}
                  excludeUserId={user.id}
                  onChange={(nextIds, nextAuth) => {
                    setReportingAdminIds(nextIds);
                    setReportingAdminAuthorities(nextAuth);
                  }}
                />
              </div>
            )}

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`edit-prof-pwd-${user.id}`}>
                New Password (optional — leave blank to keep current)
              </Label>
              <Input
                id={`edit-prof-pwd-${user.id}`}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 12 chars with upper, lower, digit & symbol"
              />
            </div>
          </div>

          {canToggleActive && (
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2.5">
              <div>
                <p className="text-xs font-semibold text-foreground">Account Active</p>
                <p className="text-[11px] text-muted-foreground">
                  Inactive users cannot sign in to Workpulse.
                </p>
              </div>
              <Switch checked={active} onCheckedChange={setActive} aria-label="Account active" />
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="gap-1.5 bg-[#5B00A3] text-white hover:bg-[#490083]"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
