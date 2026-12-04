import * as React from "react";
import {
  CalendarClock,
  Check,
  Clock,
  Link2,
  Loader2,
  MapPin,
  Search,
  Sparkles,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Initials } from "@/components/app-shell";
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
import { parseJsonResponseSafe } from "@/lib/mom";
import { getClientSessionToken } from "@/lib/portal-session-client";
import type { Battalion, ScheduledMeeting, User } from "@/lib/types";

interface MeetingScheduleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamUsers: User[];
  battalions?: Battalion[];
  currentUserId: string;
  onScheduled: (meeting: ScheduledMeeting) => void;
}

function getDefaultScheduleDateTimeLocal(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setSeconds(0, 0);
  const mins = d.getMinutes();
  const roundedMins = Math.ceil(mins / 15) * 15;
  d.setMinutes(roundedMins);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function MeetingScheduleDialog({
  open,
  onOpenChange,
  teamUsers,
  battalions = [],
  currentUserId,
  onScheduled,
}: MeetingScheduleDialogProps) {
  const [name, setName] = React.useState("");
  const [topic, setTopic] = React.useState("");
  const [timeSlot, setTimeSlot] = React.useState("45 mins");
  const [place, setPlace] = React.useState("Online");
  const [meetingLink, setMeetingLink] = React.useState("");
  const [scheduledDateTime, setScheduledDateTime] = React.useState(() =>
    getDefaultScheduleDateTimeLocal(),
  );
  const [invitedMemberIds, setInvitedMemberIds] = React.useState<string[]>([]);
  const [memberSearch, setMemberSearch] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [fieldError, setFieldError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setScheduledDateTime((prev) => prev || getDefaultScheduleDateTimeLocal());
      setFieldError(null);
    }
  }, [open]);

  const activeTeamUsers = React.useMemo(
    () =>
      teamUsers
        .filter((u) => u.active !== false)
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [teamUsers],
  );

  const filteredUsers = React.useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return activeTeamUsers;
    return activeTeamUsers.filter(
      (u) =>
        u.fullName.toLowerCase().includes(q) ||
        u.department.toLowerCase().includes(q) ||
        u.designation.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q),
    );
  }, [activeTeamUsers, memberSearch]);

  const isOnlineMeeting = /\bonline\b|\bvirtual\b|\bzoom\b|\bmeet\b|\bteams\b/i.test(place);

  const toggleMember = (userId: string) => {
    setFieldError(null);
    setInvitedMemberIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };

  const handleSelectBattalion = (memberIds: string[]) => {
    setFieldError(null);
    setInvitedMemberIds((prev) => Array.from(new Set([...prev, ...memberIds])));
  };

  const handleSelectAll = () => {
    setFieldError(null);
    const allIds = activeTeamUsers.map((u) => u.id);
    if (invitedMemberIds.length === allIds.length) {
      setInvitedMemberIds([]);
    } else {
      setInvitedMemberIds(allIds);
    }
  };

  const resetForm = () => {
    setName("");
    setTopic("");
    setTimeSlot("45 mins");
    setPlace("Online");
    setMeetingLink("");
    setScheduledDateTime(getDefaultScheduleDateTimeLocal());
    setInvitedMemberIds([]);
    setMemberSearch("");
    setFieldError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldError(null);

    const trimmedName = name.trim();
    const trimmedTopic = topic.trim();
    const trimmedTime = timeSlot.trim();
    const trimmedPlace = place.trim();
    const trimmedLink = meetingLink.trim();

    if (!trimmedName) {
      setFieldError("Meeting Name is required.");
      return;
    }
    if (!trimmedTopic) {
      setFieldError("Topic is required.");
      return;
    }
    if (!trimmedTime) {
      setFieldError("Meeting Time / Duration is required.");
      return;
    }
    if (!trimmedPlace) {
      setFieldError("Place is required.");
      return;
    }
    if (isOnlineMeeting && !trimmedLink) {
      setFieldError("Meeting Link is required when Place is Online.");
      return;
    }
    if (trimmedLink && !isValidHttpUrl(trimmedLink)) {
      setFieldError("Please enter a valid Meeting Link starting with https:// or http://");
      return;
    }
    if (!scheduledDateTime) {
      setFieldError("Schedule Date and Time is required.");
      return;
    }
    const parsedDate = new Date(scheduledDateTime);
    if (Number.isNaN(parsedDate.getTime())) {
      setFieldError("Please select a valid Schedule Date and Time.");
      return;
    }
    if (invitedMemberIds.length === 0) {
      setFieldError("Please select at least one team member to invite.");
      return;
    }

    const [datePart, timePart] = scheduledDateTime.split("T");

    setSubmitting(true);
    try {
      const token = getClientSessionToken();
      const res = await fetch("/api/meetings", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "x-sace-session": token } : {}),
        },
        body: JSON.stringify({
          name: trimmedName,
          topic: trimmedTopic,
          timeSlot: trimmedTime,
          place: trimmedPlace,
          meetingLink: trimmedLink,
          invitedMemberIds,
          scheduledAt: parsedDate.toISOString(),
          scheduledDate: datePart || parsedDate.toISOString().slice(0, 10),
          scheduledTime: (timePart || "09:00").slice(0, 5),
        }),
      });

      const payload = await parseJsonResponseSafe<{
        ok?: boolean;
        meeting?: ScheduledMeeting;
        notifiedUserIds?: string[];
        error?: string;
      }>(res, "Failed to schedule meeting");

      if (!res.ok || !payload.ok || !payload.meeting) {
        throw new Error(payload.error || "Could not schedule meeting.");
      }

      onScheduled(payload.meeting);
      const count = payload.notifiedUserIds?.length ?? invitedMemberIds.length;
      toast.success(
        `Meeting "${payload.meeting.name}" scheduled! Immediate invite sent to ${count} invited member${count === 1 ? "" : "s"} (15-min pre-meeting reminder armed).`,
      );
      resetForm();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not schedule meeting.";
      setFieldError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-bold">
            <CalendarClock className="h-5 w-5 text-primary" />
            Schedule Meeting
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Schedule a team or client meeting. Only the selected invited members receive an
            immediate invite notification and an automatic 15-minute pre-meeting reminder.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 pt-1">
          {fieldError && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">
              {fieldError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="meeting-name" className="text-xs font-semibold">
                Meeting Name <span className="text-destructive">*</span>
              </Label>
              <Input
                id="meeting-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Q4 Sprint Architecture Sync"
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="meeting-topic" className="text-xs font-semibold">
                Topic <span className="text-destructive">*</span>
              </Label>
              <Input
                id="meeting-topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g., Release milestones, blockers & QA sign-off"
                required
                className="h-9 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="meeting-scheduled-at"
                className="text-xs font-semibold flex items-center gap-1.5"
              >
                <CalendarClock className="h-3.5 w-3.5 text-muted-foreground" />
                Schedule Date and Time <span className="text-destructive">*</span>
              </Label>
              <Input
                id="meeting-scheduled-at"
                type="datetime-local"
                value={scheduledDateTime}
                onChange={(e) => setScheduledDateTime(e.target.value)}
                required
                className="h-9 text-xs tabular-nums"
              />
              <p className="text-[11px] text-muted-foreground">
                15-minute pre-meeting reminder fires automatically before this start time.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="meeting-time-slot"
                className="text-xs font-semibold flex items-center gap-1.5"
              >
                <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                Time (Duration / Slot) <span className="text-destructive">*</span>
              </Label>
              <Input
                id="meeting-time-slot"
                value={timeSlot}
                onChange={(e) => setTimeSlot(e.target.value)}
                placeholder="e.g., 45 mins or 10:30 AM – 11:15 AM"
                required
                className="h-9 text-xs"
              />
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {["15 mins", "30 mins", "45 mins", "1 hour", "90 mins"].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTimeSlot(preset)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      timeSlot === preset
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="meeting-place"
                className="text-xs font-semibold flex items-center gap-1.5"
              >
                <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                Place <span className="text-destructive">*</span>
              </Label>
              <Input
                id="meeting-place"
                value={place}
                onChange={(e) => setPlace(e.target.value)}
                placeholder="e.g., Online, Boardroom, Conference Room A"
                required
                className="h-9 text-xs"
              />
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {["Online", "Boardroom", "Conference Room A", "Executive Suite"].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPlace(preset)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      place === preset
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="meeting-link"
                className="text-xs font-semibold flex items-center gap-1.5"
              >
                <Link2 className="h-3.5 w-3.5 text-muted-foreground" />
                Meeting Link{" "}
                {isOnlineMeeting ? (
                  <span className="text-destructive">*</span>
                ) : (
                  <span className="text-muted-foreground font-normal">(optional)</span>
                )}
              </Label>
              <Input
                id="meeting-link"
                type="url"
                value={meetingLink}
                onChange={(e) => setMeetingLink(e.target.value)}
                placeholder="https://meet.google.com/... or https://zoom.us/..."
                required={isOnlineMeeting}
                className="h-9 text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                {isOnlineMeeting
                  ? "Required for online meetings. Included in the invite & 15-min reminder."
                  : "Optional video call URL for hybrid attendees."}
              </p>
            </div>
          </div>

          {/* Invite Member Multi-Select Roster / Battalion Picker */}
          <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Label className="text-xs font-semibold flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-primary" />
                  Invite Member <span className="text-destructive">*</span>
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Only selected members will receive the invite notification and 15-minute reminder.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-primary tabular-nums">
                  {invitedMemberIds.length} selected
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleSelectAll}
                  className="h-7 px-2.5 text-[11px] whitespace-nowrap shrink-0"
                >
                  {invitedMemberIds.length === activeTeamUsers.length
                    ? "Clear All"
                    : "Select All Roster"}
                </Button>
              </div>
            </div>

            {battalions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] font-medium text-muted-foreground inline-flex items-center gap-1">
                  <Sparkles className="h-3 w-3" /> Quick Squads:
                </span>
                {battalions.map((bat) => (
                  <button
                    key={bat.id}
                    type="button"
                    onClick={() => handleSelectBattalion(bat.memberIds)}
                    className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap shrink-0"
                  >
                    + {bat.name} ({bat.memberIds.length})
                  </button>
                ))}
              </div>
            )}

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search team members by name, department, or role..."
                className="h-8 pl-8 text-xs bg-background"
              />
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-border rounded-lg border border-border bg-background">
              {filteredUsers.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No matching team members found.
                </p>
              ) : (
                filteredUsers.map((user) => {
                  const selected = invitedMemberIds.includes(user.id);
                  const isMe = user.id === currentUserId;
                  return (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => toggleMember(user.id)}
                      className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${
                        selected ? "bg-primary/8" : "hover:bg-muted/50"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-muted-foreground/40 bg-background"
                          }`}
                        >
                          {selected && <Check className="h-3 w-3 stroke-[3]" />}
                        </div>
                        <Initials
                          name={user.fullName}
                          color={user.avatarColor}
                          src={user.avatarUrl}
                          size={26}
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground truncate">
                            {user.fullName}{" "}
                            {isMe && (
                              <span className="text-[11px] font-normal text-muted-foreground">
                                (You)
                              </span>
                            )}
                          </p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {user.designation} · {user.department}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] text-muted-foreground whitespace-nowrap shrink-0">
                        {selected ? "Invited" : "Click to invite"}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <DialogFooter className="gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={submitting} className="gap-1.5">
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Scheduling...
                </>
              ) : (
                <>
                  <CalendarClock className="h-3.5 w-3.5" />
                  Schedule Meeting &amp; Notify Invited ({invitedMemberIds.length})
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
