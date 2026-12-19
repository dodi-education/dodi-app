import { NextResponse } from "next/server";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { isInternalAuthorized } from "@/lib/internal-auth";
import { expireCalls } from "@/services/calls";

/**
 * The calls sweeper: ends rings nobody answered and calls that ran too long,
 * and removes old call records (see services/calls). Scheduler only:
 * /api/internal auth (x-ops-secret, or the cron bearer, which lib/internal-auth
 * scopes to this path). Safe to repeat and to overlap. The clients end their
 * side by themselves; this is for the ones that vanished mid-call.
 */
export const maxDuration = 60;

async function run(scope: string, request: Request): Promise<NextResponse> {
  if (!isInternalAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await expireCalls(serviceDb);
    if (result.ended > 0 || result.deleted > 0) {
      console.log(JSON.stringify({ ts: new Date().toISOString(), level: "info", scope, event: "expire_calls_run", ...result }));
    }
    return NextResponse.json(result);
  } catch (error) {
    return serverErrorResponse(error, "Failed to expire calls", scope, { expose: false });
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  return run("api/internal/jobs/expire-calls#GET", request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return run("api/internal/jobs/expire-calls#POST", request);
}
