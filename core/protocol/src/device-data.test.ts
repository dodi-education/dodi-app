import { describe, expect, it } from "vitest";

import {
  decryptField,
  deriveDeviceKeyPairsFromSeed,
  encryptField,
  fromBase64Url,
  toBase64Url,
  unwrapKeyWithDevice,
  utf8ToBytes,
  verify,
  type KemWrappedKey,
} from "@dodi/crypto";
import { VaultSession } from "@dodi/vault";

import vectors from "../test-vectors/device-data.json";

import { verifyDeviceKeys } from "./agent-key";

/**
 * The vectors other implementations test against (docs/device-protocol.md).
 * If one of these fails, devices in families' homes can no longer read their
 * kid's data: change the format's version, never the vectors.
 */
const { identity, challenge, kidKey, fields, personaGrant, notReadable } = vectors;
const device = deriveDeviceKeyPairsFromSeed(fromBase64Url(identity.seed));
const key = fromBase64Url(kidKey.key);

describe("device data vectors", () => {
  it("identity and challenge", () => {
    expect(toBase64Url(device.kem.publicKey)).toBe(identity.kemPublicKey);
    expect(toBase64Url(device.sign.publicKey)).toBe(identity.signPublicKey);
    expect(verifyDeviceKeys({ ...identity, signature: identity.kemKeySignature })).toBe(true);
    expect(
      verify(device.sign.publicKey, utf8ToBytes(challenge.nonce), fromBase64Url(challenge.signature)),
    ).toBe(true);
  });

  it("the wrapped key opens with the device's key alone", () => {
    expect(toBase64Url(unwrapKeyWithDevice(device.kem.secretKey, kidKey.wrap as KemWrappedKey))).toBe(kidKey.key);
  });

  it("sealed fields", () => {
    for (const { keyId, sealed, plaintext } of fields) {
      expect(decryptField(key, sealed)).toBe(plaintext);
      const again = encryptField(key, plaintext, keyId);
      expect(again.split(":").slice(0, 3)).toEqual(sealed.split(":").slice(0, 3));
      expect(again).toHaveLength(sealed.length);
    }
  });

  it("a persona through its grant, and nothing beyond", () => {
    const session = VaultSession.forKidDevice({ kidId: kidKey.kidId, keyId: kidKey.keyId, key }, [
      {
        key_id: personaGrant.keyId,
        kid_id: kidKey.kidId,
        persona_id: personaGrant.personaId,
        key_enc: personaGrant.keyEnc,
      },
    ]);
    expect(session.decryptField(personaGrant.soul.sealed)).toBe(personaGrant.soul.plaintext);
    for (const { sealed } of notReadable) expect(() => session.decryptField(sealed)).toThrow();
  });

  it("a grant for another persona is not accepted", () => {
    const session = VaultSession.forKidDevice({ kidId: kidKey.kidId, keyId: kidKey.keyId, key }, [
      { key_id: personaGrant.keyId, kid_id: kidKey.kidId, persona_id: kidKey.kidId, key_enc: personaGrant.keyEnc },
    ]);
    expect(() => session.decryptField(personaGrant.soul.sealed)).toThrow();
  });
});
