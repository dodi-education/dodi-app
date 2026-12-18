import { NextResponse } from "next/server";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { listAuthorizedClients } from "@/services/authorized-clients";

/**
 * The Access list: every browser, app, globe and agent that can open this
 * family's vault, plus signed-in sessions that never unlocked it.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  const currentDevice = request.headers.get("x-dodi-device-id");
  try {
    const clients = await listAuthorizedClients(
      auth.db,
      serviceDb,
      auth.accountId,
      {
        sessionId: auth.sessionId ?? null,
        deviceId: currentDevice,
      },
    );
    // The account id is part of what a device's key is proven for.
    return NextResponse.json({ clients, account_id: auth.accountId });
  } catch (error) {
    return serverErrorResponse(
      error,
      "Failed to list access",
      "api/authorized-clients#GET",
      {
        accountId: auth.accountId,
      },
    );
  }
}
