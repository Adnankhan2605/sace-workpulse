import * as React from "react";
import { toast } from "sonner";
import {
  fetchNotesApi,
  formatReminderLabel,
  notifyNotesChanged,
  subscribeNotesChanged,
  updateNoteApi,
  type PortalNote,
} from "@/lib/notes-client";
import { initGlobalAudioUnlock, playReminderSound } from "@/lib/reminder-sound";
import { getPortalAuthHeaders } from "@/lib/portal-session-client";
import { useApp } from "@/lib/store";

/**
 * Unlocks Web Audio API on first user interaction.
 * Does NOT play sounds on generic Sonner toasts or background syncs;
 * notification audio is strictly gated by role and real notification events.
 */
export function PortalSoundWatcher() {
  React.useEffect(() => {
    initGlobalAudioUnlock();
  }, []);

  return null;
}

/**
 * Background watcher for personal notepad due reminders (`/api/notes`).
 * Plays the reminder chime ONLY when a scheduled note reminder actually becomes due.
 */
export function ReminderWatcher() {
  const { me, ready } = useApp();
  const notesRef = React.useRef<PortalNote[]>([]);
  const firedIdsRef = React.useRef<Set<string>>(new Set());

  const syncNotes = React.useCallback(async () => {
    if (!ready || !me) return;
    try {
      const list = await fetchNotesApi();
      notesRef.current = list;
    } catch {
      // ignore transient fetch errors
    }
    try {
      await fetch("/api/meetings/check-reminders", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: getPortalAuthHeaders(),
      });
    } catch {
      // ignore transient meeting reminder sweep errors
    }
  }, [ready, me]);

  React.useEffect(() => {
    if (!ready || !me) {
      notesRef.current = [];
      firedIdsRef.current.clear();
      return;
    }

    void syncNotes();
    const unsub = subscribeNotesChanged((updated) => {
      if (updated) {
        notesRef.current = updated;
      } else {
        void syncNotes();
      }
    });

    const refreshInterval = window.setInterval(() => {
      void syncNotes();
    }, 30_000);

    return () => {
      unsub();
      window.clearInterval(refreshInterval);
    };
  }, [ready, me, syncNotes]);

  React.useEffect(() => {
    if (!ready || !me) return;

    const checkDueReminders = async () => {
      const now = Date.now();
      const dueNotes = notesRef.current.filter((note) => {
        if (!note.reminderAt || note.reminderTriggered || note.reminderDismissed) return false;
        const key = `${note.id}:${note.reminderAt}`;
        if (firedIdsRef.current.has(key)) return false;
        const dueMs = new Date(note.reminderAt).getTime();
        return Number.isFinite(dueMs) && dueMs <= now;
      });

      if (dueNotes.length === 0) return;

      const shouldChime = dueNotes.some((n) => n.soundEnabled !== false);
      if (shouldChime) {
        playReminderSound(me.id);
      }

      for (const note of dueNotes) {
        const key = `${note.id}:${note.reminderAt}`;
        firedIdsRef.current.add(key);

        void updateNoteApi(note.id, { reminderTriggered: true })
          .then(() => {
            notifyNotesChanged();
          })
          .catch(() => {});

        toast(`Reminder: ${note.title || "Personal Note"}`, {
          description:
            note.content?.slice(0, 140) ||
            (note.reminderAt ? `Scheduled for ${formatReminderLabel(note.reminderAt)}` : ""),
          duration: 12_000,
          action: {
            label: "Dismiss",
            onClick: () => {
              void updateNoteApi(note.id, {
                reminderTriggered: true,
                reminderDismissed: true,
              }).then(() => notifyNotesChanged());
            },
          },
          cancel: {
            label: "Snooze 10m",
            onClick: () => {
              const snoozeIso = new Date(Date.now() + 10 * 60_000).toISOString();
              void updateNoteApi(note.id, {
                reminderAt: snoozeIso,
                reminderTriggered: false,
                reminderDismissed: false,
              }).then(() => notifyNotesChanged());
            },
          },
        });
      }
    };

    const timer = window.setInterval(() => {
      void checkDueReminders();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [ready, me]);

  return null;
}
