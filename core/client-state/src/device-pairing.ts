/**
 * Adding a dodi device (globe or explorer) from the parent's app: the parent's
 * half of @dodi/protocol/device-pairing. The screen starts a setup, shows its
 * code and asks `check` every few seconds; when a device shows up, its proof is
 * checked here and the key is handed over.
 *
 * The started setup is kept on this device until it ends, sealed under the
 * family key, so it still completes when the app was closed in between. The
 * Wi-Fi details of an explorer's code are never part of it: the screen that
 * shows the code holds them in memory and forgets them.
 */
import { fromBase64Url, toBase64Url } from "@dodi/crypto";
import {
  PAIRED_DEVICE_KINDS,
  createPairingSecret,
  derivePairingKeys,
  proveDelivery,
  readTrustRecord,
  verifyDevice,
  type DeviceTrustRecord,
  type PairedDeviceKind,
  type PairingKeys,
  type PairingSecret,
} from "@dodi/protocol/device-pairing";
import type { VaultSession } from "@dodi/vault";

import type { AuthorizedClientView } from "./authorized-clients";
import { jsonInit } from "./flow-error";
import type { KeyConversion } from "./key-conversion";
import type { KeyValueStorage, PlatformApi } from "./platform";
import type { VaultStore } from "./vault-store";

/** A started setup. `secret` is in the code and nowhere else. */
export interface DeviceSetupHandle {
  id: string;
  accountId: string;
  kidId: string;
  secret: PairingSecret;
  /** ISO time after which the code is dead. */
  expiresAt: string;
}

export type StartError =
  | "vault_locked"
  | "rate_limited"
  /** The kid's data is still moving under its own key: try again in a moment. */
  | "kid_not_ready"
  | "failed";

export type SetupProgress =
  | "waiting"
  | "connected"
  /** A device showed up that can't have read this code (mistyped, or not yours). The code is dead. */
  | "wrong_code"
  | "expired"
  | "failed";

export interface DevicePairing {
  /** Which devices can be added; [] when none (or it can't be loaded). */
  loadKinds(): Promise<PairedDeviceKind[]>;
  start(input: { kind: PairedDeviceKind; kidId: string }): Promise<DeviceSetupHandle | { error: StartError }>;
  /** One step: look whether a device showed up, and connect it. Safe to call again and again. */
  check(setup: DeviceSetupHandle): Promise<SetupProgress>;
  cancel(setup: DeviceSetupHandle): Promise<void>;
  /** Go on with a setup this app started before it was closed, until it ends. */
  resume(): Promise<SetupProgress | null>;
}

export interface DevicePairingDeps {
  api: Pick<PlatformApi, "request">;
  vault: VaultStore;
  keyConversion: KeyConversion;
  preferences: KeyValueStorage;
  /** Injectable for tests. */
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export const SETUP_POLL_MS = 2000;
const STORAGE_KEY = "dodi-device-setup";
const LOOKUP_ATTEMPTS = 4;

interface RedeemedDevice {
  device_id: string;
  kem_public_key: string;
  sign_public_key: string;
  kem_key_signature: string;
  proof: string;
}

const codeOf = async (res: Response): Promise<string | undefined> =>
  ((await res.json().catch(() => null)) as { code?: string } | null)?.code;

export function createDevicePairing(deps: DevicePairingDeps): DevicePairing {
  const { api, vault, preferences } = deps;
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Deriving a globe's keys takes a moment (Argon2id): once per setup. */
  const keysOf = new Map<string, Promise<PairingKeys>>();
  const checking = new Map<string, Promise<SetupProgress>>();

  const remember = (session: VaultSession, setup: DeviceSetupHandle): void =>
    preferences.setItem(STORAGE_KEY, session.encryptJson(setup));
  const forget = (setup: DeviceSetupHandle): void => {
    keysOf.delete(setup.id);
    preferences.setItem(STORAGE_KEY, "");
  };

  function pairingKeys(setup: DeviceSetupHandle): Promise<PairingKeys> {
    let keys = keysOf.get(setup.id);
    if (!keys) {
      keys = derivePairingKeys(setup.secret);
      keysOf.set(setup.id, keys);
    }
    return keys;
  }

  async function post(input: { kind: PairedDeviceKind; kidId: string }): Promise<DeviceSetupHandle | { error: StartError }> {
    for (let attempt = 0; attempt < LOOKUP_ATTEMPTS; attempt++) {
      const secret = createPairingSecret(input.kind);
      const res = await api.request(
        "/api/device-setups",
        jsonInit("POST", { kind: input.kind, kid_id: input.kidId, lookup_id: secret.lookupId }),
      );
      if (res.ok) {
        const created = (await res.json()) as { id: string; expires_at: string; account_id: string };
        return {
          id: created.id,
          accountId: created.account_id,
          kidId: input.kidId,
          secret,
          expiresAt: created.expires_at,
        };
      }
      if (res.status === 429) return { error: "rate_limited" };
      const code = await codeOf(res);
      if (code === "KID_NOT_READY") return { error: "kid_not_ready" };
      if (code !== "LOOKUP_TAKEN") return { error: "failed" };
    }
    return { error: "failed" };
  }

  async function connect(
    session: VaultSession,
    setup: DeviceSetupHandle,
    device: RedeemedDevice,
  ): Promise<SetupProgress> {
    const keys = await pairingKeys(setup);
    const identity = {
      deviceId: device.device_id,
      kemPublicKey: device.kem_public_key,
      signPublicKey: device.sign_public_key,
      kemKeySignature: device.kem_key_signature,
    };
    if (!verifyDevice(keys, setup.secret, identity, device.proof)) {
      await cancel(setup);
      return "wrong_code";
    }
    const trust: DeviceTrustRecord = {
      v: 1,
      deviceId: identity.deviceId,
      kemPublicKey: identity.kemPublicKey,
      kidId: setup.kidId,
      familyProofKey: toBase64Url(keys.family),
    };
    const res = await api.request(
      `/api/device-setups/${setup.id}/complete`,
      jsonInit("POST", {
        device_id: identity.deviceId,
        delivery: deliveryFor(session, trust, setup.accountId, setup.secret.kind),
        trust_enc: session.encryptJson(trust),
      }),
    );
    if (res.ok) {
      forget(setup);
      return "connected";
    }
    if ((await codeOf(res)) === "KEY_OUTDATED") {
      // The kid's key was replaced a moment ago: load it, the next check goes on.
      await vault.getState().refreshDataKeys();
      return "waiting";
    }
    forget(setup);
    return "failed";
  }

  async function checkOnce(setup: DeviceSetupHandle): Promise<SetupProgress> {
    const session = vault.getState().session;
    if (!session) return "waiting";
    try {
      const res = await api.request(`/api/device-setups/${setup.id}`);
      if (res.status === 404) {
        forget(setup);
        return "expired";
      }
      if (!res.ok) return "waiting";
      const state = (await res.json()) as { status: string; device: RedeemedDevice | null };
      if (state.status === "completed") {
        forget(setup);
        return "connected";
      }
      return state.device ? await connect(session, setup, state.device) : "waiting";
    } catch {
      // No connection right now; the code's own expiry ends the waiting.
      return "waiting";
    }
  }

  async function check(setup: DeviceSetupHandle): Promise<SetupProgress> {
    let running = checking.get(setup.id);
    if (!running) {
      running = checkOnce(setup).finally(() => checking.delete(setup.id));
      checking.set(setup.id, running);
    }
    return running;
  }

  async function cancel(setup: DeviceSetupHandle): Promise<void> {
    forget(setup);
    await api.request(`/api/device-setups/${setup.id}`, { method: "DELETE" }).catch(() => {});
  }

  return {
    async loadKinds() {
      try {
        const res = await api.request("/api/device-setups");
        if (!res.ok) return [];
        const { kinds } = (await res.json()) as { kinds: string[] };
        return PAIRED_DEVICE_KINDS.filter((kind) => kinds.includes(kind));
      } catch {
        return [];
      }
    },

    async start(input) {
      const session = vault.getState().session;
      if (!session) return { error: "vault_locked" };
      try {
        let started = await post(input);
        if ("error" in started && started.error === "kid_not_ready") {
          // An explorer opens nothing but the kid's own key: finish moving over first.
          await deps.keyConversion.run();
          started = await post(input);
        }
        if (!("error" in started)) {
          remember(session, started);
          void pairingKeys(started); // ready by the time the device shows up
        }
        return started;
      } catch {
        return { error: "failed" };
      }
    },

    check,
    cancel,

    async resume() {
      const session = vault.getState().session;
      const stored = preferences.getItem(STORAGE_KEY);
      if (!session || !stored) return null;
      let setup: DeviceSetupHandle | null = null;
      try {
        setup = session.decryptJson<DeviceSetupHandle>(stored);
      } catch {
        // Another family's, or broken: nothing to go on with.
      }
      if (!setup || Date.parse(setup.expiresAt) <= now()) {
        preferences.setItem(STORAGE_KEY, "");
        return null;
      }
      while (Date.parse(setup.expiresAt) > now() && vault.getState().session === session) {
        const progress = await check(setup);
        if (progress !== "waiting") return progress;
        await wait(SETUP_POLL_MS);
      }
      return "expired";
    },
  };
}

/** The key a device gets, wrapped to the key the family verified, with the family's proof. */
function deliveryFor(session: VaultSession, trust: DeviceTrustRecord, accountId: string, kind: PairedDeviceKind): object {
  const { keyId, wrap } =
    kind === "explorer"
      ? session.wrapKidKeyForDevice(trust.kidId, trust.kemPublicKey)
      : session.wrapFamilyKeyForDevice(trust.kemPublicKey);
  return {
    key_id: keyId,
    wrap,
    proof: proveDelivery(fromBase64Url(trust.familyProofKey), {
      deviceId: trust.deviceId,
      accountId,
      kidId: trust.kidId,
      keyId,
      wrap,
    }),
  };
}

/**
 * Hand every explorer its kid's current key where it still has an older one
 * (the key was replaced after another device was lost). The key goes to the
 * public key this family verified when pairing, not to whichever the platform
 * lists.
 */
export async function refreshExplorerKeys(
  api: Pick<PlatformApi, "request">,
  session: VaultSession,
): Promise<void> {
  const res = await api.request("/api/authorized-clients");
  if (!res.ok) throw new Error(`loading devices failed (${res.status})`);
  const { clients, account_id } = (await res.json()) as { clients: AuthorizedClientView[]; account_id: string };
  for (const client of clients) {
    if (client.kind !== "explorer" || client.status !== "active" || !client.device_id) continue;
    const trust = openTrust(session, client);
    if (!trust || client.kid_key_id === session.currentKeyId("kid", trust.kidId)) continue;
    const put = await api.request(`/api/authorized-clients/${client.id}/kid-key`, {
      ...jsonInit("PATCH", deliveryFor(session, trust, account_id, "explorer")),
      method: "PUT",
    });
    if (!put.ok) throw new Error(`handing over a key failed (${put.status})`);
  }
}

function openTrust(session: VaultSession, client: AuthorizedClientView): DeviceTrustRecord | null {
  try {
    return readTrustRecord(session.decryptJson<unknown>(client.trust_enc), client.device_id ?? "");
  } catch {
    return null;
  }
}

/** After each unlock, finish a setup that was still open when the app closed. */
export function watchDeviceSetup(vault: VaultStore, pairing: DevicePairing): () => void {
  return vault.subscribe((state, previous) => {
    if (state.session && state.session !== previous.session) void pairing.resume();
  });
}
