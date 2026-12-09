import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowLeft,
  BellRing,
  CalendarClock,
  Clock,
  ExternalLink,
  FileSignature,
  Loader2,
  MapPin,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell, EmptyState, Initials, PageHeader } from "@/components/app-shell";
import { MeetingScheduleDialog } from "@/components/meeting-schedule-dialog";
import { MomCreateDialog } from "@/components/mom-create-dialog";
import { MomEditor } from "@/components/mom-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createBlankMomTemplate, parseJsonResponseSafe } from "@/lib/mom";
import { getClientSessionToken } from "@/lib/portal-session-client";
import { toSafeDateKey } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { MomBrandAsset, MomDocument, ScheduledMeeting } from "@/lib/types";

export const Route = createFileRoute("/mom")({
  head: () => ({
    meta: [{ title: "Meetings · SACE Workpulse" }],
  }),
  component: MeetingsWorkspacePage,
});

function formatMeetingScheduleDisplay(meeting: ScheduledMeeting): string {
  const ms = new Date(meeting.scheduledAt).getTime();
  if (Number.isFinite(ms)) {
    return new Date(ms).toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return `${meeting.scheduledDate} · ${meeting.scheduledTime}`;
}

export function MeetingsWorkspacePage() {
  const { me, ready, state, canEditModule } = useApp();
  const canEditMeetings = canEditModule("mom");
  const [meetings, setMeetings] = React.useState<ScheduledMeeting[]>([]);
  const [documents, setDocuments] = React.useState<MomDocument[]>([]);
  const [brandAssets, setBrandAssets] = React.useState<MomBrandAsset[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [activeDocId, setActiveDocId] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [scheduleOpen, setScheduleOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [filterTab, setFilterTab] = React.useState<"all" | "mine" | "shared">("all");
  const [scheduleFilter, setScheduleFilter] = React.useState<"upcoming" | "invited" | "all">(
    "upcoming",
  );

  const fetchWorkspace = React.useCallback(async () => {
    if (!ready || !me) return;
    setLoading(true);
    try {
      const token = getClientSessionToken();
      const res = await fetch("/api/meetings/workspace", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        ...(token ? { headers: { "x-sace-session": token } } : {}),
      });
      const payload = await parseJsonResponseSafe<{
        ok?: boolean;
        meetings?: ScheduledMeeting[];
        documents?: MomDocument[];
        brandAssets?: MomBrandAsset[];
        error?: string;
      }>(res, "Failed to load Meetings workspace");
      if (!res.ok || !payload.ok) {
        throw new Error(payload.error || "Failed to load Meetings workspace.");
      }
      setMeetings(Array.isArray(payload.meetings) ? payload.meetings : []);
      setDocuments(Array.isArray(payload.documents) ? payload.documents : []);
      setBrandAssets(Array.isArray(payload.brandAssets) ? payload.brandAssets : []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load Meetings workspace.");
    } finally {
      setLoading(false);
    }
  }, [ready, me]);

  React.useEffect(() => {
    void fetchWorkspace();
  }, [fetchWorkspace]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onMomUpdated = () => {
      void fetchWorkspace();
    };
    window.addEventListener("workpulse:mom-updated", onMomUpdated);
    return () => window.removeEventListener("workpulse:mom-updated", onMomUpdated);
  }, [fetchWorkspace]);

  const userById = React.useMemo(() => {
    const map = new Map<string, (typeof state.users)[number]>();
    for (const u of state.users ?? []) {
      map.set(u.id, u);
    }
    return map;
  }, [state.users]);

  const userNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const u of state.users ?? []) {
      map.set(u.id, u.fullName);
    }
    return map;
  }, [state.users]);

  const activeDoc = React.useMemo(
    () => documents.find((d) => d.id === activeDocId) ?? null,
    [documents, activeDocId],
  );

  const filteredMeetings = React.useMemo(() => {
    const nowMs = Date.now();
    const q = searchQuery.trim().toLowerCase();
    return meetings.filter((m) => {
      const startMs = new Date(m.scheduledAt).getTime();
      if (scheduleFilter === "upcoming" && Number.isFinite(startMs) && startMs < nowMs - 3600_000) {
        return false;
      }
      if (scheduleFilter === "invited" && (!me || !m.invitedMemberIds.includes(me.id))) {
        return false;
      }
      if (!q) return true;
      const invitedNames = m.invitedMemberIds
        .map((id) => userNameById.get(id) ?? "")
        .join(" ")
        .toLowerCase();
      return (
        m.name.toLowerCase().includes(q) ||
        m.topic.toLowerCase().includes(q) ||
        m.place.toLowerCase().includes(q) ||
        invitedNames.includes(q)
      );
    });
  }, [meetings, scheduleFilter, searchQuery, me, userNameById]);

  const filteredDocs = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (filterTab === "mine" && doc.createdBy !== me?.id) return false;
      if (filterTab === "shared" && doc.createdBy === me?.id && doc.visibility === "private") {
        return false;
      }
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        (doc.department ?? "").toLowerCase().includes(q) ||
        (doc.location ?? "").toLowerCase().includes(q) ||
        doc.participants.some((p) => p.toLowerCase().includes(q)) ||
        (doc.detectedLanguage ?? "").toLowerCase().includes(q)
      );
    });
  }, [documents, filterTab, searchQuery, me?.id]);

  const handleSaveDoc = async (nextDoc: MomDocument) => {
    const token = getClientSessionToken();
    const res = await fetch("/api/mom/documents", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "x-sace-session": token } : {}),
      },
      body: JSON.stringify(nextDoc),
    });
    const payload = await parseJsonResponseSafe<{
      ok?: boolean;
      document?: MomDocument;
      error?: string;
    }>(res, "Could not save MOM");
    if (!res.ok || !payload.ok || !payload.document) {
      toast.error(payload.error || "Could not save MOM.");
      throw new Error(payload.error || "Save failed");
    }
    const saved = payload.document;
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      return exists ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev];
    });
    setActiveDocId(saved.id);
    toast.success("Meeting minutes saved successfully.");
  };

  const handleDeleteDoc = async (docId: string) => {
    try {
      const token = getClientSessionToken();
      const res = await fetch(`/api/mom/documents/${encodeURIComponent(docId)}`, {
        method: "DELETE",
        credentials: "include",
        ...(token ? { headers: { "x-sace-session": token } } : {}),
      });
      const payload = await parseJsonResponseSafe<{ ok?: boolean; error?: string }>(
        res,
        "Could not delete MOM",
      );
      if (!res.ok || !payload.ok) {
        throw new Error(payload.error || "Could not delete MOM.");
      }
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      if (activeDocId === docId) setActiveDocId(null);
      toast.success("Meeting minutes deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    try {
      const token = getClientSessionToken();
      const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}`, {
        method: "DELETE",
        credentials: "include",
        ...(token ? { headers: { "x-sace-session": token } } : {}),
      });
      const payload = await parseJsonResponseSafe<{ ok?: boolean; error?: string }>(
        res,
        "Could not delete scheduled meeting",
      );
      if (!res.ok || !payload.ok) {
        throw new Error(payload.error || "Could not delete scheduled meeting.");
      }
      setMeetings((prev) => prev.filter((m) => m.id !== meetingId));
      toast.success("Scheduled meeting removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete meeting.");
    }
  };

  const handleCreateBlank = async () => {
    if (!me) return;
    const blank = createBlankMomTemplate(me.id);
    const defaultLh =
      brandAssets.find((a) => a.kind === "letterhead" && a.isDefault) ??
      brandAssets.find((a) => a.kind === "letterhead") ??
      null;
    if (defaultLh) {
      blank.letterheadEnabled = true;
      blank.letterheadAssetId = defaultLh.id;
      blank.letterheadMode = defaultLh.letterheadMode ?? "header";
    }
    try {
      await handleSaveDoc(blank);
    } catch {
      // Error already toasted
    }
  };

  const handleDraftMinutesFromScheduledMeeting = async (meeting: ScheduledMeeting) => {
    if (!me) return;
    const blank = createBlankMomTemplate(me.id);
    blank.title = meeting.name;
    blank.meetingDate = meeting.scheduledDate || toSafeDateKey(meeting.scheduledAt);
    blank.meetingTime = `${meeting.scheduledTime} (${meeting.timeSlot})`;
    blank.location = meeting.place;
    blank.participants = meeting.invitedMemberIds.map(
      (uid) => userNameById.get(uid) ?? "Team Member",
    );
    blank.visibility = "selected";
    blank.sharedWithIds = meeting.invitedMemberIds;
    blank.contentHtml = `<h2>1. Meeting Overview &amp; Topic</h2><p><strong>Topic:</strong> ${meeting.topic}</p><p><strong>Place:</strong> ${meeting.place}${meeting.meetingLink ? ` (${meeting.meetingLink})` : ""}</p><h2>2. Discussion Points</h2><p>Add key discussion points here...</p><h2>3. Decisions &amp; Approvals</h2><ul><li>Record finalized decisions...</li></ul>`;

    const defaultLh =
      brandAssets.find((a) => a.kind === "letterhead" && a.isDefault) ??
      brandAssets.find((a) => a.kind === "letterhead") ??
      null;
    if (defaultLh) {
      blank.letterheadEnabled = true;
      blank.letterheadAssetId = defaultLh.id;
      blank.letterheadMode = defaultLh.letterheadMode ?? "header";
    }
    try {
      await handleSaveDoc(blank);
    } catch {
      // Error already toasted
    }
  };

  const canEditActiveDoc = Boolean(
    canEditMeetings &&
    activeDoc &&
    me &&
    (activeDoc.createdBy === me.id ||
      ((me.role === "super_admin" || me.role === "admin") && activeDoc.visibility !== "private")),
  );

  return (
    <AppShell>
      {!ready || !me ? (
        <div className="flex min-h-[320px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : activeDoc ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setActiveDocId(null)}
                className="gap-1.5 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Meetings
              </Button>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold text-foreground truncate">
                  {activeDoc.title}
                </h1>
                <p className="text-xs text-muted-foreground">
                  Created by {userNameById.get(activeDoc.createdBy) ?? "Team Member"} · Updated{" "}
                  {new Date(activeDoc.updatedAt).toLocaleDateString()}
                </p>
              </div>
            </div>
            {canEditMeetings && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setScheduleOpen(true)}
                  aria-label="Schedule Meeting"
                  className="gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  Schedule Meeting
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setCreateOpen(true)}
                  className="gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Mic className="h-4 w-4" />
                  Create MOM
                </Button>
              </div>
            )}
          </div>

          <MomEditor
            doc={activeDoc}
            brandAssets={brandAssets}
            teamUsers={state.users ?? []}
            canEdit={canEditActiveDoc}
            onSaveDoc={handleSaveDoc}
            onDeleteDoc={handleDeleteDoc}
            onAssetUploaded={(asset) =>
              setBrandAssets((prev) => [
                asset,
                ...prev.map((a) =>
                  asset.kind === "letterhead" && a.kind === "letterhead"
                    ? { ...a, isDefault: false }
                    : a,
                ),
              ])
            }
            onAssetDeleted={(assetId) =>
              setBrandAssets((prev) => prev.filter((a) => a.id !== assetId))
            }
          />
        </div>
      ) : (
        <div className="space-y-6">
          <PageHeader
            title="Meetings"
            description="Schedule team meetings with targeted member invites and automatic 15-minute pre-meeting reminders, or record live multilingual audio and upload documents to generate Minutes of the Meeting (MOM)."
            actions={
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void fetchWorkspace()}
                  disabled={loading}
                  className="gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  Refresh
                </Button>
                {canEditMeetings && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setScheduleOpen(true)}
                      aria-label="Schedule Meeting"
                      className="gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-4 w-4" />
                      Schedule Meeting
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCreateOpen(true)}
                      className="gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Mic className="h-4 w-4" />
                      Create MOM
                    </Button>
                  </>
                )}
              </div>
            }
          />

          {/* Section 1: Meetings Scheduler */}
          <section className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-primary shrink-0" />
                  <h2 className="text-base font-bold text-foreground">Meeting Scheduler</h2>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    · {meetings.length} scheduled
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Invited members receive an immediate schedule alert and an automatic reminder 15
                  minutes before start time.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
                  {(
                    [
                      { id: "upcoming", label: "Upcoming" },
                      {
                        id: "invited",
                        label: `Invited to Me (${meetings.filter((m) => m.invitedMemberIds.includes(me.id)).length})`,
                      },
                      { id: "all", label: `All (${meetings.length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setScheduleFilter(tab.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                        scheduleFilter === tab.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {canEditMeetings && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setScheduleOpen(true)}
                    aria-label="Schedule Meeting"
                    title="Schedule a new meeting"
                    className="h-8 gap-1.5 px-3 text-xs whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                    Schedule
                  </Button>
                )}
              </div>
            </div>

            {loading ? (
              <div className="p-5 space-y-2.5">
                {[1, 2].map((k) => (
                  <div
                    key={k}
                    className="h-20 rounded-xl border border-border bg-muted/30 animate-pulse"
                  />
                ))}
              </div>
            ) : filteredMeetings.length === 0 ? (
              <div className="px-5 py-8 text-center">
                <p className="text-sm font-semibold text-foreground">
                  {meetings.length === 0
                    ? "No meetings scheduled yet"
                    : "No scheduled meetings in this view"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground max-w-md mx-auto">
                  {meetings.length === 0
                    ? "Click the + Schedule button to set a meeting name, topic, time, place, link, and invited team members."
                    : "Switch filter tabs or schedule a new meeting."}
                </p>
                {canEditMeetings && (
                  <div className="mt-4">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setScheduleOpen(true)}
                      aria-label="Schedule Meeting"
                      className="gap-1.5"
                    >
                      <Plus className="h-4 w-4" />
                      Schedule First Meeting
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {filteredMeetings.map((meeting) => {
                  const organizerName = userNameById.get(meeting.organizerId) ?? "Team Member";
                  const canDelete =
                    canEditMeetings &&
                    (meeting.organizerId === me.id ||
                      me.role === "super_admin" ||
                      me.role === "admin");
                  const isInvited = meeting.invitedMemberIds.includes(me.id);
                  const startMs = new Date(meeting.scheduledAt).getTime();
                  const minsUntil = Number.isFinite(startMs)
                    ? Math.round((startMs - Date.now()) / 60_000)
                    : null;

                  return (
                    <div
                      key={meeting.id}
                      className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-muted/30 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-foreground">{meeting.name}</h3>
                          <span aria-hidden="true" className="text-xs text-muted-foreground">
                            ·
                          </span>
                          <span className="text-xs font-medium text-muted-foreground">
                            Topic: {meeting.topic}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1 font-medium text-foreground tabular-nums">
                            <CalendarClock className="h-3.5 w-3.5 text-primary" />
                            {formatMeetingScheduleDisplay(meeting)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="h-3.5 w-3.5" />
                            {meeting.timeSlot}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3.5 w-3.5" />
                            {meeting.place}
                          </span>
                          {meeting.meetingLink && (
                            <>
                              <span aria-hidden="true">·</span>
                              <a
                                href={meeting.meetingLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                              >
                                Join Meeting Link
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>Organized by {organizerName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <BellRing className="h-3 w-3 text-primary" />
                            {meeting.reminder15mSent
                              ? "15-min reminder sent"
                              : minsUntil !== null && minsUntil > 0
                                ? `15-min reminder armed (starts in ${minsUntil}m)`
                                : "15-min reminder armed"}
                          </span>
                        </div>

                        {/* Invited Members Row */}
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                            <Users className="h-3 w-3" />
                            Invited ({meeting.invitedMemberIds.length}):
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {meeting.invitedMemberIds.map((uid) => {
                              const u = userById.get(uid);
                              const label = u?.fullName ?? "Team Member";
                              return (
                                <span
                                  key={uid}
                                  className="inline-flex items-center gap-1 text-xs text-foreground"
                                >
                                  <Initials
                                    name={label}
                                    color={u?.avatarColor}
                                    src={u?.avatarUrl}
                                    size={18}
                                  />
                                  <span className="text-[11px]">
                                    {label}
                                    {uid === me.id ? " (You)" : ""}
                                  </span>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isInvited && (
                          <span className="text-xs font-medium text-primary whitespace-nowrap">
                            You are invited
                          </span>
                        )}
                        {canEditMeetings && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void handleDraftMinutesFromScheduledMeeting(meeting)}
                            className="h-8 gap-1.5 text-xs whitespace-nowrap shrink-0"
                          >
                            <FileSignature className="h-3.5 w-3.5" />
                            Draft Minutes
                          </Button>
                        )}
                        {canDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleDeleteMeeting(meeting.id)}
                            aria-label={`Delete meeting ${meeting.name}`}
                            title="Delete scheduled meeting"
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Minutes of the Meeting (MOM) Library */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-foreground">
                  Minutes of the Meeting (MOM) Library
                </h2>
                <p className="text-xs text-muted-foreground">
                  Recorded audio transcripts, uploaded meeting documents, action items, stamps &amp;
                  signatures.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-[220px] max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search meetings, topics, minutes, or attendees..."
                    className="pl-9 h-9 text-xs"
                  />
                </div>

                <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
                  {(
                    [
                      { id: "all", label: `All (${documents.length})` },
                      {
                        id: "mine",
                        label: `My Minutes (${documents.filter((d) => d.createdBy === me.id).length})`,
                      },
                      {
                        id: "shared",
                        label: `Shared (${documents.filter((d) => d.visibility !== "private").length})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterTab(tab.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                        filterTab === tab.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {loading ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="h-20 rounded-xl border border-border bg-card animate-pulse"
                  />
                ))}
              </div>
            ) : filteredDocs.length === 0 ? (
              <EmptyState
                icon={FileSignature}
                title={
                  documents.length === 0
                    ? "No Minutes of the Meeting yet"
                    : "No matching meeting minutes"
                }
                description={
                  documents.length === 0
                    ? "Click Create MOM to record a meeting in any language or upload an audio file, PDF, or Word document."
                    : "Try adjusting your search query or filter tab."
                }
                action={
                  canEditMeetings ? (
                    <Button type="button" onClick={() => setCreateOpen(true)} className="gap-1.5">
                      <Plus className="h-4 w-4" />
                      Create First MOM
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                {filteredDocs.map((doc) => {
                  const authorName = userNameById.get(doc.createdBy) ?? "Team Member";
                  const openActions = doc.actionItems.filter(
                    (a) => a.status !== "Completed",
                  ).length;
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => setActiveDocId(doc.id)}
                      className="w-full text-left px-5 py-4 hover:bg-muted/40 transition-colors flex flex-wrap items-center justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-sm font-bold text-foreground truncate">
                            {doc.title}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="tabular-nums">{doc.meetingDate}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            {doc.sourceType === "recording" ? (
                              <Mic className="h-3 w-3" />
                            ) : doc.sourceType === "upload" ? (
                              <Upload className="h-3 w-3" />
                            ) : null}
                            {doc.sourceType === "recording"
                              ? "Recorded Audio"
                              : doc.sourceType === "upload"
                                ? "Uploaded File"
                                : "Manual Draft"}
                          </span>
                          {doc.detectedLanguage && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{doc.detectedLanguage}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>By {authorName}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {doc.visibility === "team"
                              ? "Shared with Team"
                              : doc.visibility === "selected"
                                ? `Shared (${doc.sharedWithIds.length})`
                                : "Private"}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-5 shrink-0 text-xs text-muted-foreground tabular-nums">
                        <div className="text-right">
                          <p className="font-semibold text-foreground">{doc.actionItems.length}</p>
                          <p className="text-[11px]">
                            {openActions > 0 ? `${openActions} open` : "Actions"}
                          </p>
                        </div>
                        <div className="text-right hidden sm:block">
                          <p className="font-semibold text-foreground">{doc.overlays.length}</p>
                          <p className="text-[11px]">Stamps / Signs</p>
                        </div>
                        <span className="text-xs font-semibold text-primary whitespace-nowrap">
                          Open Editor →
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {canEditMeetings && (
        <>
          <MeetingScheduleDialog
            open={scheduleOpen}
            onOpenChange={setScheduleOpen}
            teamUsers={state.users ?? []}
            battalions={state.battalions ?? []}
            currentUserId={me?.id ?? ""}
            onScheduled={(newMeeting) => {
              setMeetings((prev) =>
                [...prev.filter((m) => m.id !== newMeeting.id), newMeeting].sort(
                  (a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
                ),
              );
            }}
          />
          <MomCreateDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            onCreated={(newDoc) => {
              setDocuments((prev) => [newDoc, ...prev]);
              setActiveDocId(newDoc.id);
            }}
            onCreateBlank={() => void handleCreateBlank()}
          />
        </>
      )}
    </AppShell>
  );
}
