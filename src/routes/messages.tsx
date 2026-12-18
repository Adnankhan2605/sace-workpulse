import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Bell,
  Check,
  CheckCheck,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  Hash,
  ImageIcon,
  Inbox,
  KeyRound,
  Loader2,
  Megaphone,
  MessageSquare,
  MessageSquarePlus,
  Music,
  Paperclip,
  Plus,
  Search,
  Send,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { AppShell, EmptyState, Initials, PageHeader, roleLabel } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useApp, newId, dateKey } from "@/lib/store";
import { getClientSessionToken } from "@/lib/portal-session-client";
import { fmtDate, fmtTime, toSafeDate } from "@/lib/format";
import type {
  Conversation,
  Message,
  MessageAttachment,
  MessageAttachmentKind,
  User,
  UserLivePresenceSummary,
} from "@/lib/types";
import { toast } from "sonner";

export const Route = createFileRoute("/messages")({
  head: () => ({
    meta: [
      { title: "Inbox & Messages — SACE Portal" },
      {
        name: "description",
        content:
          "Team inbox, direct messages, project channels, and company announcements for SACE.",
      },
      { property: "og:title", content: "Inbox & Messages — SACE Portal" },
      {
        property: "og:description",
        content: "Chat with teammates, join departmental channels, and read company announcements.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <MessagesPage />
    </AppShell>
  ),
});

type InboxFilterTab = "all" | "direct" | "channel" | "announcement";

const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const UNSAFE_ATTACHMENT_EXTENSIONS = new Set([
  ".svg",
  ".svgz",
  ".exe",
  ".dll",
  ".bat",
  ".cmd",
  ".sh",
  ".ps1",
  ".msi",
  ".scr",
  ".vbs",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".html",
  ".htm",
  ".xhtml",
  ".php",
  ".py",
  ".rb",
  ".pl",
  ".jar",
  ".app",
  ".dmg",
  ".iso",
  ".lnk",
]);

const UNSAFE_ATTACHMENT_MIMES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/x-msdownload",
  "application/x-sh",
]);

interface PendingAttachment {
  file: File;
  kind: MessageAttachmentKind;
  badgeLabel: string;
  previewUrl: string | null;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function classifyClientAttachment(file: File): { kind: MessageAttachmentKind; badgeLabel: string } {
  const mime = (file.type || "").toLowerCase();
  const ext = getFileExtension(file.name);

  if (
    mime.startsWith("image/") ||
    [".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"].includes(ext)
  ) {
    return { kind: "image", badgeLabel: "IMG" };
  }
  if (mime.startsWith("video/") || [".mp4", ".webm", ".mov", ".m4v", ".mkv"].includes(ext)) {
    return { kind: "video", badgeLabel: "VIDEO" };
  }
  if (mime.startsWith("audio/") || [".mp3", ".wav", ".ogg", ".m4a", ".aac"].includes(ext)) {
    return { kind: "audio", badgeLabel: "AUDIO" };
  }
  if (mime === "application/pdf" || ext === ".pdf") {
    return { kind: "pdf", badgeLabel: "PDF" };
  }
  if (ext === ".doc" || ext === ".docx" || mime.includes("word")) {
    return { kind: "document", badgeLabel: ext === ".doc" ? "DOC" : "DOCX" };
  }
  if ([".xls", ".xlsx", ".csv"].includes(ext)) {
    return { kind: "document", badgeLabel: ext.replace(".", "").toUpperCase() || "SHEET" };
  }
  if ([".ppt", ".pptx"].includes(ext)) {
    return { kind: "document", badgeLabel: ext.replace(".", "").toUpperCase() };
  }
  if (ext === ".txt") {
    return { kind: "document", badgeLabel: "TXT" };
  }
  return { kind: "other", badgeLabel: ext.replace(".", "").toUpperCase() || "FILE" };
}

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function validateAttachmentSelection(file: File): { ok: true } | { ok: false; error: string } {
  const ext = getFileExtension(file.name);
  const mime = (file.type || "").toLowerCase();

  if (UNSAFE_ATTACHMENT_EXTENSIONS.has(ext) || UNSAFE_ATTACHMENT_MIMES.has(mime)) {
    return {
      ok: false,
      error: `Unsupported or unsafe file type (${ext || mime}). Executable, script, HTML, and SVG files are blocked.`,
    };
  }
  if (file.size <= 0) {
    return { ok: false, error: "Selected file is empty." };
  }
  if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the 10 MB limit (${formatAttachmentBytes(file.size)}). Please pick a smaller file.`,
    };
  }
  return { ok: true };
}

function formatMessageTime(iso?: unknown): string {
  const d = toSafeDate(iso);
  if (!d) return "";
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMinutes = Math.floor(diffMs / 60000);

  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) {
    return fmtTime(d);
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) {
    return "Yesterday";
  }

  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatDateHeader(iso: unknown): string {
  const d = toSafeDate(iso);
  if (!d) return "Recent";
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) return "Today";

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return "Yesterday";

  return d.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function parseVaultShareMessage(body: string): {
  title?: string;
  category?: string;
  passcode?: string;
  vaultId: string;
} | null {
  if (!body || !body.includes("/vault?check=")) return null;
  const checkMatch = body.match(/\/vault\?check=([^\s\n]+)/);
  if (!checkMatch?.[1]) return null;
  const passcodeMatch = body.match(/^Passcode:\s*(.+)$/m);
  const titleMatch = body.match(/Vault Item Shared:\s*(.+)$/m);
  const catMatch = body.match(/^Category:\s*(.+)$/m);
  return {
    vaultId: checkMatch[1].trim(),
    ...(passcodeMatch?.[1] ? { passcode: passcodeMatch[1].trim() } : {}),
    ...(titleMatch?.[1] ? { title: titleMatch[1].trim() } : {}),
    ...(catMatch?.[1] ? { category: catMatch[1].trim() } : {}),
  };
}

function MessagesPage() {
  const {
    state,
    me,
    canEditModule,
    refreshAccounts,
    refreshMessages,
    sendChatMessage,
    startDirectChat,
    createGroupChannel,
    createAnnouncement,
    addChannelMember,
    markMessagesRead,
    log,
  } = useApp();
  const isAdmin = me?.role === "super_admin" || me?.role === "admin";
  const canEditMessages = canEditModule("messages_tickets");
  const [copiedPasscodeId, setCopiedPasscodeId] = React.useState<string | null>(null);
  const [directoryPresenceMap, setDirectoryPresenceMap] = React.useState<
    Record<string, UserLivePresenceSummary>
  >({});

  const refreshDirectoryPresence = React.useCallback(async () => {
    try {
      const token = (getClientSessionToken() ?? "").trim();
      const response = await fetch("/api/messages/users", {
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
        users?: User[];
        livePresenceByUserId?: Record<string, UserLivePresenceSummary>;
      } | null;
      if (!res?.ok) return;
      const nextMap: Record<string, UserLivePresenceSummary> = {
        ...(res.livePresenceByUserId ?? {}),
      };
      if (Array.isArray(res.users)) {
        for (const u of res.users) {
          if (u?.id && u.livePresence) {
            nextMap[u.id] = u.livePresence;
          }
        }
      }
      if (Object.keys(nextMap).length > 0) {
        setDirectoryPresenceMap(nextMap);
      }
    } catch {
      /* ignore transient fetch failure; fall back to state.livePresenceByUserId */
    }
  }, []);

  React.useEffect(() => {
    void refreshAccounts();
    void refreshMessages();
    void refreshDirectoryPresence();
    const onPortalUpdated = () => {
      void refreshMessages();
      void refreshDirectoryPresence();
    };
    const onUserUpdated = () => {
      void refreshDirectoryPresence();
    };
    window.addEventListener("workpulse:portal-updated", onPortalUpdated);
    window.addEventListener("workpulse:user-updated", onUserUpdated);
    return () => {
      window.removeEventListener("workpulse:portal-updated", onPortalUpdated);
      window.removeEventListener("workpulse:user-updated", onUserUpdated);
    };
  }, [refreshAccounts, refreshMessages, refreshDirectoryPresence]);

  const [activeTab, setActiveTab] = React.useState<InboxFilterTab>("all");
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [convoSearch, setConvoSearch] = React.useState("");
  const [directChatSearch, setDirectChatSearch] = React.useState("");
  const [channelMemberSearch, setChannelMemberSearch] = React.useState("");
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState("");
  const [attachMenuOpen, setAttachMenuOpen] = React.useState(false);
  const [pendingAttachment, setPendingAttachment] = React.useState<PendingAttachment | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = React.useState(false);
  const [lightboxImage, setLightboxImage] = React.useState<{ url: string; name: string } | null>(
    null,
  );

  // Dialogs
  const [newChatOpen, setNewChatOpen] = React.useState(false);
  const [newGroupOpen, setNewGroupOpen] = React.useState(false);
  const [newAnnouncementOpen, setNewAnnouncementOpen] = React.useState(false);
  const [membersListOpen, setMembersListOpen] = React.useState(false);
  const [addMemberOpen, setAddMemberOpen] = React.useState(false);

  // Forms
  const [groupName, setGroupName] = React.useState("");
  const [groupTopic, setGroupTopic] = React.useState("");
  const [selectedGroupMemberIds, setSelectedGroupMemberIds] = React.useState<string[]>([]);
  const [announcementTitle, setAnnouncementTitle] = React.useState("");
  const [announcementBody, setAnnouncementBody] = React.useState("");
  const [memberToAdd, setMemberToAdd] = React.useState("");

  const companyDirectoryUsers = React.useMemo(
    () =>
      state.users
        .filter(
          (u) =>
            u.id !== me?.id &&
            u.active &&
            u.id !== "u-superadmin" &&
            u.email.toLowerCase() !== "superadmin@sace.com",
        )
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [state.users, me?.id],
  );

  const messagesEndRef = React.useRef<HTMLDivElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const attachMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    return () => {
      if (pendingAttachment?.previewUrl) {
        URL.revokeObjectURL(pendingAttachment.previewUrl);
      }
    };
  }, [pendingAttachment]);

  React.useEffect(() => {
    if (!attachMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(ev.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const handleEscape = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setAttachMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [attachMenuOpen]);

  // All accessible conversations for current user (strict participant scoping + unique ID guard)
  const mine = React.useMemo(() => {
    if (!me) return [];
    const seen = new Set<string>();
    const result: Conversation[] = [];
    for (const c of state.conversations) {
      if (!c?.id || seen.has(c.id)) continue;
      if (c.participantIds.includes(me.id) || c.kind === "announcement") {
        seen.add(c.id);
        result.push(c);
      }
    }
    return result;
  }, [state.conversations, me]);

  // Calculations for last message, unread count & sorting
  const conversationStats = React.useMemo(() => {
    const map = new Map<
      string,
      {
        lastMessage: Message | null;
        unreadCount: number;
      }
    >();

    mine.forEach((c) => {
      const convMessages = state.messages
        .filter((m) => m.conversationId === c.id)
        .sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
      const last = convMessages[convMessages.length - 1] ?? null;
      const unread = convMessages.filter((m) => me && !m.readBy?.includes(me.id)).length;
      map.set(c.id, {
        lastMessage: last,
        unreadCount: unread,
      });
    });

    return map;
  }, [mine, state.messages, me]);

  // Counts for tabs
  const tabCounts = React.useMemo(() => {
    let totalUnread = 0;
    let directUnread = 0;
    let channelUnread = 0;
    let announcementUnread = 0;

    mine.forEach((c) => {
      const stat = conversationStats.get(c.id);
      const unread = stat?.unreadCount ?? 0;
      totalUnread += unread;
      if (c.kind === "direct") directUnread += unread;
      else if (c.kind === "group") channelUnread += unread;
      else if (c.kind === "announcement") announcementUnread += unread;
    });

    return { totalUnread, directUnread, channelUnread, announcementUnread };
  }, [mine, conversationStats]);

  // Filtered and sorted conversations
  const filteredConversations = React.useMemo(() => {
    return mine
      .filter((c) => {
        // Tab filter
        if (activeTab === "direct" && c.kind !== "direct") return false;
        if (activeTab === "channel" && c.kind !== "group") return false;
        if (activeTab === "announcement" && c.kind !== "announcement") return false;

        // Unread filter
        const stat = conversationStats.get(c.id);
        if (unreadOnly && (!stat || stat.unreadCount === 0)) return false;

        // Search query
        if (convoSearch.trim()) {
          const q = convoSearch.toLowerCase();
          const matchesName = c.name.toLowerCase().includes(q);
          const otherId = c.participantIds.find((id) => id !== me?.id);
          const otherUser = otherId ? state.users.find((u) => u.id === otherId) : null;
          const matchesUser =
            otherUser?.fullName.toLowerCase().includes(q) ||
            otherUser?.designation.toLowerCase().includes(q) ||
            otherUser?.department.toLowerCase().includes(q);
          const matchesLastMsg = stat?.lastMessage?.body.toLowerCase().includes(q);

          if (!matchesName && !matchesUser && !matchesLastMsg) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const timeA = String(conversationStats.get(a.id)?.lastMessage?.at ?? "");
        const timeB = String(conversationStats.get(b.id)?.lastMessage?.at ?? "");
        return timeB.localeCompare(timeA);
      });
  }, [mine, activeTab, unreadOnly, convoSearch, conversationStats, me, state.users]);

  // Ensure activeId is valid
  React.useEffect(() => {
    const firstConvo = filteredConversations[0];
    if (firstConvo && (!activeId || !filteredConversations.some((c) => c.id === activeId))) {
      setActiveId(firstConvo.id);
    }
  }, [filteredConversations, activeId]);

  const active = state.conversations.find((c) => c.id === activeId) ?? null;

  // Active thread
  const thread = React.useMemo(() => {
    if (!active) return [];
    const seenMsgIds = new Set<string>();
    return state.messages
      .filter((m) => {
        if (!m?.id || m.conversationId !== active.id || seenMsgIds.has(m.id)) return false;
        seenMsgIds.add(m.id);
        return true;
      })
      .sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
  }, [state.messages, active]);

  // Auto-scroll on new messages
  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [thread.length, activeId]);

  const markingRef = React.useRef<string | null>(null);
  const unreadInActive = React.useMemo(() => {
    if (!active || !me) return 0;
    return state.messages.filter(
      (m) => m.conversationId === active.id && !m.readBy?.includes(me.id),
    ).length;
  }, [active, me, state.messages]);

  // Auto-mark conversation as read when active
  React.useEffect(() => {
    if (!canEditMessages || !active || !me || unreadInActive === 0) return;
    const markKey = `${active.id}:${unreadInActive}`;
    if (markingRef.current === markKey) return;
    markingRef.current = markKey;
    void markMessagesRead({ conversationId: active.id }).finally(() => {
      if (markingRef.current === markKey) {
        markingRef.current = null;
      }
    });
  }, [canEditMessages, active, me, unreadInActive, markMessagesRead]);

  const handleMarkAllAsRead = React.useCallback(async () => {
    if (!me || !canEditMessages) return;
    const res = await markMessagesRead({ markAll: true });
    if (!res.ok) {
      toast.error(res.error ?? "Could not mark messages as read.");
      return;
    }
    toast.success("All messages marked as read");
  }, [canEditMessages, me, markMessagesRead]);

  // Group messages by date
  const messageGroups = React.useMemo(() => {
    const groups: Array<{ dateHeader: string; messages: Message[] }> = [];
    let currentHeader = "";
    let currentList: Message[] = [];

    thread.forEach((msg) => {
      const header = formatDateHeader(msg.at);
      if (header !== currentHeader) {
        if (currentList.length > 0) {
          groups.push({ dateHeader: currentHeader, messages: currentList });
        }
        currentHeader = header;
        currentList = [msg];
      } else {
        currentList.push(msg);
      }
    });

    if (currentList.length > 0) {
      groups.push({ dateHeader: currentHeader, messages: currentList });
    }

    return groups;
  }, [thread]);

  const todayKey = dateKey(new Date());

  const getLivePresenceForUser = React.useCallback(
    (targetUser: User | null | undefined): UserLivePresenceSummary => {
      if (!targetUser) {
        return {
          isActive: false,
          isPunchedIn: false,
          hasRecentHeartbeat: false,
          statusLabel: "Off Duty",
          hasCustomStatus: false,
          lastActiveAt: null,
        };
      }
      const serverSummary =
        directoryPresenceMap[targetUser.id] ??
        targetUser.livePresence ??
        state.livePresenceByUserId?.[targetUser.id];
      if (serverSummary) {
        return serverSummary;
      }

      const todayRecords = state.attendance.filter(
        (a) => a.userId === targetUser.id && a.date === todayKey,
      );
      const isPunchedIn = todayRecords.some(
        (a) => Boolean(a.punchIn) && !a.punchOut && !a.autoLogoutAt,
      );
      const hasPunchedOutToday =
        !isPunchedIn && todayRecords.some((a) => Boolean(a.punchOut || a.autoLogoutAt));
      const lastActiveMs = targetUser.lastActiveAt ? Date.parse(targetUser.lastActiveAt) : NaN;
      const hasRecentHeartbeat =
        Number.isFinite(lastActiveMs) && Date.now() - lastActiveMs <= 5 * 60 * 1000;
      const isActive = isPunchedIn || (!hasPunchedOutToday && hasRecentHeartbeat);

      const customPresence = state.userPresence?.[targetUser.id];
      const untilMs = customPresence?.availableUntil
        ? Date.parse(customPresence.availableUntil)
        : NaN;
      const unexpired =
        !customPresence?.availableUntil || (Number.isFinite(untilMs) && untilMs > Date.now());
      const customLabel = unexpired && customPresence?.status ? customPresence.status.trim() : "";
      const hasCustomStatus = Boolean(
        isActive && customLabel && (customPresence?.isCustomStatus || customLabel !== "On Desk"),
      );

      return {
        isActive,
        isPunchedIn,
        hasRecentHeartbeat,
        statusLabel: isActive ? (hasCustomStatus ? customLabel : "Active") : "Off Duty",
        hasCustomStatus,
        lastActiveAt: targetUser.lastActiveAt ?? null,
      };
    },
    [
      directoryPresenceMap,
      state.livePresenceByUserId,
      state.attendance,
      state.userPresence,
      todayKey,
    ],
  );

  if (!me) return null;

  // Determine other participant for 1:1 direct chat
  const otherParticipantId = active?.participantIds.find((id) => id !== me.id);
  const otherParticipant =
    active?.kind === "direct" && otherParticipantId
      ? state.users.find((u) => u.id === otherParticipantId)
      : null;

  const otherParticipantPresence = getLivePresenceForUser(otherParticipant);
  const isOtherActive = otherParticipantPresence.isActive;

  // Participants of the active channel/group
  const activeParticipants = (active?.participantIds || [])
    .map((pid) => state.users.find((u) => u.id === pid))
    .filter((u): u is User => !!u);

  const triggerFilePicker = (acceptAttr: string) => {
    setAttachMenuOpen(false);
    const input = fileInputRef.current;
    if (!input) return;
    input.accept = acceptAttr;
    input.value = "";
    input.click();
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const validation = validateAttachmentSelection(file);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    const { kind, badgeLabel } = classifyClientAttachment(file);
    const previewUrl = kind === "image" ? URL.createObjectURL(file) : null;

    setPendingAttachment((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return { file, kind, badgeLabel, previewUrl };
    });
  };

  const clearPendingAttachment = () => {
    setPendingAttachment((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  const handleSendMessage = async () => {
    if (!canEditMessages || (!draft.trim() && !pendingAttachment) || !active || uploadingAttachment)
      return;
    const body = draft.trim();
    const attachmentToUpload = pendingAttachment;

    let uploadedAttachment: MessageAttachment | null = null;
    if (attachmentToUpload) {
      setUploadingAttachment(true);
      try {
        const formData = new FormData();
        formData.append("file", attachmentToUpload.file);
        const token = getClientSessionToken();
        const res = await fetch("/api/messages/upload", {
          method: "POST",
          headers: token ? { "x-sace-session": token } : {},
          body: formData,
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          attachment?: MessageAttachment;
          error?: string;
        } | null;

        if (!res.ok || !payload?.ok || !payload.attachment) {
          throw new Error(payload?.error ?? "Failed to upload attachment.");
        }
        uploadedAttachment = payload.attachment;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not upload attachment.");
        setUploadingAttachment(false);
        return;
      }
      setUploadingAttachment(false);
    }

    setDraft("");
    clearPendingAttachment();

    const newMsgId = newId();
    try {
      const sendRes = await sendChatMessage({
        id: newMsgId,
        conversationId: active.id,
        body,
        attachment: uploadedAttachment,
      });

      if (!sendRes.ok) {
        toast.error(sendRes.error ?? "Could not send message.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send message.");
    }
  };

  const handleStartDirectChat = async (targetUser: User) => {
    const res = await startDirectChat(targetUser.id);
    if (!res.ok || !res.conversation) {
      toast.error(res.error ?? "Could not start direct conversation.");
      return;
    }
    setActiveId(res.conversation.id);
    setNewChatOpen(false);
    if (!res.existed) {
      toast.success(`Direct conversation started with ${targetUser.fullName}`);
    }
  };

  const handleCreateGroupChannel = async () => {
    if (!groupName.trim()) return;
    const channelCleanName = groupName.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-");
    const res = await createGroupChannel({
      name: groupName.trim(),
      topic: groupTopic.trim() || undefined,
      participantIds: selectedGroupMemberIds,
    });
    if (!res.ok || !res.conversation) {
      toast.error(res.error ?? "Could not create channel.");
      return;
    }

    log("channel_created", `Created channel #${channelCleanName}`);
    setActiveId(res.conversation.id);
    setNewGroupOpen(false);
    setGroupName("");
    setGroupTopic("");
    setSelectedGroupMemberIds([]);
    toast.success(`Channel #${channelCleanName} created`);
  };

  const handleCreateAnnouncement = async () => {
    if (!announcementTitle.trim() || !announcementBody.trim()) return;
    const res = await createAnnouncement({
      title: announcementTitle.trim(),
      body: announcementBody.trim(),
    });
    if (!res.ok || !res.conversation) {
      toast.error(res.error ?? "Could not publish announcement.");
      return;
    }

    log("announcement_posted", announcementTitle.trim());
    setActiveId(res.conversation.id);
    setNewAnnouncementOpen(false);
    setAnnouncementTitle("");
    setAnnouncementBody("");
    toast.success("Official company announcement published");
  };

  const handleAddMemberToChannel = async () => {
    if (!active || !memberToAdd) return;
    const targetUser = state.users.find((u) => u.id === memberToAdd);
    if (!targetUser) return;

    if (active.participantIds.includes(memberToAdd)) {
      toast.error(`${targetUser.fullName} is already in this channel`);
      return;
    }

    const res = await addChannelMember(active.id, memberToAdd);
    if (!res.ok) {
      toast.error(res.error ?? "Could not add teammate to channel.");
      return;
    }

    setMemberToAdd("");
    setAddMemberOpen(false);
    toast.success(`${targetUser.fullName} added to channel`);
  };

  const handleMarkAllRead = () => {
    void handleMarkAllAsRead();
  };

  return (
    <>
      <PageHeader
        title="Inbox & Communication"
        description="Connect in real time with direct chats, project channels, and company-wide announcements."
        actions={
          canEditMessages ? (
            <div className="flex flex-wrap items-center gap-2">
              {tabCounts.totalUnread > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleMarkAllRead}
                  className="gap-1.5 text-xs"
                >
                  <CheckCheck className="h-3.5 w-3.5 text-muted-foreground" /> Mark All Read
                </Button>
              )}

              {isAdmin && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setNewAnnouncementOpen(true)}
                  className="gap-1.5 text-xs shadow-xs"
                >
                  <Megaphone className="h-3.5 w-3.5 text-amber-500" /> New Announcement
                </Button>
              )}

              <Button
                size="sm"
                variant="outline"
                onClick={() => setNewGroupOpen(true)}
                className="gap-1.5 text-xs shadow-xs"
              >
                <Hash className="h-3.5 w-3.5 text-primary" /> New Channel
              </Button>

              <Button
                size="sm"
                onClick={() => setNewChatOpen(true)}
                className="gap-1.5 text-xs shadow-xs"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" /> Direct Chat
              </Button>
            </div>
          ) : undefined
        }
      />

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        {/* Left Inbox Sidebar */}
        <Card className="flex h-[76vh] flex-col rounded-2xl border-border shadow-xs overflow-hidden">
          {/* Inbox Header & Tabs */}
          <div className="border-b border-border bg-card/60 p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Inbox className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold text-foreground">Inbox</h3>
              </div>
              <div className="flex items-center gap-2">
                {tabCounts.totalUnread > 0 && (
                  <>
                    <Badge
                      variant="default"
                      className="h-5 px-2 text-[10px] font-semibold bg-rose-500 text-white"
                    >
                      {tabCounts.totalUnread} new
                    </Badge>
                    {canEditMessages && (
                      <button
                        type="button"
                        onClick={handleMarkAllAsRead}
                        className="text-[11px] font-medium text-primary hover:underline transition-colors"
                      >
                        Mark all read
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Category Tabs */}
            <Tabs
              value={activeTab}
              onValueChange={(v) => setActiveTab(v as InboxFilterTab)}
              className="w-full"
            >
              <TabsList className="grid grid-cols-4 w-full h-8 p-0.5 bg-muted/60">
                <TabsTrigger value="all" className="text-[11px] py-1">
                  All
                </TabsTrigger>
                <TabsTrigger value="direct" className="text-[11px] py-1 flex items-center gap-1">
                  Direct
                  {tabCounts.directUnread > 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  )}
                </TabsTrigger>
                <TabsTrigger value="channel" className="text-[11px] py-1 flex items-center gap-1">
                  Channels
                  {tabCounts.channelUnread > 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  )}
                </TabsTrigger>
                <TabsTrigger
                  value="announcement"
                  className="text-[11px] py-1 flex items-center gap-1"
                >
                  Announce
                  {tabCounts.announcementUnread > 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  )}
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {/* Search & Unread filter */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  className="h-8 pl-8 text-xs bg-muted/30"
                  placeholder="Search inbox or messages…"
                  value={convoSearch}
                  onChange={(e) => setConvoSearch(e.target.value)}
                />
              </div>
              <Button
                size="sm"
                variant={unreadOnly ? "default" : "outline"}
                className={cn(
                  "h-8 px-2 text-[11px] shrink-0 gap-1",
                  unreadOnly && "bg-primary text-primary-foreground",
                )}
                onClick={() => setUnreadOnly(!unreadOnly)}
                title="Filter by unread messages"
              >
                <Bell className="h-3 w-3" />
                Unread
              </Button>
            </div>
          </div>

          {/* Conversations List */}
          <CardContent className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredConversations.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center p-4">
                <p className="text-xs font-semibold text-foreground">No conversations found</p>
                <p className="text-[11px] text-muted-foreground mt-1">
                  {unreadOnly
                    ? "You're all caught up! No unread messages."
                    : convoSearch
                      ? "No chats matched your search term."
                      : "Start a 1:1 chat or join a channel."}
                </p>
                {!convoSearch && !unreadOnly && canEditMessages && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3 text-xs gap-1.5"
                    onClick={() => setNewChatOpen(true)}
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" /> Start Conversation
                  </Button>
                )}
              </div>
            ) : (
              filteredConversations.map((c) => {
                const isSelected = c.id === activeId;
                const isDirect = c.kind === "direct";
                const isAnnouncement = c.kind === "announcement";
                const otherId = c.participantIds.find((id) => id !== me.id);
                const other =
                  isDirect && otherId ? state.users.find((u) => u.id === otherId) : null;
                const displayName = isDirect && other ? other.fullName : c.name;
                const stats = conversationStats.get(c.id);
                const unread = stats?.unreadCount ?? 0;
                const lastMsg = stats?.lastMessage;
                const lastMsgSender = lastMsg
                  ? lastMsg.senderId === me.id
                    ? "You"
                    : (state.users.find((u) => u.id === lastMsg.senderId)?.fullName.split(" ")[0] ??
                      "Someone")
                  : null;

                const otherPresence = other ? getLivePresenceForUser(other) : null;
                const isOtherRowActive = Boolean(otherPresence?.isActive);

                return (
                  <button
                    key={c.id}
                    onClick={() => setActiveId(c.id)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-xl p-2.5 text-left transition-all relative border border-transparent",
                      isSelected
                        ? "bg-primary/10 border-primary/20 text-foreground font-medium shadow-xs"
                        : "hover:bg-muted/60 text-foreground",
                      unread > 0 && !isSelected && "bg-muted/40 font-medium",
                    )}
                  >
                    {/* Avatar / Channel Badge */}
                    <div className="relative shrink-0 mt-0.5">
                      {isDirect && other ? (
                        <>
                          <Initials
                            name={other.fullName}
                            color={other.avatarColor}
                            src={other.avatarUrl}
                            size={36}
                          />
                          <span
                            className={cn(
                              "absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full ring-2 ring-card",
                              isOtherRowActive ? "bg-emerald-500" : "bg-muted-foreground/40",
                            )}
                            title={otherPresence?.statusLabel ?? "Off Duty"}
                          />
                        </>
                      ) : isAnnouncement ? (
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold">
                          <Megaphone className="h-4 w-4" />
                        </div>
                      ) : (
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary font-semibold">
                          <Hash className="h-4 w-4" />
                        </div>
                      )}
                    </div>

                    {/* Content Details */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-semibold text-foreground">
                          {displayName}
                        </span>
                        {lastMsg && (
                          <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                            {formatMessageTime(lastMsg.at)}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <p className="truncate text-[11px] text-muted-foreground">
                          {lastMsg ? (
                            <>
                              <span className="font-medium text-foreground/80">
                                {lastMsgSender}:{" "}
                              </span>
                              {lastMsg.body ||
                                (lastMsg.attachment ? `📎 ${lastMsg.attachment.name}` : "")}
                            </>
                          ) : isDirect ? (
                            (other?.designation ?? "Direct message")
                          ) : (
                            `${c.participantIds.length} members`
                          )}
                        </p>

                        {unread > 0 && (
                          <span className="ml-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground shrink-0">
                            {unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Right Active Chat Workspace */}
        <Card className="flex h-[76vh] flex-col rounded-2xl border-border shadow-xs overflow-hidden">
          {active ? (
            <>
              {/* Active Conversation Top Bar */}
              <div className="flex items-center justify-between border-b border-border bg-card/80 px-5 py-3 backdrop-blur-xs">
                <div className="flex items-center gap-3 min-w-0">
                  {active.kind === "direct" && otherParticipant ? (
                    <div className="relative">
                      <Initials
                        name={otherParticipant.fullName}
                        color={otherParticipant.avatarColor}
                        src={otherParticipant.avatarUrl}
                        size={40}
                      />
                      <span
                        className={cn(
                          "absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-card",
                          isOtherActive ? "bg-emerald-500" : "bg-muted-foreground/40",
                        )}
                      />
                    </div>
                  ) : active.kind === "announcement" ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold">
                      <Megaphone className="h-5 w-5" />
                    </div>
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary font-semibold">
                      <Hash className="h-5 w-5" />
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-bold text-foreground">
                        {active.kind === "direct" && otherParticipant
                          ? otherParticipant.fullName
                          : active.name}
                      </h2>
                      {active.kind === "direct" && otherParticipant && (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium",
                            isOtherActive
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full",
                              isOtherActive ? "bg-emerald-500" : "bg-muted-foreground",
                            )}
                          />
                          {otherParticipantPresence.statusLabel}
                        </span>
                      )}
                      {active.kind === "announcement" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/30"
                        >
                          Official Broadcast
                        </Badge>
                      )}
                    </div>

                    <p className="truncate text-xs text-muted-foreground">
                      {active.kind === "direct" && otherParticipant
                        ? `${otherParticipant.designation} · ${otherParticipant.department} · @${otherParticipant.username}`
                        : `${active.participantIds.length} team members in channel`}
                    </p>
                  </div>
                </div>

                {/* Top Bar Actions */}
                <div className="flex items-center gap-1.5">
                  {active.kind === "group" && (
                    <>
                      {canEditMessages && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setAddMemberOpen(true)}
                          className="h-8 text-xs gap-1"
                        >
                          <UserPlus className="h-3.5 w-3.5" /> Invite
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setMembersListOpen(true)}
                        className="h-8 text-xs gap-1 text-muted-foreground"
                      >
                        <Users className="h-3.5 w-3.5" /> {active.participantIds.length}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {/* Messages Stream Area */}
              <CardContent className="flex flex-1 flex-col p-4 overflow-hidden bg-muted/10">
                <div className="flex-1 space-y-4 overflow-y-auto pr-2">
                  {thread.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center text-center p-6">
                      <div className="h-12 w-12 rounded-2xl bg-muted/60 flex items-center justify-center text-muted-foreground mb-3">
                        <MessageSquare className="h-6 w-6" />
                      </div>
                      <p className="text-sm font-semibold text-foreground">No messages yet</p>
                      <p className="text-xs text-muted-foreground max-w-xs mt-1">
                        {active.kind === "announcement"
                          ? "Official announcement posts will appear here."
                          : "Say hello to start collaborating with the team."}
                      </p>
                    </div>
                  ) : (
                    messageGroups.map((group, groupIdx) => (
                      <div key={groupIdx} className="space-y-3">
                        {/* Date Separator */}
                        <div className="flex items-center justify-center my-3">
                          <span className="rounded-full bg-muted/80 px-3 py-1 text-[10px] font-medium text-muted-foreground uppercase tracking-wider shadow-2xs">
                            {group.dateHeader}
                          </span>
                        </div>

                        {/* Messages in this date group */}
                        {group.messages.map((m) => {
                          const isMe = m.senderId === me.id;
                          const sender = state.users.find((u) => u.id === m.senderId);
                          const senderRole = sender?.role;

                          return (
                            <div
                              key={m.id}
                              className={cn(
                                "flex items-end gap-2.5 group",
                                isMe ? "justify-end" : "justify-start",
                              )}
                            >
                              {!isMe && (
                                <Initials
                                  name={sender?.fullName ?? "Team Member"}
                                  color={sender?.avatarColor}
                                  src={sender?.avatarUrl}
                                  size={32}
                                />
                              )}

                              <div
                                className={cn(
                                  "max-w-[78%] rounded-2xl px-4 py-2.5 text-sm shadow-2xs transition-all",
                                  isMe
                                    ? "bg-primary text-primary-foreground rounded-br-xs"
                                    : "bg-card border border-border/80 text-foreground rounded-bl-xs",
                                  active.kind === "announcement" &&
                                    "bg-amber-500/10 border-amber-500/20 text-foreground",
                                )}
                              >
                                {!isMe && (
                                  <div className="flex items-center gap-2 mb-1">
                                    <span className="text-xs font-semibold text-foreground">
                                      {sender?.fullName}
                                    </span>
                                    {senderRole && senderRole !== "member" && (
                                      <span
                                        className={cn(
                                          "rounded-md px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wider",
                                          senderRole === "super_admin"
                                            ? "bg-purple-500/10 text-purple-600 dark:text-purple-400"
                                            : "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                                        )}
                                      >
                                        {roleLabel(senderRole)}
                                      </span>
                                    )}
                                  </div>
                                )}

                                {m.attachment && m.attachment.url ? (
                                  <MessageAttachmentPreview
                                    attachment={m.attachment}
                                    isMe={isMe}
                                    onOpenImage={(url, name) => setLightboxImage({ url, name })}
                                  />
                                ) : null}

                                {m.body ? (
                                  <p className="whitespace-pre-wrap leading-relaxed text-xs sm:text-sm">
                                    {m.body}
                                  </p>
                                ) : null}

                                {(() => {
                                  const vaultShare = m.body ? parseVaultShareMessage(m.body) : null;
                                  if (!vaultShare) return null;
                                  return (
                                    <div
                                      className={cn(
                                        "mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border p-2",
                                        isMe
                                          ? "border-white/20 bg-white/10"
                                          : "border-purple-500/25 bg-purple-500/10",
                                      )}
                                    >
                                      {vaultShare.passcode && (
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            try {
                                              await navigator.clipboard.writeText(
                                                vaultShare.passcode!,
                                              );
                                              setCopiedPasscodeId(m.id);
                                              toast.success("Vault passcode copied to clipboard");
                                              setTimeout(() => {
                                                setCopiedPasscodeId((cur) =>
                                                  cur === m.id ? null : cur,
                                                );
                                              }, 2000);
                                            } catch {
                                              toast.error("Unable to copy passcode.");
                                            }
                                          }}
                                          className={cn(
                                            "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors",
                                            isMe
                                              ? "bg-white text-[#2D0029] hover:bg-white/90"
                                              : "bg-primary text-primary-foreground hover:opacity-90",
                                          )}
                                        >
                                          {copiedPasscodeId === m.id ? (
                                            <>
                                              <Check className="h-3 w-3 text-emerald-600" /> Copied
                                              Passcode
                                            </>
                                          ) : (
                                            <>
                                              <Copy className="h-3 w-3" /> Copy Passcode
                                            </>
                                          )}
                                        </button>
                                      )}
                                      <Link
                                        to="/vault"
                                        search={{ check: vaultShare.vaultId }}
                                        className={cn(
                                          "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors",
                                          isMe
                                            ? "bg-white/20 text-white hover:bg-white/30"
                                            : "border border-border bg-background text-foreground hover:bg-muted",
                                        )}
                                      >
                                        <KeyRound className="h-3 w-3" /> Open in Vault
                                      </Link>
                                    </div>
                                  );
                                })()}

                                <div
                                  className={cn(
                                    "flex items-center justify-end gap-1.5 mt-1 text-[10px]",
                                    isMe ? "text-primary-foreground/75" : "text-muted-foreground",
                                  )}
                                >
                                  <span>{fmtTime(m.at)}</span>
                                  {isMe && (
                                    <CheckCheck className="h-3 w-3 text-primary-foreground/90" />
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {canEditMessages ? (
                  <>
                    {/* Quick Action Response Chips */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-2 pb-1">
                      <span className="text-[10px] text-muted-foreground font-medium mr-1">
                        Quick reply:
                      </span>
                      {[
                        "👍 Acknowledged",
                        "✅ Working on this",
                        "🙌 Thanks a lot",
                        "🤝 Let's sync today",
                      ].map((quick) => (
                        <button
                          key={quick}
                          type="button"
                          onClick={() => {
                            setDraft((prev) => (prev ? `${prev} ${quick}` : quick));
                          }}
                          className="rounded-full bg-background border border-border/80 px-2.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground hover:border-primary/50 transition"
                        >
                          {quick}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const clip = await navigator.clipboard.readText();
                            if (clip) {
                              setDraft((prev) => (prev ? `${prev} ${clip}` : clip));
                              toast.success("Pasted from clipboard into message");
                            } else {
                              toast.error("Clipboard is empty");
                            }
                          } catch {
                            toast.error(
                              "Clipboard access blocked — press Ctrl/Cmd+V in the box below",
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-primary/10 border border-primary/30 px-2.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20 transition"
                      >
                        <ClipboardPaste className="h-3 w-3" /> Paste copied secret
                      </button>
                    </div>

                    {/* Pre-send Attachment Preview Chip */}
                    {pendingAttachment && (
                      <div className="mt-2 mb-1 flex items-center justify-between gap-3 rounded-xl border border-[#8A007E]/30 bg-[#5B00A3]/10 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {pendingAttachment.previewUrl ? (
                            <img
                              src={pendingAttachment.previewUrl}
                              alt={pendingAttachment.file.name}
                              className="h-10 w-10 shrink-0 rounded-lg border border-border object-cover"
                            />
                          ) : (
                            <span className="inline-flex h-10 min-w-[44px] shrink-0 items-center justify-center rounded-lg bg-[#5B00A3] px-2 text-[10px] font-bold uppercase tracking-wider text-white">
                              {pendingAttachment.badgeLabel}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-foreground">
                              {pendingAttachment.file.name}
                            </p>
                            <p className="text-[11px] tabular-nums text-muted-foreground">
                              {formatAttachmentBytes(pendingAttachment.file.size)} · Ready to send
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={clearPendingAttachment}
                          disabled={uploadingAttachment}
                          aria-label="Remove attachment"
                          title="Remove attachment"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-destructive transition-colors"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {/* Message Composer Box */}
                    <form
                      className="relative flex items-center gap-2 pt-2 border-t border-border"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSendMessage();
                      }}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        className="hidden"
                        onChange={handleFilePicked}
                      />

                      <div ref={attachMenuRef} className="relative shrink-0">
                        <button
                          type="button"
                          onClick={() => setAttachMenuOpen((prev) => !prev)}
                          disabled={uploadingAttachment}
                          aria-label="Attach photo, video, audio, PDF or document"
                          title="Attach media or document (max 10 MB)"
                          className={cn(
                            "flex h-10 w-10 items-center justify-center rounded-full border transition-all focus:outline-hidden focus:ring-2 focus:ring-[#5B00A3]",
                            attachMenuOpen
                              ? "border-[#5B00A3] bg-[#5B00A3] text-white shadow-sm"
                              : "border-border bg-background text-foreground hover:border-[#8A007E]/60 hover:bg-[#5B00A3]/10",
                          )}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={cn(
                              "h-5 w-5 transition-transform duration-150",
                              attachMenuOpen && "rotate-45",
                            )}
                            aria-hidden="true"
                          >
                            <path d="M12 5v14M5 12h14" />
                          </svg>
                        </button>

                        {attachMenuOpen && (
                          <div className="absolute bottom-12 left-0 z-40 w-60 rounded-2xl border border-border bg-card p-1.5 shadow-xl">
                            <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                              Attach Media &amp; Files (max 10 MB)
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                triggerFilePicker(
                                  ".jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov,image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime",
                                )
                              }
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-muted/70 transition-colors"
                            >
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#5B00A3]/15 text-[#5B00A3] dark:text-purple-300">
                                <ImageIcon className="h-4 w-4" />
                              </span>
                              <div>
                                <p className="font-semibold">Photo / Video</p>
                                <p className="text-[10px] text-muted-foreground">
                                  JPG, PNG, WEBP, MP4, MOV
                                </p>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => triggerFilePicker(".pdf,application/pdf")}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-muted/70 transition-colors"
                            >
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400">
                                <FileText className="h-4 w-4" />
                              </span>
                              <div>
                                <p className="font-semibold">PDF Document</p>
                                <p className="text-[10px] text-muted-foreground">.pdf files</p>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                triggerFilePicker(
                                  ".doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                )
                              }
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-muted/70 transition-colors"
                            >
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
                                <FileText className="h-4 w-4" />
                              </span>
                              <div>
                                <p className="font-semibold">Word / Office Doc</p>
                                <p className="text-[10px] text-muted-foreground">
                                  DOC, DOCX, XLSX, PPTX, TXT
                                </p>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                triggerFilePicker(
                                  "image/jpeg,image/png,image/webp,image/gif,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip",
                                )
                              }
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-muted/70 transition-colors"
                            >
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                <Paperclip className="h-4 w-4" />
                              </span>
                              <div>
                                <p className="font-semibold">Any Media / Safe File</p>
                                <p className="text-[10px] text-muted-foreground">
                                  Audio, Archives &amp; All Media
                                </p>
                              </div>
                            </button>
                          </div>
                        )}
                      </div>

                      <Input
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        disabled={uploadingAttachment}
                        placeholder={
                          active.kind === "announcement"
                            ? "Post announcement reply or update…"
                            : active.kind === "direct" && otherParticipant
                              ? `Message ${otherParticipant.fullName.split(" ")[0]}…`
                              : `Message #${active.name}…`
                        }
                        className="h-10 text-xs sm:text-sm bg-background"
                      />
                      <Button
                        type="submit"
                        size="default"
                        disabled={(!draft.trim() && !pendingAttachment) || uploadingAttachment}
                        className="gap-1.5 h-10 px-4 shrink-0 shadow-xs bg-gradient-to-r from-[#5B00A3] to-[#8A007E] text-white hover:opacity-95"
                      >
                        {uploadingAttachment ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" /> Uploading...
                          </>
                        ) : (
                          <>
                            <Send className="h-4 w-4" /> Send
                          </>
                        )}
                      </Button>
                    </form>
                  </>
                ) : (
                  <div className="mt-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-center text-xs text-muted-foreground">
                    View-Only Access: replying and creating messages are disabled.
                  </div>
                )}
              </CardContent>
            </>
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center">
              <EmptyState
                title="Select a conversation"
                hint="Choose a conversation from your inbox on the left, or create a new channel or direct chat."
              />
            </div>
          )}
        </Card>
      </div>

      {/* Start Direct Chat Modal */}
      <Dialog open={newChatOpen} onOpenChange={setNewChatOpen}>
        <DialogContent className="rounded-2xl max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquarePlus className="h-5 w-5 text-primary" /> Start 1:1 Direct Chat
            </DialogTitle>
            <DialogDescription>
              Select any team member across any department to start a private direct conversation.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={directChatSearch}
                onChange={(e) => setDirectChatSearch(e.target.value)}
                placeholder="Search by name, department, or designation…"
                className="h-9 pl-8 text-xs"
              />
            </div>

            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Company Directory ({companyDirectoryUsers.length})
              </p>
              <div className="space-y-1">
                {companyDirectoryUsers
                  .filter((u) => {
                    const q = directChatSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      u.fullName.toLowerCase().includes(q) ||
                      u.department.toLowerCase().includes(q) ||
                      u.designation.toLowerCase().includes(q) ||
                      u.username.toLowerCase().includes(q)
                    );
                  })
                  .map((u) => {
                    const presence = getLivePresenceForUser(u);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => handleStartDirectChat(u)}
                        className="flex w-full items-center justify-between rounded-xl border border-transparent p-2.5 text-left transition hover:border-border hover:bg-muted/70"
                      >
                        <div className="flex items-center gap-3">
                          <div className="relative">
                            <Initials
                              name={u.fullName}
                              color={u.avatarColor}
                              src={u.avatarUrl}
                              size={36}
                            />
                            <span
                              className={cn(
                                "absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full ring-2 ring-card",
                                presence.isActive ? "bg-emerald-500" : "bg-muted-foreground/40",
                              )}
                            />
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              <p className="text-xs font-semibold text-foreground">{u.fullName}</p>
                              {u.isDepartmentHead ? (
                                <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-purple-600 dark:text-purple-300">
                                  Dept Head
                                </span>
                              ) : null}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {u.designation} · {u.department}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-medium",
                              presence.isActive
                                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                : "bg-muted text-muted-foreground",
                            )}
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                presence.isActive ? "bg-emerald-500" : "bg-muted-foreground",
                              )}
                            />
                            {presence.statusLabel}
                          </span>
                        </div>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* New Team Channel Modal */}
      <Dialog open={newGroupOpen} onOpenChange={setNewGroupOpen}>
        <DialogContent className="rounded-2xl max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Hash className="h-5 w-5 text-primary" /> Create Team Channel
            </DialogTitle>
            <DialogDescription>
              Create a dedicated channel for a squad, department, or special project.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Channel Name</Label>
              <div className="relative flex items-center">
                <span className="absolute left-3 text-muted-foreground text-xs font-bold">#</span>
                <Input
                  placeholder="e.g. academics-sprint, design-reviews, marketing"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="pl-7 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Topic / Purpose (Optional)</Label>
              <Input
                placeholder="What is this channel about?"
                value={groupTopic}
                onChange={(e) => setGroupTopic(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">
                  Invite Members ({companyDirectoryUsers.length} accounts)
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    const allOtherIds = companyDirectoryUsers.map((u) => u.id);
                    setSelectedGroupMemberIds((prev) =>
                      prev.length === allOtherIds.length ? [] : allOtherIds,
                    );
                  }}
                  className="text-[11px] text-primary hover:underline"
                >
                  {selectedGroupMemberIds.length === companyDirectoryUsers.length
                    ? "Deselect all"
                    : "Select all"}
                </button>
              </div>

              <Input
                value={channelMemberSearch}
                onChange={(e) => setChannelMemberSearch(e.target.value)}
                placeholder="Filter members by name or department…"
                className="h-8 text-xs"
              />

              <div className="space-y-1 max-h-48 overflow-y-auto pr-1 border rounded-xl p-2 bg-muted/20">
                {companyDirectoryUsers
                  .filter((u) => {
                    const q = channelMemberSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      u.fullName.toLowerCase().includes(q) ||
                      u.department.toLowerCase().includes(q) ||
                      u.designation.toLowerCase().includes(q)
                    );
                  })
                  .map((u) => {
                    const isSelected = selectedGroupMemberIds.includes(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() =>
                          setSelectedGroupMemberIds((prev) =>
                            prev.includes(u.id)
                              ? prev.filter((id) => id !== u.id)
                              : [...prev, u.id],
                          )
                        }
                        className={cn(
                          "flex w-full items-center justify-between rounded-lg p-2 text-left text-xs transition",
                          isSelected ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            readOnly
                            className="h-3.5 w-3.5 rounded border-gray-300 text-primary"
                          />
                          <Initials name={u.fullName} color={u.avatarColor} size={26} />
                          <span>{u.fullName}</span>
                        </div>
                        <span className="text-[10px] text-muted-foreground">
                          {u.designation} · {u.department}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setNewGroupOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!groupName.trim()}
                onClick={handleCreateGroupChannel}
                className="gap-1.5"
              >
                <Users className="h-3.5 w-3.5" /> Create Channel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* New Official Announcement Modal */}
      <Dialog open={newAnnouncementOpen} onOpenChange={setNewAnnouncementOpen}>
        <DialogContent className="rounded-2xl max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-amber-500" /> Post Official Announcement
            </DialogTitle>
            <DialogDescription>
              Broadcast an official announcement to all active team members across SACE.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Announcement Title</Label>
              <Input
                placeholder="e.g. Q4 Strategy Townhall, Holiday Schedule, Policy Update"
                value={announcementTitle}
                onChange={(e) => setAnnouncementTitle(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Announcement Message</Label>
              <textarea
                rows={4}
                placeholder="Write the full briefing for the team…"
                value={announcementBody}
                onChange={(e) => setAnnouncementBody(e.target.value)}
                className="w-full rounded-xl border border-input bg-background p-2.5 text-xs focus:outline-hidden focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setNewAnnouncementOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!announcementTitle.trim() || !announcementBody.trim()}
                onClick={handleCreateAnnouncement}
                className="gap-1.5 bg-amber-600 hover:bg-amber-700 text-white"
              >
                <Megaphone className="h-3.5 w-3.5" /> Broadcast to All
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Channel Members List Dialog */}
      <Dialog open={membersListOpen} onOpenChange={setMembersListOpen}>
        <DialogContent className="rounded-2xl max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" /> Channel Members (#{active?.name})
            </DialogTitle>
            <DialogDescription>
              {activeParticipants.length} team members participate in this channel.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {activeParticipants.map((u) => {
              const isPunched = state.attendance.some(
                (a) => a.userId === u.id && a.date === todayKey && a.punchIn && !a.punchOut,
              );
              return (
                <div
                  key={u.id}
                  className="flex items-center justify-between p-2.5 rounded-xl border border-border/60 bg-muted/20"
                >
                  <div className="flex items-center gap-3">
                    <Initials name={u.fullName} color={u.avatarColor} src={u.avatarUrl} size={34} />
                    <div>
                      <p className="text-xs font-semibold text-foreground">
                        {u.fullName} {u.id === me.id && "(You)"}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {u.designation} · {roleLabel(u.role)}
                      </p>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "text-[10px] px-2 py-0.5 rounded-full font-medium",
                      isPunched
                        ? "bg-emerald-500/10 text-emerald-600"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {isPunched ? "Online" : "Offline"}
                  </span>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      {/* Invite Member to Channel Dialog */}
      <Dialog open={addMemberOpen} onOpenChange={setAddMemberOpen}>
        <DialogContent className="rounded-2xl max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-primary" /> Add Teammate to #{active?.name}
            </DialogTitle>
            <DialogDescription>Select a team member to invite to this channel.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Select Member</Label>
              <select
                value={memberToAdd}
                onChange={(e) => setMemberToAdd(e.target.value)}
                className="w-full rounded-xl border border-input bg-background p-2.5 text-xs focus:outline-hidden focus:ring-2 focus:ring-ring"
              >
                <option value="">-- Choose team member --</option>
                {state.users
                  .filter((u) => u.active && !active?.participantIds.includes(u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName} ({u.designation})
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setAddMemberOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!memberToAdd}
                onClick={handleAddMemberToChannel}
                className="gap-1.5"
              >
                <UserPlus className="h-3.5 w-3.5" /> Add Member
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Enlarged Image Lightbox */}
      <Dialog
        open={Boolean(lightboxImage)}
        onOpenChange={(open) => {
          if (!open) setLightboxImage(null);
        }}
      >
        <DialogContent className="max-w-3xl rounded-2xl p-4">
          <DialogHeader>
            <DialogTitle className="truncate pr-8 text-sm">{lightboxImage?.name}</DialogTitle>
          </DialogHeader>
          {lightboxImage && (
            <div className="space-y-3">
              <div className="flex max-h-[70vh] items-center justify-center overflow-hidden rounded-xl bg-black/90">
                <img
                  src={lightboxImage.url}
                  alt={lightboxImage.name}
                  className="max-h-[70vh] w-auto object-contain"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button asChild size="sm" variant="outline" className="gap-1.5">
                  <a href={lightboxImage.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" /> Open in new tab
                  </a>
                </Button>
                <Button asChild size="sm" className="gap-1.5">
                  <a href={`${lightboxImage.url}&download=1`} download={lightboxImage.name}>
                    <Download className="h-3.5 w-3.5" /> Download
                  </a>
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function MessageAttachmentPreview({
  attachment,
  isMe,
  onOpenImage,
}: {
  attachment: MessageAttachment;
  isMe: boolean;
  onOpenImage: (url: string, name: string) => void;
}) {
  if (!attachment?.url) return null;

  const downloadUrl = attachment.url.includes("?")
    ? `${attachment.url}&download=1`
    : `${attachment.url}?download=1`;

  if (attachment.kind === "image") {
    return (
      <div className="mb-2 space-y-1">
        <button
          type="button"
          onClick={() => onOpenImage(attachment.url, attachment.name)}
          className="group relative block overflow-hidden rounded-xl border border-black/10 bg-black/5 focus:outline-hidden"
          title="Click to enlarge image"
        >
          <img
            src={attachment.url}
            alt={attachment.name}
            className="max-h-60 w-auto max-w-full rounded-xl object-cover transition-transform duration-150 group-hover:scale-[1.01]"
          />
        </button>
        <div
          className={cn(
            "flex items-center justify-between gap-2 text-[10px]",
            isMe ? "text-primary-foreground/80" : "text-muted-foreground",
          )}
        >
          <span className="truncate">{attachment.name}</span>
          <a
            href={downloadUrl}
            download={attachment.name}
            className="inline-flex shrink-0 items-center gap-1 font-medium underline-offset-2 hover:underline"
          >
            <Download className="h-3 w-3" /> Save
          </a>
        </div>
      </div>
    );
  }

  if (attachment.kind === "video") {
    return (
      <div className="mb-2 space-y-1.5">
        <video
          controls
          playsInline
          preload="metadata"
          src={attachment.url}
          className="max-h-64 w-full min-w-[220px] rounded-xl bg-black"
        />
        <div
          className={cn(
            "flex items-center justify-between gap-2 text-[10px]",
            isMe ? "text-primary-foreground/80" : "text-muted-foreground",
          )}
        >
          <span className="inline-flex items-center gap-1 truncate">
            <Film className="h-3 w-3 shrink-0" />
            {attachment.name} ({formatAttachmentBytes(attachment.size)})
          </span>
          <a
            href={downloadUrl}
            download={attachment.name}
            className="inline-flex shrink-0 items-center gap-1 font-medium underline-offset-2 hover:underline"
          >
            <Download className="h-3 w-3" /> Download
          </a>
        </div>
      </div>
    );
  }

  if (attachment.kind === "audio") {
    return (
      <div className="mb-2 space-y-1.5 rounded-xl border border-current/15 bg-black/10 p-2.5">
        <div className="flex items-center gap-2 text-xs font-medium">
          <Music className="h-4 w-4 shrink-0" />
          <span className="truncate">{attachment.name}</span>
        </div>
        <audio controls src={attachment.url} className="h-8 w-full min-w-[220px]" />
      </div>
    );
  }

  const badgeText =
    attachment.kind === "pdf"
      ? "PDF"
      : attachment.ext || (attachment.kind === "document" ? "DOC" : "FILE");

  return (
    <div
      className={cn(
        "mb-2 flex items-center justify-between gap-3 rounded-xl border p-2.5",
        isMe
          ? "border-white/20 bg-white/15 text-white"
          : "border-border bg-muted/40 text-foreground",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cn(
            "flex h-9 min-w-[40px] shrink-0 items-center justify-center rounded-lg px-1.5 text-[10px] font-bold uppercase tracking-wider",
            attachment.kind === "pdf" ? "bg-rose-600 text-white" : "bg-[#5B00A3] text-white",
          )}
        >
          {badgeText}
        </span>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold">{attachment.name}</p>
          <p
            className={cn(
              "text-[10px] tabular-nums",
              isMe ? "text-white/75" : "text-muted-foreground",
            )}
          >
            {formatAttachmentBytes(attachment.size)}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {attachment.kind === "pdf" && (
          <a
            href={attachment.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors",
              isMe
                ? "bg-white/20 hover:bg-white/30 text-white"
                : "bg-background hover:bg-muted border border-border",
            )}
            title="Open PDF"
          >
            <ExternalLink className="h-3 w-3" /> Open
          </a>
        )}
        <a
          href={downloadUrl}
          download={attachment.name}
          className={cn(
            "inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors",
            isMe
              ? "bg-white text-[#2D0029] hover:bg-white/90"
              : "bg-[#5B00A3] text-white hover:opacity-90",
          )}
          title="Download file"
        >
          <Download className="h-3 w-3" /> Download
        </a>
      </div>
    </div>
  );
}
