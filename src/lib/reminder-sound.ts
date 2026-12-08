import type { AppNotification, NotificationEventType, Role } from "@/lib/types";

let sharedAudioCtx: AudioContext | null = null;
let audioUnlocked = false;
let lastNotifBeepAt = 0;

const PLAYED_NOTIF_STORAGE_KEY = "sace_played_notif_ids_v1";
const playedNotificationIds = new Set<string>();

function loadPlayedNotificationIds(): Set<string> {
  if (typeof window === "undefined") return playedNotificationIds;
  if (playedNotificationIds.size === 0) {
    try {
      const raw = window.sessionStorage.getItem(PLAYED_NOTIF_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === "string" && id) playedNotificationIds.add(id);
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return playedNotificationIds;
}

function markNotificationIdPlayed(id: string) {
  if (!id) return;
  const set = loadPlayedNotificationIds();
  set.add(id);
  if (typeof window !== "undefined") {
    try {
      const arr = Array.from(set).slice(-300);
      window.sessionStorage.setItem(PLAYED_NOTIF_STORAGE_KEY, JSON.stringify(arr));
    } catch {
      // ignore storage errors
    }
  }
}

export function hasNotificationSoundPlayed(id?: string | null): boolean {
  if (!id) return false;
  return loadPlayedNotificationIds().has(id);
}

/**
 * Infer a canonical NotificationEventType from an AppNotification's explicit eventType
 * or its title/body/href fallback for older persisted notifications.
 */
export function inferNotificationEventType(
  notif: Pick<AppNotification, "id" | "eventType" | "title" | "body" | "href">,
): NotificationEventType {
  if (notif.eventType) return notif.eventType;
  const id = (notif.id || "").toLowerCase();
  const title = (notif.title || "").toLowerCase();
  const body = (notif.body || "").toLowerCase();
  const href = (notif.href || "").toLowerCase();

  if (
    id.startsWith("mtg-15m-") ||
    title.includes("starts in 15 minutes") ||
    title.includes("meeting in 15")
  ) {
    return "meeting_reminder";
  }
  if (
    id.startsWith("mtg-inv-") ||
    title.includes("meeting scheduled:") ||
    title.includes("meeting invite")
  ) {
    return "meeting_invite";
  }
  if (
    title.includes("punched in") ||
    title.includes("punch in") ||
    title.includes("late punch-in")
  ) {
    return "punch_in";
  }
  if (title.includes("punched out") || title.includes("punch out")) {
    return "punch_out";
  }
  if (title.includes("auto-logout") || title.includes("auto logout")) {
    return "auto_logout";
  }
  if (title.includes("eod") || href.includes("/eod")) {
    return "eod_submitted";
  }
  if (
    title.includes("task proof") ||
    title.includes("proof submitted") ||
    title.includes("waiting for approval") ||
    title.includes("submitted task") ||
    body.includes("submitted proof") ||
    body.includes("waiting for approval") ||
    body.includes("submitted task")
  ) {
    return "task_submitted";
  }
  if (
    title.includes("task created") ||
    title.includes("new task") ||
    title.includes("added task") ||
    href.includes("/tasks")
  ) {
    return "task_created";
  }
  if (title.includes("reminder") || href.includes("/reminders")) {
    return "reminder";
  }
  if (
    title.includes("message") ||
    title.includes("chat") ||
    title.includes("mention") ||
    href.includes("/messages") ||
    href.includes("/chat")
  ) {
    return "message";
  }
  return "other";
}

/**
 * Strict role- and event-scoped gate for notification audio playback:
 * - Standard Users (`member`): play ONLY on new `message`, `reminder`, `meeting_invite`, or `meeting_reminder`.
 * - Admins & Super Admins (`admin`, `super_admin`): play ONLY on:
 *   1. Someone punches in or punches out (`punch_in`, `punch_out`, `auto_logout`)
 *   2. Someone creates a task or submits task proof (`task_created`, `task_submitted`)
 *   3. Someone submits an EOD (`eod_submitted`)
 *   4. A message, meeting invite, or reminder arrives (`message`, `reminder`, `meeting_invite`, `meeting_reminder`)
 */
export function shouldPlayNotificationSoundForRole(params: {
  role?: Role | null;
  eventType: NotificationEventType;
  notificationId?: string;
  createdAt?: string;
}): boolean {
  const { role, eventType, notificationId, createdAt } = params;
  if (!role) return false;

  if (notificationId && hasNotificationSoundPlayed(notificationId)) {
    return false;
  }

  // Do not play sounds for stale historical notifications loaded on page refresh (> 90 seconds old)
  if (createdAt) {
    const createdMs = new Date(createdAt).getTime();
    if (Number.isFinite(createdMs) && Date.now() - createdMs > 90_000) {
      if (notificationId) markNotificationIdPlayed(notificationId);
      return false;
    }
  }

  let allowed = false;
  if (role === "member") {
    allowed =
      eventType === "message" ||
      eventType === "reminder" ||
      eventType === "meeting_invite" ||
      eventType === "meeting_reminder";
  } else if (role === "admin" || role === "super_admin") {
    allowed =
      eventType === "punch_in" ||
      eventType === "punch_out" ||
      eventType === "auto_logout" ||
      eventType === "task_created" ||
      eventType === "task_submitted" ||
      eventType === "eod_submitted" ||
      eventType === "message" ||
      eventType === "reminder" ||
      eventType === "meeting_invite" ||
      eventType === "meeting_reminder";
  }

  if (allowed && notificationId) {
    markNotificationIdPlayed(notificationId);
  }
  return allowed;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === "suspended") {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function unlockReminderAudio(): void {
  if (typeof window === "undefined") return;
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    audioUnlocked = true;
  } catch {
    // ignore
  }
}

/**
 * Unlock the shared Web Audio API context on the first user interaction
 * so real-time notifications and due reminders can play cleanly.
 */
export function initGlobalAudioUnlock(): void {
  if (typeof window === "undefined" || audioUnlocked) return;
  const unlock = () => {
    unlockReminderAudio();
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock, { passive: true });
}

export function isPortalNotificationSoundEnabled(userId?: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (userId) {
      const val = window.localStorage.getItem(`sace_pref_sound_${userId}`);
      if (val !== null) return val !== "0";
    }
    const globalVal = window.localStorage.getItem("sace_portal_sound_enabled");
    if (globalVal !== null) return globalVal !== "0";
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("sace_pref_sound_")) {
        return window.localStorage.getItem(k) !== "0";
      }
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setPortalNotificationSoundEnabled(enabled: boolean, userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const str = enabled ? "1" : "0";
    window.localStorage.setItem("sace_portal_sound_enabled", str);
    if (userId) {
      window.localStorage.setItem(`sace_pref_sound_${userId}`, str);
    }
    window.dispatchEvent(
      new CustomEvent("sace:portal-sound-pref", { detail: { enabled, userId } }),
    );
  } catch {
    // ignore
  }
}

export function isGlobalReminderSoundEnabled(userId?: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (userId) {
      const val = window.localStorage.getItem(`sace_reminder_sound_${userId}`);
      if (val !== null) return val !== "0";
    }
    const globalVal = window.localStorage.getItem("sace_reminder_sound_enabled");
    if (globalVal !== null) return globalVal !== "0";
  } catch {
    // ignore
  }
  return isPortalNotificationSoundEnabled(userId);
}

export function setGlobalReminderSoundEnabled(enabled: boolean, userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const str = enabled ? "1" : "0";
    window.localStorage.setItem("sace_reminder_sound_enabled", str);
    if (userId) {
      window.localStorage.setItem(`sace_reminder_sound_${userId}`, str);
    }
    window.dispatchEvent(
      new CustomEvent("sace:reminder-sound-pref", { detail: { enabled, userId } }),
    );
  } catch {
    // ignore
  }
}

export function isSoundEnabledForUser(userId?: string | null): boolean {
  return isPortalNotificationSoundEnabled(userId);
}

export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Plays a crisp 3-chime alert tone using the Web Audio API when a reminder becomes due.
 */
export function playReminderSound(userId?: string | null): void {
  if (!isGlobalReminderSoundEnabled(userId)) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const notes = [587.33, 783.99, 1046.5]; // D5, G5, C6
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.14);

      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.34);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.35);
    });
  } catch {
    // Ignore audio context restriction errors
  }
}

export function playTestChime(userId?: string | null): void {
  unlockReminderAudio();
  playReminderSound(userId);
}

/**
 * Plays a subtle 2-note chime for scoped real-time notifications.
 * Throttled so simultaneous bursts don't stack harshly.
 */
export function playUpdateNotificationSound(userId?: string | null): void {
  if (!isPortalNotificationSoundEnabled(userId)) return;
  const now = Date.now();
  if (now - lastNotifBeepAt < 900) return;
  lastNotifBeepAt = now;

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const notes = [659.25, 880.0]; // E5 -> A5 gentle two-tone chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const start = ctx.currentTime + idx * 0.11;
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  } catch {
    // Ignore audio context restriction errors
  }
}

/**
 * Plays a distinct crisp double-pop tone for new incoming messages.
 */
export function playMessageNotificationSound(userId?: string | null): void {
  if (!isPortalNotificationSoundEnabled(userId)) return;
  const now = Date.now();
  if (now - lastNotifBeepAt < 900) return;
  lastNotifBeepAt = now;

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const notes = [783.99, 1046.5]; // G5 -> C6
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      const start = ctx.currentTime + idx * 0.09;
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.23);
    });
  } catch {
    // Ignore audio context restriction errors
  }
}
