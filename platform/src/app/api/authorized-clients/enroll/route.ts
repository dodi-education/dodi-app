import { NextResponse } from "next/server";

import { serverErrorResponse } from "@/lib/error-logs";
import { serviceDb } from "@/lib/db";
import { createPendingClient } from "@/services/authorized-clients";

/**
 * Public: an agent (the dodi CLI) enrolls with its public keys and the scopes
 * it asks for, and gets a pairing code to show. Dodi devices pair the other way
 * round (/api/device-setups).
 *
 * `kemKeySignature` binds the KEM key to the signing key the parent compares
 * by fingerprint (verified in the parent's browser before it wraps the vault
 * key).
 */
export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => null);
  const deviceId = body?.deviceId;
  const kemPublicKey = body?.kemPublicKey;
  const signPublicKey = body?.signPublicKey;
  if (!deviceId || !kemPublicKey || !signPublicKey) {
    return NextResponse.json(
      { error: "deviceId, kemPublicKey, signPublicKey are required" },
      { status: 400 },
    );
  }
  const kemKeySignature =
    typeof body?.kemKeySignature === "string" && body.kemKeySignature.length <= 8000
      ? body.kemKeySignature
      : null;
  if (body?.kind !== "agent") {
    return NextResponse.json({ error: "Only agents enroll here" }, { status: 400 });
  }
  if (!kemKeySignature) {
    return NextResponse.json(
      { error: "This dodi CLI is too old to connect. Update it and try again.", code: "CLI_OUTDATED" },
      { status: 400 },
    );
  }
  try {
    const { pairingCode } = await createPendingClient(serviceDb, {
      deviceId,
      kemPublicKey,
      signPublicKey,
      kemKeySignature,
      name: typeof body?.name === "string" ? body.name : null,
      scopes: Array.isArray(body?.scopes) ? body.scopes : [],
    });
    return NextResponse.json({ pairingCode });
  } catch (e) {
    return serverErrorResponse(
      e,
      "Failed to enroll",
      "api/authorized-clients/enroll#POST",
    );
  }
}
