/**
 * What the hub keeps on disk, in one directory only its user can read: who this
 * device is, what it got when it was paired, and turns not yet saved. Erased
 * when a parent removes the device.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { DeviceStorage } from "@dodi/client-state/platform";
import type { KemWrappedKey } from "@dodi/crypto";

/** The device's identity: both key pairs are rebuilt from the seed. */
export interface StoredIdentity {
  deviceId: string;
  /** base64url, 32 bytes. */
  seed: string;
}

/** A code was redeemed and the parent's app has not answered yet. */
export interface PendingPairing extends StoredIdentity {
  lookupId: string;
  familyProofKey: string;
  expiresAt: string;
}

export interface StoredPairing extends StoredIdentity {
  accountId: string;
  /** The kid chosen when pairing. */
  kidId: string;
  familyProofKey: string;
  /**
   * The family's key, wrapped to this device, with the family's proof. Always
   * opened from here: a wrap fetched from the platform could be anyone's.
   */
  delivery: { keyId: string; wrap: KemWrappedKey; proof: string };
}

export interface HubFile {
  v: 1;
  pending?: PendingPairing;
  pairing?: StoredPairing;
  /** The kid dodi talks to, when a parent allowed several. */
  activeKidId?: string;
}

export interface HubStore {
  read(): HubFile;
  update(change: Partial<Omit<HubFile, "v">>): void;
  /** Forget the family: keys, pairing and unsaved turns. */
  erase(): void;
  /** Turns waiting to be saved (createTranscriptSync's outbox). */
  outbox: DeviceStorage;
}

export function createHubStore(dir: string): HubStore {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const hubPath = path.join(dir, "hub.json");
  const outboxPath = path.join(dir, "outbox.json");

  /** Whole file or nothing, even if the power goes. */
  const write = (file: string, value: unknown): void => {
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flush: true });
    renameSync(temp, file);
  };
  const load = <T>(file: string): T | null => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
      return null;
    }
  };

  const stored = load<HubFile>(hubPath);
  let hub: HubFile = stored?.v === 1 ? stored : { v: 1 };
  let outbox = load<Record<string, string>>(outboxPath) ?? {};

  return {
    read: () => hub,
    update(change) {
      hub = { ...hub, ...change };
      write(hubPath, hub);
    },
    erase() {
      hub = { v: 1 };
      outbox = {};
      rmSync(hubPath, { force: true });
      rmSync(outboxPath, { force: true });
    },
    outbox: {
      getItem: (key) => outbox[key] ?? null,
      setItem(key, value) {
        outbox = { ...outbox, [key]: value };
        write(outboxPath, outbox);
      },
      removeItem(key) {
        if (!(key in outbox)) return;
        const { [key]: _gone, ...rest } = outbox;
        outbox = rest;
        write(outboxPath, outbox);
      },
    },
  };
}
