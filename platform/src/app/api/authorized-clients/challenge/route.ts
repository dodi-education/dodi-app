import { NextResponse } from "next/server";

import { issueChallenge } from "@/lib/device-token";
import { serviceDb } from "@/lib/db";
import { getActivePairedClient, wasDeviceRevoked } from "@/services/authorized-clients";

/** Public: an active device requests a challenge nonce to sign. */
export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => null);
  const deviceId = body?.deviceId;
  if (!deviceId) {
    return NextResponse.json(
      { error: "deviceId is required" },
      { status: 400 },
    );
  }
  const device = await getActivePairedClient(serviceDb, deviceId);
  if (!device && (await wasDeviceRevoked(serviceDb, String(deviceId)))) {
    // A removed device learns it for good here: it forgets the family.
    return NextResponse.json(
      { error: "This device was removed", code: "DEVICE_UNPAIRED" },
      { status: 401 },
    );
  }
  if (!device) {
    return NextResponse.json(
      { error: "Unknown or inactive client" },
      { status: 404 },
    );
  }
  return NextResponse.json({ nonce: issueChallenge(deviceId) });
}
