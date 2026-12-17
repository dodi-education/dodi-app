import { describe, expect, it } from "vitest";

import { generateDeviceKeyPairs, generateVaultMasterKey, randomUuid, toBase64Url } from "@dodi/crypto";
import { proveDelivery } from "@dodi/protocol/device-pairing";
import { VaultSession } from "@dodi/vault";

import { DeviceIdSchema, KeyDeliverySchema, TrustEncSchema } from "./device-setup-api";

/** The limits must fit what the app really sends: post-quantum keys are large. */
describe("pairing request shapes", () => {
  const session = new VaultSession(generateVaultMasterKey());
  const kemPublicKey = toBase64Url(generateDeviceKeyPairs().kem.publicKey);
  const deviceId = randomUuid();

  it("accept a real trust record and key delivery", () => {
    const trust = { v: 1, deviceId, kemPublicKey, kidId: randomUuid(), familyProofKey: toBase64Url(new Uint8Array(32)) };
    expect(TrustEncSchema.safeParse(session.encryptJson(trust)).success).toBe(true);
    const { keyId, wrap } = session.wrapFamilyKeyForDevice(kemPublicKey);
    const proof = proveDelivery(new Uint8Array(32), { deviceId, accountId: "a", kidId: "k", keyId, wrap });
    expect(KeyDeliverySchema.safeParse({ key_id: keyId, wrap, proof }).success).toBe(true);
    expect(DeviceIdSchema.safeParse(deviceId).success).toBe(true);
  });

  it("refuse a trust record in readable form", () => {
    expect(TrustEncSchema.safeParse(JSON.stringify({ v: 1 })).success).toBe(false);
  });
});
