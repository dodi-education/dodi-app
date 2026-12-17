/**
 * Data keys: a small key of their own for each kid and each persona.
 *
 * The family's Vault Master Key (label `k1`) opens everything, so a device that
 * holds it can read the whole family. A kid's data is therefore sealed under
 * that kid's own key, and a persona's document under the persona's, so a
 * device that gets carried around can be given one kid's key and nothing else.
 *
 *  - `key_enc`   a data key sealed under the VMK. Whoever opens the vault opens
 *                all data keys; passwords, recovery and members are unaffected.
 *  - a grant     a persona's key sealed under a kid's key, for every kid whose
 *                companion uses it. The document itself exists once.
 *
 * Every sealed value names its key (`enc:v1:<keyId>:…`), which is how a reader
 * picks the right one. The sealed content repeats whose key it is, and that is
 * checked on opening: the server cannot pass one kid's key off as another's.
 */
import { fromBase64Url, randomBytes, toBase64Url } from "@dodi/crypto";

export type DataKeyKind = "kid" | "persona";

/** A `data_keys` row as the platform returns it. */
export interface StoredDataKey {
  /** The label values sealed under it carry: `kid-…` / `persona-…`. */
  id: string;
  kind: DataKeyKind;
  /** The kid or persona it belongs to. */
  subject_id: string;
  /** The key, sealed under the VMK. */
  key_enc: string;
  /** False while a replaced key is still needed to open what it sealed. */
  is_current: boolean;
}

/** A persona's key for one kid's devices (`data_key_grants`). */
export interface StoredDataKeyGrant {
  key_id: string;
  kid_id: string;
  /** The persona's key, sealed under the kid's. */
  key_enc: string;
}

/** Opens sealed values, whichever key sealed them. */
export interface FieldReader {
  /** `null` → `null`; plaintext passes through; throws what it cannot open. */
  decryptField(stored: string | null | undefined): string | null;
  decryptJson<T>(stored: string | null | undefined): T | null;
}

export interface FieldVault extends FieldReader {
  encryptField(plaintext: string): string;
  encryptJson(value: unknown): string;
}

/**
 * Seals under one kid's key. The sealers of a kid's data take this type, so a
 * call that would still seal under the family key does not compile.
 */
export interface KidVault extends FieldVault {
  readonly kind: "kid";
  readonly subjectId: string;
}

/** Seals under one persona's key. */
export interface PersonaVault extends FieldVault {
  readonly kind: "persona";
  readonly subjectId: string;
}

/**
 * A value sealed under a key this session does not hold. Not the same as a
 * broken value: the key was usually created elsewhere a moment ago, so the
 * caller reloads the keys. Never treat it as "empty": the next save would
 * erase what is there.
 */
export class UnknownVaultKeyError extends Error {
  constructor(readonly keyId: string) {
    super(`No key ${keyId} in this vault session`);
    this.name = "UnknownVaultKeyError";
  }
}

interface DataKeyPayload {
  v: 1;
  id: string;
  kind: DataKeyKind;
  subject: string;
  key: string;
}

const KEY_LENGTH = 32;

export function newDataKeyId(kind: DataKeyKind): string {
  return `${kind}-${toBase64Url(randomBytes(12))}`;
}

export function isDataKeyId(label: string): boolean {
  return /^(kid|persona)-[A-Za-z0-9_-]{8,40}$/.test(label);
}

/** The content sealed into `key_enc`. */
export function dataKeyPayload(
  key: Uint8Array,
  of: Pick<StoredDataKey, "id" | "kind" | "subject_id">,
): DataKeyPayload {
  return { v: 1, id: of.id, kind: of.kind, subject: of.subject_id, key: toBase64Url(key) };
}

/** The key inside an opened `key_enc`; null unless it is the key of exactly this subject. */
export function readDataKeyPayload(
  raw: unknown,
  expected: Pick<StoredDataKey, "id" | "kind" | "subject_id">,
): Uint8Array | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Partial<DataKeyPayload>;
  if (
    p.v !== 1 ||
    p.id !== expected.id ||
    p.kind !== expected.kind ||
    p.subject !== expected.subject_id ||
    typeof p.key !== "string"
  ) {
    return null;
  }
  const key = fromBase64Url(p.key);
  return key.length === KEY_LENGTH ? key : null;
}

/** For openers that read a broken value as "nothing": a missing key is not that. */
export function rethrowUnknownKey(error: unknown): void {
  if (error instanceof UnknownVaultKeyError) throw error;
}
