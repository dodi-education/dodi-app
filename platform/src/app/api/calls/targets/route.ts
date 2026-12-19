import { NextResponse } from "next/server";

import type { CallTargetsResponse } from "@dodi/protocol/calls";

import { resolveCallClient } from "@/lib/call-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { areCallsEnabled, listCallTargets } from "@/services/calls";

/** GET /api/calls/targets: the family's other devices this dodi device can call right now. */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "orb" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user") {
    return NextResponse.json({ error: "Only a dodi device lists call targets" }, { status: 403 });
  }
  try {
    const client = await resolveCallClient(auth, request);
    if (client instanceof NextResponse) return client;
    const isEnabled = await areCallsEnabled(serviceDb);
    const body: CallTargetsResponse = {
      is_enabled: isEnabled,
      targets: isEnabled
        ? await listCallTargets(auth.db, { accountId: auth.accountId, exceptClientId: client.clientId })
        : [],
    };
    return NextResponse.json(body);
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/calls/targets#GET", { accountId: auth.accountId });
  }
}
