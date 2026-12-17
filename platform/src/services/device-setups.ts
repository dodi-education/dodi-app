/**
 * Pairing dodi devices (robot, explorer) with a family, the platform's half:
 * it passes the messages of @dodi/protocol/device-pairing between the parent's
 * app and the device. The proofs inside are for the two of them; the platform
 * can't check them and says nothing about whether they are right.
 *
 *   open → redeemed (a device showed up) → completed (the app handed it a key)
 *        ↘ cancelled (the app refused it, or the parent changed their mind)
 *
 * Runs on serviceDb: a device redeeming a code belongs to no account yet.
 */
import { DEVICE_SETUP_TTL_MS, PAIRED_DEVICE_KINDS, type PairedDeviceKind } from "@dodi/protocol/device-pairing";
import type { DeviceSetup } from "@dodi/types/database";
import type { KemWrappedKey } from "@dodi/crypto";

import type { Db } from "@/lib/db";

import { countValuesToReseal } from "./key-conversion";
import { appendDeviceWrap } from "./vault-keys";

export class DeviceSetupError extends Error {
  constructor(
    readonly code:
      | "not_found"
      /** Parents can't add this kind of device yet. */
      | "not_enabled"
      /** The kid has no key of its own yet, or not everything moved under it. */
      | "kid_not_ready"
      /** The app drew a lookup id that is in use: draw another. */
      | "lookup_taken"
      /** Another device redeemed this code. */
      | "code_used"
      | "expired"
      /** Not the key this device should get (the kid's key changed meanwhile). */
      | "key_outdated",
  ) {
    super(code);
    this.name = "DeviceSetupError";
  }
}

/** Which devices parents can add (platform_config). */
export async function enabledDeviceKinds(serviceDb: Db): Promise<PairedDeviceKind[]> {
  const row = await serviceDb
    .selectFrom("platform_config")
    .select("value")
    .where("key", "=", "device_pairing")
    .executeTakeFirst();
  const kinds = (row?.value as { kinds?: unknown } | undefined)?.kinds;
  return Array.isArray(kinds) ? PAIRED_DEVICE_KINDS.filter((k) => kinds.includes(k)) : [];
}

async function currentKidKeyId(db: Db, accountId: string, kidId: string): Promise<string | null> {
  const row = await db
    .selectFrom("data_keys")
    .select("id")
    .where("account_id", "=", accountId)
    .where("kid_id", "=", kidId)
    .where("is_current", "=", true)
    .executeTakeFirst();
  return row?.id ?? null;
}

export async function createDeviceSetup(
  db: Db,
  input: { accountId: string; kidId: string; kind: PairedDeviceKind; lookupId: string },
  now: Date = new Date(),
): Promise<{ id: string; expires_at: string }> {
  const { accountId, kidId, kind, lookupId } = input;
  if (!(await enabledDeviceKinds(db)).includes(kind)) throw new DeviceSetupError("not_enabled");
  const kid = await db
    .selectFrom("kids")
    .select("id")
    .where("id", "=", kidId)
    .where("account_id", "=", accountId)
    .executeTakeFirst();
  if (!kid) throw new DeviceSetupError("not_found");
  if (kind === "explorer") {
    // It gets nothing but the kid's key: anything still under the family's
    // would be unreadable to it.
    const keyId = await currentKidKeyId(db, accountId, kidId);
    if (!keyId || (await countValuesToReseal(db, accountId, "kid", kidId, keyId)) > 0) {
      throw new DeviceSetupError("kid_not_ready");
    }
  }
  return db.transaction().execute(async (trx) => {
    // Old setups have nothing left to say. Kept for one more term, so a device
    // whose setup was completed at the last second can still pick up its key.
    await trx
      .deleteFrom("device_setups")
      .where("expires_at", "<", new Date(now.getTime() - DEVICE_SETUP_TTL_MS).toISOString())
      .execute();
    const created = await trx
      .insertInto("device_setups")
      .values({
        account_id: accountId,
        kid_id: kidId,
        kind,
        lookup_id: lookupId,
        expires_at: new Date(now.getTime() + DEVICE_SETUP_TTL_MS).toISOString(),
      })
      .onConflict((oc) => oc.doNothing())
      .returning(["id", "expires_at"])
      .executeTakeFirst();
    if (!created) throw new DeviceSetupError("lookup_taken");
    return created;
  });
}

/** The parent's view: how far it is, and the device that showed up. */
export async function getDeviceSetup(
  db: Db,
  accountId: string,
  id: string,
  now: Date = new Date(),
): Promise<DeviceSetup | null> {
  const setup = await db
    .selectFrom("device_setups")
    .selectAll()
    .where("id", "=", id)
    .where("account_id", "=", accountId)
    .executeTakeFirst();
  if (!setup || (setup.status !== "completed" && isExpired(setup, now))) return null;
  return setup;
}

const isExpired = (setup: Pick<DeviceSetup, "expires_at">, now: Date): boolean =>
  new Date(setup.expires_at).getTime() <= now.getTime();

/** The parent gave up, or the device's proof was wrong: the code is dead. */
export async function cancelDeviceSetup(db: Db, accountId: string, id: string): Promise<void> {
  await db
    .updateTable("device_setups")
    .set({ status: "cancelled" })
    .where("id", "=", id)
    .where("account_id", "=", accountId)
    .where("status", "in", ["open", "redeemed"])
    .execute();
}

export interface RedeemInput {
  lookupId: string;
  kind: PairedDeviceKind;
  deviceId: string;
  kemPublicKey: string;
  signPublicKey: string;
  kemKeySignature: string;
  proof: string;
  name: string | null;
}

/**
 * A device redeems a code. The first one wins; the same device repeating
 * itself (a lost answer) is fine.
 */
export async function redeemDeviceSetup(db: Db, input: RedeemInput, now: Date = new Date()): Promise<void> {
  const redeemed = await db
    .updateTable("device_setups")
    .set({
      status: "redeemed",
      device_id: input.deviceId,
      kem_public_key: input.kemPublicKey,
      sign_public_key: input.signPublicKey,
      kem_key_signature: input.kemKeySignature,
      device_proof: input.proof,
      device_name: input.name,
    })
    .where("lookup_id", "=", input.lookupId)
    .where("kind", "=", input.kind)
    .where("status", "=", "open")
    .where("expires_at", ">", now.toISOString())
    .returning("id")
    .executeTakeFirst();
  if (redeemed) return;
  const used = await db
    .selectFrom("device_setups")
    .select("device_id")
    .where("lookup_id", "=", input.lookupId)
    .where("status", "in", ["redeemed", "completed"])
    .where("expires_at", ">", now.toISOString())
    .executeTakeFirst();
  if (!used) throw new DeviceSetupError("not_found");
  if (used.device_id !== input.deviceId) throw new DeviceSetupError("code_used");
}

/** A key as the device picks it up: wrapped to it, with the family's proof. */
export interface StoredKeyDelivery {
  key_id: string;
  wrap: KemWrappedKey;
  proof: string;
}

/**
 * The parent's app verified the device: it becomes one of the family's
 * devices, with the key made for it, and can sign in from now on.
 */
export async function completeDeviceSetup(
  db: Db,
  input: {
    accountId: string;
    id: string;
    deviceId: string;
    delivery: StoredKeyDelivery;
    trustEnc: string;
  },
  now: Date = new Date(),
): Promise<{ clientId: string }> {
  const { accountId, delivery } = input;
  return db.transaction().execute(async (trx) => {
    const setup = await trx
      .selectFrom("device_setups")
      .selectAll()
      .where("id", "=", input.id)
      .where("account_id", "=", accountId)
      .forUpdate()
      .executeTakeFirst();
    if (!setup || setup.status !== "redeemed" || setup.device_id !== input.deviceId) {
      throw new DeviceSetupError("not_found");
    }
    if (isExpired(setup, now)) throw new DeviceSetupError("expired");
    const expectedKeyId =
      setup.kind === "explorer" ? await currentKidKeyId(trx, accountId, setup.kid_id) : "k1";
    if (delivery.key_id !== expectedKeyId) throw new DeviceSetupError("key_outdated");

    const deliveryJson = JSON.stringify(delivery);
    const { id: clientId } = await trx
      .insertInto("authorized_clients")
      .values({
        account_id: accountId,
        device_id: setup.device_id,
        kem_public_key: setup.kem_public_key!,
        sign_public_key: setup.sign_public_key,
        kem_key_signature: setup.kem_key_signature,
        name: setup.device_name,
        kind: setup.kind,
        status: "active",
        kid_key_wrap: setup.kind === "explorer" ? deliveryJson : null,
        trust_enc: input.trustEnc,
        enrolled_at: now.toISOString(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("authorized_client_kids")
      .values({ client_id: clientId, kid_id: setup.kid_id, account_id: accountId, is_default: true })
      .execute();
    if (setup.kind === "robot") {
      const isAdded = await appendDeviceWrap(trx, accountId, {
        deviceId: setup.device_id,
        deviceKemPublicKey: setup.kem_public_key!,
        wrapped: delivery.wrap,
      });
      if (!isAdded) throw new DeviceSetupError("not_found");
    }
    await trx
      .updateTable("device_setups")
      .set({ status: "completed", key_delivery: deliveryJson })
      .where("id", "=", setup.id)
      .execute();
    return { clientId };
  });
}

export type DeviceSetupStatus =
  | { status: "waiting" }
  | { status: "cancelled" }
  | { status: "completed"; account_id: string; kid_id: string; delivery: StoredKeyDelivery };

/** What the device that redeemed a code is told. Anything else is "cancelled": start over. */
export async function deviceSetupStatus(
  db: Db,
  input: { lookupId: string; deviceId: string },
  now: Date = new Date(),
): Promise<DeviceSetupStatus> {
  const setup = await db
    .selectFrom("device_setups")
    .selectAll()
    .where("lookup_id", "=", input.lookupId)
    .where("device_id", "=", input.deviceId)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  if (setup?.status === "completed") {
    return {
      status: "completed",
      account_id: setup.account_id,
      kid_id: setup.kid_id,
      delivery: JSON.parse(setup.key_delivery!) as StoredKeyDelivery,
    };
  }
  if (setup?.status === "redeemed" && !isExpired(setup, now)) return { status: "waiting" };
  return { status: "cancelled" };
}

// ----- Later changes ------------------------------------------------------------------

/** The kids a robot may reach. The one it was set up for always stays. */
export async function setDeviceKids(
  db: Db,
  accountId: string,
  clientId: string,
  kidIds: readonly string[],
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const client = await trx
      .selectFrom("authorized_clients")
      .select("id")
      .where("id", "=", clientId)
      .where("account_id", "=", accountId)
      .where("kind", "=", "robot")
      .where("status", "=", "active")
      .executeTakeFirst();
    if (!client) throw new DeviceSetupError("not_found");
    const owned =
      kidIds.length === 0
        ? []
        : await trx
            .selectFrom("kids")
            .select("id")
            .where("account_id", "=", accountId)
            .where("id", "in", [...kidIds])
            .execute();
    if (owned.length !== new Set(kidIds).size) throw new DeviceSetupError("not_found");
    await trx
      .deleteFrom("authorized_client_kids")
      .where("client_id", "=", clientId)
      .where("is_default", "=", false)
      .execute();
    if (owned.length > 0) {
      await trx
        .insertInto("authorized_client_kids")
        .values(owned.map((kid) => ({ client_id: clientId, kid_id: kid.id, account_id: accountId })))
        .onConflict((oc) => oc.columns(["client_id", "kid_id"]).doNothing())
        .execute();
    }
  });
}

/** Hand an explorer its kid's current key (the kid got a new one). */
export async function setExplorerKey(
  db: Db,
  accountId: string,
  clientId: string,
  delivery: StoredKeyDelivery,
): Promise<void> {
  const client = await db
    .selectFrom("authorized_clients")
    .innerJoin("authorized_client_kids", "authorized_client_kids.client_id", "authorized_clients.id")
    .select("authorized_client_kids.kid_id")
    .where("authorized_clients.id", "=", clientId)
    .where("authorized_clients.account_id", "=", accountId)
    .where("authorized_clients.kind", "=", "explorer")
    .where("authorized_clients.status", "=", "active")
    .executeTakeFirst();
  if (!client) throw new DeviceSetupError("not_found");
  if (delivery.key_id !== (await currentKidKeyId(db, accountId, client.kid_id))) {
    throw new DeviceSetupError("key_outdated");
  }
  await db
    .updateTable("authorized_clients")
    .set({ kid_key_wrap: JSON.stringify(delivery) })
    .where("id", "=", clientId)
    .execute();
}
