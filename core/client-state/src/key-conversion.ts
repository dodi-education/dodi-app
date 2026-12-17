/**
 * Gives every kid and persona a key of its own and moves what exists under it
 * (see @dodi/vault data-keys). Runs in the background after a parent unlocks
 * the vault, once the platform has switched data keys on.
 *
 * The platform hands out values that carry another label, this device opens,
 * re-seals and checks them, and the platform swaps each one only if it did not
 * change meanwhile. Nothing is kept about the progress: the labels tell, so a
 * closed app or a second device just goes on. A value that does not open is
 * left as it is and counted.
 *
 * The same steps replace a key: after a device that held a kid's key was lost,
 * `replaceKidKey` draws new keys for the kid and the personas it uses, hands the
 * kid's other explorers the new one, and moves over what was sealed under the
 * old ones. Remove the lost device first, or it gets the new key too.
 */
import { sha256Digest, utf8ToBytes } from "@dodi/crypto";
import type { Kid, Persona } from "@dodi/types/database";
import type {
  DataKeyKind,
  FieldVault,
  StoredDataKey,
  VaultSession,
} from "@dodi/vault";

import type { ConnectivityStore } from "./connectivity-store";
import { refreshExplorerKeys } from "./device-pairing";
import { jsonInit } from "./flow-error";
import type { KidStore } from "./kid-store";
import type { PlatformApi } from "./platform";
import type { VaultStore } from "./vault-store";

export interface KeyConversionDeps {
  api: Pick<PlatformApi, "request">;
  vault: VaultStore;
  kids: KidStore;
  connectivity: ConnectivityStore;
}

/** `skipped`: values this family's keys do not open (left untouched). */
export type ConversionResult =
  | { status: "done"; skipped: number }
  /** Not switched on, not a parent, offline, or locked: nothing to do here and now. */
  | { status: "not_now" }
  /** Interrupted; the next unlock goes on. */
  | { status: "interrupted" };

export interface KeyConversion {
  /** Create missing keys and move everything under the current ones. Single-flight. */
  run(): Promise<ConversionResult>;
  /**
   * Replace a kid's key and those of the personas its companions use, then
   * move everything over. Rejects when the new keys could not be stored; from
   * then on it is an ordinary (resumable) conversion.
   */
  replaceKidKey(kidId: string): Promise<ConversionResult>;
}

interface Subject {
  kind: DataKeyKind;
  id: string;
}

interface ResealBatch {
  key_id: string;
  values: Array<{ column: string; id: string; value: string }>;
  next: string | null;
}

/** The request was refused for good (not a parent, not switched on). */
class NotAllowedError extends Error {}

export function sha256Hex(text: string): string {
  return Array.from(sha256Digest(utf8ToBytes(text)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createKeyConversion(deps: KeyConversionDeps): KeyConversion {
  const { api, vault } = deps;
  let running: Promise<ConversionResult> | null = null;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await api.request(path, init);
    if (res.status === 403) throw new NotAllowedError();
    if (!res.ok) throw new Error(`${path} failed (${res.status})`);
    return (await res.json()) as T;
  }

  /** Store a new key and use it from here on. False: another device was faster (its key is loaded). */
  async function addKey(session: VaultSession, subject: Subject, replaces?: string): Promise<boolean> {
    const { row } =
      subject.kind === "kid"
        ? session.createDataKey("kid", subject.id)
        : session.createDataKey("persona", subject.id);
    const res = await api.request(
      "/api/vault/data-keys",
      jsonInit("POST", {
        id: row.id,
        key_enc: row.key_enc,
        kind: row.kind,
        subject_id: row.subject_id,
        ...(replaces ? { replaces } : {}),
      }),
    );
    if (res.status === 403) throw new NotAllowedError();
    if (res.status === 409) {
      await vault.getState().refreshDataKeys();
      return false;
    }
    if (!res.ok) throw new Error(`storing a key failed (${res.status})`);
    session.loadDataKeys([row]);
    return true;
  }

  /** Move a subject's values under its current key; resolves how many did not open. */
  async function reseal(session: VaultSession, subject: Subject): Promise<{ moved: number; skipped: number }> {
    let moved = 0;
    let skipped = 0;
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ kind: subject.kind, subject_id: subject.id });
      if (cursor) query.set("cursor", cursor);
      const batch: ResealBatch = await request(`/api/vault/reseal?${query.toString()}`);
      if (batch.key_id !== session.currentKeyId(subject.kind, subject.id)) {
        // Replaced on another device meanwhile: load that key, then go on next time.
        await vault.getState().refreshDataKeys();
        throw new Error("the key changed");
      }
      const target: FieldVault =
        subject.kind === "kid" ? session.forKid(subject.id) : session.forPersona(subject.id);
      const values = batch.values.flatMap(({ column, id, value }) => {
        const next = resealed(session, target, value);
        if (next === null) {
          skipped += 1;
          return [];
        }
        return [{ column, id, previous_sha256: sha256Hex(value), value: next }];
      });
      if (values.length > 0) {
        const { stored } = await request<{ stored: number }>(
          "/api/vault/reseal",
          jsonInit("POST", { kind: subject.kind, subject_id: subject.id, values }),
        );
        moved += stored;
      }
      cursor = batch.next;
    } while (cursor);
    return { moved, skipped };
  }

  /** The personas' keys for the kids that use them, where they are missing. */
  async function grantPersonas(session: VaultSession): Promise<void> {
    const { missing } = await request<{ missing: Array<{ persona_id: string; kid_id: string }> }>(
      "/api/vault/data-key-grants",
    );
    for (const { persona_id, kid_id } of missing) {
      const grant = session.grantPersonaKey(persona_id, kid_id);
      if (grant) await request("/api/vault/data-key-grants", jsonInit("POST", grant));
    }
  }

  async function dropReplacedKeys(): Promise<void> {
    const { keys } = await request<{ keys: StoredDataKey[] }>("/api/vault/data-keys");
    for (const key of keys.filter((k) => !k.is_current)) {
      // 409: something still needs it (a value that did not open).
      await api.request(`/api/vault/data-keys/${key.id}`, { method: "DELETE" });
    }
  }

  async function convertAll(): Promise<ConversionResult> {
    const { session, areDataKeysEnabled } = vault.getState();
    if (!session || !areDataKeysEnabled || !deps.connectivity.getState().isOnline) {
      return { status: "not_now" };
    }
    try {
      const [kids, personas] = await Promise.all([
        request<Kid[]>("/api/kids"),
        request<Persona[]>("/api/personas"),
      ]);
      const subjects: Subject[] = [
        ...personas.filter((p) => p.account_id && !p.is_system_default).map((p) => ({ kind: "persona" as const, id: p.id })),
        ...kids.map((k) => ({ kind: "kid" as const, id: k.id })),
      ];
      for (const subject of subjects) {
        if (!session.currentKeyId(subject.kind, subject.id)) await addKey(session, subject);
      }
      await grantPersonas(session);
      await refreshExplorerKeys(api, session);
      let moved = 0;
      let skipped = 0;
      for (const subject of subjects) {
        const result = await reseal(session, subject);
        moved += result.moved;
        skipped += result.skipped;
      }
      await dropReplacedKeys();
      // Cached rows carry ciphertext too (friend keys, the offline copy).
      if (moved > 0) deps.kids.getState().invalidate();
      return { status: "done", skipped };
    } catch (error) {
      return { status: error instanceof NotAllowedError ? "not_now" : "interrupted" };
    }
  }

  const run = (): Promise<ConversionResult> => {
    running ??= convertAll().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    run,

    async replaceKidKey(kidId) {
      await running;
      const { session } = vault.getState();
      if (!session) throw new Error("Vault is locked");
      const kid = await request<Kid>(`/api/kids/${kidId}`);
      const personaIds = new Set(kid.companions.map((c) => c.persona_id).filter((id) => id !== null));
      const subjects: Subject[] = [
        { kind: "kid", id: kidId },
        ...[...personaIds].map((id) => ({ kind: "persona" as const, id })),
      ];
      for (const subject of subjects) {
        const current = session.currentKeyId(subject.kind, subject.id);
        if (!current) continue; // a built-in persona, or nothing a device could have held
        if (!(await addKey(session, subject, current))) throw new Error("the key changed meanwhile");
      }
      return run();
    },
  };
}

/** The value under the target's key, checked by opening it again; null when it does not open. */
function resealed(session: VaultSession, target: FieldVault, value: string): string | null {
  try {
    const plain = session.decryptField(value);
    if (plain === null) return null;
    const next = target.encryptField(plain);
    return session.decryptField(next) === plain ? next : null;
  } catch {
    if (session.locked) throw new Error("Vault is locked");
    return null;
  }
}

/** Run the conversion in the background once per unlock. */
export function watchKeyConversion(vault: VaultStore, conversion: KeyConversion): () => void {
  return vault.subscribe((state, previous) => {
    const isNewlyReady =
      state.session !== null &&
      state.areDataKeysEnabled &&
      (state.session !== previous.session || !previous.areDataKeysEnabled);
    if (isNewlyReady) void conversion.run();
  });
}
