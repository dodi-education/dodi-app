import { NextResponse } from "next/server";

import { serverErrorResponse } from "@/lib/error-logs";
import { serviceDb } from "@/lib/db";
import { getModelCatalog } from "@/services/model-catalog";

/**
 * Public (no-auth) server-sent model catalog (platform_config `model_catalog`):
 * the model lists every client merges over its built-in registry, so models
 * can be added, hidden or made the default without an app release. Public
 * because it is the same non-secret document for everyone and every client
 * kind needs it (parents, kid devices, scoped members, CLI agents). Returns
 * null when no catalog is configured. CORS + OPTIONS preflight are handled
 * generically in middleware.ts.
 */
export const dynamic = "force-dynamic";

/** Clients refresh hourly; a short shared cache only absorbs bursts. */
const CACHE_CONTROL = "public, max-age=300";

export async function GET(): Promise<NextResponse> {
  try {
    const catalog = await getModelCatalog(serviceDb);
    return NextResponse.json(catalog, { headers: { "Cache-Control": CACHE_CONTROL } });
  } catch (error) {
    return serverErrorResponse(error, "Failed to fetch model catalog", "api/public/model-catalog#GET", {
      expose: false,
    });
  }
}
