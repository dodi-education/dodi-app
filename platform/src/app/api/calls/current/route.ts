import { NextResponse } from "next/server";

import { resolveCallClient } from "@/lib/call-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getCurrentCall } from "@/services/calls";

/**
 * GET /api/calls/current: the live call this dodi device placed, is asked to
 * ring for, or took; 204 when there is none. Read after every `call` event
 * and after `ready`, so nothing is missed while the channel was down.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user") {
    return NextResponse.json({ error: "Only a dodi device has a current call" }, { status: 403 });
  }
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    const call = await getCurrentCall(auth.db, { accountId: auth.accountId, clientId: client.clientId });
    return call ? NextResponse.json(call) : new NextResponse(null, { status: 204 });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/calls/current#GET", { accountId: auth.accountId });
  }
}
