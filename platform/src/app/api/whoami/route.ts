import { NextResponse } from "next/server";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { resolveAuth, unauthorizedResponse } from "@/lib/resolve-auth";
import { getInviteCreditGrant } from "@/services/registration";

/**
 * Who is calling: the family the request acts as (`accountId`), how it
 * authenticated, an agent's scopes, a dodi device's id and kids, and for a person the login and its role in
 * the family. ai.dodi.app introspects parent bearers here.
 *
 * `inviteCreditGrant`: for a person, the dodi AI credit the family received by
 * signing up with an invite code (or null). ai.dodi.app books it into its own
 * ledger, once per redemption id; the platform never calls ai. Read through
 * the service handle (the invite tables have no RLS policy for members),
 * scoped to the resolved account.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const { accountId, via, scopes, userId, role, deviceId, kidIds } = await resolveAuth(request, {
      agentScope: "any",
      device: "any",
    });
    const inviteCreditGrant =
      via === "user" ? await getInviteCreditGrant(serviceDb, accountId) : null;
    return NextResponse.json({
      accountId,
      via,
      scopes: scopes ? [...scopes] : null,
      userId: userId ?? null,
      role: role ?? null,
      inviteCreditGrant,
      ...(kidIds ? { deviceId, kidIds } : {}),
    });
  } catch (error) {
    return (
      unauthorizedResponse(error) ??
      serverErrorResponse(error, "Internal error", "api/whoami#GET", {
        expose: false,
      })
    );
  }
}
