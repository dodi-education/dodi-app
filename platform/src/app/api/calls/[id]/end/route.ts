import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { CALLER_ROLES, callErrorResponse, resolveCallClient } from "@/lib/call-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { CallError, endCall } from "@/services/calls";

/**
 * POST /api/calls/[id]/end: one end is done. The caller cancels a call that
 * still rings; either end hangs up one that runs. Ending what is over already
 * is fine.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb", roles: CALLER_ROLES });
  if (auth instanceof Response) return auth;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "not_found", code: "NOT_FOUND" }, { status: 404 });
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    await endCall(auth.db, { accountId: auth.accountId, callId: id.data, clientId: client.clientId });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof CallError) return callErrorResponse(error);
    return serverErrorResponse(error, "Failed to end", "api/calls/[id]/end#POST", { accountId: auth.accountId });
  }
}
