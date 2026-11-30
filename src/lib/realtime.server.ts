type RealtimeListener = (eventName: string, data: unknown) => void;

declare global {
  var __workpulseRealtimeSubscribers: Map<string, Set<RealtimeListener>> | undefined;
}

function getSubscriberRegistry(): Map<string, Set<RealtimeListener>> {
  if (!globalThis.__workpulseRealtimeSubscribers) {
    globalThis.__workpulseRealtimeSubscribers = new Map();
  }
  return globalThis.__workpulseRealtimeSubscribers;
}

export function subscribeUserRealtime(userId: string, listener: RealtimeListener): () => void {
  const registry = getSubscriberRegistry();
  let set = registry.get(userId);
  if (!set) {
    set = new Set();
    registry.set(userId, set);
  }
  set.add(listener);

  return () => {
    const existing = registry.get(userId);
    if (!existing) return;
    existing.delete(listener);
    if (existing.size === 0) {
      registry.delete(userId);
    }
  };
}

export function publishToUsers(targets: string[] | "all", eventName: string, data: unknown): void {
  const registry = getSubscriberRegistry();
  if (targets === "all") {
    for (const listeners of registry.values()) {
      for (const listener of listeners) {
        try {
          listener(eventName, data);
        } catch (err) {
          console.error("[Workpulse Realtime] Listener error:", err);
        }
      }
    }
    return;
  }

  const uniqueTargets = new Set(targets);
  for (const userId of uniqueTargets) {
    const listeners = registry.get(userId);
    if (!listeners) continue;
    for (const listener of listeners) {
      try {
        listener(eventName, data);
      } catch (err) {
        console.error("[Workpulse Realtime] Listener error:", err);
      }
    }
  }
}

export function publishBroadcast(eventName: string, data: unknown): void {
  publishToUsers("all", eventName, data);
}
