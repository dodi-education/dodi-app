import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fieldKeyId, generateVaultMasterKey } from "@dodi/crypto";
import { VaultSession, type DataKeyKind, type StoredDataKey } from "@dodi/vault";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import { createCompanion, updateCompanion } from "./companions";
import {
  areDataKeysEnabled,
  createDataKey,
  deleteReplacedDataKey,
  listDataKeys,
  listMissingGrants,
  putDataKeyGrant,
} from "./data-keys";
import {
  countValuesToReseal,
  nextValuesToReseal,
  storeResealedValues,
} from "./key-conversion";
import { createKid, getKid, updateKid } from "./kids";
import { applyMemorySync, saveTranscriptDay } from "./memory";
import { createPersona, updatePersona } from "./personas";

/**
 * Data keys on real Postgres with real encryption: the family's data starts
 * out under the family key (or as old plaintext) and moves to each kid's own.
 */
let t: TestDatabase;
let seq = 0;
let accountId: string;
let vault: VaultSession;

const OLD_DATE = "2026-01-02T03:04:05.000Z";

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  accountId = await t.createAccount(`keys-${(seq += 1)}@example.com`);
  vault = new VaultSession(generateVaultMasterKey());
});

async function newKid(account = accountId): Promise<string> {
  const kid = await createKid(t.serviceDb, {
    account_id: account,
    display_name: vault.encryptField("Mia"),
    social_id: `KEYS${(seq += 1)}`,
  });
  return kid.id;
}

/** Create, store and load a key, as a client does. */
async function giveKey(kind: DataKeyKind, subjectId: string, replaces?: string): Promise<StoredDataKey> {
  const { row } = kind === "kid" ? vault.createDataKey("kid", subjectId) : vault.createDataKey("persona", subjectId);
  await createDataKey(t.scopedDb(accountId), accountId, kind, subjectId, row, replaces);
  vault.loadDataKeys([row]);
  return row;
}

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** One kid with a value in every sealed column, all under the family key or plaintext. */
async function oldFamily() {
  const seal = (s: string) => vault.encryptField(s);
  const kidId = await newKid();
  const persona = await createPersona(t.serviceDb, { account_id: accountId, name: seal("Pirate"), soul: seal("Arr") });
  const [companion] = await t.serviceDb.selectFrom("companions").selectAll().where("kid_id", "=", kidId).execute();
  await updateCompanion(t.serviceDb, accountId, companion.id, {
    persona_id: persona.id,
    name_enc: seal("Captain"),
    look_enc: seal("{}"),
  });
  await t.serviceDb
    .insertInto("custom_tricks")
    .values({ account_id: accountId, companion_id: companion.id, trick_enc: seal("trick") })
    .execute();
  await updateKid(t.serviceDb, kidId, {
    birthdate: "2019-05-06", // written before encryption existed
    parent_notes: seal("shy"),
    memory: seal("dossier"),
    avatar_config: seal("{}"),
    avatar_pin: seal("[]"),
    unlocked_assets_enc: seal("rewards"),
    friend_secret_keys: seal("keys"),
    date_preferences: { dateStyle: "dmy", timeZoneEnc: seal("Europe/Vienna") },
  });
  const entryId = randomUUID();
  const saved = await saveTranscriptDay(t.serviceDb, {
    accountId,
    kidId,
    localDate: "2026-12-17",
    personaId: null,
    contentEnc: seal("day"),
    expectedVersion: 0,
    entries: [{ id: entryId, role: "kid", content_enc: seal("hi"), occurred_at: OLD_DATE }],
  });
  if (saved.status !== "saved") throw new Error("setup failed");
  await applyMemorySync(t.serviceDb, {
    accountId,
    kidId,
    creates: [
      {
        content_enc: seal("likes mangos"),
        category: null,
        sources: [{ transcript_entry_id: entryId, relation: "supports" }],
      },
    ],
    reinforces: [],
    discards: [],
    processedTranscripts: [],
  });
  const snapshot = (origin: "own" | "autosave" | "received", info: string) => ({
    account_id: accountId,
    kid_id: kidId,
    origin,
    info_enc: info,
    payload_enc: info,
    updated_at: OLD_DATE,
  });
  const friendAccount = await t.createAccount(`friend-${(seq += 1)}@example.com`);
  const friendKid = await newKid(friendAccount);
  await t.serviceDb
    .insertInto("game_snapshots")
    .values([snapshot("own", seal("own")), { ...snapshot("received", '{"envelope":1}'), sender_kid_id: friendKid }])
    .execute();
  await t.serviceDb
    .insertInto("friendships")
    .values({
      requester_account_id: accountId,
      requester_kid_id: kidId,
      addressee_account_id: friendAccount,
      addressee_kid_id: friendKid,
      nickname: seal("Benny"),
    })
    .execute();
  return { kidId, persona, companion, friendKid, friendAccount };
}

/** Convert like the client: open, re-seal, send back. `maxBatches` interrupts it. */
async function convert(
  kind: DataKeyKind,
  subjectId: string,
  options: { maxBatches?: number; beforeStore?: () => Promise<void> } = {},
) {
  const keyId = vault.currentKeyId(kind, subjectId)!;
  const target = kind === "kid" ? vault.forKid(subjectId) : vault.forPersona(subjectId);
  const scope = { accountId, kind, subjectId };
  let cursor: string | null = null;
  const columns = new Set<string>();
  for (let n = 0; n < (options.maxBatches ?? 100); n++) {
    const batch = await nextValuesToReseal(t.serviceDb, { ...scope, keyId, cursor });
    await options.beforeStore?.();
    if (batch.values.length > 0) {
      await storeResealedValues(t.serviceDb, {
        ...scope,
        values: batch.values.map((v) => {
          columns.add(v.column);
          return {
            column: v.column,
            id: v.id,
            previous_sha256: sha256(v.value),
            value: target.encryptField(vault.decryptField(v.value)!),
          };
        }),
      });
    }
    cursor = batch.next;
    if (!cursor) break;
  }
  return columns;
}

const left = (kind: DataKeyKind, subjectId: string) =>
  countValuesToReseal(t.serviceDb, accountId, kind, subjectId, vault.currentKeyId(kind, subjectId)!);

describe("converting a family's data", () => {
  it("moves every sealed value of the kid under its own key, content unchanged", async () => {
    const { kidId } = await oldFamily();
    const before = (await getKid(t.serviceDb, kidId))!;
    const key = await giveKey("kid", kidId);
    expect(await left("kid", kidId)).toBe(18);
    const columns = await convert("kid", kidId);
    expect(columns.size).toBe(18);
    expect(await left("kid", kidId)).toBe(0);

    const kid = (await getKid(t.serviceDb, kidId))!;
    expect(fieldKeyId(kid.memory)).toBe(key.id);
    expect([kid.display_name, kid.birthdate, kid.memory].map((v) => vault.decryptField(v))).toEqual([
      "Mia",
      "2019-05-06",
      "dossier",
    ]);
    const prefs = kid.date_preferences as { dateStyle: string; timeZoneEnc: string };
    expect(prefs.dateStyle).toBe("dmy");
    expect(vault.decryptField(prefs.timeZoneEnc)).toBe("Europe/Vienna");
    // Same content: nothing may look edited.
    expect(kid.memory_version).toBe(before.memory_version);
    expect(kid.updated_at).toBe(before.updated_at);
    const snapshots = await t.serviceDb.selectFrom("game_snapshots").selectAll().where("kid_id", "=", kidId).execute();
    expect(snapshots.map((s) => new Date(s.updated_at).toISOString())).toEqual([OLD_DATE, OLD_DATE]);
    expect(snapshots.find((s) => s.origin === "received")?.info_enc).toBe('{"envelope":1}');
  });

  it("covers every column the guard protects", async () => {
    // A sealed column added to one list but not the other would either never be
    // converted or never be guarded.
    const { kidId } = await oldFamily();
    const rows = await nextValuesToReseal(t.serviceDb, { accountId, kind: "kid", subjectId: kidId, keyId: "kid-none" });
    await giveKey("kid", kidId);
    for (const { column, id } of rows.values) {
      const [table, name, json] = column.split(".");
      const set = json ? { [name]: { [json]: vault.encryptField("x") } } : { [name]: vault.encryptField("x") };
      await expect(
        t.serviceDb.updateTable(table as "kids").set(set as object).where("id", "=", id).execute(),
        column,
      ).rejects.toMatchObject({ code: "DK001" });
    }
  });

  it("stays readable and finishes later when interrupted", async () => {
    const { kidId } = await oldFamily();
    await giveKey("kid", kidId);
    // One value at a time, stopping after each.
    const keyId = vault.currentKeyId("kid", kidId)!;
    for (let remaining = await left("kid", kidId); remaining > 0; remaining--) {
      const { values } = await nextValuesToReseal(t.serviceDb, { accountId, kind: "kid", subjectId: kidId, keyId });
      const [v] = values;
      await storeResealedValues(t.serviceDb, {
        accountId,
        kind: "kid",
        subjectId: kidId,
        values: [{ ...v, previous_sha256: sha256(v.value), value: vault.forKid(kidId).encryptField(vault.decryptField(v.value)!) }],
      });
      expect(await left("kid", kidId)).toBe(remaining - 1);
      const kid = (await getKid(t.serviceDb, kidId))!;
      expect(vault.decryptField(kid.display_name)).toBe("Mia");
      expect(vault.decryptField(kid.memory)).toBe("dossier");
    }
  });

  it("lets an edit made meanwhile win", async () => {
    const { kidId } = await oldFamily();
    await giveKey("kid", kidId);
    await convert("kid", kidId, {
      beforeStore: async () => {
        await updateKid(t.serviceDb, kidId, { memory: vault.forKid(kidId).encryptField("edited") });
      },
    });
    expect(vault.decryptField((await getKid(t.serviceDb, kidId))!.memory)).toBe("edited");
    expect(await left("kid", kidId)).toBe(0);
  });

  it("moves past a value nobody can open instead of repeating it", async () => {
    const { kidId } = await oldFamily();
    const stranger = new VaultSession(generateVaultMasterKey()).encryptField("?");
    await updateKid(t.serviceDb, kidId, { display_name: stranger });
    await giveKey("kid", kidId);
    const keyId = vault.currentKeyId("kid", kidId)!;
    const first = await nextValuesToReseal(t.serviceDb, { accountId, kind: "kid", subjectId: kidId, keyId });
    expect(first.values[0]).toMatchObject({ column: "kids.display_name", value: stranger });
    expect(first.next).toBeNull();
  });

  it("hands big snapshots out in batches", async () => {
    const { kidId } = await oldFamily();
    await giveKey("kid", kidId);
    const big = `enc:v1:k1:${"x".repeat(900_000)}`;
    // Written before the key existed.
    await t.serviceDb.transaction().execute(async (trx) => {
      await trx.updateTable("data_keys").set({ is_current: false }).where("kid_id", "=", kidId).execute();
      for (let i = 0; i < 3; i++) {
        await trx
          .insertInto("game_snapshots")
          .values({ account_id: accountId, kid_id: kidId, origin: "own", info_enc: big, payload_enc: "enc:v1:k1:p" })
          .execute();
      }
      await trx.updateTable("data_keys").set({ is_current: true }).where("kid_id", "=", kidId).execute();
    });
    const keyId = vault.currentKeyId("kid", kidId)!;
    const seen = new Set<string>();
    let cursor: string | null = null;
    let batches = 0;
    do {
      const batch = await nextValuesToReseal(t.serviceDb, { accountId, kind: "kid", subjectId: kidId, keyId, cursor });
      for (const v of batch.values) seen.add(`${v.column}:${v.id}`);
      cursor = batch.next;
      batches += 1;
    } while (cursor && batches < 20);
    expect(batches).toBeGreaterThan(2);
    expect(seen.size).toBe(18 + 6);
  });

  it("never touches another family's rows", async () => {
    const { friendKid, friendAccount } = await oldFamily();
    const keyId = "kid-aaaaaaaa";
    const scope = { accountId, kind: "kid" as const, subjectId: friendKid };
    expect((await nextValuesToReseal(t.serviceDb, { ...scope, keyId })).values).toEqual([]);
    const theirs = (await getKid(t.serviceDb, friendKid))!;
    const result = await storeResealedValues(t.serviceDb, {
      ...scope,
      values: [
        { column: "kids.display_name", id: friendKid, previous_sha256: sha256(theirs.display_name), value: "enc:v1:k1:x" },
      ],
    });
    expect(result.stored).toBe(0);
    await expect(
      createDataKey(t.scopedDb(accountId), accountId, "kid", friendKid, vault.createDataKey("kid", friendKid).row),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await listDataKeys(t.scopedDb(friendAccount), friendAccount)).toEqual([]);
  });
});

describe("once a kid has its own key", () => {
  it("creates a new kid together with its key", async () => {
    const id = randomUUID();
    const { row, vault: mia } = vault.createDataKey("kid", id);
    const kid = await createKid(
      t.scopedDb(accountId),
      { id, account_id: accountId, display_name: mia.encryptField("Mia"), social_id: `KEYS${(seq += 1)}` },
      row,
    );
    expect(kid.id).toBe(id);
    const keys = await listDataKeys(t.scopedDb(accountId), accountId);
    expect(keys).toEqual([{ ...row }]);
    expect(vault.loadDataKeys(keys).rejected).toEqual([]);
    expect(await left("kid", id)).toBe(0);
  });

  it("refuses values under the family key or a sibling's, whatever the role, and still allows other edits", async () => {
    const { kidId } = await oldFamily();
    const sibling = await newKid();
    await giveKey("kid", kidId);
    await giveKey("kid", sibling);
    for (const db of [t.scopedDb(accountId), t.serviceDb]) {
      for (const wrong of [vault.encryptField("x"), vault.forKid(sibling).encryptField("x"), "plaintext"]) {
        await expect(updateKid(db, kidId, { memory: wrong })).rejects.toMatchObject({ code: "DK001" });
      }
      await updateKid(db, kidId, { language: "de" }); // the rest of the row is not converted yet
    }
    await expect(
      saveTranscriptDay(t.scopedDb(accountId), {
        accountId,
        kidId,
        localDate: "2026-12-18",
        personaId: null,
        contentEnc: vault.encryptField("x"),
        expectedVersion: 0,
        entries: [],
      }),
    ).rejects.toMatchObject({ code: "DK001" });
  });

  it("lets only one of two devices create the key", async () => {
    const kidId = await newKid();
    await giveKey("kid", kidId);
    await expect(
      createDataKey(t.scopedDb(accountId), accountId, "kid", kidId, vault.createDataKey("kid", kidId).row),
    ).rejects.toMatchObject({ code: "key_exists" });
  });

  it("disappears with the kid", async () => {
    const kidId = await newKid();
    await giveKey("kid", kidId);
    await t.serviceDb.deleteFrom("kids").where("id", "=", kidId).execute();
    expect(await listDataKeys(t.serviceDb, accountId)).toEqual([]);
  });
});

describe("personas", () => {
  it("needs the persona's key for the kid before a companion may use it", async () => {
    const { kidId, persona } = await oldFamily();
    await giveKey("kid", kidId);
    await giveKey("persona", persona.id);
    const db = t.scopedDb(accountId);
    await expect(createCompanion(db, accountId, kidId, { persona_id: persona.id })).rejects.toMatchObject({
      code: "DK002",
    });
    const { key_id, key_enc } = vault.grantPersonaKey(persona.id, kidId)!;
    const companion = await createCompanion(db, accountId, kidId, {
      persona_id: persona.id,
      persona_grant: { key_id, key_enc },
    });
    expect(companion.persona_id).toBe(persona.id);
  });

  it("lists the grants that are missing, and none once they are stored", async () => {
    const { kidId, persona } = await oldFamily();
    expect(await listMissingGrants(t.scopedDb(accountId), accountId)).toEqual([]);
    await giveKey("kid", kidId);
    await giveKey("persona", persona.id);
    const missing = [{ persona_id: persona.id, kid_id: kidId }];
    expect(await listMissingGrants(t.scopedDb(accountId), accountId)).toEqual(missing);
    await putDataKeyGrant(t.scopedDb(accountId), accountId, vault.grantPersonaKey(persona.id, kidId)!);
    expect(await listMissingGrants(t.scopedDb(accountId), accountId)).toEqual([]);

    // A new key for the kid: its devices need the grant again, under that key.
    await giveKey("kid", kidId, vault.currentKeyId("kid", kidId)!);
    expect(await listMissingGrants(t.scopedDb(accountId), accountId)).toEqual(missing);
  });

  it("converts a persona and refuses the family key afterwards", async () => {
    const { persona } = await oldFamily();
    await giveKey("persona", persona.id);
    await convert("persona", persona.id);
    expect(await left("persona", persona.id)).toBe(0);
    const db = t.scopedDb(accountId);
    const saved = await updatePersona(db, persona.id, { soul: vault.forPersona(persona.id).encryptField("Ahoy") });
    expect(vault.decryptField(saved.soul)).toBe("Ahoy");
    await expect(updatePersona(db, persona.id, { soul: vault.encryptField("x") })).rejects.toMatchObject({
      code: "DK001",
    });
  });
});

describe("replacing a key", () => {
  it("re-seals under the new key and drops the old one only when nothing needs it", async () => {
    const { kidId } = await oldFamily();
    const lost = await giveKey("kid", kidId);
    await convert("kid", kidId);
    const next = await giveKey("kid", kidId, lost.id);
    const drop = () => deleteReplacedDataKey(t.serviceDb, accountId, lost.id);
    await expect(drop()).rejects.toMatchObject({ code: "key_in_use" });
    await expect(deleteReplacedDataKey(t.serviceDb, accountId, next.id)).rejects.toMatchObject({ code: "key_in_use" });
    await convert("kid", kidId);
    await drop();
    expect((await listDataKeys(t.serviceDb, accountId)).map((k) => k.id)).toEqual([next.id]);
    expect(vault.decryptField((await getKid(t.serviceDb, kidId))!.memory)).toBe("dossier");
    // Replacing a key that is no longer the current one is refused.
    await expect(giveKey("kid", kidId, lost.id)).rejects.toMatchObject({ code: "key_exists" });
  });
});

it("is off until the operator switches it on", async () => {
  expect(await areDataKeysEnabled(t.serviceDb)).toBe(false);
  await t.serviceDb.updateTable("platform_config").set({ value: { is_enabled: true } }).where("key", "=", "data_keys").execute();
  expect(await areDataKeysEnabled(t.serviceDb)).toBe(true);
});
