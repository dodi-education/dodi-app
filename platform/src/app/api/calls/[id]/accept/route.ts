import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { CALLS_NOT_ENABLED, callErrorResponse, joinCall, resolveCallClient } from "@/lib/call-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { CallError, acceptCall } from "@/services/calls";

/**
 * POST /api/calls/[id]/accept: the called dodi device takes the call, after
 * someone accepted it there. Answers with its way into the room; 409
 * NOT_RINGING when the call is over or was taken elsewhere.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user") {
    return NextResponse.json({ error: "Only a dodi device accepts a call" }, { status: 403 });
  }
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "not_found", code: "NOT_FOUND" }, { status: 404 });
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    const call = await acceptCall(auth.db, { accountId: auth.accountId, callId: id.data, clientId: client.clientId });
    const join = joinCall(call, client.clientId);
    if (!join) return CALLS_NOT_ENABLED();
    return NextResponse.json(join);
  } catch (error) {
    if (error instanceof CallError) return callErrorResponse(error);
    return serverErrorResponse(error, "Failed to accept", "api/calls/[id]/accept#POST", {
      accountId: auth.accountId,
    });
  }
}
