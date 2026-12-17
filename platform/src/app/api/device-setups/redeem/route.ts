/**
 * POST /api/device-setups/redeem (public): a device that read a code sends its
 * public keys and the proof made from the code's secret. Then it polls
 * /api/device-setups/status.
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { PAIRED_DEVICE_KINDS } from "@dodi/protocol/device-pairing";

import {
  DeviceIdSchema,
  LookupIdSchema,
  ProofSchema,
  deviceSetupErrorResponse,
  validationError,
} from "@/lib/device-setup-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { createIpRateLimit } from "@/lib/ip-rate-limit";
import { DeviceSetupError, redeemDeviceSetup } from "@/services/device-setups";

// A robot's lookup id is short. Guessing one only kills a stranger's code (the
// proof would be wrong), but that is annoying enough.
const isAllowed = createIpRateLimit({ limit: 20, windowMs: 10 * 60_000 });

const RedeemSchema = z.object({
  kind: z.enum(PAIRED_DEVICE_KINDS),
  lookup_id: LookupIdSchema,
  device_id: DeviceIdSchema,
  kem_public_key: z.string().min(100).max(4000),
  sign_public_key: z.string().min(100).max(4000),
  kem_key_signature: z.string().min(100).max(8000),
  proof: ProofSchema,
  name: z.string().trim().min(1).max(80).nullable().optional(),
});

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAllowed(request)) {
    return NextResponse.json({ error: "Too many attempts, try again later" }, { status: 429 });
  }
  const parsed = RedeemSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  const d = parsed.data;
  try {
    await redeemDeviceSetup(serviceDb, {
      kind: d.kind,
      lookupId: d.lookup_id,
      deviceId: d.device_id,
      kemPublicKey: d.kem_public_key,
      signPublicKey: d.sign_public_key,
      kemKeySignature: d.kem_key_signature,
      proof: d.proof,
      name: d.name ?? null,
    });
    return NextResponse.json({ status: "waiting" });
  } catch (error) {
    if (error instanceof DeviceSetupError) return deviceSetupErrorResponse(error);
    return serverErrorResponse(error, "Failed to redeem the code", "api/device-setups/redeem#POST", {
      expose: false,
    });
  }
}
