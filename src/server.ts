import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

if (typeof process !== "undefined" && process.env["TSS_PRERENDERING"] !== "true") {
  // Pre-warm the SSR server entry immediately so the first HTTP request doesn't wait on cold import
  void getServerEntry().catch(() => {
    /* handled on request */
  });

  const startupDbTimer = setTimeout(() => {
    void import("./lib/auth.server.ts")
      .then((m) => m.initializeDatabaseOnStartup())
      .catch((err) => {
        console.error("[SACE Startup] PostgreSQL startup check failed:", err);
      });
  }, 1500);
  startupDbTimer.unref?.();

  const g = globalThis as {
    _workpulseAutoLogoutIntervalStarted?: boolean;
    _workpulseMeetingReminderIntervalStarted?: boolean;
  };
  if (!g._workpulseAutoLogoutIntervalStarted) {
    g._workpulseAutoLogoutIntervalStarted = true;
    const timer = setInterval(() => {
      void import("./lib/auto-logout.server.ts")
        .then((m) => m.runAutoLogoutSweep())
        .catch(() => {
          /* ignore background auto-logout error */
        });
    }, 60_000);
    timer.unref?.();
  }
  if (!g._workpulseMeetingReminderIntervalStarted) {
    g._workpulseMeetingReminderIntervalStarted = true;
    const meetingReminderTimer = setInterval(() => {
      void import("./lib/meetings.server.ts")
        .then((m) => m.sweepMeeting15MinReminders())
        .catch(() => {
          /* ignore background meeting reminder sweep error */
        });
    }, 15_000);
    meetingReminderTimer.unref?.();
  }
}

function isJsonOrRpcRequest(request: Request): boolean {
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/") || pathname.startsWith("/_serverFn")) {
      return true;
    }
  } catch {
    // Ignore URL parse error
  }
  if (request.headers.get("x-tsr-serverfn") === "true") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(
  response: Response,
  request: Request,
): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  const captured = consumeLastCapturedError();
  console.error(captured ?? new Error(`h3 swallowed SSR error: ${body}`));
  if (isJsonOrRpcRequest(request)) {
    const pathname = (() => {
      try {
        return new URL(request.url).pathname;
      } catch {
        return "";
      }
    })();
    const message =
      pathname.startsWith("/api/auth") || pathname.includes("loginPortal")
        ? "Unable to sign in right now. Please try again in a moment."
        : "Server request failed. Please try again.";
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=*, geolocation=*");
  if (process.env["NODE_ENV"] === "production") {
    headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  }
  if (!headers.has("Content-Security-Policy")) {
    headers.set(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob: data:",
        "frame-src 'self' blob:",
        "connect-src 'self' https://*.supabase.co https://generativelanguage.googleapis.com",
        "object-src 'none'",
        "base-uri 'self'",
      ].join("; "),
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleManualPdfApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/manual/pdf" && url.pathname !== "/Workpulse-User-Manual.pdf") {
    return null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ ok: false, error: "Method not allowed." }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const { buildWorkpulseManualBytes } = await import("./lib/workpulse-manual.ts");
  const pdfBytes = new Uint8Array(buildWorkpulseManualBytes());
  const isDownload = url.searchParams.get("download") === "1";
  const disposition = isDownload
    ? 'attachment; filename="Workpulse-User-Manual.pdf"'
    : 'inline; filename="Workpulse-User-Manual.pdf"';

  return new Response(request.method === "HEAD" ? null : pdfBytes, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": disposition,
      "content-length": String(pdfBytes.byteLength),
      "cache-control": "no-store",
    },
  });
}

async function handleBattalionApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/api/presence" && path !== "/api/battalions") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  try {
    if (path === "/api/presence" && (request.method === "PUT" || request.method === "POST")) {
      const { saveUserPresenceRecord } = await import("./lib/battalion.server.ts");
      const payload = await request.json();
      const result = await saveUserPresenceRecord(auth.userId, payload, auth.role);
      return json(result, 200);
    }

    if (path === "/api/battalions" && request.method === "GET") {
      const { fetchPopulatedBattalions } = await import("./lib/battalion.server.ts");
      const result = await fetchPopulatedBattalions(auth.userId, auth.role);
      return json(result, 200);
    }

    if (path === "/api/battalions" && request.method === "POST") {
      const { createBattalionRecord } = await import("./lib/battalion.server.ts");
      const payload = await request.json();
      const result = await createBattalionRecord(auth.userId, auth.role, payload);
      return json(result, 201);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Request failed.";
    const status = message.startsWith("Forbidden:")
      ? 403
      : message.startsWith("Database")
        ? 503
        : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleMessagesUploadApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/messages/upload") {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8" },
      });

    if (request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed." }, 405);
    }

    const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
    const auth = await resolveAuthenticatedUserFromRequest(request);
    if (!auth) {
      return json({ ok: false, error: "Unauthorized: Please sign in to upload files." }, 401);
    }

    try {
      const { assertModuleAccess } = await import("./lib/permissions.server.ts");
      await assertModuleAccess(auth.userId, auth.role, "messages_tickets", "edit");
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return json({ ok: false, error: "No file found in upload request." }, 400);
      }
      const { saveMessageUpload } = await import("./lib/messages-upload.server.ts");
      const attachment = await saveMessageUpload(auth.userId, file);
      return json({ ok: true, attachment }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to upload file.";
      return json({ ok: false, error: message }, message.startsWith("Forbidden:") ? 403 : 400);
    }
  }

  if (path.startsWith("/api/messages/files/") && request.method === "GET") {
    const fileId = path.slice("/api/messages/files/".length);
    const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
    const auth = await resolveAuthenticatedUserFromRequest(request);
    const { readMessageUpload } = await import("./lib/messages-upload.server.ts");
    return readMessageUpload(fileId, {
      isAuthenticatedUser: Boolean(auth),
      accessToken: url.searchParams.get("access"),
      forceDownload: url.searchParams.get("download") === "1",
    });
  }

  return null;
}

async function handleRealtimeApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/realtime/stream") {
    return null;
  }

  if (request.method !== "GET") {
    return new Response(JSON.stringify({ ok: false, error: "Method not allowed." }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return new Response(
      JSON.stringify({ ok: false, error: "PostgreSQL DATABASE_URL is not configured." }),
      {
        status: 503,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const { subscribeUserRealtime } = await import("./lib/realtime.server.ts");
  const encoder = new TextEncoder();
  let cleanup: (() => void) | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const sendChunk = (raw: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(raw));
        } catch {
          closeStream();
        }
      };

      const sendEvent = (eventName: string, data: unknown) => {
        sendChunk(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const unsubscribe = subscribeUserRealtime(auth.userId, sendEvent);
      const keepAliveTimer = setInterval(() => {
        sendChunk(": ping\n\n");
      }, 25_000);

      const closeStream = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAliveTimer);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      cleanup = closeStream;

      if (request.signal) {
        if (request.signal.aborted) {
          closeStream();
          return;
        }
        request.signal.addEventListener("abort", closeStream, { once: true });
      }

      sendEvent("ready", { ok: true, userId: auth.userId, at: new Date().toISOString() });
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

async function handleMessagesApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const isMessagesRoot = path === "/api/messages";
  const isMessagesUsers = path === "/api/messages/users";
  const isMessagesRead = path === "/api/messages/read";
  const singleMessageReadMatch = path.match(/^\/api\/messages\/([^/]+)\/read$/);
  const isConvsRoot = path === "/api/conversations";
  const convMemberMatch = path.match(/^\/api\/conversations\/([^/]+)\/members$/);

  if (
    !isMessagesRoot &&
    !isMessagesUsers &&
    !isMessagesRead &&
    !singleMessageReadMatch &&
    !isConvsRoot &&
    !convMemberMatch
  ) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    const caller = { userId: auth.userId, role: auth.role };

    if (isMessagesRoot && request.method === "GET") {
      const { assertModuleAccess } = await import("./lib/permissions.server.ts");
      await assertModuleAccess(auth.userId, auth.role, "messages_tickets", "view");
      const { listConversationsAndMessagesForUser } = await import("./lib/messages.server.ts");
      const data = await listConversationsAndMessagesForUser(auth.userId);
      return json({ ok: true, ...data }, 200);
    }

    if (isMessagesUsers && request.method === "GET") {
      const { getMessagesDirectoryUsersForAuth } = await import("./lib/portal-state.server.ts");
      const result = await getMessagesDirectoryUsersForAuth(caller);
      return json(result, 200);
    }

    if (isMessagesRoot && request.method === "POST") {
      const payload = await request.json();
      const { sendMessageRecord } = await import("./lib/messages.server.ts");
      const result = await sendMessageRecord(caller, payload);
      return json(result, 201);
    }

    if (isMessagesRead && (request.method === "POST" || request.method === "PUT")) {
      const payload = await request.json().catch(() => ({}));
      const { markMessagesReadRecord } = await import("./lib/messages.server.ts");
      const result = await markMessagesReadRecord(caller, payload);
      return json(result, 200);
    }

    if (singleMessageReadMatch && (request.method === "PUT" || request.method === "POST")) {
      const messageId = decodeURIComponent(singleMessageReadMatch[1] ?? "").trim();
      const { markSingleMessageReadRecord } = await import("./lib/messages.server.ts");
      const result = await markSingleMessageReadRecord(caller, messageId);
      return json(result, 200);
    }

    if (isConvsRoot && request.method === "POST") {
      const payload = (await request.json()) as { kind?: unknown };
      const kind = payload?.kind;
      if (kind === "direct") {
        const { startDirectConversationRecord } = await import("./lib/messages.server.ts");
        const result = await startDirectConversationRecord(caller, payload);
        return json(result, result.existed ? 200 : 201);
      }
      if (kind === "group") {
        const { createGroupChannelRecord } = await import("./lib/messages.server.ts");
        const result = await createGroupChannelRecord(caller, payload);
        return json(result, 201);
      }
      if (kind === "announcement") {
        const { createAnnouncementRecord } = await import("./lib/messages.server.ts");
        const result = await createAnnouncementRecord(caller, payload);
        return json(result, 201);
      }
      return json({ ok: false, error: "Unsupported conversation kind." }, 400);
    }

    if (convMemberMatch && request.method === "POST") {
      const conversationId = decodeURIComponent(convMemberMatch[1] ?? "").trim();
      const payload = (await request.json()) as Record<string, unknown>;
      const { addChannelMemberRecord } = await import("./lib/messages.server.ts");
      const result = await addChannelMemberRecord(caller, {
        ...(payload && typeof payload === "object" ? payload : {}),
        conversationId,
      });
      return json(result, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[Messages API Error]", err);
    let message = err instanceof Error ? err.message : "Messaging request failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const isRuntimeError =
      /is not a function|is not defined|Cannot read properties|TypeError|RangeError|SyntaxError/i.test(
        message,
      );
    const safeMessage = isRuntimeError ? "Unable to process message request right now." : message;
    const lower = safeMessage.toLowerCase();
    const status = safeMessage.startsWith("Forbidden:")
      ? 403
      : lower.includes("not found")
        ? 404
        : lower.includes("too many requests")
          ? 429
          : safeMessage.startsWith("Database error:")
            ? 503
            : isRuntimeError
              ? 500
              : 400;
    return json({ ok: false, error: safeMessage }, status);
  }
}

async function handleMomApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/mom") && !path.startsWith("/api/meetings")) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store, no-cache, must-revalidate",
      },
    });

  try {
    // Serve stored letterhead / stamp / signature image via session OR signed HMAC token
    if (path.startsWith("/api/mom/assets/") && request.method === "GET") {
      const assetId = path.slice("/api/mom/assets/".length);
      const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
      const auth = await resolveAuthenticatedUserFromRequest(request);
      const { readMomBrandAssetFile } = await import("./lib/mom.server.ts");
      return readMomBrandAssetFile(assetId, {
        isAuthenticatedUser: Boolean(auth),
        accessToken: url.searchParams.get("access"),
      });
    }

    const { hasPostgresConfig } = await import("./db/index.ts");
    if (!hasPostgresConfig()) {
      return json(
        {
          ok: false,
          error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
        },
        503,
      );
    }

    const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
    const auth = await resolveAuthenticatedUserFromRequest(request);
    if (!auth) {
      return json({ ok: false, error: "Unauthorized: Please sign in to access Meetings." }, 401);
    }

    if (
      (path === "/api/mom/workspace" || path === "/api/meetings/workspace") &&
      request.method === "GET"
    ) {
      const [{ listMomWorkspace }, { listScheduledMeetingsForUser }] = await Promise.all([
        import("./lib/mom.server.ts"),
        import("./lib/meetings.server.ts"),
      ]);
      const [data, meetings] = await Promise.all([
        listMomWorkspace(auth.userId, auth.role),
        listScheduledMeetingsForUser(auth.userId, auth.role),
      ]);
      return json({ ...data, meetings }, 200);
    }

    if (path === "/api/meetings" && request.method === "GET") {
      const { listScheduledMeetingsForUser } = await import("./lib/meetings.server.ts");
      const meetings = await listScheduledMeetingsForUser(auth.userId, auth.role);
      return json({ ok: true, meetings }, 200);
    }

    if (path === "/api/meetings" && request.method === "POST") {
      const payload = await request.json();
      const { createScheduledMeetingForUser } = await import("./lib/meetings.server.ts");
      const result = await createScheduledMeetingForUser(auth.userId, auth.role, payload);
      return json(result, 201);
    }

    if (
      path === "/api/meetings/check-reminders" &&
      (request.method === "GET" || request.method === "POST")
    ) {
      const { sweepMeeting15MinReminders } = await import("./lib/meetings.server.ts");
      const result = await sweepMeeting15MinReminders();
      return json({ ok: true, ...result }, 200);
    }

    if (path.startsWith("/api/meetings/") && request.method === "DELETE") {
      const meetingId = decodeURIComponent(path.slice("/api/meetings/".length));
      const { deleteScheduledMeetingForUser } = await import("./lib/meetings.server.ts");
      const result = await deleteScheduledMeetingForUser(auth.userId, auth.role, meetingId);
      return json(result, 200);
    }

    if (path === "/api/mom/generate" && request.method === "POST") {
      const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
      const { generateMomFromSource } = await import("./lib/mom.server.ts");

      if (contentType.includes("application/json")) {
        const body = (await request.json()) as {
          base64Data?: string;
          fileName?: string;
          mimeType?: string;
          sourceType?: string;
          languageHint?: string;
          title?: string;
        };
        if (!body.base64Data || typeof body.base64Data !== "string") {
          return json({ ok: false, error: "No audio or document file data provided." }, 400);
        }
        const rawB64 = body.base64Data.includes(",")
          ? body.base64Data.slice(body.base64Data.indexOf(",") + 1)
          : body.base64Data;
        const buffer = Buffer.from(rawB64, "base64");
        const sourceType = body.sourceType === "recording" ? "recording" : "upload";
        const titleOverride = body.title?.trim();
        const result = await generateMomFromSource(
          auth.userId,
          {
            buffer,
            fileName: body.fileName || "meeting-source",
            mimeType: body.mimeType || "",
            sourceType,
            languageHint: body.languageHint || "auto",
            ...(titleOverride ? { titleOverride } : {}),
          },
          auth.role,
        );
        return json(result, 201);
      }

      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return json({ ok: false, error: "No audio or document file provided." }, 400);
      }
      const sourceTypeRaw = String(formData.get("sourceType") ?? "upload");
      const sourceType = sourceTypeRaw === "recording" ? "recording" : "upload";
      const languageHint = String(formData.get("languageHint") ?? "auto");
      const titleOverride = String(formData.get("title") ?? "").trim();

      const result = await generateMomFromSource(
        auth.userId,
        {
          file,
          sourceType,
          languageHint,
          ...(titleOverride ? { titleOverride } : {}),
        },
        auth.role,
      );
      return json(result, 201);
    }

    if (path === "/api/mom/documents" && (request.method === "POST" || request.method === "PUT")) {
      const payload = await request.json();
      const { saveMomDocumentRecord } = await import("./lib/mom.server.ts");
      const result = await saveMomDocumentRecord(auth.userId, auth.role, payload);
      const { publishBroadcast } = await import("./lib/realtime.server.ts");
      publishBroadcast("portal:updated", { actorId: auth.userId, areas: ["mom"] });
      return json(result, 200);
    }

    if (path.startsWith("/api/mom/documents/") && request.method === "DELETE") {
      const docId = path.slice("/api/mom/documents/".length);
      const { deleteMomDocumentRecord } = await import("./lib/mom.server.ts");
      const result = await deleteMomDocumentRecord(auth.userId, auth.role, docId);
      const { publishBroadcast } = await import("./lib/realtime.server.ts");
      publishBroadcast("portal:updated", { actorId: auth.userId, areas: ["mom"] });
      return json(result, 200);
    }

    if (path === "/api/mom/assets" && request.method === "POST") {
      const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
      const { saveMomBrandAssetUpload } = await import("./lib/mom.server.ts");

      if (contentType.includes("application/json")) {
        const body = (await request.json()) as {
          base64Data?: string;
          fileName?: string;
          mimeType?: string;
          kind?: string;
          name?: string;
          letterheadMode?: string;
        };
        if (!body.base64Data || typeof body.base64Data !== "string") {
          return json({ ok: false, error: "Please select an image file to upload." }, 400);
        }
        if (body.kind !== "letterhead" && body.kind !== "stamp" && body.kind !== "signature") {
          return json({ ok: false, error: "Invalid asset type." }, 400);
        }
        const rawB64 = body.base64Data.includes(",")
          ? body.base64Data.slice(body.base64Data.indexOf(",") + 1)
          : body.base64Data;
        const buffer = Buffer.from(rawB64, "base64");
        const letterheadMode = body.letterheadMode === "fullpage" ? "fullpage" : "header";
        const assetName = body.name?.trim();
        const result = await saveMomBrandAssetUpload(
          auth.userId,
          {
            buffer,
            fileName: body.fileName || `${body.kind}.png`,
            mimeType: body.mimeType || "image/png",
            kind: body.kind,
            ...(assetName ? { name: assetName } : {}),
            letterheadMode,
          },
          auth.role,
        );
        return json(result, 201);
      }

      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return json({ ok: false, error: "Please select an image file to upload." }, 400);
      }
      const kindRaw = String(formData.get("kind") ?? "");
      if (kindRaw !== "letterhead" && kindRaw !== "stamp" && kindRaw !== "signature") {
        return json({ ok: false, error: "Invalid asset type." }, 400);
      }
      const name = String(formData.get("name") ?? "").trim();
      const modeRaw = String(formData.get("letterheadMode") ?? "header");
      const letterheadMode = modeRaw === "fullpage" ? "fullpage" : "header";

      const result = await saveMomBrandAssetUpload(
        auth.userId,
        {
          file,
          kind: kindRaw,
          ...(name ? { name } : {}),
          letterheadMode,
        },
        auth.role,
      );
      return json(result, 201);
    }

    if (path.startsWith("/api/mom/assets/") && request.method === "DELETE") {
      const assetId = path.slice("/api/mom/assets/".length);
      const { deleteMomBrandAssetRecord } = await import("./lib/mom.server.ts");
      const result = await deleteMomBrandAssetRecord(auth.userId, auth.role, assetId);
      return json(result, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[Meetings/MOM API Error]", err);
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstMsg =
        (err as { issues: Array<{ message?: string }> }).issues[0]?.message || "Validation failed.";
      return json({ ok: false, error: firstMsg }, 400);
    }
    const message = err instanceof Error ? err.message : "Meetings request failed.";
    const lower = message.toLowerCase();
    const status = message.startsWith("Forbidden:")
      ? 403
      : lower.includes("high demand") || lower.includes("unavailable")
        ? 503
        : lower.includes("rate limit") || lower.includes("quota")
          ? 429
          : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleUsersApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const isBaseUsersRoute = url.pathname === "/api/users";
  const isUserByIdRoute = url.pathname.startsWith("/api/users/");
  if (!isBaseUsersRoute && !isUserByIdRoute) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    if (isBaseUsersRoute && request.method === "GET") {
      const { listUsersRecord } = await import("./lib/accounts.server.ts");
      const users = await listUsersRecord({ userId: auth.userId, role: auth.role });
      return json({ ok: true, users }, 200);
    }

    if (isBaseUsersRoute && request.method === "POST") {
      const payload = await request.json();
      const { createAccountRecord } = await import("./lib/accounts.server.ts");
      const result = await createAccountRecord({ userId: auth.userId, role: auth.role }, payload);
      return json(result, 201);
    }

    if (isUserByIdRoute && (request.method === "PUT" || request.method === "PATCH")) {
      const targetUserId = decodeURIComponent(url.pathname.slice("/api/users/".length)).trim();
      if (!targetUserId || targetUserId.includes("/")) {
        return json({ ok: false, error: "User ID is required." }, 400);
      }
      const rawBody = (await request.json()) as Record<string, unknown>;
      const { saveAccountRecord } = await import("./lib/accounts.server.ts");
      const result = await saveAccountRecord(
        { userId: auth.userId, role: auth.role },
        { ...(rawBody && typeof rawBody === "object" ? rawBody : {}), userId: targetUserId },
      );
      return json(result, 200);
    }

    if (isUserByIdRoute && request.method === "DELETE") {
      const targetUserId = decodeURIComponent(url.pathname.slice("/api/users/".length)).trim();
      if (!targetUserId) {
        return json({ ok: false, error: "User ID is required." }, 400);
      }
      const { deleteAccountRecord } = await import("./lib/accounts.server.ts");
      const result = await deleteAccountRecord(
        { userId: auth.userId, role: auth.role },
        { userId: targetUserId },
      );
      return json(result, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    let message = err instanceof Error ? err.message : "Account request failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const status = message.startsWith("Forbidden:")
      ? 403
      : message.toLowerCase().includes("not found")
        ? 404
        : message.toLowerCase().includes("already exists")
          ? 409
          : message.startsWith("Database error:")
            ? 503
            : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleProfileApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/profile") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method === "GET") {
    return json({ ok: true, user: auth.user }, 200);
  }

  if (request.method !== "PUT" && request.method !== "PATCH") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  const originHeader = request.headers.get("origin");
  const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  const hasSessionHeader = Boolean(
    request.headers.get("x-sace-session") ||
    /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
  );
  if (originHeader && hostHeader && !hasSessionHeader) {
    try {
      if (new URL(originHeader).host !== hostHeader) {
        return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
      }
    } catch {
      return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
    }
  }

  try {
    const rawBody = (await request.json()) as Record<string, unknown>;
    const { saveAccountRecord } = await import("./lib/accounts.server.ts");
    const result = await saveAccountRecord(
      { userId: auth.userId, role: auth.role },
      { ...(rawBody && typeof rawBody === "object" ? rawBody : {}), userId: auth.userId },
    );
    return json(result, 200);
  } catch (err) {
    let message = err instanceof Error ? err.message : "Profile update failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const status = message.startsWith("Forbidden:")
      ? 403
      : message.toLowerCase().includes("not found")
        ? 404
        : message.toLowerCase().includes("already exists")
          ? 409
          : message.startsWith("Database error:")
            ? 503
            : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleAttendanceStatusApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== "/api/attendance/status" &&
    url.pathname !== "/api/attendance/punch-in" &&
    url.pathname !== "/api/attendance/punch-out" &&
    url.pathname !== "/api/attendance/live" &&
    url.pathname !== "/api/eod"
  ) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        success: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest, touchUserLastActive, getAttendanceStatusForUser } =
    await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json(
      { ok: false, success: false, error: "Unauthorized: Please sign in to continue." },
      401,
    );
  }

  if (url.pathname === "/api/eod") {
    if (request.method === "POST" || request.method === "PUT") {
      try {
        const payload = await request.json().catch(() => ({}));
        const { submitEodReportForAuth } = await import("./lib/portal-state.server.ts");
        const result = await submitEodReportForAuth(
          { userId: auth.userId, role: auth.role },
          payload,
        );
        return json(result, 200);
      } catch (err) {
        console.error("[EOD API Error]", err);
        const message = err instanceof Error ? err.message : "Failed to submit EOD report.";
        const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
        return json({ ok: false, success: false, error: message }, status);
      }
    }
    if (request.method === "GET") {
      const { loadScopedPortalStateForAuth } = await import("./lib/portal-state.server.ts");
      const [scoped, attendanceStatus] = await Promise.all([
        loadScopedPortalStateForAuth({ userId: auth.userId, role: auth.role }),
        getAttendanceStatusForUser(auth.userId, auth.user.workMode, auth.role),
      ]);
      return json(
        {
          ok: true,
          success: true,
          eodReports: scoped.data.eodReports,
          pendingPreviousEod: attendanceStatus.pendingPreviousEod,
        },
        200,
      );
    }
    return json({ ok: false, success: false, error: "Method not allowed." }, 405);
  }

  if (url.pathname === "/api/attendance/punch-in") {
    if (request.method !== "POST") {
      return json({ ok: false, success: false, error: "Method not allowed." }, 405);
    }
    try {
      const payload = await request.json();
      const { punchInWithGeofenceForAuth } = await import("./lib/portal-state.server.ts");
      const result = await punchInWithGeofenceForAuth(
        { userId: auth.userId, role: auth.role },
        payload,
      );
      return json(result, 200);
    } catch (err) {
      console.error("[Attendance Punch-In API Error]", err);
      const typedErr = err as Error & {
        statusCode?: number;
        missingDate?: string;
        pendingPreviousEod?: unknown;
      };
      const message = err instanceof Error ? err.message : "Failed to record punch-in.";
      const status =
        typedErr?.statusCode === 403 ||
        Boolean(typedErr?.missingDate) ||
        message.toLowerCase().includes("forbidden") ||
        message.toLowerCase().includes("before punching in for today")
          ? 403
          : 400;
      return json(
        {
          ok: false,
          success: false,
          allowed: false,
          error: message,
          ...(typedErr?.missingDate ? { missingDate: typedErr.missingDate } : {}),
          ...(typedErr?.pendingPreviousEod
            ? { pendingPreviousEod: typedErr.pendingPreviousEod }
            : {}),
        },
        status,
      );
    }
  }

  if (url.pathname === "/api/attendance/punch-out") {
    if (request.method !== "POST") {
      return json({ ok: false, success: false, error: "Method not allowed." }, 405);
    }
    try {
      const payload = await request.json().catch(() => ({}));
      const { punchOutForAuth } = await import("./lib/portal-state.server.ts");
      const result = await punchOutForAuth({ userId: auth.userId, role: auth.role }, payload);
      return json(result, 200);
    } catch (err) {
      console.error("[Attendance Punch-Out API Error]", err);
      const message = err instanceof Error ? err.message : "Failed to record punch-out.";
      const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
      return json({ ok: false, success: false, error: message }, status);
    }
  }

  if (request.method !== "GET") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  if (url.pathname === "/api/attendance/live") {
    const { loadScopedPortalStateForAuth } = await import("./lib/portal-state.server.ts");
    const scoped = await loadScopedPortalStateForAuth({ userId: auth.userId, role: auth.role });
    return json(
      {
        ok: true,
        success: true,
        users: scoped.data.users,
        attendance: scoped.data.attendance,
        tasks: scoped.data.tasks,
        eodReports: scoped.data.eodReports,
      },
      200,
    );
  }

  const [{ loadCompanySettingsFromPostgres }, { isFixedShiftEnabled, isGeoFencingEnabled }] =
    await Promise.all([import("./lib/portal-state.server.ts"), import("./lib/geofence.ts")]);
  const [, attendanceStatus, companySettings] = await Promise.all([
    touchUserLastActive(auth.userId),
    getAttendanceStatusForUser(auth.userId, auth.user.workMode, auth.role),
    loadCompanySettingsFromPostgres(),
  ]);

  return json(
    {
      ok: true,
      success: true,
      activePunchIn: attendanceStatus.activePunchIn,
      todayRecord: attendanceStatus.todayRecord,
      attendance: attendanceStatus.attendance,
      pendingPreviousEod: attendanceStatus.pendingPreviousEod,
      geoFencingEnabled: isGeoFencingEnabled(auth.user, companySettings),
      fixedShiftEnabled: isFixedShiftEnabled(auth.user, companySettings),
      companySettings,
    },
    200,
  );
}

async function handleLeaveEmailDecisionApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/leave/email-decision") {
    return null;
  }
  const { handleLeaveEmailDecisionRequest } = await import("./lib/portal-notifications.server.ts");
  return handleLeaveEmailDecisionRequest(request);
}

async function handleSmtpApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== "/api/smtp" &&
    url.pathname !== "/api/smtp/test" &&
    url.pathname !== "/api/smtp/teams" &&
    url.pathname !== "/api/smtp/teams/test" &&
    url.pathname !== "/api/smtp/whatsapp" &&
    url.pathname !== "/api/smtp/whatsapp/test"
  ) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    const { assertModuleAccess } = await import("./lib/permissions.server.ts");
    await assertModuleAccess(
      auth.userId,
      auth.role,
      "settings_integrations",
      request.method === "GET" ? "view" : "edit",
    );

    if (url.pathname === "/api/smtp" && request.method === "GET") {
      const { getMySmtpConfigRecord } = await import("./lib/smtp.server.ts");
      const config = await getMySmtpConfigRecord(auth.userId);
      return json({ ok: true, config }, 200);
    }

    if (url.pathname === "/api/smtp" && (request.method === "POST" || request.method === "PUT")) {
      const payload = await request.json();
      const { saveMySmtpConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await saveMySmtpConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp" && request.method === "DELETE") {
      const { deleteMySmtpConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await deleteMySmtpConfigRecord(auth.userId);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp/test" && request.method === "POST") {
      const payload = await request.json();
      const { testMySmtpConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await testMySmtpConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    if (
      url.pathname === "/api/smtp/teams" &&
      (request.method === "POST" || request.method === "PUT")
    ) {
      const payload = await request.json();
      const { saveMyTeamsConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await saveMyTeamsConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp/teams" && request.method === "DELETE") {
      const { deleteMyTeamsConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await deleteMyTeamsConfigRecord(auth.userId);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp/teams/test" && request.method === "POST") {
      const payload = await request.json();
      const { testMyTeamsConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await testMyTeamsConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    if (
      url.pathname === "/api/smtp/whatsapp" &&
      (request.method === "POST" || request.method === "PUT")
    ) {
      const payload = await request.json();
      const { saveMyWhatsAppConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await saveMyWhatsAppConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp/whatsapp" && request.method === "DELETE") {
      const { deleteMyWhatsAppConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await deleteMyWhatsAppConfigRecord(auth.userId);
      return json(result, 200);
    }

    if (url.pathname === "/api/smtp/whatsapp/test" && request.method === "POST") {
      const payload = await request.json();
      const { testMyWhatsAppConfigRecord } = await import("./lib/smtp.server.ts");
      const result = await testMyWhatsAppConfigRecord(auth.userId, payload);
      return json(result, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[SMTP API Error]", err);
    const message = err instanceof Error ? err.message : "SMTP request failed.";
    const lower = message.toLowerCase();
    const status = message.startsWith("Forbidden:")
      ? 403
      : lower.includes("too many requests")
        ? 429
        : 400;
    return json({ ok: false, error: message, message }, status);
  }
}

async function handleOwnerApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/owner/")) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    if (path === "/api/owner/analytics" && request.method === "GET") {
      const { runAutoLogoutSweep } = await import("./lib/auto-logout.server.ts");
      await runAutoLogoutSweep().catch(() => {
        /* ignore non-fatal sweep error */
      });
      const { getOwnerAnalyticsRecord } = await import("./lib/owner.server.ts");
      const data = await getOwnerAnalyticsRecord(auth.userId, auth.role);
      return json(data, 200);
    }

    if (path === "/api/owner/companies" && request.method === "POST") {
      const payload = await request.json();
      const { createCompanyRecord } = await import("./lib/owner.server.ts");
      const result = await createCompanyRecord(auth.userId, auth.role, payload);
      return json(result, 201);
    }

    if (path.startsWith("/api/owner/companies/")) {
      const companyId = decodeURIComponent(path.slice("/api/owner/companies/".length)).trim();
      if (!companyId || companyId.includes("/")) {
        return json({ ok: false, error: "Invalid company ID." }, 400);
      }
      if (request.method === "PUT" || request.method === "PATCH") {
        const payload = await request.json();
        const { updateCompanyRecord } = await import("./lib/owner.server.ts");
        const result = await updateCompanyRecord(auth.userId, auth.role, companyId, payload);
        return json(result, 200);
      }
      if (request.method === "DELETE") {
        const { deleteCompanyRecord } = await import("./lib/owner.server.ts");
        const result = await deleteCompanyRecord(auth.userId, auth.role, companyId);
        return json(result, 200);
      }
    }

    if (path === "/api/owner/initiatives" && request.method === "POST") {
      const payload = await request.json();
      const { createInitiativeRecord } = await import("./lib/owner.server.ts");
      const result = await createInitiativeRecord(auth.userId, auth.role, payload);
      return json(result, 201);
    }

    if (path.startsWith("/api/owner/initiatives/")) {
      const initiativeId = decodeURIComponent(path.slice("/api/owner/initiatives/".length)).trim();
      if (!initiativeId || initiativeId.includes("/")) {
        return json({ ok: false, error: "Invalid initiative ID." }, 400);
      }
      if (request.method === "PUT" || request.method === "PATCH") {
        const payload = await request.json();
        const { updateInitiativeRecord } = await import("./lib/owner.server.ts");
        const result = await updateInitiativeRecord(auth.userId, auth.role, initiativeId, payload);
        return json(result, 200);
      }
      if (request.method === "DELETE") {
        const { deleteInitiativeRecord } = await import("./lib/owner.server.ts");
        const result = await deleteInitiativeRecord(auth.userId, auth.role, initiativeId);
        return json(result, 200);
      }
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[Owner API Error]", err);
    let message = err instanceof Error ? err.message : "Owner dashboard request failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const lower = message.toLowerCase();
    const status = message.startsWith("Forbidden:")
      ? 403
      : lower.includes("not found")
        ? 404
        : lower.includes("too many requests")
          ? 429
          : message.startsWith("Database error:")
            ? 503
            : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handlePermissionsApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/permissions") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    if (request.method === "GET") {
      const { getPermissionsWorkspace } = await import("./lib/permissions.server.ts");
      const data = await getPermissionsWorkspace({ userId: auth.userId, role: auth.role });
      return json(data, 200);
    }

    if (request.method === "PUT" || request.method === "POST") {
      if (auth.role !== "super_admin") {
        return json(
          { ok: false, error: "Forbidden: Only Super Admin can update module permissions." },
          403,
        );
      }
      const payload = await request.json();
      const { savePermissionsUpdate } = await import("./lib/permissions.server.ts");
      const data = await savePermissionsUpdate({ userId: auth.userId, role: auth.role }, payload);
      const { publishBroadcast } = await import("./lib/realtime.server.ts");
      publishBroadcast("portal:updated", { actorId: auth.userId, areas: ["permissions"] });
      return json(data, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[Permissions API Error]", err);
    let message = err instanceof Error ? err.message : "Permissions request failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const status = message.startsWith("Forbidden:")
      ? 403
      : message.toLowerCase().includes("not found")
        ? 404
        : message.startsWith("Database error:")
          ? 503
          : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleNotesApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const isNotesPath = url.pathname === "/api/notes" || url.pathname.startsWith("/api/notes/");
  const isTodosPath =
    url.pathname === "/api/personal-todos" || url.pathname.startsWith("/api/personal-todos/");
  if (!isNotesPath && !isTodosPath) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method !== "GET") {
    const originHeader = request.headers.get("origin");
    const hostHeader = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const hasSessionHeader = Boolean(
      request.headers.get("x-sace-session") ||
      /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
    );
    if (originHeader && hostHeader && !hasSessionHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
        }
      } catch {
        return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
      }
    }
  }

  try {
    const {
      listNotesForUser,
      createNoteForUser,
      updateNoteForUser,
      deleteNoteForUser,
      listPersonalTodosForUser,
      createPersonalTodoForUser,
      updatePersonalTodoForUser,
      deletePersonalTodoForUser,
    } = await import("./lib/notes.server.ts");
    const caller = { userId: auth.userId, role: auth.role };

    if (isTodosPath) {
      if (url.pathname === "/api/personal-todos") {
        if (request.method === "GET") {
          const todos = await listPersonalTodosForUser(caller);
          return json({ ok: true, todos }, 200);
        }
        if (request.method === "POST") {
          const payload = await request.json();
          const todo = await createPersonalTodoForUser(caller, payload);
          return json({ ok: true, todo }, 201);
        }
        return json({ ok: false, error: "Method not allowed." }, 405);
      }

      const todoId = decodeURIComponent(url.pathname.slice("/api/personal-todos/".length)).trim();
      if (!todoId || todoId.includes("/")) {
        return json({ ok: false, error: "Invalid personal task ID." }, 400);
      }

      if (request.method === "PUT" || request.method === "PATCH") {
        const payload = await request.json();
        const todo = await updatePersonalTodoForUser(caller, todoId, payload);
        return json({ ok: true, todo }, 200);
      }

      if (request.method === "DELETE") {
        await deletePersonalTodoForUser(caller, todoId);
        return json({ ok: true }, 200);
      }

      return json({ ok: false, error: "Method not allowed." }, 405);
    }

    if (url.pathname === "/api/notes") {
      if (request.method === "GET") {
        const notes = await listNotesForUser(caller);
        return json({ ok: true, notes }, 200);
      }
      if (request.method === "POST") {
        const payload = await request.json();
        const note = await createNoteForUser(caller, payload);
        return json({ ok: true, note }, 201);
      }
      return json({ ok: false, error: "Method not allowed." }, 405);
    }

    const noteId = decodeURIComponent(url.pathname.slice("/api/notes/".length)).trim();
    if (!noteId || noteId.includes("/")) {
      return json({ ok: false, error: "Invalid note ID." }, 400);
    }

    if (request.method === "PUT" || request.method === "PATCH") {
      const payload = await request.json();
      const note = await updateNoteForUser(caller, noteId, payload);
      return json({ ok: true, note }, 200);
    }

    if (request.method === "DELETE") {
      await deleteNoteForUser(caller, noteId);
      return json({ ok: true }, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[Notes API Error]", err);
    let message = err instanceof Error ? err.message : "Notes request failed.";
    if (
      err &&
      typeof err === "object" &&
      "issues" in err &&
      Array.isArray((err as { issues?: Array<{ message?: string }> }).issues)
    ) {
      const firstIssue = (err as { issues: Array<{ message?: string }> }).issues[0];
      if (firstIssue?.message) {
        message = firstIssue.message;
      }
    }
    const status = message.startsWith("Forbidden:")
      ? 403
      : message.toLowerCase().includes("not found")
        ? 404
        : message.startsWith("Database error:")
          ? 503
          : 400;
    return json({ ok: false, error: message }, status);
  }
}

async function handleAuthApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (
    path !== "/api/auth/login" &&
    path !== "/api/auth/logout" &&
    path !== "/api/auth/session" &&
    path !== "/api/auth/me" &&
    path !== "/api/auth/ping" &&
    path !== "/api/auth/bootstrap-status" &&
    path !== "/api/auth/setup-admin"
  ) {
    return null;
  }

  const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...(extraHeaders ?? {}),
      },
    });

  try {
    if (path === "/api/auth/bootstrap-status") {
      if (request.method !== "GET") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const { getAuthBootstrapStatus } = await import("./lib/auth.server.ts");
      const status = await getAuthBootstrapStatus();
      return json(status, 200);
    }

    if (path === "/api/auth/setup-admin") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const originHeader = request.headers.get("origin");
      const hostHeader =
        request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
      if (originHeader && hostHeader) {
        try {
          if (new URL(originHeader).host !== hostHeader) {
            return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
          }
        } catch {
          return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
        }
      }

      let payload: unknown;
      try {
        payload = await request.json();
      } catch {
        return json({ ok: false, error: "Invalid setup request." }, 400);
      }

      const { setupInitialSuperAdminRecord, buildSessionSetCookieHeader } =
        await import("./lib/auth.server.ts");
      const result = await setupInitialSuperAdminRecord(payload, request);
      if (!result.ok) {
        return json({ ok: false, error: result.error }, result.status);
      }

      const { getEffectivePermissionsForUser } = await import("./lib/permissions.server.ts");
      const permissions = await getEffectivePermissionsForUser(result.user.id, result.user.role);

      return json(
        {
          ok: true,
          user: result.user,
          permissions,
          token: result.sessionToken,
          sessionToken: result.sessionToken,
        },
        201,
        {
          "set-cookie": buildSessionSetCookieHeader(result.sessionToken, request),
        },
      );
    }

    if (path === "/api/auth/login") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      let payload: unknown;
      try {
        payload = await request.json();
      } catch {
        return json({ ok: false, error: "Invalid sign-in request." }, 400);
      }

      const { authenticatePortalLogin, buildSessionSetCookieHeader, getAttendanceStatusForUser } =
        await import("./lib/auth.server.ts");
      const result = await authenticatePortalLogin(payload, request);
      if (!result.ok) {
        return json({ ok: false, error: result.error }, result.status);
      }

      const { getEffectivePermissionsForUser } = await import("./lib/permissions.server.ts");
      const [permissions, attendanceStatus] = await Promise.all([
        getEffectivePermissionsForUser(result.user.id, result.user.role),
        getAttendanceStatusForUser(result.user.id, result.user.workMode, result.user.role),
      ]);

      return json(
        {
          ok: true,
          user: result.user,
          permissions,
          token: result.sessionToken,
          sessionToken: result.sessionToken,
          activePunchIn: attendanceStatus.activePunchIn,
          todayRecord: attendanceStatus.todayRecord,
          pendingPreviousEod: attendanceStatus.pendingPreviousEod,
        },
        200,
        {
          "set-cookie": buildSessionSetCookieHeader(result.sessionToken, request),
        },
      );
    }

    if (path === "/api/auth/logout") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const { buildClearSessionCookieHeader } = await import("./lib/auth.server.ts");
      return json({ ok: true }, 200, { "set-cookie": buildClearSessionCookieHeader(request) });
    }

    if (path === "/api/auth/session") {
      if (request.method !== "GET") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const {
        resolveAuthenticatedUserFromRequest,
        touchUserLastActive,
        getAttendanceStatusForUser,
      } = await import("./lib/auth.server.ts");
      const auth = await resolveAuthenticatedUserFromRequest(request);
      if (!auth) {
        return json(
          {
            authenticated: false,
            user: null,
            permissions: null,
            activePunchIn: null,
            todayRecord: null,
            pendingPreviousEod: null,
          },
          200,
        );
      }
      const { getEffectivePermissionsForUser } = await import("./lib/permissions.server.ts");
      const [lastActiveAt, permissions, attendanceStatus] = await Promise.all([
        touchUserLastActive(auth.userId),
        getEffectivePermissionsForUser(auth.userId, auth.role),
        getAttendanceStatusForUser(auth.userId, auth.user.workMode, auth.role),
      ]);
      return json(
        {
          authenticated: true,
          user: { ...auth.user, lastActiveAt },
          permissions,
          activePunchIn: attendanceStatus.activePunchIn,
          todayRecord: attendanceStatus.todayRecord,
          pendingPreviousEod: attendanceStatus.pendingPreviousEod,
        },
        200,
      );
    }

    if (path === "/api/auth/me") {
      if (request.method !== "GET") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const {
        resolveAuthenticatedUserFromRequest,
        touchUserLastActive,
        getAttendanceStatusForUser,
      } = await import("./lib/auth.server.ts");
      const auth = await resolveAuthenticatedUserFromRequest(request);
      if (!auth) {
        return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
      }
      const { getEffectivePermissionsForUser } = await import("./lib/permissions.server.ts");
      const { loadCompanySettingsFromPostgres } = await import("./lib/portal-state.server.ts");
      const { isFixedShiftEnabled, isGeoFencingEnabled } = await import("./lib/geofence.ts");
      const [lastActiveAt, permissions, attendanceStatus, companySettings] = await Promise.all([
        touchUserLastActive(auth.userId),
        getEffectivePermissionsForUser(auth.userId, auth.role),
        getAttendanceStatusForUser(auth.userId, auth.user.workMode, auth.role),
        loadCompanySettingsFromPostgres(),
      ]);
      const effectiveGeo = isGeoFencingEnabled(auth.user, companySettings);
      const effectiveFixed = isFixedShiftEnabled(auth.user, companySettings);
      return json(
        {
          ok: true,
          user: {
            ...auth.user,
            lastActiveAt,
            geoFencingEnabled: auth.user.geoFencingEnabled ?? effectiveGeo,
            geoFenceMandatory: auth.user.geoFenceMandatory ?? effectiveGeo,
            fixedShiftEnabled: auth.user.fixedShiftEnabled ?? effectiveFixed,
            fixedShift: auth.user.fixedShift ?? effectiveFixed,
          },
          permissions,
          activePunchIn: attendanceStatus.activePunchIn,
          todayRecord: attendanceStatus.todayRecord,
          pendingPreviousEod: attendanceStatus.pendingPreviousEod,
          companySettings,
          geoFencingEnabled: effectiveGeo,
          fixedShiftEnabled: effectiveFixed,
        },
        200,
      );
    }

    if (path === "/api/auth/ping") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed." }, 405);
      }
      const originHeader = request.headers.get("origin");
      const hostHeader =
        request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
      const hasSessionHeader = Boolean(
        request.headers.get("x-sace-session") ||
        /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? ""),
      );
      if (originHeader && hostHeader && !hasSessionHeader) {
        try {
          if (new URL(originHeader).host !== hostHeader) {
            return json({ ok: false, error: "Forbidden: Cross-origin request rejected." }, 403);
          }
        } catch {
          return json({ ok: false, error: "Forbidden: Invalid origin header." }, 403);
        }
      }
      const { resolveAuthenticatedUserFromRequest, touchUserLastActive } =
        await import("./lib/auth.server.ts");
      const auth = await resolveAuthenticatedUserFromRequest(request);
      if (!auth) {
        return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
      }
      const lastActiveAt = await touchUserLastActive(auth.userId, true);
      return json({ ok: true, lastActiveAt }, 200);
    }

    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    console.error("[SACE Auth API] Unhandled error:", err);
    return json(
      { ok: false, error: "Unable to complete authentication right now. Please try again." },
      500,
    );
  }
}

async function handleDbHealthApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/db/health") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (request.method !== "GET") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  const { getDatabasePersistenceHealth } = await import("./db/index.ts");
  const health = await getDatabasePersistenceHealth();
  return json(health, 200);
}

async function handleHealthApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/health") {
    return null;
  }
  const { hasPostgresConfig } = await import("./db/index.ts");
  return new Response(
    JSON.stringify({
      ok: true,
      status: "healthy",
      databaseConfigured: hasPostgresConfig(),
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

async function handlePortalStateApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/portal/state") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (request.method !== "GET" && request.method !== "POST" && request.method !== "PUT") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (request.method === "POST" || request.method === "PUT") {
    try {
      const payload = await request.json();
      const { saveScopedPortalStateForAuth } = await import("./lib/portal-state.server.ts");
      const result = await saveScopedPortalStateForAuth(
        { userId: auth.userId, role: auth.role },
        payload,
        request,
      );
      return json(result, 200);
    } catch (err) {
      console.error("[Portal State Save API Error]", err);
      const message = err instanceof Error ? err.message : "Unable to save workspace state.";
      const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
      return json({ ok: false, error: message }, status);
    }
  }

  try {
    const { loadScopedPortalStateForAuth } = await import("./lib/portal-state.server.ts");
    const result = await loadScopedPortalStateForAuth({ userId: auth.userId, role: auth.role });
    return json(result, 200);
  } catch (err) {
    console.error("[Portal State API Error]", err);
    return json({ ok: false, error: "Unable to load workspace state." }, 500);
  }
}

async function handleTasksApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const isBaseRoute = url.pathname === "/api/tasks";
  const statusMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/status$/);
  const itemMatch = !statusMatch ? url.pathname.match(/^\/api\/tasks\/([^/]+)$/) : null;

  if (!isBaseRoute && !statusMatch && !itemMatch) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (
    request.method !== "GET" &&
    request.method !== "POST" &&
    request.method !== "PUT" &&
    request.method !== "PATCH"
  ) {
    return json({ ok: false, success: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        success: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json(
      { ok: false, success: false, error: "Unauthorized: Please sign in to continue." },
      401,
    );
  }

  try {
    const { listTasksForAuth, upsertTaskForAuth, updateTaskStatusForAuth } =
      await import("./lib/portal-state.server.ts");
    const caller = { userId: auth.userId, role: auth.role };

    if (request.method === "GET") {
      const result = await listTasksForAuth(caller);
      return json(result, 200);
    }

    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    if (statusMatch) {
      const taskId = decodeURIComponent(statusMatch[1] ?? "");
      const result = await updateTaskStatusForAuth(caller, taskId, payload);
      return json(result, 200);
    }

    if (itemMatch) {
      const taskId = decodeURIComponent(itemMatch[1] ?? "");
      const hasFullTask =
        (typeof payload.title === "string" && payload.title.trim().length > 0) ||
        (typeof payload.task === "object" && payload.task !== null);
      if (hasFullTask) {
        const taskPayload =
          typeof payload.task === "object" && payload.task !== null
            ? { ...(payload.task as Record<string, unknown>), id: taskId }
            : { ...payload, id: taskId };
        const result = await upsertTaskForAuth(caller, taskPayload);
        return json(result, 200);
      }
      const result = await updateTaskStatusForAuth(caller, taskId, payload);
      return json(result, 200);
    }

    const result = await upsertTaskForAuth(caller, payload);
    return json(result, 200);
  } catch (err) {
    console.error("[Tasks API Error]", err);
    const message = err instanceof Error ? err.message : "Failed to save task.";
    const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
    return json({ ok: false, success: false, error: message }, status);
  }
}

async function handleVaultApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/vault" && !url.pathname.startsWith("/api/vault/")) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (
    request.method !== "GET" &&
    request.method !== "POST" &&
    request.method !== "PUT" &&
    request.method !== "DELETE"
  ) {
    return json({ ok: false, success: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        success: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json(
      { ok: false, success: false, error: "Unauthorized: Please sign in to continue." },
      401,
    );
  }

  try {
    const {
      listVaultItemsForAuth,
      upsertVaultItemForAuth,
      deleteVaultItemForAuth,
      unlockVaultItemForAuth,
    } = await import("./lib/portal-state.server.ts");
    const caller = { userId: auth.userId, role: auth.role };

    if (request.method === "GET" && url.pathname === "/api/vault") {
      const result = await listVaultItemsForAuth(caller);
      return json(result, 200);
    }

    const unlockMatch = url.pathname.match(/^\/api\/vault\/([^/]+)\/unlock$/);
    if (request.method === "POST" && unlockMatch?.[1]) {
      const vaultId = decodeURIComponent(unlockMatch[1]).trim();
      const bodyPayload = (await request.json().catch(() => ({}))) as unknown;
      const result = await unlockVaultItemForAuth(caller, vaultId, bodyPayload);
      return json(result, 200);
    }

    const pathId = url.pathname.startsWith("/api/vault/")
      ? decodeURIComponent(url.pathname.slice("/api/vault/".length)).trim()
      : "";

    if (request.method === "DELETE") {
      const bodyPayload = await request.json().catch(() => ({}));
      const result = await deleteVaultItemForAuth(caller, pathId || bodyPayload);
      return json(result, 200);
    }

    const payload = (await request.json()) as Record<string, unknown>;
    const mergedPayload =
      pathId && payload && typeof payload === "object" ? { ...payload, id: pathId } : payload;
    const result = await upsertVaultItemForAuth(caller, mergedPayload);
    return json(result, 200);
  } catch (err) {
    console.error("[Vault API Error]", err);
    const message = err instanceof Error ? err.message : "Failed to save vault item.";
    const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
    return json({ ok: false, success: false, error: message }, status);
  }
}

async function handleLeadsApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/leads" && !url.pathname.startsWith("/api/leads/")) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (
    request.method !== "GET" &&
    request.method !== "POST" &&
    request.method !== "PUT" &&
    request.method !== "DELETE"
  ) {
    return json({ ok: false, success: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        success: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json(
      { ok: false, success: false, error: "Unauthorized: Please sign in to continue." },
      401,
    );
  }

  try {
    const { listLeadsForAuth, upsertLeadForAuth, deleteLeadForAuth } =
      await import("./lib/portal-state.server.ts");
    const caller = { userId: auth.userId, role: auth.role };

    if (request.method === "GET" && url.pathname === "/api/leads") {
      const result = await listLeadsForAuth(caller);
      return json(result, 200);
    }

    const pathId = url.pathname.startsWith("/api/leads/")
      ? decodeURIComponent(url.pathname.slice("/api/leads/".length)).trim()
      : "";

    if (request.method === "DELETE") {
      const bodyPayload = await request.json().catch(() => ({}));
      const result = await deleteLeadForAuth(caller, pathId || bodyPayload);
      return json(result, 200);
    }

    const payload = (await request.json()) as Record<string, unknown>;
    const mergedPayload =
      pathId && payload && typeof payload === "object" ? { ...payload, id: pathId } : payload;
    const result = await upsertLeadForAuth(caller, mergedPayload);
    return json(result, 200);
  } catch (err) {
    console.error("[Leads API Error]", err);
    const message = err instanceof Error ? err.message : "Failed to save lead dataset.";
    const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
    return json({ ok: false, success: false, error: message }, status);
  }
}

async function handleSupportTicketsApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const isSupportTicketsPath =
    url.pathname === "/api/support-tickets" || url.pathname.startsWith("/api/support-tickets/");
  const isTicketsAliasPath =
    url.pathname === "/api/tickets" || url.pathname.startsWith("/api/tickets/");
  if (!isSupportTicketsPath && !isTicketsAliasPath) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (
    request.method !== "GET" &&
    request.method !== "POST" &&
    request.method !== "PUT" &&
    request.method !== "DELETE"
  ) {
    return json({ ok: false, success: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        success: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json(
      { ok: false, success: false, error: "Unauthorized: Please sign in to continue." },
      401,
    );
  }

  try {
    const { listTicketsForAuth, upsertTicketForAuth, deleteTicketForAuth } =
      await import("./lib/portal-state.server.ts");
    const caller = { userId: auth.userId, role: auth.role };

    if (
      request.method === "GET" &&
      (url.pathname === "/api/support-tickets" || url.pathname === "/api/tickets")
    ) {
      const result = await listTicketsForAuth(caller);
      return json(result, 200);
    }

    const pathId = url.pathname.startsWith("/api/support-tickets/")
      ? decodeURIComponent(url.pathname.slice("/api/support-tickets/".length)).trim()
      : url.pathname.startsWith("/api/tickets/")
        ? decodeURIComponent(url.pathname.slice("/api/tickets/".length)).trim()
        : "";

    if (request.method === "DELETE") {
      const bodyPayload = await request.json().catch(() => ({}));
      const result = await deleteTicketForAuth(caller, pathId || bodyPayload);
      return json(result, 200);
    }

    const payload = (await request.json()) as Record<string, unknown>;
    const mergedPayload =
      pathId && payload && typeof payload === "object" ? { ...payload, id: pathId } : payload;
    const result = await upsertTicketForAuth(caller, mergedPayload);
    return json(result, 200);
  } catch (err) {
    console.error("[Support Tickets API Error]", err);
    const rawMessage = err instanceof Error ? err.message : "Failed to save support ticket.";
    const isRuntimeError =
      /is not a function|is not defined|Cannot read properties|TypeError|RangeError|SyntaxError/i.test(
        rawMessage,
      );
    const message = isRuntimeError ? "Unable to process support ticket right now." : rawMessage;
    const status = message.toLowerCase().includes("forbidden") ? 403 : isRuntimeError ? 500 : 400;
    return json({ ok: false, success: false, error: message }, status);
  }
}

async function handleLeaderboardApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/leaderboard") {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  if (request.method !== "GET") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  try {
    const { getLeaderboardForAuth } = await import("./lib/portal-state.server.ts");
    const result = await getLeaderboardForAuth({ userId: auth.userId, role: auth.role });
    return json(result, 200);
  } catch (err) {
    console.error("[Leaderboard API Error]", err);
    const message = err instanceof Error ? err.message : "Unable to load leaderboard.";
    const status = message.toLowerCase().includes("forbidden") ? 403 : 500;
    return json({ ok: false, error: message }, status);
  }
}

async function handleSettingsConfigApi(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== "/api/settings" &&
    url.pathname !== "/api/settings/geofence" &&
    url.pathname !== "/api/settings/branding"
  ) {
    return null;
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });

  const { hasPostgresConfig } = await import("./db/index.ts");
  if (!hasPostgresConfig()) {
    return json(
      {
        ok: false,
        error: "External PostgreSQL DATABASE_URL is not configured in Workspace Secrets.",
      },
      503,
    );
  }

  const { resolveAuthenticatedUserFromRequest } = await import("./lib/auth.server.ts");
  const auth = await resolveAuthenticatedUserFromRequest(request);
  if (!auth) {
    return json({ ok: false, error: "Unauthorized: Please sign in to continue." }, 401);
  }

  if (url.pathname === "/api/settings" && request.method === "GET") {
    try {
      const { getCompanySettingsForAuth } = await import("./lib/portal-state.server.ts");
      const result = await getCompanySettingsForAuth();
      return json(result, 200);
    } catch (err) {
      console.error("[Settings Get API Error]", err);
      const message = err instanceof Error ? err.message : "Failed to load settings.";
      return json({ ok: false, error: message }, 500);
    }
  }

  if (request.method !== "POST" && request.method !== "PUT") {
    return json({ ok: false, error: "Method not allowed." }, 405);
  }

  try {
    const payload = await request.json();
    if (url.pathname === "/api/settings") {
      const { saveCompanySettingsForAuth } = await import("./lib/portal-state.server.ts");
      const result = await saveCompanySettingsForAuth(
        { userId: auth.userId, role: auth.role },
        payload,
      );
      return json(result, 200);
    }
    if (url.pathname === "/api/settings/geofence") {
      const { saveOfficeGeofenceConfigForAuth } = await import("./lib/portal-state.server.ts");
      const result = await saveOfficeGeofenceConfigForAuth(
        { userId: auth.userId, role: auth.role },
        payload,
      );
      return json(result, 200);
    }
    const { savePortalBrandingConfigForAuth } = await import("./lib/portal-state.server.ts");
    const result = await savePortalBrandingConfigForAuth(
      { userId: auth.userId, role: auth.role },
      payload,
    );
    return json(result, 200);
  } catch (err) {
    console.error("[Settings Config API Error]", err);
    const message = err instanceof Error ? err.message : "Failed to save settings.";
    const status = message.toLowerCase().includes("forbidden") ? 403 : 400;
    return json({ ok: false, error: message }, status);
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const manualResponse = await handleManualPdfApi(request);
      if (manualResponse) {
        return withSecurityHeaders(manualResponse);
      }
      const healthResponse = await handleHealthApi(request);
      if (healthResponse) {
        return withSecurityHeaders(healthResponse);
      }
      const dbHealthResponse = await handleDbHealthApi(request);
      if (dbHealthResponse) {
        return withSecurityHeaders(dbHealthResponse);
      }
      const authResponse = await handleAuthApi(request);
      if (authResponse) {
        return withSecurityHeaders(authResponse);
      }
      const portalStateResponse = await handlePortalStateApi(request);
      if (portalStateResponse) {
        return withSecurityHeaders(portalStateResponse);
      }
      const tasksResponse = await handleTasksApi(request);
      if (tasksResponse) {
        return withSecurityHeaders(tasksResponse);
      }
      const vaultResponse = await handleVaultApi(request);
      if (vaultResponse) {
        return withSecurityHeaders(vaultResponse);
      }
      const leadsResponse = await handleLeadsApi(request);
      if (leadsResponse) {
        return withSecurityHeaders(leadsResponse);
      }
      const supportTicketsResponse = await handleSupportTicketsApi(request);
      if (supportTicketsResponse) {
        return withSecurityHeaders(supportTicketsResponse);
      }
      const leaderboardResponse = await handleLeaderboardApi(request);
      if (leaderboardResponse) {
        return withSecurityHeaders(leaderboardResponse);
      }
      const settingsConfigResponse = await handleSettingsConfigApi(request);
      if (settingsConfigResponse) {
        return withSecurityHeaders(settingsConfigResponse);
      }
      const permissionsResponse = await handlePermissionsApi(request);
      if (permissionsResponse) {
        return withSecurityHeaders(permissionsResponse);
      }
      const notesResponse = await handleNotesApi(request);
      if (notesResponse) {
        return withSecurityHeaders(notesResponse);
      }
      const ownerResponse = await handleOwnerApi(request);
      if (ownerResponse) {
        return withSecurityHeaders(ownerResponse);
      }
      const leaveDecisionResponse = await handleLeaveEmailDecisionApi(request);
      if (leaveDecisionResponse) {
        return withSecurityHeaders(leaveDecisionResponse);
      }
      const smtpResponse = await handleSmtpApi(request);
      if (smtpResponse) {
        return withSecurityHeaders(smtpResponse);
      }
      const profileResponse = await handleProfileApi(request);
      if (profileResponse) {
        return withSecurityHeaders(profileResponse);
      }
      const attendanceStatusResponse = await handleAttendanceStatusApi(request);
      if (attendanceStatusResponse) {
        return withSecurityHeaders(attendanceStatusResponse);
      }
      const usersResponse = await handleUsersApi(request);
      if (usersResponse) {
        return withSecurityHeaders(usersResponse);
      }
      const momResponse = await handleMomApi(request);
      if (momResponse) {
        return withSecurityHeaders(momResponse);
      }
      const realtimeResponse = await handleRealtimeApi(request);
      if (realtimeResponse) {
        return withSecurityHeaders(realtimeResponse);
      }
      const messageUploadResponse = await handleMessagesUploadApi(request);
      if (messageUploadResponse) {
        return withSecurityHeaders(messageUploadResponse);
      }
      const messagesResponse = await handleMessagesApi(request);
      if (messagesResponse) {
        return withSecurityHeaders(messagesResponse);
      }
      const apiResponse = await handleBattalionApi(request);
      if (apiResponse) {
        return withSecurityHeaders(apiResponse);
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalized = await normalizeCatastrophicSsrResponse(response, request);
      return withSecurityHeaders(normalized);
    } catch (error) {
      console.error("[SACE Server Error]", error);
      if (isJsonOrRpcRequest(request)) {
        const pathname = (() => {
          try {
            return new URL(request.url).pathname;
          } catch {
            return "";
          }
        })();
        const message = pathname.startsWith("/api/auth")
          ? "Unable to sign in right now. Please try again in a moment."
          : "Server request failed. Please try again.";
        return withSecurityHeaders(
          new Response(JSON.stringify({ ok: false, error: message }), {
            status: 500,
            headers: { "content-type": "application/json; charset=utf-8" },
          }),
        );
      }
      return withSecurityHeaders(
        new Response(renderErrorPage(), {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    }
  },
};
