/**
 * Web Audio API notification chime generator & browser audio-context unlocker.
 * Zero external audio assets required so Edge/Chrome playback never fails on 404s.
 */

const GLOBAL_SOUND_STORAGE_KEY_PREFIX = "sace_notepad_sound_enabled";
const PORTAL_SOUND_STORAGE_KEY_PREFIX = "workpulse_portal_sound_enabled";
const MIN_NOTIFICATION_SOUND_GAP_MS = 320;

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

let sharedAudioCtx: AudioContext | null = null;
let unlockListenersInstalled = false;
let lastNotificationSoundAt = 0;

function getAudioContextClass(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  return window.AudioContext ?? window.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  const Ctx = getAudioContextClass();
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

/**
 * Unlock/resume the browser AudioContext during a user gesture (click, keydown, touch)
 * so scheduled reminders and live updates can play audible chimes automatically.
 */
export async function unlockReminderAudio(): Promise<boolean> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    // Silent 1-frame buffer nudge ensures Safari/Chrome/Edge mark audio unlocked
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    return ctx.state === "running";
  } catch {
    return false;
  }
}

/**
 * Install passive global interaction listeners so any click/tap/keypress unlocks AudioContext.
 */
export function installAudioUnlockListeners(): () => void {
  if (typeof window === "undefined" || unlockListenersInstalled) {
    return () => {};
  }
  unlockListenersInstalled = true;
  const handler = () => {
    void unlockReminderAudio();
  };
  window.addEventListener("pointerdown", handler, { passive: true });
  window.addEventListener("keydown", handler, { passive: true });
  window.addEventListener("touchstart", handler, { passive: true });

  return () => {
    window.removeEventListener("pointerdown", handler);
    window.removeEventListener("keydown", handler);
    window.removeEventListener("touchstart", handler);
    unlockListenersInstalled = false;
  };
}

function scheduleToneSequence(
  ctx: AudioContext,
  startAt: number,
  notes: Array<{ freq: number; offset: number; duration: number; peakGain: number }>,
): void {
  for (const n of notes) {
    const t0 = startAt + n.offset;
    const tEnd = t0 + n.duration;

    const oscMain = ctx.createOscillator();
    const oscHarmonic = ctx.createOscillator();
    const gain = ctx.createGain();
    const harmonicGain = ctx.createGain();

    oscMain.type = "sine";
    oscMain.frequency.setValueAtTime(n.freq, t0);

    oscHarmonic.type = "triangle";
    oscHarmonic.frequency.setValueAtTime(n.freq * 2, t0);

    harmonicGain.gain.setValueAtTime(0.16, t0);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(n.peakGain, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

    oscMain.connect(gain);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(gain);
    gain.connect(ctx.destination);

    oscMain.start(t0);
    oscHarmonic.start(t0);
    oscMain.stop(tEnd + 0.02);
    oscHarmonic.stop(tEnd + 0.02);
  }
}

function scheduleChimePhrase(ctx: AudioContext, startAt: number): void {
  // Pleasant bright bell chord progression: C6 -> E6 -> G6 -> C7
  scheduleToneSequence(ctx, startAt, [
    { freq: 1046.5, offset: 0.0, duration: 0.34, peakGain: 0.16 },
    { freq: 1318.51, offset: 0.11, duration: 0.36, peakGain: 0.15 },
    { freq: 1567.98, offset: 0.22, duration: 0.44, peakGain: 0.14 },
    { freq: 2093.0, offset: 0.34, duration: 0.58, peakGain: 0.12 },
  ]);
}

export function getPortalSoundStorageKey(userId?: string | null): string {
  return userId ? `${PORTAL_SOUND_STORAGE_KEY_PREFIX}_${userId}` : PORTAL_SOUND_STORAGE_KEY_PREFIX;
}

export function isPortalNotificationSoundEnabled(userId?: string | null): boolean {
  if (typeof window === "undefined") return true;
  try {
    const val = window.localStorage.getItem(getPortalSoundStorageKey(userId));
    if (val === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function setPortalNotificationSoundEnabled(enabled: boolean, userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getPortalSoundStorageKey(userId), enabled ? "true" : "false");
    window.dispatchEvent(
      new CustomEvent("workpulse:portal-sound-pref", { detail: { enabled, userId } }),
    );
  } catch {
    // Ignore storage errors
  }
}

async function playShortPortalChime(
  kind: "message" | "update",
  options?: { userId?: string | null; bypassPreference?: boolean },
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!options?.bypassPreference && !isPortalNotificationSoundEnabled(options?.userId)) {
    return false;
  }
  const now = Date.now();
  if (now - lastNotificationSoundAt < MIN_NOTIFICATION_SOUND_GAP_MS) {
    return false;
  }
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (ctx.state !== "running") return false;
    lastNotificationSoundAt = Date.now();

    if (kind === "message") {
      // Crisp bright 2-tone incoming message chime: A5 -> E6
      scheduleToneSequence(ctx, ctx.currentTime + 0.015, [
        { freq: 880.0, offset: 0.0, duration: 0.16, peakGain: 0.13 },
        { freq: 1318.51, offset: 0.09, duration: 0.28, peakGain: 0.14 },
      ]);
    } else {
      // Soft clean 2-tone update chime: G5 -> C6
      scheduleToneSequence(ctx, ctx.currentTime + 0.015, [
        { freq: 783.99, offset: 0.0, duration: 0.15, peakGain: 0.1 },
        { freq: 1046.5, offset: 0.085, duration: 0.24, peakGain: 0.11 },
      ]);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays a crisp incoming-message chime (for chat messages, channels, and announcements).
 */
export function playMessageNotificationSound(userId?: string | null): Promise<boolean> {
  return playShortPortalChime("message", { userId: userId ?? null });
}

/**
 * Plays a clean confirmation/update chime (for notifications, tasks, leaves, presence, saves, etc.).
 */
export function playUpdateNotificationSound(userId?: string | null): Promise<boolean> {
  return playShortPortalChime("update", { userId: userId ?? null });
}

/**
 * Play a gentle multi-tone reminder chime repeating 2-3 times.
 * Returns a stop() function to silence remaining repeats immediately on Dismiss/Snooze.
 */
export function playReminderChime(options?: {
  repeatCount?: number;
  intervalMs?: number;
}): () => void {
  const repeatCount = Math.max(1, Math.min(4, options?.repeatCount ?? 3));
  const intervalMs = options?.intervalMs ?? 1500;
  let stopped = false;
  const timers: number[] = [];

  const triggerSinglePhrase = async () => {
    if (stopped) return;
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (stopped || ctx.state !== "running") return;
      lastNotificationSoundAt = Date.now();
      scheduleChimePhrase(ctx, ctx.currentTime + 0.02);
    } catch {
      // Ignore Web Audio errors if blocked by strict policy
    }
  };

  void triggerSinglePhrase();

  for (let i = 1; i < repeatCount; i += 1) {
    const id = window.setTimeout(() => {
      void triggerSinglePhrase();
    }, i * intervalMs);
    timers.push(id);
  }

  return () => {
    stopped = true;
    for (const id of timers) {
      window.clearTimeout(id);
    }
  };
}

/**
 * Plays a single crisp chime preview and unlocks AudioContext for future reminders.
 */
export async function playTestChime(): Promise<{ ok: boolean; error?: string }> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) {
    return { ok: false, error: "Web Audio API is not supported in this browser." };
  }
  try {
    await unlockReminderAudio();
    if (ctx.state !== "running") {
      return {
        ok: false,
        error: "Browser blocked audio playback. Please interact with the page and try again.",
      };
    }
    lastNotificationSoundAt = Date.now();
    scheduleChimePhrase(ctx, ctx.currentTime + 0.02);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not play sound preview." };
  }
}

export function getGlobalSoundStorageKey(userId?: string | null): string {
  return userId ? `${GLOBAL_SOUND_STORAGE_KEY_PREFIX}_${userId}` : GLOBAL_SOUND_STORAGE_KEY_PREFIX;
}

export function isGlobalReminderSoundEnabled(userId?: string | null): boolean {
  if (typeof window === "undefined") return true;
  try {
    const val = window.localStorage.getItem(getGlobalSoundStorageKey(userId));
    if (val === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function setGlobalReminderSoundEnabled(enabled: boolean, userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getGlobalSoundStorageKey(userId), enabled ? "true" : "false");
    window.dispatchEvent(
      new CustomEvent("sace:reminder-sound-pref", { detail: { enabled, userId } }),
    );
  } catch {
    // Ignore storage errors
  }
}

export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "default") {
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }
  return Notification.permission;
}
