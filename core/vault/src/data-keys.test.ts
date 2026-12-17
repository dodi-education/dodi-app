import { describe, expect, it } from "vitest";

import { fieldKeyId, fromBase64Url, generateVaultMasterKey } from "@dodi/crypto";
import type { Kid } from "@dodi/types/database";

import { sealCustomTrick, openCustomTrick, type CustomTrickRecord } from "./custom-trick-crypto";
import { type StoredDataKey, UnknownVaultKeyError } from "./data-keys";
import { decryptKid, encryptKidFields, openUnlockedAssets, sealUnlockedAssets } from "./kid-crypto";
import { decryptTranscriptMirror, encryptTranscriptMirror } from "./memory-crypto";
import { encryptPersonaFields } from "./persona-crypto";
import { VaultSession } from "./session";

const MIA = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";
const PIRATE = "33333333-3333-4333-8333-333333333333";

/** A family vault in which Mia, Ben and the pirate persona have their own keys. */
function family() {
  const vmk = generateVaultMasterKey();
  const session = new VaultSession(vmk.slice());
  const mia = session.createDataKey("kid", MIA).row;
  const ben = session.createDataKey("kid", BEN).row;
  const pirate = session.createDataKey("persona", PIRATE).row;
  expect(session.loadDataKeys([mia, ben, pirate])).toEqual({ rejected: [] });
  return { vmk, session, mia, ben, pirate };
}

/** The kid's raw key, as pairing would hand it to a device. */
function rawKey(session: VaultSession, row: StoredDataKey): Uint8Array {
  return fromBase64Url(session.decryptJson<{ key: string }>(row.key_enc)!.key);
}

describe("data keys", () => {
  it("seals each kid and persona under its own key and opens all of them", () => {
    const { session, mia, ben, pirate } = family();
    const a = session.forKid(MIA).encryptField("loves mangos");
    const b = session.forKid(BEN).encryptField("loves trains");
    const p = session.forPersona(PIRATE).encryptField("Arr");
    expect([a, b, p].map(fieldKeyId)).toEqual([mia.id, ben.id, pirate.id]);
    expect([a, b, p].map((v) => session.decryptField(v))).toEqual(["loves mangos", "loves trains", "Arr"]);
    expect(fieldKeyId(session.encryptField("settings"))).toBe("k1");
  });

  it("keeps using the family key for a kid without a key of its own", () => {
    const session = new VaultSession(generateVaultMasterKey());
    const sealed = session.forKid(MIA).encryptField("x");
    expect(fieldKeyId(sealed)).toBe("k1");
    expect(session.decryptField(sealed)).toBe("x");
    expect(session.currentKeyId("kid", MIA)).toBeNull();
  });

  it("does not use a drawn key before its row was stored and loaded", () => {
    const session = new VaultSession(generateVaultMasterKey());
    const { row, vault } = session.createDataKey("kid", MIA);
    const sealed = vault.encryptField("Mia");
    expect(fieldKeyId(session.forKid(MIA).encryptField("x"))).toBe("k1");
    expect(() => session.decryptField(sealed)).toThrow(UnknownVaultKeyError);
    session.loadDataKeys([row]);
    expect(session.decryptField(sealed)).toBe("Mia");
    expect(fieldKeyId(session.forKid(MIA).encryptField("x"))).toBe(row.id);
  });

  it("opens on every device of the family, and only there", () => {
    const { vmk, session, mia } = family();
    const sealed = session.forKid(MIA).encryptField("x");
    const tablet = new VaultSession(vmk.slice());
    tablet.loadDataKeys([mia]);
    expect(tablet.decryptField(sealed)).toBe("x");
    const stranger = new VaultSession(generateVaultMasterKey());
    expect(stranger.loadDataKeys([mia])).toEqual({ rejected: [mia.id] });
  });

  it("rejects a key the server passes off as another kid's", () => {
    const { vmk, mia, ben } = family();
    const tablet = new VaultSession(vmk.slice());
    const swapped = [
      { ...ben, subject_id: MIA },
      { ...mia, id: ben.id, subject_id: BEN },
      { ...mia, kind: "persona" as const },
    ];
    expect(tablet.loadDataKeys(swapped).rejected).toHaveLength(3);
    expect(tablet.currentKeyId("kid", MIA)).toBeNull();
  });

  it("still opens old values after a key was replaced", () => {
    const { session, mia } = family();
    const old = session.forKid(MIA).encryptField("before");
    const next = session.createDataKey("kid", MIA).row;
    session.loadDataKeys([{ ...mia, is_current: false }, next]);
    expect(session.decryptField(old)).toBe("before");
    expect(fieldKeyId(session.forKid(MIA).encryptField("after"))).toBe(next.id);
  });

  it("asks for a missing key once per read, and not for a broken value", () => {
    const { vmk, session, mia } = family();
    const asked: string[] = [];
    const tablet = new VaultSession(vmk.slice());
    tablet.onUnknownKey = (id) => asked.push(id);
    const sealed = session.forKid(MIA).encryptField("x");
    expect(() => tablet.decryptField(sealed)).toThrow(UnknownVaultKeyError);
    expect(asked).toEqual([mia.id]);
    expect(() => tablet.decryptField("enc:v1:garbage")).toThrow("Malformed");
    expect(asked).toHaveLength(1);
  });

  it("stops sealing and opening once locked, also through a vault handed out before", () => {
    const { session } = family();
    const mia = session.forKid(MIA);
    const sealed = mia.encryptField("x");
    session.lock();
    expect(session.locked).toBe(true);
    expect(() => mia.encryptField("y")).toThrow("Vault is locked");
    expect(() => mia.decryptField(sealed)).toThrow("Vault is locked");
    expect(() => session.forKid(MIA)).toThrow("Vault is locked");
    expect(() => session.encryptField("z")).toThrow("Vault is locked");
  });
});

describe("a device with one kid's key", () => {
  it("opens that kid and the personas granted to it, nothing else of the family", () => {
    const { session, mia } = family();
    const soul = encryptPersonaFields(session.forPersona(PIRATE), { soul: "Arr" }).soul;
    const grant = { ...session.grantPersonaKey(PIRATE, MIA)!, persona_id: PIRATE };
    const explorer = VaultSession.forKidDevice({ kidId: MIA, keyId: mia.id, key: rawKey(session, mia) }, [grant]);

    expect(explorer.decryptField(session.forKid(MIA).encryptField("loves mangos"))).toBe("loves mangos");
    expect(explorer.decryptField(soul)).toBe("Arr");
    expect(session.decryptField(explorer.forKid(MIA).encryptField("said hello"))).toBe("said hello");

    expect(() => explorer.decryptField(session.forKid(BEN).encryptField("x"))).toThrow(UnknownVaultKeyError);
    expect(() => explorer.decryptField(session.encryptField("provider key"))).toThrow(UnknownVaultKeyError);
    expect(() => explorer.decryptField(mia.key_enc)).toThrow(UnknownVaultKeyError);
    expect(() => explorer.encryptField("x")).toThrow("does not hold the family key");
    expect(() => explorer.forKid(BEN)).toThrow("does not hold the family key");
    expect(() => explorer.wrapForMember("k")).toThrow("does not hold the family key");
  });

  it("cannot open a persona that was not granted, or a grant made for a sibling", () => {
    const { session, mia } = family();
    const soul = session.forPersona(PIRATE).encryptField("Arr");
    const kid = { kidId: MIA, keyId: mia.id, key: rawKey(session, mia) };
    expect(() => VaultSession.forKidDevice({ ...kid, key: kid.key.slice() }).decryptField(soul)).toThrow(
      UnknownVaultKeyError,
    );
    const forBen = { ...session.grantPersonaKey(PIRATE, BEN)!, persona_id: PIRATE };
    expect(() => VaultSession.forKidDevice(kid, [forBen]).decryptField(soul)).toThrow(UnknownVaultKeyError);
  });

  it("grants nothing for a persona or kid without a key", () => {
    const { session } = family();
    expect(session.grantPersonaKey("00000000-0000-4000-8000-000000000000", MIA)).toBeNull();
    expect(session.grantPersonaKey(PIRATE, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });
});

describe("a missing key is never read as empty", () => {
  const trick: CustomTrickRecord = {
    v: 1,
    name: "Spin",
    description: "",
    model: "dodi",
    requiredBones: [],
    script: {},
  };

  it("throws where a broken value reads as nothing", () => {
    const { vmk, session } = family();
    const mia = session.forKid(MIA);
    const tablet = new VaultSession(vmk.slice()); // has not loaded Mia's key yet
    const rewards = sealUnlockedAssets(mia, { v: 1, assets: {} });
    const day = encryptTranscriptMirror(mia, []);
    const sealedTrick = sealCustomTrick(mia, trick);
    const look = { ...encryptKidFields(mia, { display_name: "Mia" }) };

    expect(() => openUnlockedAssets(tablet, rewards)).toThrow(UnknownVaultKeyError);
    expect(() => decryptTranscriptMirror(tablet, day)).toThrow(UnknownVaultKeyError);
    expect(() => openCustomTrick(tablet, sealedTrick)).toThrow(UnknownVaultKeyError);
    expect(() => decryptKid(tablet, look as Kid)).toThrow(UnknownVaultKeyError);

    const broken = rewards.slice(0, -4) + "AAAA";
    expect(openUnlockedAssets(session, broken)).toEqual({ v: 1, assets: {} });
    expect(decryptTranscriptMirror(session, day.slice(0, -4) + "AAAA")).toBeNull();
  });
});
