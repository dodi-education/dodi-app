import { NextResponse } from "next/server";

import { CURRENT_DEVICE_HEADER } from "@dodi/protocol/client-headers";
import type { CallJoin, CallView } from "@dodi/protocol/calls";

import { serviceDb } from "@/lib/db";
import type { AuthContext } from "@/lib/resolve-auth";
import { issueRtcToken, loadRtcConfig } from "@/lib/rtc-token";
import { getActiveDeviceClient } from "@/services/authorized-clients";
import type { CallError } from "@/services/calls";

const STATUS: Record<CallError["code"], number> = {
  not_enabled: 409,
  not_found: 404,
  not_reachable: 409,
  busy: 409,
  not_ringing: 409,
};

export function callErrorResponse(error: CallError): NextResponse {
  return NextResponse.json({ error: error.code, code: error.code.toUpperCase() }, { status: STATUS[error.code] });
}

export const CALLS_NOT_ENABLED = (): NextResponse =>
  NextResponse.json({ error: "not_enabled", code: "NOT_ENABLED" }, { status: 409 });

/** Who may place a call from the app. Scoped members stay out, like everywhere they are not let in. */
export const CALLER_ROLES = ["owner", "co_parent"] as const;

/**
 * The client behind a call request: its own entry in authorized_clients. A
 * dodi device is known from its bearer. A parent's browser or app names
 * itself with the x-dodi-device-id header; the entry must be one of this
 * family's active browsers or apps, or the request is refused.
 */
export async function resolveCallClient(
  auth: AuthContext,
  request: Request,
): Promise<{ clientId: string } | NextResponse> {
  if (auth.via === "agent") {
    return NextResponse.json({ error: "Agents do not take part in calls" }, { status: 403 });
  }
  if (auth.via !== "user") {
    const client = auth.deviceId
      ? await getActiveDeviceClient(serviceDb, auth.accountId, auth.deviceId, auth.via)
      : null;
    if (!client) {
      return NextResponse.json({ error: "This device was removed", code: "DEVICE_UNPAIRED" }, { status: 401 });
    }
    return { clientId: client.id };
  }
  const deviceId = request.headers.get(CURRENT_DEVICE_HEADER)?.trim() ?? "";
  const row = deviceId
    ? await auth.db
        .selectFrom("authorized_clients")
        .select("id")
        .where("account_id", "=", auth.accountId)
        .where("device_id", "=", deviceId)
        .where("kind", "in", ["browser", "app"])
        .where("status", "=", "active")
        .executeTakeFirst()
    : undefined;
  if (!row) {
    return NextResponse.json({ error: "Unknown client", code: "UNKNOWN_CLIENT" }, { status: 400 });
  }
  return { clientId: row.id };
}

/** A call together with this client's way into its room; null when no rtc server is configured. */
export function joinCall(call: CallView, clientId: string): CallJoin | null {
  const config = loadRtcConfig();
  if (!config) return null;
  return {
    call,
    rtc: { url: config.url, token: issueRtcToken(config, { room: call.id, identity: clientId }) },
  };
}
