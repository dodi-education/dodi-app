/**
 * Client-side encrypt/decrypt for a kid's personal fields, via a VaultSession.
 *
 * Encrypted: display_name, birthdate, parent_notes, memory, avatar_config,
 * avatar_pin and the embedded companions (companion-crypto.ts), all sealed under the
 * kid's own data key (data-keys.ts) so the server stays blind and a device can be
 * given one kid's data.
 *
 * - `avatar_config` (the kid's chosen look { color, avatar }) is encrypted
 *   because the avatar choice can leak sensitive inferences (e.g. gender). It is
 *   stored as an `enc:v1:` JSON string in the existing jsonb column and decrypts
 *   back into an object here.
 * - `avatar_pin` is the optional avatar-PIN puzzle: the secret 3-animal sequence
 *   as a JSON-array string, sealed as an opaque field. `null` ⇒ puzzle disabled.
 * - `memory` is written by the AI memory-update flow, which moves client-side in
 *   P2 — once it does, it encrypts the new dossier here rather than the server
 *   writing plaintext.
 */
import type { Json, Kid } from "@dodi/types/database";
import type { UnlockedAsset, UnlockedAssets } from "@dodi/types/milestones";

import { sanitizeFitsCharacter } from "./character-asset-crypto";
import { decryptCompanion, decryptEmbeddedPersona } from "./companion-crypto";
import { type FieldReader, type KidVault, rethrowUnknownKey } from "./data-keys";

/** Decrypt the personal fields of a fetched kid row for display/editing. */
export function decryptKid(session: FieldReader, row: Kid): Kid {
  return {
    ...row,
    display_name: session.decryptField(row.display_name) ?? "",
    birthdate: session.decryptField(row.birthdate),
    parent_notes: session.decryptField(row.parent_notes),
    memory: session.decryptField(row.memory),
    avatar_config: decryptAvatarConfig(session, row.avatar_config),
    avatar_pin: session.decryptField(row.avatar_pin),
    active_persona: decryptEmbeddedPersona(session, row.active_persona),
    // Older cached rows (offline cache) predate the embed.
    companions: (row.companions ?? []).map((c) => decryptCompanion(session, c)),
    unlocked_assets: openUnlockedAssets(session, row.unlocked_assets_enc ?? null),
  };
}

const ASSET_ID = /^[0-9a-f-]{36}$/i;

/** A stored unlocked set is untrusted: bad entries drop, a broken record reads as empty. */
export function sanitizeUnlockedAssets(raw: unknown): UnlockedAssets {
  const out: UnlockedAssets = { v: 1, assets: {} };
  if (typeof raw !== "object" || raw === null) return out;
  const assets = (raw as { assets?: unknown }).assets;
  if (typeof assets !== "object" || assets === null) return out;
  for (const [id, value] of Object.entries(assets as Record<string, unknown>)) {
    if (!ASSET_ID.test(id) || typeof value !== "object" || value === null) continue;
    const e = value as Record<string, unknown>;
    if (typeof e.name !== "string" || typeof e.at !== "string") continue;
    const entry: UnlockedAsset = {
      at: e.at,
      kind: "accessory",
      name: e.name.slice(0, 80),
      socket: typeof e.socket === "string" ? e.socket : null,
      updatedAt: typeof e.updatedAt === "string" ? e.updatedAt : e.at,
    };
    const fitsCharacter = sanitizeFitsCharacter(e.fitsCharacter);
    if (fitsCharacter) entry.fitsCharacter = fitsCharacter;
    if (typeof e.gameId === "string") entry.gameId = e.gameId;
    if (typeof e.nameTranslations === "object" && e.nameTranslations !== null) {
      const names: Record<string, string> = {};
      for (const [locale, name] of Object.entries(e.nameTranslations as Record<string, unknown>)) {
        if (typeof name === "string") names[locale] = name.slice(0, 80);
      }
      entry.nameTranslations = names;
    }
    out.assets[id] = entry;
  }
  const claimed = (raw as { claimed?: unknown }).claimed;
  if (typeof claimed === "object" && claimed !== null) {
    for (const [gameId, keys] of Object.entries(claimed as Record<string, unknown>)) {
      if (!ASSET_ID.test(gameId) || !Array.isArray(keys)) continue;
      const valid = keys.filter((k): k is string => typeof k === "string" && k.length <= 40);
      if (valid.length > 0) (out.claimed ??= {})[gameId] = [...new Set(valid)];
    }
  }
  return out;
}

/**
 * Opens a kid's unlocked set; NULL, a broken record or junk read as empty. A
 * missing key throws: an "empty" set would be saved over the kid's rewards.
 */
export function openUnlockedAssets(session: FieldReader, sealed: string | null): UnlockedAssets {
  if (sealed == null) return { v: 1, assets: {} };
  try {
    return sanitizeUnlockedAssets(session.decryptJson<unknown>(sealed));
  } catch (error) {
    rethrowUnknownKey(error);
    return { v: 1, assets: {} };
  }
}

/** Seals an unlocked set for PATCH /api/kids/[id] { unlocked_assets_enc }. */
export function sealUnlockedAssets(session: KidVault, set: UnlockedAssets): string {
  return session.encryptJson(set);
}

/**
 * `avatar_config` is stored as an `enc:v1:` JSON string (a jsonb string scalar);
 * decrypt it back to the `{ color, avatar }` object. `null` and any non-string
 * (no plaintext objects are written, but be defensive) pass through unchanged.
 */
function decryptAvatarConfig(
  session: FieldReader,
  raw: Json | null,
): Json | null {
  if (raw == null) return null;
  if (typeof raw === "string") return session.decryptJson<Json>(raw);
  return raw;
}

export interface KidPersonalFields {
  display_name?: string;
  birthdate?: string | null;
  parent_notes?: string | null;
  memory?: string | null;
  /** Plain `{ color, avatar }` object in; sealed `enc:v1:` JSON string out. */
  avatar_config?: Json | null;
  /** JSON-array string of 3 avatar ids in; sealed `enc:v1:` out. `null` clears. */
  avatar_pin?: string | null;
}

/**
 * Encrypt the present personal fields of a create/update payload. Only fields
 * that are present and a string (or, for avatar_config, a non-null object) are
 * sealed; absent / null pass through.
 */
export function encryptKidFields<T extends KidPersonalFields>(
  session: KidVault,
  fields: T,
): T {
  const out: T = { ...fields };
  if (typeof out.display_name === "string") {
    out.display_name = session.encryptField(out.display_name);
  }
  if (typeof out.birthdate === "string") {
    out.birthdate = session.encryptField(out.birthdate);
  }
  if (typeof out.parent_notes === "string") {
    out.parent_notes = session.encryptField(out.parent_notes);
  }
  if (typeof out.memory === "string") {
    out.memory = session.encryptField(out.memory);
  }
  if (out.avatar_config != null && typeof out.avatar_config === "object") {
    out.avatar_config = session.encryptJson(out.avatar_config);
  }
  if (typeof out.avatar_pin === "string") {
    out.avatar_pin = session.encryptField(out.avatar_pin);
  }
  return out;
}
