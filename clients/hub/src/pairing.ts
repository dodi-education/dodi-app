/**
 * The device's half of pairing (docs/device-protocol.md, "Pairing"): redeem the
 * code a parent typed, wait for the app's answer, and take the family's key
 * only with the family's proof.
 */
import {
  DEVICE_SEED_LENGTH,
  deriveDeviceKeyPairsFromSeed,
  fromBase64Url,
  randomBytes,
  randomUuid,
  toBase64Url,
  type KemWrappedKey,
} from "@dodi/crypto";
import { signDeviceKeys } from "@dodi/protocol/agent-key";
import {
  DEVICE_SETUP_TTL_MS,
  derivePairingKeys,
  parseRobotCode,
  proveDevice,
  verifyDelivery,
} from "@dodi/protocol/device-pairing";

import { withTimeout } from "./connection";
import type { PendingPairing, StoredPairing } from "./store";

export type PairingErrorCode =
  /** Not a dodi code at all: a typing mistake. */
  | "invalid_code"
  /** The platform doesn't know it (mistyped, or too old). */
  | "unknown_code"
  | "code_used"
  | "expired"
  | "too_many_attempts"
  /** The app refused this device, usually because of a typing mistake in the second half. */
  | "cancelled"
  /** The answer did not come from the family. */
  | "not_trusted"
  | "offline"
  | "failed";

export class PairingError extends Error {
  constructor(readonly code: PairingErrorCode) {
    super(code);
    this.name = "PairingError";
  }
}

const POLL_MS = 2000;
/** The label of the family's key. */
const FAMILY_KEY_ID = "k1";

export interface PairingClientOptions {
  apiUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export interface PairingClient {
  /** Redeem a typed code. The result has to be stored before waiting. */
  redeem(typed: string, name: string): Promise<PendingPairing>;
  /** Wait for the parent's app. Survives lost connections; throws PairingError when it's over. */
  finish(pending: PendingPairing): Promise<StoredPairing>;
}

export function createPairingClient(options: PairingClientOptions): PairingClient {
  const { apiUrl } = options;
  const request = withTimeout(options.fetch ?? fetch);
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const post = (path: string, body: unknown): Promise<Response> =>
    request(`${apiUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return {
    async redeem(typed, name) {
      const secret = parseRobotCode(typed);
      if (!secret) throw new PairingError("invalid_code");
      const seed = randomBytes(DEVICE_SEED_LENGTH);
      const keys = deriveDeviceKeyPairsFromSeed(seed);
      const deviceId = randomUuid();
      const kemPublicKey = toBase64Url(keys.kem.publicKey);
      const identity = {
        deviceId,
        kemPublicKey,
        signPublicKey: toBase64Url(keys.sign.publicKey),
        kemKeySignature: signDeviceKeys(keys.sign.secretKey, deviceId, kemPublicKey),
      };
      const proofKeys = await derivePairingKeys(secret);
      const res = await post("/api/device-setups/redeem", {
        kind: secret.kind,
        lookup_id: secret.lookupId,
        device_id: deviceId,
        kem_public_key: identity.kemPublicKey,
        sign_public_key: identity.signPublicKey,
        kem_key_signature: identity.kemKeySignature,
        proof: proveDevice(proofKeys, secret, identity),
        name,
      }).catch(() => {
        throw new PairingError("offline");
      });
      if (!res.ok) throw new PairingError(REDEEM_ERRORS[res.status] ?? "failed");
      return {
        deviceId,
        seed: toBase64Url(seed),
        lookupId: secret.lookupId,
        familyProofKey: toBase64Url(proofKeys.family),
        expiresAt: new Date(now() + DEVICE_SETUP_TTL_MS).toISOString(),
      };
    },

    async finish(pending) {
      while (now() < Date.parse(pending.expiresAt)) {
        const answer = await post("/api/device-setups/status", {
          lookup_id: pending.lookupId,
          device_id: pending.deviceId,
        })
          .then((res) => (res.ok ? (res.json() as Promise<StatusAnswer>) : null))
          .catch(() => null); // no connection right now: the code lives a while
        if (answer?.status === "cancelled") throw new PairingError("cancelled");
        if (answer?.status === "completed") return accept(pending, answer);
        await wait(POLL_MS);
      }
      throw new PairingError("expired");
    },
  };
}

const REDEEM_ERRORS: Record<number, PairingErrorCode> = {
  404: "unknown_code",
  409: "code_used",
  410: "expired",
  429: "too_many_attempts",
};

type StatusAnswer =
  | { status: "waiting" | "cancelled" }
  | {
      status: "completed";
      account_id: string;
      kid_id: string;
      delivery: { key_id: string; wrap: KemWrappedKey; proof: string };
    };

function accept(pending: PendingPairing, answer: Extract<StatusAnswer, { status: "completed" }>): StoredPairing {
  const { key_id: keyId, wrap, proof } = answer.delivery;
  const isFromFamily = verifyDelivery(
    fromBase64Url(pending.familyProofKey),
    { deviceId: pending.deviceId, accountId: answer.account_id, kidId: answer.kid_id, keyId, wrap },
    proof,
  );
  if (!isFromFamily || keyId !== FAMILY_KEY_ID) throw new PairingError("not_trusted");
  return {
    deviceId: pending.deviceId,
    seed: pending.seed,
    accountId: answer.account_id,
    kidId: answer.kid_id,
    familyProofKey: pending.familyProofKey,
    delivery: { keyId, wrap, proof },
  };
}
