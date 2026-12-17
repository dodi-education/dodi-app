import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { KemWrappedKeySchema } from "@dodi/protocol/schemas";

import type { DeviceSetupError } from "@/services/device-setups";

/** Wire shapes of pairing. The server checks form only; the proofs are for the two ends. */
export const LookupIdSchema = z.string().regex(/^[A-Za-z0-9_-]{4,20}$/);
export const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9-]{16,64}$/);
export const ProofSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const KeyDeliverySchema = z.object({
  key_id: z.string().min(2).max(60),
  wrap: KemWrappedKeySchema,
  proof: ProofSchema,
});

/** A sealed DeviceTrustRecord: it holds an ML-KEM public key, so it is larger than a sealed data key. */
export const TrustEncSchema = z.string().startsWith("enc:v1:k1:").max(8000);

const STATUS: Record<DeviceSetupError["code"], number> = {
  not_found: 404,
  not_enabled: 409,
  kid_not_ready: 409,
  lookup_taken: 409,
  code_used: 409,
  expired: 410,
  key_outdated: 409,
};

export function deviceSetupErrorResponse(error: DeviceSetupError): NextResponse {
  return NextResponse.json(
    { error: error.code, code: error.code.toUpperCase() },
    { status: STATUS[error.code] },
  );
}

export function validationError(issues: unknown): NextResponse {
  return NextResponse.json({ error: "Validation failed", issues }, { status: 400 });
}
