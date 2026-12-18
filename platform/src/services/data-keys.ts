/**
 * Data keys (a kid's or persona's own key) and grants (a persona's key for a
 * kid's devices). Everything here is opaque: the server stores which key
 * belongs to whom and refuses values that carry another label (database
 * triggers), but can open none of it. See @dodi/vault data-keys.
 */
import { sql } from "kysely";

import type { DataKeyKind, StoredDataKey, StoredDataKeyGrant } from "@dodi/vault/data-keys";

import type { Db } from "@/lib/db";

import { countValuesUnder } from "./key-conversion";

export class DataKeyError extends Error {
  constructor(
    readonly code:
      | "not_found"
      /** The subject has a current key already, or not the one being replaced. */
      | "key_exists"
      /** Values still carry the label of the key to delete. */
      | "key_in_use",
  ) {
    super(code);
    this.name = "DataKeyError";
  }
}

/** Whether clients create data keys and convert existing data (platform_config, serviceDb only). */
export async function areDataKeysEnabled(serviceDb: Db): Promise<boolean> {
  const row = await serviceDb
    .selectFrom("platform_config")
    .select("value")
    .where("key", "=", "data_keys")
    .executeTakeFirst();
  return (row?.value as { is_enabled?: unknown } | undefined)?.is_enabled === true;
}

/** The family's data keys, replaced ones included, as clients load them. */
export async function listDataKeys(
  db: Db,
  accountId: string,
  options: { kinds?: readonly DataKeyKind[] } = {},
): Promise<StoredDataKey[]> {
  const kinds = options.kinds ?? (["kid", "persona"] as const);
  if (kinds.length === 0) return [];
  const rows = await db
    .selectFrom("data_keys")
    .select(["id", "kind", "kid_id", "persona_id", "key_enc", "is_current"])
    .where("account_id", "=", accountId)
    .where("kind", "in", [...kinds])
    .orderBy("created_at", "asc")
    .execute();
  return rows.map(({ kid_id, persona_id, ...row }) => ({
    ...row,
    subject_id: (kid_id ?? persona_id)!,
  }));
}

/** The keys of these kids and of the personas their companions use: what a globe may open. */
export async function listDataKeysForKids(
  db: Db,
  accountId: string,
  kidIds: readonly string[],
): Promise<StoredDataKey[]> {
  if (kidIds.length === 0) return [];
  const [keys, used] = await Promise.all([
    listDataKeys(db, accountId),
    db
      .selectFrom("companions")
      .select("persona_id")
      .where("account_id", "=", accountId)
      .where("kid_id", "in", [...kidIds])
      .execute(),
  ]);
  const subjects = new Set([...kidIds, ...used.map((c) => c.persona_id)]);
  return keys.filter((key) => subjects.has(key.subject_id));
}

/** A client's new key: the label and the sealed key. */
export type NewDataKey = Pick<StoredDataKey, "id" | "key_enc">;

/**
 * Store a kid's or persona's key. Without `replaces` the subject must not have
 * one; with it, that must be the current one (which then only opens old
 * values). Two devices doing this at once: one wins, the other gets
 * `key_exists` and loads the winner's.
 */
export async function createDataKey(
  db: Db,
  accountId: string,
  kind: DataKeyKind,
  subjectId: string,
  key: NewDataKey,
  replaces?: string,
): Promise<void> {
  const run = async (trx: Db): Promise<void> => {
    if (replaces !== undefined) {
      const replaced = await trx
        .updateTable("data_keys")
        .set({ is_current: false })
        .where("id", "=", replaces)
        .where("account_id", "=", accountId)
        .where(kind === "kid" ? "kid_id" : "persona_id", "=", subjectId)
        .where("is_current", "=", true)
        .returning("id")
        .executeTakeFirst();
      if (!replaced) throw new DataKeyError("key_exists");
    }
    const subject = await trx
      .selectFrom(kind === "kid" ? "kids" : "personas")
      .select("id")
      .where("id", "=", subjectId)
      .where("account_id", "=", accountId)
      .executeTakeFirst();
    if (!subject) throw new DataKeyError("not_found");
    const stored = await trx
      .insertInto("data_keys")
      .values({
        id: key.id,
        account_id: accountId,
        kind,
        kid_id: kind === "kid" ? subjectId : null,
        persona_id: kind === "persona" ? subjectId : null,
        key_enc: key.key_enc,
      })
      // One current key per subject (partial unique indexes).
      .onConflict((oc) => oc.doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!stored) throw new DataKeyError("key_exists");
  };
  await (db.isTransaction ? run(db) : db.transaction().execute(run));
}

/** Store (or renew) a persona's key for a kid. */
export async function putDataKeyGrant(
  db: Db,
  accountId: string,
  grant: StoredDataKeyGrant,
): Promise<void> {
  const owned = await db
    .selectFrom("data_keys")
    .select("id")
    .where("id", "=", grant.key_id)
    .where("account_id", "=", accountId)
    .where("kind", "=", "persona")
    .executeTakeFirst();
  const kid = await db
    .selectFrom("kids")
    .select("id")
    .where("id", "=", grant.kid_id)
    .where("account_id", "=", accountId)
    .executeTakeFirst();
  if (!owned || !kid) throw new DataKeyError("not_found");
  await db
    .insertInto("data_key_grants")
    .values({ ...grant, account_id: accountId })
    .onConflict((oc) =>
      oc.columns(["key_id", "kid_id"]).doUpdateSet({ key_enc: grant.key_enc }),
    )
    .execute();
}

/**
 * The grants a kid's devices would miss: personas its companions use whose
 * current key is not sealed under the kid's current key.
 */
export async function listMissingGrants(
  db: Db,
  accountId: string,
): Promise<Array<{ persona_id: string; kid_id: string }>> {
  return db
    .selectFrom("companions")
    .innerJoin("data_keys as kid_key", (join) =>
      join
        .onRef("kid_key.kid_id", "=", "companions.kid_id")
        .on("kid_key.is_current", "=", true),
    )
    .innerJoin("data_keys as persona_key", (join) =>
      join
        .onRef("persona_key.persona_id", "=", "companions.persona_id")
        .on("persona_key.is_current", "=", true),
    )
    .leftJoin("data_key_grants as grant", (join) =>
      join
        .onRef("grant.kid_id", "=", "companions.kid_id")
        .onRef("grant.key_id", "=", "persona_key.id")
        .on(sql<boolean>`starts_with("grant".key_enc, 'enc:v1:' || kid_key.id || ':')`),
    )
    .select(["persona_key.persona_id as persona_id", "companions.kid_id as kid_id"])
    .distinct()
    .where("companions.account_id", "=", accountId)
    .where("grant.key_id", "is", null)
    .$narrowType<{ persona_id: string }>()
    .execute();
}

/**
 * Drop a replaced key once nothing carries its label any more. From then on a
 * device that still knows it can open nothing the server hands out.
 */
export async function deleteReplacedDataKey(
  db: Db,
  accountId: string,
  keyId: string,
): Promise<void> {
  const run = async (trx: Db): Promise<void> => {
    const key = await trx
      .selectFrom("data_keys")
      .select(["kind", "kid_id", "persona_id", "is_current"])
      .where("id", "=", keyId)
      .where("account_id", "=", accountId)
      .executeTakeFirst();
    if (!key) throw new DataKeyError("not_found");
    if (key.is_current) throw new DataKeyError("key_in_use");
    const subjectId = (key.kid_id ?? key.persona_id)!;
    if ((await countValuesUnder(trx, accountId, key.kind, subjectId, keyId)) > 0) {
      throw new DataKeyError("key_in_use");
    }
    await trx.deleteFrom("data_keys").where("id", "=", keyId).execute();
  };
  await (db.isTransaction ? run(db) : db.transaction().execute(run));
}
