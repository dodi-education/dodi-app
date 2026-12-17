/**
 * POST /api/device-setups/status (public): the device that redeemed a code asks
 * whether the app has answered. The key inside the answer is wrapped to the
 * device, so nobody else has a use for it.
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { DeviceIdSchema, LookupIdSchema, validationError } from "@/lib/device-setup-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { createIpRateLimit } from "@/lib/ip-rate-limit";
import { deviceSetupStatus } from "@/services/device-setups";

/** Polled every two seconds for at most ten minutes, by a few devices behind one address. */
const isAllowed = createIpRateLimit({ limit: 1500, windowMs: 10 * 60_000 });

const StatusSchema = z.object({ lookup_id: LookupIdSchema, device_id: DeviceIdSchema });

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAllowed(request)) {
    return NextResponse.json({ error: "Too many attempts, try again later" }, { status: 429 });
  }
  const parsed = StatusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    return NextResponse.json(
      await deviceSetupStatus(serviceDb, {
        lookupId: parsed.data.lookup_id,
        deviceId: parsed.data.device_id,
      }),
    );
  } catch (error) {
    return serverErrorResponse(error, "Failed to load", "api/device-setups/status#POST", { expose: false });
  }
}
