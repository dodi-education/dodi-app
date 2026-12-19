import { NextResponse } from "next/server";

import type { CallsConfig } from "@dodi/protocol/calls";

import { CALLER_ROLES } from "@/lib/call-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { areCallsEnabled } from "@/services/calls";

/** GET /api/calls/config: whether a parent's app offers calling at all. */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: CALLER_ROLES });
  if (auth instanceof Response) return auth;
  try {
    const body: CallsConfig = { is_enabled: await areCallsEnabled(serviceDb) };
    return NextResponse.json(body);
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/calls/config#GET", { accountId: auth.accountId });
  }
}
