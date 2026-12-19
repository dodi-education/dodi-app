import { NextResponse } from "next/server";

import { StartCallRequestSchema } from "@dodi/protocol/calls";

import { CALLER_ROLES, CALLS_NOT_ENABLED, callErrorResponse, joinCall, resolveCallClient } from "@/lib/call-api";
import { serviceDb } from "@/lib/db";
import { validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { CallError, areCallsEnabled, startCall } from "@/services/calls";
import { consumeRateLimit } from "@/services/rate-limits";

/** Generous for a family, tight for a client that rings a device over and over. */
const START_LIMIT = { bucket: "call_start", limit: 60, windowMs: 3_600_000 };

/**
 * POST /api/calls: place a call from this client (an Orb, or a parent's
 * browser or app) to one of the family's devices. The body carries the call
 * key sealed for the other end; the answer is the call and this client's way
 * into its room on the rtc server. The called device hears about it on its
 * live channel.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb", roles: CALLER_ROLES });
  if (auth instanceof Response) return auth;
  const parsed = StartCallRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    if (!(await areCallsEnabled(serviceDb))) return CALLS_NOT_ENABLED();
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    const limit = await consumeRateLimit(serviceDb, { accountId: auth.accountId, ...START_LIMIT });
    if (!limit.allowed) {
      return NextResponse.json({ error: "Too many attempts, try again later" }, { status: 429 });
    }
    const call = await startCall(auth.db, {
      accountId: auth.accountId,
      callerClientId: client.clientId,
      calleeClientId: parsed.data.callee_client_id,
      sealedCallKey: parsed.data.sealed_call_key,
    });
    const join = joinCall(call, client.clientId);
    if (!join) return CALLS_NOT_ENABLED();
    return NextResponse.json(join, { status: 201 });
  } catch (error) {
    if (error instanceof CallError) return callErrorResponse(error);
    return serverErrorResponse(error, "Failed to start", "api/calls#POST", { accountId: auth.accountId });
  }
}
