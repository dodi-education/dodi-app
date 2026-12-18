/**
 * Pairing a dodi device (the screen-free explorer, or dodi-bot = `globe`) with
 * a family. The parent's app creates a code, the device redeems it:
 *
 *   app      draws a lookup id and a secret; tells the platform the lookup id
 *   code     explorer: a QR code it scans (with the Wi-Fi it needs to get online)
 *            globe: XXXX-XXXX-XXXX typed on its display
 *   device   makes its ML-KEM and ML-DSA keys and redeems the lookup id with
 *            them and a proof made from the secret
 *   app      checks the proof, wraps the key to the device's KEM key (explorer:
 *            one kid's key, globe: the family's) and adds its own proof
 *   device   checks that proof, then uses the key
 *
 * The platform carries every message but never sees the secret, so it can
 * neither slip in a device of its own nor hand the device a key it knows.
 *
 * The proofs' keys come from the secret. The explorer's has 128 bits. The
 * globe's has 40, so it is stretched with Argon2id: whoever wanted to guess it
 * would have to do so within the code's ten minutes, after that it proves
 * nothing any more.
 *
 * The app's proof key lives on: the app keeps it sealed under the family key
 * (`DeviceTrustRecord`) and signs every later key for this device with it, so
 * the device can tell a key from its family from one the platform made up.
 *
 * Written down for other implementations in docs/device-protocol.md; the test
 * vectors in test-vectors/device-pairing.json pin every byte.
 */
import {
  type KemWrappedKey,
  concatBytes,
  constantTimeEqual,
  deriveKey,
  deriveKeyFromPassword,
  fromBase64Url,
  bytesToUtf8,
  generateSocialId,
  hmacSha256,
  randomBytes,
  sha256Digest,
  toBase64Url,
  utf8ToBytes,
} from "@dodi/crypto";

import { verifyDeviceKeys } from "./agent-key";

export const PAIRED_DEVICE_KINDS = ["globe", "explorer"] as const;
export type PairedDeviceKind = (typeof PAIRED_DEVICE_KINDS)[number];

/** How long a code can be redeemed and completed. */
export const DEVICE_SETUP_TTL_MS = 10 * 60 * 1000;

// ----- The code ---------------------------------------------------------------

export interface PairingSecret {
  kind: PairedDeviceKind;
  /** Names the setup; the platform knows it. */
  lookupId: string;
  /** Never leaves the app except inside the code. Explorer: base64url; globe: 8 characters. */
  secret: string;
}

export interface WifiNetwork {
  ssid: string;
  /** "" for an open network. */
  password: string;
}

const LOOKUP_BYTES = 10;
const SECRET_BYTES = 16;
const GLOBE_LOOKUP_LENGTH = 4;
const GLOBE_CODE_LENGTH = 12;

export function createPairingSecret(kind: PairedDeviceKind): PairingSecret {
  if (kind === "globe") {
    const code = generateSocialId(GLOBE_CODE_LENGTH);
    return {
      kind,
      lookupId: code.slice(0, GLOBE_LOOKUP_LENGTH),
      secret: code.slice(GLOBE_LOOKUP_LENGTH),
    };
  }
  return {
    kind,
    lookupId: toBase64Url(randomBytes(LOOKUP_BYTES)),
    secret: toBase64Url(randomBytes(SECRET_BYTES)),
  };
}

/** The code a parent types on the globe: XXXX-XXXX-XXXX. */
export function formatGlobeCode({ lookupId, secret }: PairingSecret): string {
  return (lookupId + secret).replace(/(.{4})(?=.)/g, "$1-");
}

/** A typed globe code, forgiving about case, spaces and dashes; null when it can't be one. */
export function parseGlobeCode(typed: string): PairingSecret | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[A-HJKMNP-Z1-9]{12}$/.test(code)) return null;
  return {
    kind: "globe",
    lookupId: code.slice(0, GLOBE_LOOKUP_LENGTH),
    secret: code.slice(GLOBE_LOOKUP_LENGTH),
  };
}

/**
 * QR codes an explorer understands: `dodi1:<type>:<fields…>`, text fields as
 * base64url. Types: `e` set up an explorer, `w` add a Wi-Fi network, `g`
 * reserved for games.
 */
const QR_PREFIX = "dodi1";

/** WPA limits: a longer name or password can't belong to a network. */
export const WIFI_SSID_MAX_BYTES = 32;
export const WIFI_PASSWORD_MAX_BYTES = 63;

export function isValidWifi({ ssid, password }: WifiNetwork): boolean {
  const name = utf8ToBytes(ssid).length;
  const pass = utf8ToBytes(password).length;
  return name >= 1 && name <= WIFI_SSID_MAX_BYTES && (pass === 0 || (pass >= 8 && pass <= WIFI_PASSWORD_MAX_BYTES));
}

const text = (value: string): string => toBase64Url(utf8ToBytes(value));

/** The explorer's setup code. Holds the Wi-Fi password in readable form: show it, never store it. */
export function formatExplorerQr(setup: PairingSecret, wifi: WifiNetwork): string {
  return [QR_PREFIX, "e", setup.lookupId, setup.secret, text(wifi.ssid), text(wifi.password)].join(":");
}

/** Only adds a network to an explorer, whoever it belongs to. */
export function formatWifiQr(wifi: WifiNetwork): string {
  return [QR_PREFIX, "w", text(wifi.ssid), text(wifi.password)].join(":");
}

export type DeviceQr =
  | { type: "setup"; setup: PairingSecret; wifi: WifiNetwork }
  | { type: "wifi"; wifi: WifiNetwork };

/** What a scanned code says; null for anything that isn't a known dodi code. */
export function parseDeviceQr(scanned: string): DeviceQr | null {
  const [prefix, type, ...fields] = scanned.split(":");
  if (prefix !== QR_PREFIX) return null;
  try {
    if (type === "e" && fields.length === 4) {
      const [lookupId, secret, ssid, password] = fields;
      if (fromBase64Url(lookupId).length !== LOOKUP_BYTES || fromBase64Url(secret).length !== SECRET_BYTES) return null;
      const wifi = readWifi(ssid, password);
      return wifi && { type: "setup", setup: { kind: "explorer", lookupId, secret }, wifi };
    }
    if (type === "w" && fields.length === 2) {
      const wifi = readWifi(fields[0], fields[1]);
      return wifi && { type: "wifi", wifi };
    }
  } catch {
    // Not base64url: not one of ours.
  }
  return null;
}

function readWifi(ssid: string, password: string): WifiNetwork | null {
  const wifi = { ssid: bytesToUtf8(fromBase64Url(ssid)), password: bytesToUtf8(fromBase64Url(password)) };
  return isValidWifi(wifi) ? wifi : null;
}

// ----- Proofs -------------------------------------------------------------------

/** The two proof keys both sides derive from the secret. */
export interface PairingKeys {
  /** The device proves with it that it read the code. */
  device: Uint8Array;
  /** The family proves with it that a key comes from them. */
  family: Uint8Array;
}

export async function derivePairingKeys({ kind, lookupId, secret }: PairingSecret): Promise<PairingKeys> {
  const root =
    kind === "explorer"
      ? fromBase64Url(secret)
      : await deriveKeyFromPassword(secret, sha256Digest(utf8ToBytes(`dodi/pairing/salt/v1:${lookupId}`)).slice(0, 16));
  return {
    device: deriveKey(root, "dodi/pairing/device/v1"),
    family: deriveKey(root, "dodi/pairing/family/v1"),
  };
}

/** Each part preceded by its length, so no two lists of parts give the same bytes. */
function encodeParts(label: string, parts: readonly string[]): Uint8Array {
  const out: Uint8Array[] = [];
  for (const part of [label, ...parts]) {
    const bytes = utf8ToBytes(part);
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, bytes.length);
    out.push(length, bytes);
  }
  return concatBytes(...out);
}

/** What a device sends when it redeems a code (all keys base64url). */
export interface DeviceIdentity {
  deviceId: string;
  kemPublicKey: string;
  signPublicKey: string;
  /** The signing key's signature over the device id and KEM key (signDeviceKeys). */
  kemKeySignature: string;
}

function deviceMessage(setup: Pick<PairingSecret, "kind" | "lookupId">, device: DeviceIdentity): Uint8Array {
  return encodeParts("dodi/pairing/device-proof/v1", [
    setup.kind,
    setup.lookupId,
    device.deviceId,
    device.kemPublicKey,
    device.signPublicKey,
    device.kemKeySignature,
  ]);
}

/** The device's proof that it read the code, over exactly these keys. */
export function proveDevice(keys: PairingKeys, setup: PairingSecret, device: DeviceIdentity): string {
  return toBase64Url(hmacSha256(keys.device, deviceMessage(setup, device)));
}

/** Whether these keys come from the device that read the code. */
export function verifyDevice(
  keys: PairingKeys,
  setup: PairingSecret,
  device: DeviceIdentity,
  proof: string,
): boolean {
  return (
    isMac(keys.device, deviceMessage(setup, device), proof) &&
    verifyDeviceKeys({ ...device, signature: device.kemKeySignature })
  );
}

/** A key handed to a device: an explorer gets one kid's, a globe the family's. */
export interface DeviceKeyDelivery {
  deviceId: string;
  accountId: string;
  /** The kid the device is set up for. */
  kidId: string;
  /** The label of the wrapped key: the kid's data key, or `k1`. */
  keyId: string;
  wrap: KemWrappedKey;
}

function deliveryMessage(d: DeviceKeyDelivery): Uint8Array {
  return encodeParts("dodi/pairing/key-proof/v1", [
    d.deviceId,
    d.accountId,
    d.kidId,
    d.keyId,
    d.wrap.kemCiphertext,
    d.wrap.nonce,
    d.wrap.ciphertext,
  ]);
}

/** The family's proof that a key for this device comes from them. */
export function proveDelivery(familyProofKey: Uint8Array, delivery: DeviceKeyDelivery): string {
  return toBase64Url(hmacSha256(familyProofKey, deliveryMessage(delivery)));
}

export function verifyDelivery(familyProofKey: Uint8Array, delivery: DeviceKeyDelivery, proof: string): boolean {
  return isMac(familyProofKey, deliveryMessage(delivery), proof);
}

function isMac(key: Uint8Array, message: Uint8Array, proof: string): boolean {
  try {
    return constantTimeEqual(hmacSha256(key, message), fromBase64Url(proof));
  } catch {
    return false;
  }
}

// ----- What the family remembers ----------------------------------------------------

/**
 * Sealed under the family key and stored with the device. The platform lists a
 * device's public key; this says which one the parent's app verified.
 */
export interface DeviceTrustRecord {
  v: 1;
  deviceId: string;
  kemPublicKey: string;
  kidId: string;
  /** PairingKeys.family, base64url. */
  familyProofKey: string;
}

/** An opened record; null unless it is about exactly this device. */
export function readTrustRecord(raw: unknown, deviceId: string): DeviceTrustRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Partial<DeviceTrustRecord>;
  return r.v === 1 &&
    r.deviceId === deviceId &&
    typeof r.kemPublicKey === "string" &&
    typeof r.kidId === "string" &&
    typeof r.familyProofKey === "string"
    ? (r as DeviceTrustRecord)
    : null;
}
