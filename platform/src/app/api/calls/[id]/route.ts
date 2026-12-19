import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { CALLER_ROLES, resolveCallClient } from "@/lib/call-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getCall } from "@/services/calls";

/**
 * GET /api/calls/[id]: a call as the parent's app that placed it sees it. The
 * app has no live channel, so it reads this while the call rings.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: CALLER_ROLES });
  if (auth instanceof Response) return auth;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "not_found", code: "NOT_FOUND" }, { status: 404 });
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    const call = await getCall(auth.db, { accountId: auth.accountId, callId: id.data, clientId: client.clientId });
    if (!call) return NextResponse.json({ error: "not_found", code: "NOT_FOUND" }, { status: 404 });
    return NextResponse.json(call);
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/calls/[id]#GET", { accountId: auth.accountId });
  }
}
