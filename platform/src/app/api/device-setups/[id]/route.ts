/**
 * GET    /api/device-setups/[id]: the parent's app polls: has a device shown up?
 * DELETE /api/device-setups/[id]: give up, or refuse a device whose proof is wrong.
 */
import { NextResponse } from "next/server";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { cancelDeviceSetup, getDeviceSetup } from "@/services/device-setups";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  try {
    const setup = await getDeviceSetup(serviceDb, auth.accountId, id);
    if (!setup || setup.status === "cancelled") {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json({
      status: setup.status,
      expires_at: setup.expires_at,
      device:
        setup.status === "redeemed"
          ? {
              device_id: setup.device_id,
              kem_public_key: setup.kem_public_key,
              sign_public_key: setup.sign_public_key,
              kem_key_signature: setup.kem_key_signature,
              proof: setup.device_proof,
            }
          : null,
    });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/device-setups/[id]#GET", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}

export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  try {
    await cancelDeviceSetup(serviceDb, auth.accountId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverErrorResponse(error, "Failed to cancel", "api/device-setups/[id]#DELETE", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
