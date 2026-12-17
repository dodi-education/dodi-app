import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  fromBase64Url,
  generateDeviceKeyPairs,
  generateVaultMasterKey,
  randomUuid,
  toBase64Url,
  unwrapKeyWithDevice,
  wrapKeyForDevice,
} from "@dodi/crypto";
import { signDeviceKeys } from "@dodi/protocol/agent-key";
import {
  createPairingSecret,
  derivePairingKeys,
  proveDelivery,
  proveDevice,
  verifyDelivery,
  type PairedDeviceKind,
  type PairingSecret,
} from "@dodi/protocol/device-pairing";
import { VaultSession } from "@dodi/vault";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import {
  getActiveDeviceClient,
  getActivePairedClient,
  getDeviceSelf,
  listAuthorizedClients,
  revokeClient,
  wasDeviceRevoked,
} from "./authorized-clients";
import { createDataKey, listDataKeysForKids } from "./data-keys";
import {
  cancelDeviceSetup,
  completeDeviceSetup,
  createDeviceSetup,
  deviceSetupStatus,
  enabledDeviceKinds,
  getDeviceSetup,
  redeemDeviceSetup,
  setDeviceKids,
  setExplorerKey,
} from "./device-setups";
import { createKid } from "./kids";
import { createPersona } from "./personas";
import { getStoredVaultKeys, setStoredVaultKeys } from "./vault-keys";

/** The platform's half of pairing on real Postgres, with real keys and proofs on both ends. */
let t: TestDatabase;
let seq = 0;
let accountId: string;
let mia: string;
let vault: VaultSession;

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);

afterAll(async () => {
  await t?.close();
});

const enable = (kinds: PairedDeviceKind[]) =>
  t.serviceDb.updateTable("platform_config").set({ value: { kinds } }).where("key", "=", "device_pairing").execute();

async function newKid(account = accountId): Promise<string> {
  const id = randomUuid();
  const { row, vault: kid } = vault.createDataKey("kid", id);
  await createKid(
    t.serviceDb,
    { id, account_id: account, display_name: kid.encryptField("Mia"), social_id: `SETUP${(seq += 1)}` },
    row,
  );
  if (account === accountId) vault.loadDataKeys([row]);
  return id;
}

beforeEach(async () => {
  await enable(["robot", "explorer"]);
  accountId = await t.createAccount(`setup-${(seq += 1)}@example.com`);
  vault = new VaultSession(generateVaultMasterKey());
  mia = await newKid();
  await setStoredVaultKeys(t.serviceDb, accountId, { deviceWraps: [], passwordWrap: null, vmkCheck: "x" });
});

function newDevice() {
  const deviceId = randomUuid();
  const keys = generateDeviceKeyPairs();
  const kemPublicKey = toBase64Url(keys.kem.publicKey);
  return {
    keys,
    identity: {
      deviceId,
      kemPublicKey,
      signPublicKey: toBase64Url(keys.sign.publicKey),
      kemKeySignature: signDeviceKeys(keys.sign.secretKey, deviceId, kemPublicKey),
    },
  };
}

const start = (secret: PairingSecret, kidId = mia, now?: Date) =>
  createDeviceSetup(t.serviceDb, { accountId, kidId, kind: secret.kind, lookupId: secret.lookupId }, now);

async function redeem(secret: PairingSecret, device = newDevice(), now?: Date) {
  const proof = proveDevice(await derivePairingKeys(secret), secret, device.identity);
  await redeemDeviceSetup(
    t.serviceDb,
    { lookupId: secret.lookupId, kind: secret.kind, ...device.identity, proof, name: "dodi" },
    now,
  );
  return device;
}

async function deliver(secret: PairingSecret, device: ReturnType<typeof newDevice>, key: Uint8Array, keyId: string) {
  const wrap = wrapKeyForDevice(fromBase64Url(device.identity.kemPublicKey), key);
  const delivery = { deviceId: device.identity.deviceId, accountId, kidId: mia, keyId, wrap };
  const { family } = await derivePairingKeys(secret);
  return { key_id: keyId, wrap, proof: proveDelivery(family, delivery) };
}

/** Everything from the code to the connected device. */
async function pair(kind: PairedDeviceKind, key = new Uint8Array(32).fill(9)) {
  const secret = createPairingSecret(kind);
  const setup = await start(secret);
  const device = await redeem(secret);
  const keyId = kind === "explorer" ? vault.currentKeyId("kid", mia)! : "k1";
  const { clientId } = await completeDeviceSetup(t.serviceDb, {
    accountId,
    id: setup.id,
    deviceId: device.identity.deviceId,
    delivery: await deliver(secret, device, key, keyId),
    trustEnc: vault.encryptJson({ v: 1 }),
  });
  return { secret, setup, device, clientId, key, keyId, deviceId: device.identity.deviceId };
}

describe("pairing", () => {
  it("connects an explorer with its kid's key, which it can check and open", async () => {
    const { secret, device, deviceId, key, keyId } = await pair("explorer");
    const status = await deviceSetupStatus(t.serviceDb, { lookupId: secret.lookupId, deviceId });
    if (status.status !== "completed") throw new Error("expected the key");
    const { delivery } = status;
    const { family } = await derivePairingKeys(secret);
    expect(delivery.key_id).toBe(keyId);
    expect(
      verifyDelivery(
        family,
        { deviceId, accountId: status.account_id, kidId: status.kid_id, keyId, wrap: delivery.wrap },
        delivery.proof,
      ),
    ).toBe(true);
    expect(unwrapKeyWithDevice(device.keys.kem.secretKey, delivery.wrap)).toEqual(key);

    // It can sign in, for Mia only, and holds no wrap of the family key.
    expect(await getActivePairedClient(t.serviceDb, deviceId)).toMatchObject({ kind: "explorer" });
    expect((await getActiveDeviceClient(t.serviceDb, accountId, deviceId, "explorer"))?.kid_ids).toEqual([mia]);
    expect((await getStoredVaultKeys(t.serviceDb, accountId))?.deviceWraps).toEqual([]);
  });

  it("connects a robot with the family key", async () => {
    const { deviceId } = await pair("robot");
    const wraps = (await getStoredVaultKeys(t.serviceDb, accountId))!.deviceWraps;
    expect(wraps.map((w) => w.deviceId)).toEqual([deviceId]);
    const self = await getDeviceSelf(t.scopedDb(accountId), accountId, deviceId, [mia]);
    expect(self).toMatchObject({ kind: "robot", kid_key: null });
  });

  it("shows the parent which device turned up, and only the parent", async () => {
    const secret = createPairingSecret("robot");
    const { id } = await start(secret);
    expect(await getDeviceSetup(t.serviceDb, accountId, id)).toMatchObject({ status: "open" });
    const device = await redeem(secret);
    expect(await getDeviceSetup(t.serviceDb, accountId, id)).toMatchObject({
      status: "redeemed",
      device_id: device.identity.deviceId,
    });
    const stranger = await t.createAccount(`stranger-${(seq += 1)}@example.com`);
    expect(await getDeviceSetup(t.serviceDb, stranger, id)).toBeNull();
  });
});

describe("a code", () => {
  it("works for one device; that one may repeat itself", async () => {
    const secret = createPairingSecret("explorer");
    await start(secret);
    const first = await redeem(secret);
    await redeem(secret, first);
    await expect(redeem(secret)).rejects.toMatchObject({ code: "code_used" });
    const other = await deviceSetupStatus(t.serviceDb, { lookupId: secret.lookupId, deviceId: "someone-else-0001" });
    expect(other).toEqual({ status: "cancelled" });
  });

  it("is dead after ten minutes, or when the parent cancels", async () => {
    const late = new Date(Date.now() + 10 * 60_000 + 1);
    const expired = createPairingSecret("explorer");
    const { id } = await start(expired);
    await expect(redeem(expired, newDevice(), late)).rejects.toMatchObject({ code: "not_found" });
    expect(await getDeviceSetup(t.serviceDb, accountId, id, late)).toBeNull();

    const cancelled = createPairingSecret("explorer");
    const setup = await start(cancelled);
    const device = await redeem(cancelled);
    await cancelDeviceSetup(t.serviceDb, accountId, setup.id);
    expect(
      await deviceSetupStatus(t.serviceDb, { lookupId: cancelled.lookupId, deviceId: device.identity.deviceId }),
    ).toEqual({ status: "cancelled" });
    await expect(
      completeDeviceSetup(t.serviceDb, {
        accountId,
        id: setup.id,
        deviceId: device.identity.deviceId,
        delivery: await deliver(cancelled, device, new Uint8Array(32), vault.currentKeyId("kid", mia)!),
        trustEnc: vault.encryptJson({}),
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("can't be completed late, for another device, by another family, or twice", async () => {
    const secret = createPairingSecret("robot");
    const setup = await start(secret);
    const device = await redeem(secret);
    const stranger = await t.createAccount(`stranger-${(seq += 1)}@example.com`);
    const complete = async (over: { accountId?: string; deviceId?: string } = {}, now?: Date) =>
      completeDeviceSetup(
        t.serviceDb,
        {
          accountId,
          id: setup.id,
          deviceId: device.identity.deviceId,
          delivery: await deliver(secret, device, new Uint8Array(32), "k1"),
          trustEnc: vault.encryptJson({}),
          ...over,
        },
        now,
      );
    await expect(complete({}, new Date(Date.now() + 11 * 60_000))).rejects.toMatchObject({ code: "expired" });
    await expect(complete({ deviceId: "someone-else-0001" })).rejects.toMatchObject({ code: "not_found" });
    await expect(complete({ accountId: stranger })).rejects.toMatchObject({ code: "not_found" });
    await complete();
    await expect(complete()).rejects.toMatchObject({ code: "not_found" });
  });

  it("is refused while its short id is in use, for a stranger's kid, or while switched off", async () => {
    const secret = createPairingSecret("robot");
    await start(secret);
    await expect(start(secret)).rejects.toMatchObject({ code: "lookup_taken" });
    const stranger = await t.createAccount(`stranger-${(seq += 1)}@example.com`);
    const theirs = await newKid(stranger);
    await expect(start(createPairingSecret("robot"), theirs)).rejects.toMatchObject({ code: "not_found" });
    await enable(["robot"]);
    expect(await enabledDeviceKinds(t.serviceDb)).toEqual(["robot"]);
    await expect(start(createPairingSecret("explorer"))).rejects.toMatchObject({ code: "not_enabled" });
  });

  it("waits for an explorer until everything of the kid is under the kid's key", async () => {
    const old = await createKid(t.serviceDb, {
      account_id: accountId,
      display_name: vault.encryptField("Ben"),
      social_id: `SETUP${(seq += 1)}`,
    });
    await expect(start(createPairingSecret("explorer"), old.id)).rejects.toMatchObject({ code: "kid_not_ready" });
    await createDataKey(t.serviceDb, accountId, "kid", old.id, vault.createDataKey("kid", old.id).row);
    await expect(start(createPairingSecret("explorer"), old.id)).rejects.toMatchObject({ code: "kid_not_ready" });
    // A robot opens both and can start right away.
    await start(createPairingSecret("robot"), old.id);
  });

  it("never hands an explorer another key than its kid's current one", async () => {
    const secret = createPairingSecret("explorer");
    const setup = await start(secret);
    const device = await redeem(secret);
    const ben = await newKid();
    for (const keyId of ["k1", vault.currentKeyId("kid", ben)!]) {
      await expect(
        completeDeviceSetup(t.serviceDb, {
          accountId,
          id: setup.id,
          deviceId: device.identity.deviceId,
          delivery: await deliver(secret, device, new Uint8Array(32), keyId),
          trustEnc: vault.encryptJson({}),
        }),
      ).rejects.toMatchObject({ code: "key_outdated" });
    }
  });
});

describe("a connected device", () => {
  it("is gone at once when the parent removes it, key and all", async () => {
    const { clientId, deviceId } = await pair("explorer");
    expect(await wasDeviceRevoked(t.serviceDb, deviceId)).toBe(false);
    await revokeClient(t.scopedDb(accountId), t.serviceDb, accountId, clientId);
    expect(await getActiveDeviceClient(t.serviceDb, accountId, deviceId, "explorer")).toBeNull();
    expect(await getActivePairedClient(t.serviceDb, deviceId)).toBeNull();
    expect(await wasDeviceRevoked(t.serviceDb, deviceId)).toBe(true);
    const row = await t.serviceDb.selectFrom("authorized_clients").selectAll().where("id", "=", clientId).executeTakeFirstOrThrow();
    expect(row.kid_key_wrap).toBeNull();

    const robot = await pair("robot");
    await revokeClient(t.scopedDb(accountId), t.serviceDb, accountId, robot.clientId);
    expect((await getStoredVaultKeys(t.serviceDb, accountId))?.deviceWraps).toEqual([]);
  });

  it("lets a robot reach the kids the parent allows; its own kid always stays", async () => {
    const ben = await newKid();
    const { clientId, deviceId } = await pair("robot");
    const db = t.scopedDb(accountId);
    const reach = async () => (await getActiveDeviceClient(t.serviceDb, accountId, deviceId, "robot"))?.kid_ids;
    await setDeviceKids(db, accountId, clientId, [ben]);
    expect(await reach()).toEqual([mia, ben]);
    const [entry] = await listAuthorizedClients(db, t.serviceDb, accountId);
    expect(entry).toMatchObject({ kind: "robot", kid_ids: [mia, ben] });
    await setDeviceKids(db, accountId, clientId, []);
    expect(await reach()).toEqual([mia]);

    const stranger = await t.createAccount(`stranger-${(seq += 1)}@example.com`);
    const theirs = await newKid(stranger);
    await expect(setDeviceKids(db, accountId, clientId, [theirs])).rejects.toMatchObject({ code: "not_found" });
    const explorer = await pair("explorer");
    await expect(setDeviceKids(db, accountId, explorer.clientId, [ben])).rejects.toMatchObject({ code: "not_found" });
  });

  it("hands a robot only the keys of its kids and their personas", async () => {
    await newKid();
    const persona = async (name: string) => {
      const id = randomUuid();
      const { row } = vault.createDataKey("persona", id);
      await createPersona(t.serviceDb, { id, account_id: accountId, name: `enc:v1:${row.id}:${name}:x`, soul: `enc:v1:${row.id}:x:x` }, row);
      vault.loadDataKeys([row]);
      return { id, keyId: row.id };
    };
    const used = await persona("used");
    await persona("unused");
    const grant = vault.grantPersonaKey(used.id, mia)!;
    await t.serviceDb.insertInto("data_key_grants").values({ ...grant, account_id: accountId }).execute();
    await t.serviceDb.updateTable("companions").set({ persona_id: used.id }).where("kid_id", "=", mia).execute();
    const keys = await listDataKeysForKids(t.scopedDb(accountId), accountId, [mia]);
    expect(keys.map((k) => k.id).sort()).toEqual([vault.currentKeyId("kid", mia), used.keyId].sort());
  });

  it("gets the kid's new key after the old one was replaced", async () => {
    const { clientId, deviceId, secret, device, keyId } = await pair("explorer");
    const { row } = vault.createDataKey("kid", mia);
    await createDataKey(t.serviceDb, accountId, "kid", mia, row, keyId);
    const db = t.scopedDb(accountId);
    const old = await deliver(secret, device, new Uint8Array(32), keyId);
    await expect(setExplorerKey(db, accountId, clientId, old)).rejects.toMatchObject({ code: "key_outdated" });
    const next = await deliver(secret, device, new Uint8Array(32).fill(5), row.id);
    await setExplorerKey(db, accountId, clientId, next);
    expect((await getDeviceSelf(db, accountId, deviceId, [mia])).kid_key).toEqual(next);
  });
});
