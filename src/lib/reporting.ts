import type { ReportingAdminAuthority, Role, User } from "./types.ts";

export type ReportingUserLike = Pick<
  User,
  | "id"
  | "role"
  | "reportingAdminId"
  | "reportingAdminIds"
  | "reportingAdminAuthority"
  | "reportingAdminAuthorities"
>;

/**
 * Returns deduplicated, ordered reporting admin IDs for any user (member or admin),
 * seamlessly falling back to the legacy single `reportingAdminId` field.
 */
export function getUserReportingAdminIds(
  user: Pick<User, "id" | "reportingAdminId" | "reportingAdminIds"> | null | undefined,
): string[] {
  if (!user) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const addId = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const id = raw.trim();
    if (!id || id === user.id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (Array.isArray(user.reportingAdminIds)) {
    for (const id of user.reportingAdminIds) {
      addId(id);
    }
  }
  addId(user.reportingAdminId);
  return out;
}

/**
 * Checks whether `adminId` is one of `user`'s assigned reporting admins.
 */
export function isUserReportingToAdmin(
  user: Pick<User, "id" | "reportingAdminId" | "reportingAdminIds"> | null | undefined,
  adminId: string | null | undefined,
): boolean {
  if (!user || !adminId) return false;
  return getUserReportingAdminIds(user).includes(adminId);
}

/**
 * Resolves the effective authority (`assign_and_monitor` vs `monitor_only`) for a
 * specific reporting admin (or overall fallback if `adminId` is omitted).
 */
export function getReportingAuthorityForAdmin(
  user:
    | Pick<
        User,
        | "id"
        | "reportingAdminId"
        | "reportingAdminIds"
        | "reportingAdminAuthority"
        | "reportingAdminAuthorities"
      >
    | null
    | undefined,
  adminId?: string | null,
): ReportingAdminAuthority {
  if (!user) return "assign_and_monitor";
  if (adminId && user.reportingAdminAuthorities) {
    const specific = user.reportingAdminAuthorities[adminId];
    if (specific === "monitor_only" || specific === "assign_and_monitor") {
      return specific;
    }
  }
  const fallback = user.reportingAdminAuthority;
  return fallback === "monitor_only" ? "monitor_only" : "assign_and_monitor";
}

/**
 * Returns true when `viewer` is an Admin (not Super Admin) whose authority over `target`
 * is strictly `monitor_only` (can view/monitor work, cannot assign/reassign tasks).
 */
export function isMonitorOnlyForViewer(
  target: ReportingUserLike | null | undefined,
  viewer: Pick<User, "id" | "role"> | null | undefined,
): boolean {
  if (!target || !viewer) return false;
  if (viewer.role !== "admin") return false;
  if (target.id === viewer.id) return false;
  return getReportingAuthorityForAdmin(target, viewer.id) === "monitor_only";
}

/**
 * Computes the overall summary authority for badges when inspecting a user across all
 * their reporting admins (or for a specific viewer if `viewerRole === "admin"`).
 */
export function getDisplayAuthorityBadgeValue(
  user: ReportingUserLike,
  viewer?: Pick<User, "id" | "role"> | null,
): ReportingAdminAuthority {
  if (viewer?.role === "admin" && isUserReportingToAdmin(user, viewer.id)) {
    return getReportingAuthorityForAdmin(user, viewer.id);
  }
  const ids = getUserReportingAdminIds(user);
  if (ids.length === 0) {
    return user.reportingAdminAuthority === "monitor_only" ? "monitor_only" : "assign_and_monitor";
  }
  const authorities = ids.map((id) => getReportingAuthorityForAdmin(user, id));
  // If every reporting admin is monitor_only, show monitor_only; otherwise assign_and_monitor
  return authorities.every((a) => a === "monitor_only") ? "monitor_only" : "assign_and_monitor";
}

export function canRoleHaveReportingAdmins(role: Role): boolean {
  return role === "member" || role === "admin";
}
