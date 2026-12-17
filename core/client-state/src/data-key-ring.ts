/**
 * The family's data keys (each kid's and persona's own key) in this device's
 * vault session: loaded on unlock, reloaded when something turns up that they
 * do not open, and kept for offline use (sealed, as the platform returns them).
 *
 * Loading never blocks or fails the unlock: without the list the session still
 * opens what the family key opens, and the first value it cannot open asks for
 * the list again.
 */
import { randomUuid } from "@dodi/crypto";
import type {
  KidVault,
  PersonaVault,
  StoredDataKey,
  VaultSession,
} from "@dodi/vault";
import { UnknownVaultKeyError } from "@dodi/vault/data-keys";

import { awaitSession } from "./await-session";
import type { OfflineCache, PlatformApi } from "./platform";
import type { VaultStore } from "./vault-store";

interface DataKeysResponse {
  keys: StoredDataKey[];
  /** Whether clients create data keys yet (the platform's rollout switch). */
  is_enabled: boolean;
}

/**
 * Load the keys into a session. Resolves whether new kids and personas get a
 * key of their own; false when the platform could not be asked.
 */
export async function loadDataKeyRing(
  deps: { api: Pick<PlatformApi, "request">; offlineCache: OfflineCache },
  session: VaultSession,
): Promise<boolean> {
  try {
    const res = await deps.api.request("/api/vault/data-keys");
    if (!res.ok) throw new Error(`data keys failed (${res.status})`);
    const { keys, is_enabled } = (await res.json()) as DataKeysResponse;
    session.loadDataKeys(keys);
    void cacheKeys(deps.offlineCache, keys);
    return is_enabled;
  } catch {
    const cached = await deps.offlineCache.readDataKeys<StoredDataKey>().catch(() => null);
    if (cached) session.loadDataKeys(cached);
    return false;
  }
}

/** Keys the family no longer has are kept: rows cached on this device may still need them. */
async function cacheKeys(cache: OfflineCache, keys: StoredDataKey[]): Promise<void> {
  const ids = new Set(keys.map((k) => k.id));
  const gone = ((await cache.readDataKeys<StoredDataKey>()) ?? []).filter((k) => !ids.has(k.id));
  await cache.writeDataKeys([...gone.map((k) => ({ ...k, is_current: false })), ...keys]);
}

/**
 * Open something the platform returned. When it is sealed under a key this
 * device does not know (a kid or persona added on another device a moment
 * ago), the keys are reloaded and it is tried once more.
 */
export async function openWithKeys<T>(
  vault: VaultStore,
  open: (session: VaultSession) => T,
): Promise<T> {
  const session = await awaitSession(vault);
  try {
    return open(session);
  } catch (error) {
    if (!(error instanceof UnknownVaultKeyError)) throw error;
    await vault.getState().refreshDataKeys();
    return open(await awaitSession(vault));
  }
}

/** What creating a kid or persona needs: where to seal, what to send, what to do once it is stored. */
export interface NewSubject<V> {
  vault: V;
  /** Goes into the create request: the id the key is bound to, and the key. */
  body: { id?: string; data_key?: { id: string; key_enc: string } };
  /** Call after the platform stored it. */
  adopt: () => void;
}

export function prepareNewSubject(
  state: { session: VaultSession | null; areDataKeysEnabled: boolean },
  kind: "kid",
): NewSubject<KidVault> | null;
export function prepareNewSubject(
  state: { session: VaultSession | null; areDataKeysEnabled: boolean },
  kind: "persona",
): NewSubject<PersonaVault> | null;
/** Null while the vault is locked. */
export function prepareNewSubject(
  { session, areDataKeysEnabled }: { session: VaultSession | null; areDataKeysEnabled: boolean },
  kind: "kid" | "persona",
): NewSubject<KidVault> | NewSubject<PersonaVault> | null {
  if (!session) return null;
  const id = randomUuid();
  if (!areDataKeysEnabled) {
    // Sealed under the family key; the conversion gives it a key later.
    const common = { body: {}, adopt: () => {} };
    return kind === "kid"
      ? { vault: session.forKid(id), ...common }
      : { vault: session.forPersona(id), ...common };
  }
  const created = kind === "kid" ? session.createDataKey("kid", id) : session.createDataKey("persona", id);
  const { row } = created;
  return {
    vault: created.vault,
    body: { id, data_key: { id: row.id, key_enc: row.key_enc } },
    adopt: () => {
      if (!session.locked) session.loadDataKeys([row]);
    },
  } as NewSubject<KidVault> | NewSubject<PersonaVault>;
}
