import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { generateVaultMasterKey, randomUuid } from "@dodi/crypto";
import { VaultSession } from "@dodi/vault";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import { revokeClient } from "./authorized-clients";
import { createCompanion, setActiveCompanion, updateCompanion } from "./companions";
import { putDataKeyGrant } from "./data-keys";
import { getDeviceContext, type DeviceContext } from "./device-context";
import { createKid, updateKid } from "./kids";
import { saveTranscriptDay } from "./memory";
import { createPersona, updatePersona } from "./personas";

let t: TestDatabase;
let seq = 0;
let accountId: string;
let mia: string;
let vault: VaultSession;
/** Mia's raw key, as pairing hands it over. */
let rawKey: Uint8Array;
let announced: Array<Record<string, string>>;
let stopListening: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDb();
  stopListening = await t.listen("device_events", (payload) => announced.push(JSON.parse(payload)));
}, 60_000);

afterAll(async () => {
  await stopListening?.();
  await t?.close();
});

async function newKid(): Promise<string> {
  const id = randomUuid();
  const { row, vault: kid } = vault.createDataKey("kid", id);
  await createKid(
    t.serviceDb,
    { id, account_id: accountId, display_name: kid.encryptField("Mia"), social_id: `CTX${(seq += 1)}`, language: "de" },
    row,
  );
  vault.loadDataKeys([row]);
  return id;
}

async function newPersona(): Promise<string> {
  const id = randomUuid();
  const { row, vault: persona } = vault.createDataKey("persona", id);
  await createPersona(
    t.serviceDb,
    { id, account_id: accountId, name: persona.encryptField("Pirate"), soul: persona.encryptField("Arr") },
    row,
  );
  vault.loadDataKeys([row]);
  return id;
}

beforeEach(async () => {
  announced = [];
  accountId = await t.createAccount(`context-${(seq += 1)}@example.com`);
  vault = new VaultSession(generateVaultMasterKey());
  mia = await newKid();
});

const load = (over: Partial<Parameters<typeof getDeviceContext>[2]> = {}) =>
  getDeviceContext(t.scopedDb(accountId), t.serviceDb, {
    accountId,
    kidId: mia,
    kind: "explorer",
    localDate: "2026-12-17",
    knownPromptsVersion: null,
    ...over,
  });

const explorer = (context: DeviceContext): VaultSession => {
  const keyId = vault.currentKeyId("kid", mia)!;
  const grant = context.persona_grant;
  return VaultSession.forKidDevice(
    { kidId: mia, keyId, key: rawKey },
    grant ? [{ ...grant, kid_id: mia, persona_id: context.persona.id }] : [],
  );
};

describe("a device's context", () => {
  it("has everything for a conversation, readable with the kid's key alone", async () => {
    const db = t.scopedDb(accountId);
    const personaId = await newPersona();
    const kid = vault.forKid(mia);
    await putDataKeyGrant(db, accountId, vault.grantPersonaKey(personaId, mia)!);
    const companion = await createCompanion(db, accountId, mia, {
      persona_id: personaId,
      name_enc: kid.encryptField("Captain"),
    });
    await setActiveCompanion(db, accountId, mia, companion.id);
    await updateKid(db, mia, { memory: kid.encryptField("Loves mangos"), parent_notes: kid.encryptField("shy") });
    await saveTranscriptDay(db, {
      accountId,
      kidId: mia,
      localDate: "2026-12-17",
      personaId,
      contentEnc: kid.encryptField("day"),
      expectedVersion: 0,
      entries: [],
    });

    const context = (await load())!;
    const row = await t.serviceDb.selectFrom("data_keys").select("key_enc").where("kid_id", "=", mia).executeTakeFirstOrThrow();
    rawKey = Uint8Array.from(Buffer.from(vault.decryptJson<{ key: string }>(row.key_enc)!.key, "base64url"));
    const device = explorer(context);
    const sealed = [
      context.kid.display_name,
      context.kid.memory,
      context.kid.parent_notes,
      context.companion_name_enc,
      context.persona.name,
      context.persona.soul,
      context.day?.content_enc,
    ];
    expect(sealed.every((v) => v?.startsWith("enc:v1:"))).toBe(true);
    expect(sealed.map((v) => device.decryptField(v))).toEqual([
      "Mia",
      "Loves mangos",
      "shy",
      "Captain",
      "Pirate",
      "Arr",
      "day",
    ]);
    expect(context).toMatchObject({
      account_id: accountId,
      kid: { language: "de", memory_version: 2 },
      day: { local_date: "2026-12-17", version: 1 },
    });
    expect(context.models?.voice.provider).toBe("xai");
    // Nothing a conversation doesn't need.
    for (const field of ["avatar_pin", "friend_secret_keys", "social_id"]) expect(context.kid).not.toHaveProperty(field);
  });

  it("falls back to the built-in personality, and sends the prompts only when they changed", async () => {
    const context = (await load())!;
    expect(context.persona.soul).toContain("# Dodi");
    expect(context.persona_grant).toBeNull();
    expect(context.day).toBeNull();
    expect(context.prompts).toHaveProperty("voice");
    const again = (await load({ knownPromptsVersion: context.prompts.version }))!;
    expect(again.prompts).toEqual({ version: context.prompts.version });
  });

  it("is null for another family's kid", async () => {
    const stranger = await t.createAccount(`stranger-${(seq += 1)}@example.com`);
    expect(
      await getDeviceContext(t.serviceDb, t.serviceDb, {
        accountId: stranger,
        kidId: mia,
        kind: "globe",
        localDate: null,
        knownPromptsVersion: null,
      }),
    ).toBeNull();
  });
});

describe("announcements", () => {
  const take = async (change: () => Promise<unknown>) => {
    announced = [];
    await change();
    await t.serviceDb.selectFrom("kids").select("id").limit(1).execute(); // let notifications arrive
    return announced;
  };

  it("tell the kid's devices about everything a conversation is made of", async () => {
    const db = t.scopedDb(accountId);
    const kid = vault.forKid(mia);
    const about = { type: "context_changed", account_id: accountId, kid_id: mia };
    expect(await take(() => updateKid(db, mia, { parent_notes: kid.encryptField("x") }))).toEqual([about]);
    expect(await take(() => updateKid(db, mia, { muted_dodi_at: null }))).toEqual([]);

    const personaId = await newPersona();
    await putDataKeyGrant(db, accountId, vault.grantPersonaKey(personaId, mia)!);
    const [companion] = await t.serviceDb.selectFrom("companions").select("id").where("kid_id", "=", mia).execute();
    expect(await take(() => updateCompanion(db, accountId, companion.id, { persona_id: personaId }))).toEqual([about]);
    const soul = vault.forPersona(personaId).encryptField("Ahoy");
    expect(await take(() => updatePersona(db, personaId, { soul }))).toEqual([about]);
    // What changed is not part of it.
    expect(JSON.stringify(announced)).not.toContain("enc:");
  });

  it("tell a device that it was removed, or may reach other kids", async () => {
    const client = await t.serviceDb
      .insertInto("authorized_clients")
      .values({
        account_id: accountId,
        device_id: `globe-${(seq += 1)}`,
        kem_public_key: "k",
        sign_public_key: "s",
        kind: "globe",
        status: "active",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const about = { account_id: accountId, client_id: client.id };
    expect(
      await take(() =>
        t.serviceDb
          .insertInto("authorized_client_kids")
          .values({ client_id: client.id, kid_id: mia, account_id: accountId, is_default: true })
          .execute(),
      ),
    ).toEqual([{ ...about, type: "context_changed" }]);
    const removal = await take(() => revokeClient(t.scopedDb(accountId), t.serviceDb, accountId, client.id));
    expect(removal).toEqual([{ ...about, type: "unpaired" }]);
  });
});
