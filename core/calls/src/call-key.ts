/**
 * The key of one call. The caller makes it, seals it for the other end and
 * hands the sealed value to the platform with the call; the platform can open
 * neither. See `@dodi/protocol/calls` for the format both ends agree on.
 *
 * The key is 32 random bytes. What travels and what the rtc library gets is
 * its base64url text: every LiveKit SDK derives the frame key from a text the
 * same way, which is what lets a browser and an Orb understand each other.
 */
import { fromBase64Url, generateSymmetricKey, toBase64Url } from "@dodi/crypto";
import { CALL_KEY_BYTES } from "@dodi/protocol/calls";

/** The part of a vault session that seals under the family key. */
export interface CallKeySealer {
  encryptField(plaintext: string): string;
}

/** The part of a vault session that opens what the family key sealed. */
export interface CallKeyOpener {
  decryptField(stored: string): string | null;
}

export interface CallKey {
  /** What both ends pass to the rtc library. Never leaves the device unsealed. */
  sharedKey: string;
  /** `sharedKey` sealed under the family key: the `sealed_call_key` of the call. */
  sealed: string;
}

/** A fresh call key as the text both ends share. */
export function createSharedCallKey(): string {
  const key = generateSymmetricKey();
  if (key.length !== CALL_KEY_BYTES) throw new Error("unexpected call key length");
  return toBase64Url(key);
}

/** A fresh call key, sealed for every device that holds the family key. */
export function createCallKey(session: CallKeySealer): CallKey {
  const sharedKey = createSharedCallKey();
  return { sharedKey, sealed: session.encryptField(sharedKey) };
}

/** The shared key of a call someone else started, or null when it is not one. */
export function openCallKey(session: CallKeyOpener, sealed: string): string | null {
  let sharedKey: string | null;
  try {
    sharedKey = session.decryptField(sealed);
  } catch {
    // Sealed under another key, or tampered with.
    return null;
  }
  if (sharedKey === null || !isSharedCallKey(sharedKey)) return null;
  return sharedKey;
}

function isSharedCallKey(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    return fromBase64Url(value).length === CALL_KEY_BYTES;
  } catch {
    return false;
  }
}
