/** POST /api/device-setups/[id]/complete: the app checked the device and hands it its key. */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import {
  DeviceIdSchema,
  KeyDeliverySchema,
  TrustEncSchema,
  deviceSetupErrorResponse,
  validationError,
} from "@/lib/device-setup-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DeviceSetupError, completeDeviceSetup } from "@/services/device-setups";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const CompleteSchema = z.object({
  device_id: DeviceIdSchema,
  delivery: KeyDeliverySchema,
  trust_enc: TrustEncSchema,
});

export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  const parsed = CompleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    const { clientId } = await completeDeviceSetup(serviceDb, {
      accountId: auth.accountId,
      id,
      deviceId: parsed.data.device_id,
      delivery: parsed.data.delivery,
      trustEnc: parsed.data.trust_enc,
    });
    return NextResponse.json({ client_id: clientId }, { status: 201 });
  } catch (error) {
    if (error instanceof DeviceSetupError) return deviceSetupErrorResponse(error);
    return serverErrorResponse(error, "Failed to connect", "api/device-setups/[id]/complete#POST", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
