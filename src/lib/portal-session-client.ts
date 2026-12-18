import { createMiddleware } from "@tanstack/react-start";

export const PORTAL_SESSION_STORAGE_KEY = "sace_portal_session_token";
export const WORKPULSE_TOKEN_STORAGE_KEY = "workpulse_token";

let inMemorySessionToken: string | null = null;

export function getClientSessionToken(): string | null {
  if (inMemorySessionToken) return inMemorySessionToken;
  if (typeof window === "undefined") return null;
  try {
    const localStored = window.localStorage.getItem(WORKPULSE_TOKEN_STORAGE_KEY);
    if (localStored) {
      inMemorySessionToken = localStored;
      try {
        window.sessionStorage.setItem(PORTAL_SESSION_STORAGE_KEY, localStored);
      } catch {
        /* ignore sessionStorage sync error */
      }
      return localStored;
    }
    const stored = window.sessionStorage.getItem(PORTAL_SESSION_STORAGE_KEY);
    if (stored) {
      inMemorySessionToken = stored;
      try {
        window.localStorage.setItem(WORKPULSE_TOKEN_STORAGE_KEY, stored);
      } catch {
        /* ignore localStorage sync error */
      }
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return null;
}

export function setClientSessionToken(token: string | null): void {
  inMemorySessionToken = token;
  if (typeof window === "undefined") return;
  try {
    if (token) {
      window.localStorage.setItem(WORKPULSE_TOKEN_STORAGE_KEY, token);
      window.sessionStorage.setItem(PORTAL_SESSION_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(WORKPULSE_TOKEN_STORAGE_KEY);
      window.sessionStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

export function getPortalAuthHeaders(explicitToken?: string | null): Record<string, string> {
  const token = (explicitToken ?? getClientSessionToken() ?? "").trim();
  if (!token) return {};
  return {
    Authorization: `Bearer ${token}`,
    "x-sace-session": token,
  };
}

/**
 * Attaches the server-signed portal session token as Authorization Bearer and
 * x-sace-session headers on TanStack Start serverFn RPCs so authentication works
 * reliably inside cross-site preview iframes even when third-party cookies are blocked.
 */
export const attachPortalSession = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    return next({
      headers: getPortalAuthHeaders(),
    });
  },
);
