import { describe, expect, it } from "vitest";

import { generateVaultMasterKey } from "@dodi/crypto";
import type { Kid } from "@dodi/types/database";

import {
  type KidPersonalFields,
  decryptKid,
  encryptKidFields,
  openUnlockedAssets,
  sealUnlockedAssets,
} from "./kid-crypto";
import { VaultSession } from "./session";

function baseKid(overrides: Partial<Kid>): Kid {
  return {
    id: "p1",
    account_id: "a1",
    display_name: "Emma",
    social_id: "k7m2q9x4tp",
    birthdate: "2018-04-05",
    avatar_config: null,
    avatar_pin: null,
    active_persona: null,
    active_companion_id: null,
    companions: [],
    can_change_companion_avatar: false,
    memory: null,
    memory_version: 1,
    parent_notes: null,
    language: "en",
    date_preferences: null,
    friend_kem_public_key: null,
    friend_sign_public_key: null,
    friend_secret_keys: null,
    can_add_friends: false,
    can_be_added_as_friend: false,
    incoming_friend_requests_require_parent_approval: true,
    outgoing_friend_requests_require_parent_approval: false,
    deafened_dodi_at: null,
    muted_dodi_at: null,
    unlocked_assets_enc: null,
    created_at: "now",
    updated_at: "now",
    ...overrides,
  };
}

describe("kid field crypto", () => {
  const session = new VaultSession(generateVaultMasterKey());

  it("encrypts only the personal fields, leaving metadata plaintext", () => {
    const enc = encryptKidFields(session.forKid("k1"), {
      display_name: "Emma",
      birthdate: "2018-04-05",
      parent_notes: "Shy about reading.",
    });
    expect(enc.display_name?.startsWith("enc:v1:")).toBe(true);
    expect(enc.birthdate?.startsWith("enc:v1:")).toBe(true);
    expect(enc.parent_notes?.startsWith("enc:v1:")).toBe(true);
  });

  it("round-trips through a stored row", () => {
    const enc = encryptKidFields(session.forKid("k1"), {
      display_name: "Emma",
      birthdate: "2018-04-05",
      parent_notes: "Loves dinosaurs 🦕",
    });
    const row = baseKid({
      display_name: enc.display_name!,
      birthdate: enc.birthdate ?? null,
      parent_notes: enc.parent_notes ?? null,
    });
    const decrypted = decryptKid(session, row);
    expect(decrypted.display_name).toBe("Emma");
    expect(decrypted.birthdate).toBe("2018-04-05");
    expect(decrypted.parent_notes).toBe("Loves dinosaurs 🦕");
    // metadata untouched
    expect(decrypted.social_id).toBe("k7m2q9x4tp");
    expect(decrypted.language).toBe("en");
  });

  it("leaves null fields null and passes through legacy plaintext", () => {
    const row = baseKid({
      display_name: "PlaintextName", // legacy / not yet encrypted
      birthdate: null,
      parent_notes: null,
    });
    const decrypted = decryptKid(session, row);
    expect(decrypted.display_name).toBe("PlaintextName");
    expect(decrypted.birthdate).toBeNull();
    expect(decrypted.parent_notes).toBeNull();
  });

  it("skips absent fields on partial updates", () => {
    const fields: KidPersonalFields = { parent_notes: "just notes" };
    const enc = encryptKidFields(session.forKid("k1"), fields);
    expect(enc.display_name).toBeUndefined();
    expect(enc.parent_notes?.startsWith("enc:v1:")).toBe(true);
  });

  it("seals avatar_config as an opaque string and round-trips to an object", () => {
    const look = { color: 3, avatar: "animal_rabbit" };
    const enc = encryptKidFields(session.forKid("k1"), { avatar_config: look });
    // Ciphertext is an opaque enc:v1: string, never a readable object.
    expect(typeof enc.avatar_config).toBe("string");
    expect((enc.avatar_config as unknown as string).startsWith("enc:v1:")).toBe(
      true,
    );

    const row = baseKid({ avatar_config: enc.avatar_config });
    expect(decryptKid(session, row).avatar_config).toEqual(look);
  });

  it("decrypts the embedded active persona's name; system default passes through", () => {
    const sealedName = session.encryptField("Explorer dodi");
    const account = decryptKid(
      session,
      baseKid({
        active_persona: {
          id: "pe1",
          name: sealedName,
          account_id: "a1",
          is_system_default: false,
        },
      }),
    );
    expect(account.active_persona?.name).toBe("Explorer dodi");

    const system = decryptKid(
      session,
      baseKid({
        active_persona: {
          id: "pe2",
          name: "dodi",
          account_id: null,
          is_system_default: true,
        },
      }),
    );
    expect(system.active_persona?.name).toBe("dodi");
  });

  it("seals avatar_pin and round-trips the sequence; null clears it", () => {
    const seq = JSON.stringify(["animal_ape", "animal_frog", "animal_ape"]);
    const enc = encryptKidFields(session.forKid("k1"), { avatar_pin: seq });
    expect(enc.avatar_pin?.startsWith("enc:v1:")).toBe(true);

    const row = baseKid({ avatar_pin: enc.avatar_pin ?? null });
    expect(decryptKid(session, row).avatar_pin).toBe(seq);

    // A disabled puzzle (null) passes through untouched.
    expect(encryptKidFields(session.forKid("k1"), { avatar_pin: null }).avatar_pin).toBeNull();
    expect(decryptKid(session, baseKid({ avatar_pin: null })).avatar_pin).toBeNull();
  });
});

describe("kid unlocked set", () => {
  const session = new VaultSession(generateVaultMasterKey());
  const id = "0b9f2f1e-4c1d-4b6e-9a2e-1f2d3c4b5a69";
  const set = {
    v: 1 as const,
    assets: {
      [id]: {
        at: "2026-12-01T08:00:00.000Z",
        kind: "accessory" as const,
        name: "Santa hat",
        nameTranslations: { de: "Nikolausmütze" },
        socket: "socket_head_top",
        fitsCharacter: "dodi",
        updatedAt: "2026-11-20T10:00:00.000Z",
        gameId: "g1",
      },
    },
  };

  it("round-trips through decryptKid, without leaking names", () => {
    const sealed = sealUnlockedAssets(session.forKid("k1"), set);
    expect(sealed).not.toContain("Santa");
    const kid = decryptKid(session, baseKid({ display_name: session.encryptField("Emma"), unlocked_assets_enc: sealed }));
    expect(kid.unlocked_assets).toEqual(set);
  });

  it("drops a fitsCharacter that is not a slug", () => {
    const entry = { ...set.assets[id], fitsCharacter: "Not A Slug!" };
    const sealed = session.encryptJson({ v: 1, assets: { [id]: entry } });
    const { fitsCharacter: _dropped, ...rest } = set.assets[id];
    expect(openUnlockedAssets(session, sealed).assets[id]).toEqual(rest);
  });

  it("reads NULL, foreign and junk records as empty", () => {
    expect(openUnlockedAssets(session, null)).toEqual({ v: 1, assets: {} });
    const other = sealUnlockedAssets(new VaultSession(generateVaultMasterKey()).forKid("k1"), set);
    expect(openUnlockedAssets(session, other)).toEqual({ v: 1, assets: {} });
    const junk = session.encryptJson({ v: 1, assets: { "not-an-id": set.assets[id], [id]: { name: 3 } } });
    expect(openUnlockedAssets(session, junk)).toEqual({ v: 1, assets: {} });
  });
});
