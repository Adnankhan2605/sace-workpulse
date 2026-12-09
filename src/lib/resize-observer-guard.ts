const RESIZE_OBSERVER_LOOP_RE =
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i;

export function isResizeObserverLoopError(value: unknown): boolean {
  if (!value) return false;
  if (typeof value === "string") {
    return RESIZE_OBSERVER_LOOP_RE.test(value);
  }
  if (value instanceof Error) {
    return RESIZE_OBSERVER_LOOP_RE.test(value.message);
  }
  if (typeof value === "object") {
    const maybe = value as { message?: unknown; error?: unknown };
    if (typeof maybe.message === "string" && RESIZE_OBSERVER_LOOP_RE.test(maybe.message)) {
      return true;
    }
    if (maybe.error !== undefined && isResizeObserverLoopError(maybe.error)) {
      return true;
    }
  }
  return false;
}

declare global {
  interface Window {
    __saceResizeObserverGuarded?: boolean;
  }
}

/**
 * Wraps browser ResizeObserver so callbacks run in the next animation frame
 * rather than synchronously mid-layout-pass (preventing Radix/Floating UI
 * "ResizeObserver loop completed with undelivered notifications" errors),
 * and suppresses any residual native ResizeObserver diagnostic error events.
 */
export function installResizeObserverStabilityGuard(): void {
  if (typeof window === "undefined" || window.__saceResizeObserverGuarded) return;
  window.__saceResizeObserverGuarded = true;

  if (
    typeof window.ResizeObserver === "function" &&
    typeof window.requestAnimationFrame === "function"
  ) {
    const NativeResizeObserver = window.ResizeObserver;

    class SafeResizeObserver implements ResizeObserver {
      private inner: ResizeObserver;
      private pendingByTarget = new Map<Element, ResizeObserverEntry>();
      private frameId = 0;
      private callback: ResizeObserverCallback;

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        this.inner = new NativeResizeObserver((entries, observer) => {
          for (const entry of entries) {
            this.pendingByTarget.set(entry.target, entry);
          }
          if (this.frameId !== 0) return;
          this.frameId = window.requestAnimationFrame(() => {
            this.frameId = 0;
            if (this.pendingByTarget.size === 0) return;
            const batch = Array.from(this.pendingByTarget.values());
            this.pendingByTarget.clear();
            this.callback(batch, observer);
          });
        });
      }

      observe(target: Element, options?: ResizeObserverOptions): void {
        this.inner.observe(target, options);
      }

      unobserve(target: Element): void {
        this.pendingByTarget.delete(target);
        this.inner.unobserve(target);
      }

      disconnect(): void {
        if (this.frameId !== 0) {
          window.cancelAnimationFrame(this.frameId);
          this.frameId = 0;
        }
        this.pendingByTarget.clear();
        this.inner.disconnect();
      }
    }

    window.ResizeObserver = SafeResizeObserver as unknown as typeof ResizeObserver;
  }

  window.addEventListener(
    "error",
    (event) => {
      if (isResizeObserverLoopError(event.message) || isResizeObserverLoopError(event.error)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
}
