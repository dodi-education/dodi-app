/**
 * GET  /api/device-setups: which dodi devices can be added.
 * POST /api/device-setups: start adding one (the app drew the code; only its
 *      lookup id comes here).
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { PAIRED_DEVICE_KINDS } from "@dodi/protocol/device-pairing";

import { LookupIdSchema, deviceSetupErrorResponse, validationError } from "@/lib/device-setup-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DeviceSetupError, createDeviceSetup, enabledDeviceKinds } from "@/services/device-setups";
import { consumeRateLimit } from "@/services/rate-limits";

const CREATE_LIMIT = { bucket: "device_setup", limit: 30, windowMs: 3_600_000 };

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json({ kinds: await enabledDeviceKinds(serviceDb) });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/device-setups#GET", { accountId: auth.accountId });
  }
}

const CreateSchema = z.object({
  kind: z.enum(PAIRED_DEVICE_KINDS),
  kid_id: z.string().uuid(),
  lookup_id: LookupIdSchema,
});

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  const parsed = CreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  const limit = await consumeRateLimit(serviceDb, { accountId: auth.accountId, ...CREATE_LIMIT });
  if (!limit.allowed) {
    return NextResponse.json({ error: "Too many attempts, try again later" }, { status: 429 });
  }
  try {
    const setup = await createDeviceSetup(serviceDb, {
      accountId: auth.accountId,
      kind: parsed.data.kind,
      kidId: parsed.data.kid_id,
      lookupId: parsed.data.lookup_id,
    });
    return NextResponse.json({ ...setup, account_id: auth.accountId }, { status: 201 });
  } catch (error) {
    if (error instanceof DeviceSetupError) return deviceSetupErrorResponse(error);
    return serverErrorResponse(error, "Failed to start", "api/device-setups#POST", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
