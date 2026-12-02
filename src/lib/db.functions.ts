import { createServerFn } from "@tanstack/react-start";
import { requirePortalAuth } from "./portal-auth.middleware.ts";
import { DEFAULT_PORTAL_BRANDING } from "./branding.ts";
import type { AppState, PortalBrandingConfig } from "./types.ts";

const PORTAL_STATE_ID = "current_state";

export const getScopedPortalState = createServerFn({ method: "GET" })
  .middleware([requirePortalAuth])
  .handler(async ({ context }) => {
    const { loadScopedPortalStateForAuth } = await import("./portal-state.server.ts");
    return loadScopedPortalStateForAuth({ userId: context.userId, role: context.role });
  });

export const saveScopedPortalState = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => input)
  .handler(async ({ data, context }) => {
    const { saveScopedPortalStateForAuth } = await import("./portal-state.server.ts");
    return saveScopedPortalStateForAuth({ userId: context.userId, role: context.role }, data);
  });

export const saveOfficeGeofenceConfig = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => input)
  .handler(async ({ data, context }) => {
    const { saveOfficeGeofenceConfigForAuth } = await import("./portal-state.server.ts");
    return saveOfficeGeofenceConfigForAuth({ userId: context.userId, role: context.role }, data);
  });

export const punchInWithGeofence = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => input)
  .handler(async ({ data, context }) => {
    const { punchInWithGeofenceForAuth } = await import("./portal-state.server.ts");
    return punchInWithGeofenceForAuth({ userId: context.userId, role: context.role }, data);
  });

export const checkPostgresHealth = createServerFn({ method: "GET" })
  .middleware([requirePortalAuth])
  .handler(async () => {
    const { getDatabasePersistenceHealth } = await import("../db/index.ts");
    const health = await getDatabasePersistenceHealth();
    return {
      ...health,
      engine: "PostgreSQL",
    };
  });

export const getPublicPortalBranding = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const { eq } = await import("drizzle-orm");
    const { db, hasPostgresConfig } = await import("../db/index.ts");
    const schema = await import("../db/schema.ts");

    if (!hasPostgresConfig()) {
      return {
        ok: true as const,
        branding: { ...DEFAULT_PORTAL_BRANDING },
      };
    }

    const rows = await db
      .select({ data: schema.portalState.data })
      .from(schema.portalState)
      .where(eq(schema.portalState.id, PORTAL_STATE_ID))
      .limit(1);

    const stateData = rows[0]?.data as Partial<AppState> | undefined;
    const b = stateData?.branding;
    return {
      ok: true as const,
      branding: {
        ...DEFAULT_PORTAL_BRANDING,
        ...(b ?? {}),
      } satisfies PortalBrandingConfig,
    };
  } catch {
    return {
      ok: true as const,
      branding: { ...DEFAULT_PORTAL_BRANDING },
    };
  }
});

export const savePortalBrandingConfig = createServerFn({ method: "POST" })
  .middleware([requirePortalAuth])
  .inputValidator((input: unknown) => input)
  .handler(async ({ data, context }) => {
    const { savePortalBrandingConfigForAuth } = await import("./portal-state.server.ts");
    return savePortalBrandingConfigForAuth({ userId: context.userId, role: context.role }, data);
  });
