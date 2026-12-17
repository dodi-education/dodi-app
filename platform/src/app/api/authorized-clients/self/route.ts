import { NextResponse } from "next/server";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getDeviceSelf, revokeOwnDevice } from "@/services/authorized-clients";

/**
 * An agent or dodi device: what this connection is. An agent gets its grant
 * (`dodi whoami`), a device its kids and, for an explorer, its kid's key (a new
 * one after the parent replaced it).
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAuth(request, { agentScope: "any", device: "any" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user" || !auth.deviceId) {
    return NextResponse.json(
      { error: "Only a device connection has a self" },
      { status: 400 },
    );
  }
  if (auth.via !== "agent") {
    return NextResponse.json(
      await getDeviceSelf(auth.db, auth.accountId, auth.deviceId, auth.kidIds ?? []),
    );
  }
  const [client, account] = await Promise.all([
    auth.db
      .selectFrom("authorized_clients")
      .select([
        "id",
        "name",
        "scopes",
        "expires_at",
        "enrolled_at",
        "provider_keys_set_at",
      ])
      .where("device_id", "=", auth.deviceId)
      .where("account_id", "=", auth.accountId)
      .executeTakeFirst(),
    auth.db
      .selectFrom("accounts")
      .select("language")
      .where("id", "=", auth.accountId)
      .executeTakeFirst(),
  ]);
  // The parent's UI language: what the agent writes into the studio thread in.
  return NextResponse.json({
    client: client ?? null,
    language: account?.language ?? "en",
  });
}

/**
 * An agent (`dodi logout`) or dodi device disconnects itself. The same
 * one-step revoke a parent does: the vault wrap goes first, so the keys left
 * on the machine stop working.
 */
export async function DELETE(request: Request): Promise<Response> {
  const auth = await requireAuth(request, { agentScope: "any", device: "any" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user" || !auth.deviceId) {
    return NextResponse.json(
      { error: "Only a device connection can disconnect itself" },
      { status: 400 },
    );
  }
  try {
    await revokeOwnDevice(auth.db, serviceDb, auth.accountId, auth.deviceId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverErrorResponse(
      e,
      "Failed to disconnect",
      "api/authorized-clients/self#DELETE",
      {
        accountId: auth.accountId,
      },
    );
  }
}
