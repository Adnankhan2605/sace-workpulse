import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Building2, CalendarClock, Pencil, Trash2, UserPlus } from "lucide-react";
import {
  AppShell,
  EmptyState,
  Initials,
  NoAccess,
  PageHeader,
  roleLabel,
} from "@/components/app-shell";
import { StatusPill } from "@/components/portal-ui";
import {
  CreateUserDialog,
  EditUserPolicyDialog,
  EditUserProfileDialog,
  ReportingAuthorityBadge,
  UserPolicyBadge,
  type EditablePolicyUser,
  type EditableProfileUser,
} from "@/components/user-account-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { getDisplayAuthorityBadgeValue, getUserReportingAdminIds } from "@/lib/reporting";
import { useApp } from "@/lib/store";
import type { Role } from "@/lib/types";

export const Route = createFileRoute("/team")({
  head: () => ({
    meta: [
      { title: "Team & Accounts — SACE Portal" },
      {
        name: "description",
        content: "Create, edit and deactivate employee accounts and reporting lines.",
      },
      { property: "og:title", content: "Team & Accounts — SACE Portal" },
      {
        property: "og:description",
        content: "Manage employee accounts, roles and reporting structure.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <TeamPage />
    </AppShell>
  ),
});

function TeamPage() {
  const {
    state,
    me,
    can,
    canViewModule,
    canEditModule,
    saveUser,
    deleteAccount,
    refreshAccounts,
    log,
    visibleUsers,
  } = useApp();
  const [createOpen, setCreateOpen] = React.useState(false);
  const [policyUser, setPolicyUser] = React.useState<EditablePolicyUser | null>(null);
  const [profileUser, setProfileUser] = React.useState<EditableProfileUser | null>(null);
  const [selectedDepartment, setSelectedDepartment] = React.useState<string>("all");

  React.useEffect(() => {
    void refreshAccounts();
  }, [refreshAccounts]);

  const isAdminOrSuperAdmin = me?.role === "admin" || me?.role === "super_admin";
  const people = isAdminOrSuperAdmin ? state.users : visibleUsers();

  const departmentCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of people) {
      const dept = u.department?.trim() || "General";
      counts.set(dept, (counts.get(dept) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [people]);

  const filteredPeople = React.useMemo(() => {
    if (!isAdminOrSuperAdmin || selectedDepartment === "all") return people;
    return people.filter((u) => (u.department?.trim() || "General") === selectedDepartment);
  }, [isAdminOrSuperAdmin, people, selectedDepartment]);

  const groupedByDepartment = React.useMemo(() => {
    const groups = new Map<string, typeof people>();
    for (const u of filteredPeople) {
      const dept = u.department?.trim() || "General";
      const bucket = groups.get(dept) ?? [];
      bucket.push(u);
      groups.set(dept, bucket);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredPeople]);

  if (!canViewModule("user_management")) return <NoAccess />;
  const canManageAdmins = can("manage_admins");
  const canEditUsers = canEditModule("user_management");
  const isSuperAdmin = me?.role === "super_admin";

  const apply = async (
    input: Parameters<typeof saveUser>[0],
    success: string,
    logLine: [string, string],
  ) => {
    if (!canEditUsers) return;
    const res = await saveUser(input);
    if (!res.ok) {
      toast.error(res.error ?? "Could not save the account");
      return;
    }
    log(logLine[0], logLine[1]);
    toast.success(success);
  };

  const handleDelete = async (userId: string, fullName: string) => {
    if (!canEditUsers) return;
    const res = await deleteAccount(userId);
    if (!res.ok) {
      toast.error(res.error ?? "Could not delete account");
      return;
    }
    toast.success(`${fullName}'s account has been permanently deleted.`);
  };

  return (
    <>
      <PageHeader
        title="Team & Accounts"
        description="Accounts are created by authorized administrators — there is no public sign-up."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canEditUsers && (
              <Button onClick={() => setCreateOpen(true)}>
                <UserPlus className="mr-1 h-4 w-4" /> New account
              </Button>
            )}
            {(canManageAdmins || canViewModule("user_management")) && (
              <Button variant="outline" asChild>
                <Link to="/roles">Roles & Permissions</Link>
              </Button>
            )}
          </div>
        }
      />

      {canEditUsers && <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} />}

      {isAdminOrSuperAdmin && people.length > 0 && (
        <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#5B00A3]/10 text-[#5B00A3]">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Filter by Department</p>
              <p className="text-xs text-muted-foreground">
                Showing {filteredPeople.length} of {people.length} account
                {people.length === 1 ? "" : "s"} across {groupedByDepartment.length} department
                {groupedByDepartment.length === 1 ? "" : "s"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={selectedDepartment} onValueChange={setSelectedDepartment}>
              <SelectTrigger className="w-full sm:w-[260px]" aria-label="Select department">
                <SelectValue placeholder="All Departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments ({people.length})</SelectItem>
                {departmentCounts.map(([dept, count]) => (
                  <SelectItem key={dept} value={dept}>
                    {dept} ({count})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedDepartment !== "all" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedDepartment("all")}
              >
                Show all
              </Button>
            )}
          </div>
        </div>
      )}

      {filteredPeople.length === 0 ? (
        <EmptyState
          title={
            selectedDepartment === "all"
              ? "No accounts yet"
              : `No accounts in ${selectedDepartment}`
          }
          action={
            selectedDepartment !== "all" ? (
              <Button variant="outline" size="sm" onClick={() => setSelectedDepartment("all")}>
                Show all departments
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-6">
          {groupedByDepartment.map(([dept, deptUsers]) => (
            <section key={dept} className="space-y-3">
              {isAdminOrSuperAdmin && (
                <div className="flex items-center justify-between border-b border-border/70 pb-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-[#5B00A3]" />
                    <h2 className="text-sm font-semibold text-foreground">{dept}</h2>
                    <Badge variant="secondary" className="text-[11px]">
                      {deptUsers.length} {deptUsers.length === 1 ? "account" : "accounts"}
                    </Badge>
                  </div>
                </div>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                {deptUsers.map((u) => {
                  const reportingIds = getUserReportingAdminIds(u);
                  const managerNames = reportingIds
                    .map((id) => state.users.find((x) => x.id === id)?.fullName)
                    .filter((name): name is string => Boolean(name));
                  const assignedDepartmentHead = u.departmentHeadId
                    ? state.users.find((x) => x.id === u.departmentHeadId)
                    : null;
                  const editable = canEditUsers && (canManageAdmins || u.role === "member");
                  const canEditPolicy =
                    canEditUsers &&
                    (isSuperAdmin ||
                      (me?.role === "admin" &&
                        (can("manage_users") || can("approve_leave")) &&
                        u.role === "member"));
                  const canEditProfile =
                    (canEditUsers &&
                      (isSuperAdmin || (me?.role === "admin" && u.role === "member"))) ||
                    u.id === me?.id;
                  const canDelete =
                    canEditUsers &&
                    u.id !== me?.id &&
                    u.id !== "u-hakeem" &&
                    u.id !== "u-superadmin" &&
                    (isSuperAdmin ||
                      (me?.role === "admin" && can("manage_users") && u.role === "member"));
                  return (
                    <Card key={u.id} className="rounded-2xl">
                      <CardContent className="p-5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex gap-3">
                            <Initials
                              name={u.fullName}
                              color={u.avatarColor}
                              size={44}
                              src={u.avatarUrl ?? null}
                            />
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-semibold">{u.fullName}</p>
                                {u.isDepartmentHead ? (
                                  <span className="inline-flex items-center rounded-md border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300">
                                    Department Head
                                  </span>
                                ) : null}
                                {(u.role === "member" ||
                                  (u.role === "admin" && reportingIds.length > 0)) && (
                                  <ReportingAuthorityBadge
                                    authority={getDisplayAuthorityBadgeValue(u, me)}
                                  />
                                )}
                              </div>
                              <p className="text-sm text-muted-foreground">
                                {u.designation} · Team: {u.department}
                              </p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                @{u.username} · {u.email}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Reports to {managerNames.length > 0 ? managerNames.join(", ") : "—"}{" "}
                                {assignedDepartmentHead
                                  ? `· Dept Head: ${assignedDepartmentHead.fullName} `
                                  : ""}
                                · CL {u.casualBalance} · SL {u.sickBalance}
                              </p>
                              {u.dailyVision && (
                                <p className="mt-1 text-xs italic text-muted-foreground line-clamp-2">
                                  Vision: &ldquo;{u.dailyVision}&rdquo;
                                </p>
                              )}
                              <UserPolicyBadge user={u} className="mt-1.5" />
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-2">
                            <StatusPill
                              value={u.active ? "approved" : "closed"}
                              label={u.active ? "Active" : "Inactive"}
                            />
                            <span className="text-xs font-medium text-muted-foreground">
                              {roleLabel(u.role)}
                            </span>
                          </div>
                        </div>

                        {(editable && u.id !== me?.id) ||
                        canEditProfile ||
                        canEditPolicy ||
                        canDelete ? (
                          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                            <div className="flex flex-wrap items-center gap-3">
                              {editable && u.id !== me?.id && (
                                <>
                                  <span className="flex items-center gap-2 text-sm">
                                    <Switch
                                      checked={u.active}
                                      onCheckedChange={(v) =>
                                        void apply(
                                          { userId: u.id, active: v },
                                          `${u.fullName} ${v ? "activated" : "deactivated"}`,
                                          [
                                            "account_status",
                                            `${u.fullName} ${v ? "activated" : "deactivated"}`,
                                          ],
                                        )
                                      }
                                      aria-label="Account active"
                                    />
                                    Active
                                  </span>
                                  {canManageAdmins && (
                                    <Select
                                      value={u.role}
                                      onValueChange={(v) =>
                                        void apply(
                                          { userId: u.id, role: v as Role },
                                          "Role updated",
                                          ["role_change", `${u.fullName} → ${v}`],
                                        )
                                      }
                                    >
                                      <SelectTrigger className="w-44">
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="member">Team Member</SelectItem>
                                        <SelectItem value="admin">Admin</SelectItem>
                                        <SelectItem value="super_admin">Super Admin</SelectItem>
                                      </SelectContent>
                                    </Select>
                                  )}
                                </>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {canEditProfile && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setProfileUser(u)}
                                  className="h-8 gap-1.5 px-2.5 text-xs"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-[#5B00A3]" />
                                  Edit Profile
                                </Button>
                              )}

                              {canEditPolicy && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setPolicyUser(u)}
                                  className="h-8 gap-1.5 px-2.5 text-xs"
                                >
                                  <CalendarClock className="h-3.5 w-3.5 text-[#5B00A3]" />
                                  Edit Schedule & Policy
                                </Button>
                              )}

                              {canDelete && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="text-destructive hover:bg-destructive/10 hover:text-destructive h-8 px-2.5"
                                    >
                                      <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                                      Delete account
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>Delete Account</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        Are you sure you want to permanently delete the account for{" "}
                                        <span className="font-semibold text-foreground">
                                          {u.fullName}
                                        </span>
                                        ? This action cannot be undone and will permanently revoke
                                        portal access.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                                      <AlertDialogAction
                                        onClick={() => void handleDelete(u.id, u.fullName)}
                                        className="bg-destructive hover:bg-destructive/90 text-white"
                                      >
                                        Delete Account
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {canEditUsers && (
        <EditUserPolicyDialog
          user={policyUser}
          open={Boolean(policyUser)}
          onOpenChange={(open) => {
            if (!open) setPolicyUser(null);
          }}
        />
      )}

      <EditUserProfileDialog
        user={profileUser}
        open={Boolean(profileUser)}
        onOpenChange={(open) => {
          if (!open) setProfileUser(null);
        }}
      />
    </>
  );
}
