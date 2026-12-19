import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { DeclineCallRequestSchema } from "@dodi/protocol/calls";

import { callErrorResponse, resolveCallClient } from "@/lib/call-api";
import { validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { CallError, declineCall } from "@/services/calls";

/**
 * POST /api/calls/[id]/decline: the called dodi device does not take the
 * call. `reason: "unavailable"` when it could not even ring (night mode, an
 * alarm). Declining what no longer rings is fine.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user") {
    return NextResponse.json({ error: "Only a dodi device declines a call" }, { status: 403 });
  }
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "not_found", code: "NOT_FOUND" }, { status: 404 });
  const parsed = DeclineCallRequestSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    await declineCall(auth.db, {
      accountId: auth.accountId,
      callId: id.data,
      clientId: client.clientId,
      reason: parsed.data.reason,
    });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof CallError) return callErrorResponse(error);
    return serverErrorResponse(error, "Failed to decline", "api/calls/[id]/decline#POST", {
      accountId: auth.accountId,
    });
  }
}
