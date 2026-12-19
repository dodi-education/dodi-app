import { NextResponse } from "next/server";

import { CallAvailabilityRequestSchema } from "@dodi/protocol/calls";

import { resolveCallClient } from "@/lib/call-api";
import { validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { setCanTakeCalls } from "@/services/calls";

/**
 * PUT /api/calls/availability: a dodi device says whether calls are switched
 * on there. Only the device itself can say so, which is also what keeps one
 * with older software from ever being rung.
 */
export async function PUT(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user") {
    return NextResponse.json({ error: "Only a dodi device sets its availability" }, { status: 403 });
  }
  const parsed = CallAvailabilityRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    await setCanTakeCalls(auth.db, {
      accountId: auth.accountId,
      clientId: client.clientId,
      canTakeCalls: parsed.data.can_take_calls,
    });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return serverErrorResponse(error, "Failed to save", "api/calls/availability#PUT", {
      accountId: auth.accountId,
    });
  }
}
