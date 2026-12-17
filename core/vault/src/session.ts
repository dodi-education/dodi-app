/**
 * In-memory vault session: the unwrapped Vault Master Key plus the data keys it
 * opens (see data-keys.ts), and field encrypt/decrypt. This is the object the
 * data layer uses to seal personal fields before they leave the browser and to
 * open them after fetching ciphertext. No key is ever persisted in plaintext.
 *
 * Opening picks the key by the value's label. Sealing on the session itself
 * uses the family key (provider keys, games, settings); a kid's data is sealed
 * through `forKid`, a persona through `forPersona`.
 *
 * A session can also hold no family key at all, only one kid's
 * (`forKidDevice`): what a device that gets carried around works with.
 */
import {
  type Argon2Params,
  DEFAULT_KEY_ID,
  type KemWrappedKey,
  type PasswordWrappedKey,
  decryptField,
  encryptField,
  fieldKeyId,
  fromBase64Url,
  generateSymmetricKey,
  isEncryptedField,
  wrapKeyForDevice,
  wrapKeyWithPassword,
} from "@dodi/crypto";

import { addDeviceToVault, type DeviceRegistration } from "./account-keys";
import {
  type DataKeyKind,
  type FieldVault,
  type KidVault,
  type PersonaVault,
  type StoredDataKey,
  type StoredDataKeyGrant,
  UnknownVaultKeyError,
  dataKeyPayload,
  isDataKeyId,
  newDataKeyId,
  readDataKeyPayload,
} from "./data-keys";
import {
  type CreatedInvite,
  createInviteWrap,
  wrapVaultKeyForMember,
} from "./member-keys";
import type { StoredVaultKeys } from "./types";

interface DataKey {
  id: string;
  kind: DataKeyKind;
  subjectId: string;
  key: Uint8Array;
}

const subjectOf = (kind: DataKeyKind, subjectId: string): string => `${kind}:${subjectId}`;

export class VaultSession implements FieldVault {
  #vmk: Uint8Array | null;
  #isLocked = false;
  /** Data keys by label, replaced ones included (they still open old values). */
  readonly #keys = new Map<string, DataKey>();
  /**
   * Called when a value turns up that no key here opens, so the owner of the
   * session can load the keys again. The read still throws.
   */
  onUnknownKey: ((keyId: string) => void) | null = null;
  /** The label new values are sealed under, per kid and persona. */
  readonly #current = new Map<string, string>();

  constructor(vmk: Uint8Array | null) {
    this.#vmk = vmk;
  }

  /**
   * A session that holds one kid's key and the personas granted to it, not the
   * family's. It opens and seals that kid's data; everything else throws.
   */
  static forKidDevice(
    kid: { kidId: string; keyId: string; key: Uint8Array },
    grants: ReadonlyArray<StoredDataKeyGrant & { persona_id: string }> = [],
  ): VaultSession {
    const session = new VaultSession(null);
    session.#add({ id: kid.keyId, kind: "kid", subjectId: kid.kidId, key: kid.key }, true);
    for (const grant of grants) {
      const row = { id: grant.key_id, kind: "persona" as const, subject_id: grant.persona_id };
      const key = session.#openDataKey(row, grant.key_enc);
      if (key) session.#add({ id: row.id, kind: row.kind, subjectId: row.subject_id, key }, true);
    }
    return session;
  }

  get locked(): boolean {
    return this.#isLocked;
  }

  // ----- Data keys ------------------------------------------------------------

  /**
   * Add the family's data keys. Keys already held stay (a replaced one still
   * opens values cached on this device). Resolves the ids that did not open or
   * belong to someone else than the row says; those are left out.
   */
  loadDataKeys(rows: readonly StoredDataKey[]): { rejected: string[] } {
    this.#assertUnlocked();
    const rejected: string[] = [];
    for (const row of rows) {
      const key = this.#openDataKey(row, row.key_enc);
      if (key) this.#add({ id: row.id, kind: row.kind, subjectId: row.subject_id, key }, row.is_current);
      else rejected.push(row.id);
    }
    return { rejected };
  }

  /** The label a kid's or persona's new values get; null while it has no key of its own. */
  currentKeyId(kind: DataKeyKind, subjectId: string): string | null {
    return this.#current.get(subjectOf(kind, subjectId)) ?? null;
  }

  /**
   * Draw a key for a kid or persona: the row to store and a vault that seals
   * under it. The session itself uses it once the row is stored and loaded
   * (`loadDataKeys`), so a failed request leaves nothing behind.
   */
  createDataKey(kind: "kid", subjectId: string): { row: StoredDataKey; vault: KidVault };
  createDataKey(kind: "persona", subjectId: string): { row: StoredDataKey; vault: PersonaVault };
  createDataKey(
    kind: DataKeyKind,
    subjectId: string,
  ): { row: StoredDataKey; vault: KidVault | PersonaVault } {
    const key = generateSymmetricKey();
    const subject = { id: newDataKeyId(kind), kind, subject_id: subjectId };
    return {
      row: { ...subject, key_enc: this.encryptJson(dataKeyPayload(key, subject)), is_current: true },
      vault: this.#subjectVault(kind, subjectId, { id: subject.id, key }),
    };
  }

  /**
   * Seals a kid's data. Until the kid has a key of its own, that is the family
   * key, as before (the platform refuses it once there is one).
   */
  forKid(kidId: string): KidVault {
    return this.#subjectVault("kid", kidId, this.#sealingKey("kid", kidId)) as KidVault;
  }

  /** Seals a persona's document (see {@link forKid}). */
  forPersona(personaId: string): PersonaVault {
    return this.#subjectVault("persona", personaId, this.#sealingKey("persona", personaId)) as PersonaVault;
  }

  /**
   * The persona's key for this kid's devices; null while either has no key of
   * its own (built-in personas never do: they are plaintext).
   */
  grantPersonaKey(personaId: string, kidId: string): StoredDataKeyGrant | null {
    this.#assertUnlocked();
    const keyId = this.currentKeyId("persona", personaId);
    if (!keyId || !this.currentKeyId("kid", kidId)) return null;
    const { key } = this.#keys.get(keyId)!;
    const payload = dataKeyPayload(key, { id: keyId, kind: "persona", subject_id: personaId });
    return { key_id: keyId, kid_id: kidId, key_enc: this.forKid(kidId).encryptJson(payload) };
  }

  /** A kid's current key, wrapped to a device that gets nothing else (an explorer). */
  wrapKidKeyForDevice(kidId: string, kemPublicKey: string): { keyId: string; wrap: KemWrappedKey } {
    this.#assertUnlocked();
    const keyId = this.currentKeyId("kid", kidId);
    // Never fall back to the family key here: that is what the device must not get.
    if (!keyId) throw new Error("This kid has no key of its own yet");
    return { keyId, wrap: wrapKeyForDevice(fromBase64Url(kemPublicKey), this.#keys.get(keyId)!.key) };
  }

  /** The family key, wrapped to a device that works for the whole family (the robot). */
  wrapFamilyKeyForDevice(kemPublicKey: string): { keyId: string; wrap: KemWrappedKey } {
    return { keyId: DEFAULT_KEY_ID, wrap: wrapKeyForDevice(fromBase64Url(kemPublicKey), this.#familyKey()) };
  }

  #openDataKey(
    row: Pick<StoredDataKey, "id" | "kind" | "subject_id">,
    sealed: string,
  ): Uint8Array | null {
    try {
      return readDataKeyPayload(this.decryptJson<unknown>(sealed), row);
    } catch {
      return null;
    }
  }

  #add(key: DataKey, isCurrent: boolean): void {
    if (!this.#keys.has(key.id)) this.#keys.set(key.id, key);
    if (isCurrent) this.#current.set(subjectOf(key.kind, key.subjectId), key.id);
  }

  #sealingKey(kind: DataKeyKind, subjectId: string): { id: string; key: Uint8Array } {
    this.#assertUnlocked();
    const id = this.currentKeyId(kind, subjectId);
    return id ? this.#keys.get(id)! : { id: DEFAULT_KEY_ID, key: this.#familyKey() };
  }

  #subjectVault(
    kind: DataKeyKind,
    subjectId: string,
    { id, key }: { id: string; key: Uint8Array },
  ): KidVault | PersonaVault {
    const seal = (plaintext: string): string => {
      // Locking wipes the key bytes: sealing under them would lose the value.
      this.#assertUnlocked();
      return encryptField(key, plaintext, id);
    };
    return {
      kind,
      subjectId,
      encryptField: seal,
      encryptJson: (value) => seal(JSON.stringify(value)),
      decryptField: (stored) => this.decryptField(stored),
      decryptJson: <T>(stored: string | null | undefined) => this.decryptJson<T>(stored),
    } as KidVault | PersonaVault;
  }

  // ----- Fields ---------------------------------------------------------------

  #assertUnlocked(): void {
    if (this.#isLocked) throw new Error("Vault is locked");
  }

  #familyKey(): Uint8Array {
    this.#assertUnlocked();
    if (!this.#vmk) throw new Error("This device does not hold the family key");
    return this.#vmk;
  }

  /** Encrypt a string field under the family key into the versioned `enc:v1:` record. */
  encryptField(plaintext: string): string {
    return encryptField(this.#familyKey(), plaintext);
  }

  /**
   * Decrypt a stored field with the key its label names. `null`/`undefined` →
   * `null`; non-`enc:v1:` values pass through unchanged (no key needed);
   * encrypted values require an unlocked vault. Throws UnknownVaultKeyError
   * for a key this session does not hold.
   */
  decryptField(stored: string | null | undefined): string | null {
    if (stored == null) return null;
    if (!isEncryptedField(stored)) return stored;
    this.#assertUnlocked();
    const keyId = fieldKeyId(stored) ?? "";
    // Anything else is a broken value, not a key to ask for.
    if (keyId !== DEFAULT_KEY_ID && !isDataKeyId(keyId)) throw new Error("Malformed encrypted field");
    const key = keyId === DEFAULT_KEY_ID ? this.#vmk : this.#keys.get(keyId)?.key;
    if (!key) {
      this.onUnknownKey?.(keyId);
      throw new UnknownVaultKeyError(keyId);
    }
    return decryptField(key, stored);
  }

  /** Encrypt a JSON-serializable value (e.g. the parent's settings) under the family key. */
  encryptJson(value: unknown): string {
    return this.encryptField(JSON.stringify(value));
  }

  /** Decrypt a value previously sealed with `encryptJson`. */
  decryptJson<T>(stored: string | null | undefined): T | null {
    const plain = this.decryptField(stored);
    return plain == null ? null : (JSON.parse(plain) as T);
  }

  // ----- Handing the family key on ----------------------------------------------

  /**
   * Re-wrap the in-memory VMK under a new password (device-session reset): the
   * user is on a trusted, already-unlocked device and wants a new password
   * without the old one or the nsec account key. The raw VMK never leaves the
   * session — only the resulting wrap does.
   */
  rewrapPassword(
    newPassword: string,
    params?: Argon2Params,
  ): Promise<PasswordWrappedKey> {
    return wrapKeyWithPassword(newPassword, this.#familyKey(), params);
  }

  /**
   * Authorize another device against the vault using the in-memory VMK: wrap the
   * VMK to the new device's KEM public key and return the updated keys to
   * persist. Mirrors `rewrapPassword` — the raw VMK never leaves the session.
   */
  addDevice(
    storedKeys: StoredVaultKeys,
    device: DeviceRegistration,
  ): StoredVaultKeys {
    return addDeviceToVault(storedKeys, this.#familyKey(), device);
  }

  /**
   * Seal the in-memory VMK for an invitation link (see member-keys). Only the
   * sealed copy goes to the server; the secret goes into the link.
   */
  createInvite(): CreatedInvite {
    return createInviteWrap(this.#familyKey());
  }

  /** Wrap the in-memory VMK to a member's personal KEM key. */
  wrapForMember(memberKemPublicKey: string): KemWrappedKey {
    return wrapVaultKeyForMember(this.#familyKey(), memberKemPublicKey);
  }

  /** Zero and drop every key from memory. */
  lock(): void {
    this.#vmk?.fill(0);
    this.#vmk = null;
    for (const { key } of this.#keys.values()) key.fill(0);
    this.#keys.clear();
    this.#current.clear();
    this.#isLocked = true;
  }
}
