import { describe, expect, it } from "vitest";

import { fromBase64Url, generateVaultMasterKey } from "@dodi/crypto";
import { CALL_KEY_BYTES, SealedCallKeySchema } from "@dodi/protocol/calls";
import { VaultSession } from "@dodi/vault";

import { createCallKey, createSharedCallKey, openCallKey } from "./call-key";

describe("a call key", () => {
  it("is 32 random bytes as base64url text", () => {
    const a = createSharedCallKey();
    const b = createSharedCallKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fromBase64Url(a)).toHaveLength(CALL_KEY_BYTES);
  });

  it("is sealed under the family key in the form the platform accepts", () => {
    const vault = new VaultSession(generateVaultMasterKey());
    const key = createCallKey(vault);
    expect(key.sealed.startsWith("enc:v1:k1:")).toBe(true);
    expect(SealedCallKeySchema.safeParse(key.sealed).success).toBe(true);
    expect(key.sealed).not.toContain(key.sharedKey);
    expect(openCallKey(vault, key.sealed)).toBe(key.sharedKey);
  });

  it("opens only with the family's key, and only when it is a call key", () => {
    const vault = new VaultSession(generateVaultMasterKey());
    const other = new VaultSession(generateVaultMasterKey());
    expect(openCallKey(other, createCallKey(vault).sealed)).toBeNull();
    expect(openCallKey(vault, vault.encryptField("not a key"))).toBeNull();
    expect(openCallKey(vault, vault.encryptField("c2hvcnQ"))).toBeNull();
    expect(openCallKey(vault, "plain")).toBeNull();
  });
});
