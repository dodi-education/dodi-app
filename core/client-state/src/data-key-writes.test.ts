import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { fieldKeyId, generateVaultMasterKey } from "@dodi/crypto";
import type { Kid } from "@dodi/types/database";
import { VaultSession, type StoredDataKey } from "@dodi/vault";

import { createCompanion, renameCompanion, setCompanionPersona } from "./companions";
import { createCustomTricksStore } from "./custom-tricks";
import { ensureFriendKeys } from "./friend-cards";
import { sendFriendRequest } from "./friends";
import { saveKidMemory } from "./kid-memory";
import { createKid, saveKidDatePreferences, saveKidPin, updateKidProfile, kidProfileFormOf } from "./kid-profile";
import { updateKidLook } from "./kid-view";
import type { KidStore } from "./kid-store";
import { bodyOf, json, routedApi, spyGames, type RoutedApi } from "./parent-pages.test-support";
import { createPersona, updatePersona } from "./personas";
import { generateKidFriendKeys, publishedFriendKeys } from "@dodi/protocol/friend-card";
import type { VaultStore } from "./vault-store";

/**
 * What leaves the device about a kid or persona is sealed under its own key.
 * The types catch most sealers; a few seal a bare field on the session, which
 * only a test can hold to it.
 */
const MIA = "11111111-1111-4111-8111-111111111111";
const PIRATE = "33333333-3333-4333-8333-333333333333";

const KID = {
  id: MIA,
  display_name: "Mia",
  social_id: "MIA12345",
  birthdate: null,
  avatar_config: null,
  friend_secret_keys: null,
  companions: [{ id: "c1", persona_id: null, name_enc: null, look_enc: null, persona: null }],
} as unknown as Kid;

function setup(api: RoutedApi) {
  const session = new VaultSession(generateVaultMasterKey());
  const mia = session.createDataKey("kid", MIA).row;
  const pirate = session.createDataKey("persona", PIRATE).row;
  session.loadDataKeys([mia, pirate]);
  const vault = createStore(() => ({ session, areDataKeysEnabled: true })) as unknown as VaultStore;
  const kids = createStore(() => ({
    list: [KID],
    byId: { [MIA]: KID },
    invalidate: vi.fn(),
    patchLocal: vi.fn(),
  })) as unknown as KidStore;
  return { api, session, vault, kids, games: spyGames().games, mia, pirate };
}

const label = (body: Record<string, unknown>, field: string) => fieldKeyId(body[field] as string);

describe("a kid's data leaves the device under the kid's key", () => {
  const path = `/api/kids/${MIA}`;

  it("profile, PIN, time zone, look, notes and memory", async () => {
    const d = setup(
      routedApi({ [path]: () => json({ memory_version: 2 }), [`/api/friends/card-targets?kidId=${MIA}`]: json([]) }),
    );
    await updateKidProfile(d, KID, { ...kidProfileFormOf(KID), birthdate: "2019-01-01" });
    await saveKidPin(d, MIA, true, ["a", "b", "c"]);
    await saveKidDatePreferences(d, MIA, { dateStyle: "", timeStyle: "", timeZone: "Europe/Vienna" });
    updateKidLook(d, KID, { avatar: "fox" });
    await saveKidMemory(d, MIA, { parentNotes: "shy", memory: { text: "dossier", version: 1 } });
    const labels = [
      label(bodyOf(d.api, path, 0), "display_name"),
      label(bodyOf(d.api, path, 0), "birthdate"),
      label(bodyOf(d.api, path, 1), "avatar_pin"),
      label(bodyOf(d.api, path, 2).date_preferences as Record<string, unknown>, "timeZoneEnc"),
      label(bodyOf(d.api, path, 3), "avatar_config"),
      label(bodyOf(d.api, path, 4), "parent_notes"),
      label(bodyOf(d.api, path, 4), "memory"),
    ];
    expect(labels).toEqual(labels.map(() => d.mia.id));
  });

  it("friend keys and the nickname for a friend", async () => {
    const friend = publishedFriendKeys(generateKidFriendKeys());
    const d = setup(
      routedApi({
        [`${path}/friend-keys`]: () => json({ success: true }),
        "/api/friends/lookup": json({ kidId: "k9", kemPublicKey: friend.kemPublicKey }),
        "/api/friends/request": json({ id: "f1" }, 201),
        "/api/activities": json({}, 201),
      }),
    );
    await ensureFriendKeys(d.api, KID, d.session);
    expect(label(bodyOf(d.api, `${path}/friend-keys`), "sealedSecretKeys")).toBe(d.mia.id);
    await sendFriendRequest(d.api, KID, d.session, "BEN12345", "Benny");
    const nickname = bodyOf(d.api, "/api/friends/request").nickname as string;
    expect(fieldKeyId(nickname)).toBe(d.mia.id);
    expect(d.session.decryptField(nickname)).toBe("Benny");
  });

  it("companions and tricks; a persona comes with its key for the kid's devices", async () => {
    const d = setup(
      routedApi({
        [`${path}/companions`]: json({}, 201),
        "/api/companions/c1": () => json({}),
        "/api/companions/c1/custom-tricks": json({ id: "t1" }, 201),
      }),
    );
    await createCompanion(d, MIA, { name: "Captain", personaId: PIRATE });
    const created = bodyOf(d.api, `${path}/companions`);
    expect(label(created, "name_enc")).toBe(d.mia.id);
    const grant = created.persona_grant as { key_id: string; key_enc: string };
    expect(grant.key_id).toBe(d.pirate.id);
    expect(fieldKeyId(grant.key_enc)).toBe(d.mia.id);

    await renameCompanion(d, MIA, "c1", "Coco");
    expect(label(bodyOf(d.api, "/api/companions/c1", 0), "name_enc")).toBe(d.mia.id);
    await setCompanionPersona(d, MIA, "c1", PIRATE, []);
    expect(bodyOf(d.api, "/api/companions/c1", 1)).toMatchObject({ persona_grant: { key_id: d.pirate.id } });
    // The built-in personality is plaintext: there is nothing to grant.
    await setCompanionPersona(d, MIA, "c1", "00000000-0000-4000-8000-000000000000", []);
    expect(bodyOf(d.api, "/api/companions/c1", 2)).not.toHaveProperty("persona_grant");

    const record = { v: 1 as const, name: "Spin", description: "", model: "dodi", requiredBones: [], script: {} };
    await createCustomTricksStore(d).getState().save(MIA, "c1", record).catch(() => {});
    expect(label(bodyOf(d.api, "/api/companions/c1/custom-tricks"), "trick_enc")).toBe(d.mia.id);
  });
});

describe("new kids and personas come with a key of their own", () => {
  it("sends the key along and uses it from then on", async () => {
    const d = setup(routedApi({ "/api/kids": json({}, 201) }));
    await createKid(d, { displayName: "Ben", birthdate: "2020-02-02", language: "en" });
    const body = bodyOf(d.api, "/api/kids") as { id: string; data_key: StoredDataKey; display_name: string };
    expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect([label(body, "display_name"), label(body, "birthdate")]).toEqual([body.data_key.id, body.data_key.id]);
    expect(d.session.decryptField(body.display_name)).toBe("Ben");
    expect(d.session.currentKeyId("kid", body.id)).toBe(body.data_key.id);
    // What was stored opens on another device as this kid's key and no other's.
    const row = { ...body.data_key, kind: "kid" as const, subject_id: body.id, is_current: true };
    expect(d.session.loadDataKeys([row]).rejected).toEqual([]);
    expect(d.session.loadDataKeys([{ ...row, subject_id: MIA }]).rejected).toEqual([row.id]);
  });

  it("forgets the key when the platform refused", async () => {
    const d = setup(routedApi({ "/api/kids": json({ error: "kid_limit_reached" }, 409) }));
    await expect(createKid(d, { displayName: "Ben", birthdate: "", language: "en" })).rejects.toThrow();
    const body = bodyOf(d.api, "/api/kids") as { id: string };
    expect(d.session.currentKeyId("kid", body.id)).toBeNull();
  });

  it("seals a persona under its own key, when created and when edited", async () => {
    const d = setup(routedApi({ "/api/personas": json({}, 201), [`/api/personas/${PIRATE}`]: json({}) }));
    await createPersona(d, { name: "Robot", soul: "Beep" });
    const created = bodyOf(d.api, "/api/personas") as { data_key: StoredDataKey };
    expect(label(created as never, "soul")).toBe(created.data_key.id);
    await updatePersona(d, PIRATE, { name: "Pirate", soul: "Arr" });
    const edited = bodyOf(d.api, `/api/personas/${PIRATE}`);
    expect([label(edited, "name"), label(edited, "soul")]).toEqual([d.pirate.id, d.pirate.id]);
  });

  it("stays on the family key while the platform has not switched them on", async () => {
    const d = setup(routedApi({ "/api/kids": json({}, 201) }));
    (d.vault as unknown as { setState(s: object): void }).setState({ areDataKeysEnabled: false });
    await createKid(d, { displayName: "Ben", birthdate: "", language: "en" });
    const body = bodyOf(d.api, "/api/kids");
    expect(label(body, "display_name")).toBe("k1");
    expect(body).not.toHaveProperty("data_key");
    expect(body).not.toHaveProperty("id");
  });
});
