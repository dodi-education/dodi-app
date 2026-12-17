/**
 * Re-sealing existing values under a kid's or persona's current key: the
 * server's half. A client asks for values that carry another label, opens and
 * re-seals them, and sends them back; the server swaps each one only if it is
 * still the value the client was given, so an edit made meanwhile always wins.
 *
 * Which values are left is read off their labels, so the work can stop at any
 * point and go on later, on any device. Contents stay opaque.
 *
 * Runs on serviceDb (friendships are not writable for the app role), so every
 * statement names the account.
 */
import { sql, type RawBuilder } from "kysely";

import type { DataKeyKind } from "@dodi/vault/data-keys";

import type { Db } from "@/lib/db";

/** One sealed column of a kid's or persona's data. */
interface SealedColumn {
  /** Stable name the client echoes back: "<table>.<column>". */
  name: string;
  table: string;
  /** The stored value, as text. */
  value: RawBuilder<string | null>;
  /** The SET expression that stores `next`. */
  assign: (next: string) => RawBuilder<unknown>;
  /** The rows that belong to the subject, account included. */
  where: (accountId: string, subjectId: string) => RawBuilder<boolean>;
}

const plain = (
  table: string,
  column: string,
  where: SealedColumn["where"],
): SealedColumn => ({
  name: `${table}.${column}`,
  table,
  value: sql<string | null>`${sql.ref(column)}`,
  assign: (next) => sql`${sql.ref(column)} = ${next}`,
  where,
});

const isKid: SealedColumn["where"] = (accountId, kidId) =>
  sql`id = ${kidId} and account_id = ${accountId}`;
const ofKid: SealedColumn["where"] = (accountId, kidId) =>
  sql`kid_id = ${kidId} and account_id = ${accountId}`;
const ofOwnSnapshots: SealedColumn["where"] = (accountId, kidId) =>
  sql`kid_id = ${kidId} and account_id = ${accountId} and origin <> 'received'`;

/** Everything sealed under a kid's key. A new sealed column of a kid belongs here and in guard_kid_sealing(). */
const KID_COLUMNS: readonly SealedColumn[] = [
  plain("kids", "display_name", isKid),
  plain("kids", "birthdate", isKid),
  plain("kids", "parent_notes", isKid),
  plain("kids", "memory", isKid),
  plain("kids", "avatar_config", isKid),
  plain("kids", "avatar_pin", isKid),
  plain("kids", "unlocked_assets_enc", isKid),
  plain("kids", "friend_secret_keys", isKid),
  {
    name: "kids.date_preferences.timeZoneEnc",
    table: "kids",
    value: sql<string | null>`date_preferences->>'timeZoneEnc'`,
    assign: (next) =>
      sql`date_preferences = jsonb_set(date_preferences, '{timeZoneEnc}', to_jsonb(${next}::text))`,
    where: isKid,
  },
  plain("companions", "name_enc", ofKid),
  plain("companions", "look_enc", ofKid),
  plain(
    "custom_tricks",
    "trick_enc",
    (accountId, kidId) =>
      sql`account_id = ${accountId} and companion_id in (select c.id from companions c where c.kid_id = ${kidId})`,
  ),
  plain("memories", "content_enc", ofKid),
  plain("transcripts", "content_enc", ofKid),
  plain("transcript_entries", "content_enc", ofKid),
  plain(
    "friendships",
    "nickname",
    (accountId, kidId) => sql`requester_kid_id = ${kidId} and requester_account_id = ${accountId}`,
  ),
  plain("game_snapshots", "info_enc", ofOwnSnapshots),
  plain("game_snapshots", "payload_enc", ofOwnSnapshots),
];

const PERSONA_COLUMNS: readonly SealedColumn[] = [
  plain("personas", "name", isKid),
  plain("personas", "soul", isKid),
];

const columnsOf = (kind: DataKeyKind): readonly SealedColumn[] =>
  kind === "kid" ? KID_COLUMNS : PERSONA_COLUMNS;

const hasLabel = (value: RawBuilder<string | null>, keyId: string): RawBuilder<boolean> =>
  sql<boolean>`starts_with(${value}, ${`enc:v1:${keyId}:`})`;

export interface ValueToReseal {
  column: string;
  id: string;
  value: string;
}

export interface ResealBatch {
  values: ValueToReseal[];
  /** Pass back for the next batch; null = that was the last one. */
  next: string | null;
}

/** Rows read per query, and the size after which a batch is sent as it is. */
const BATCH_ROWS = 200;
const BATCH_CHARS = 1_500_000;

/**
 * The next values that do not carry `keyId`, from `cursor` on. The cursor
 * moves past everything handed out, so a value a client cannot open is
 * skipped instead of coming back forever.
 */
export async function nextValuesToReseal(
  db: Db,
  input: {
    accountId: string;
    kind: DataKeyKind;
    subjectId: string;
    keyId: string;
    cursor?: string | null;
  },
): Promise<ResealBatch> {
  const columns = columnsOf(input.kind);
  const [startAt, startAfter] = parseCursor(input.cursor);
  const values: ValueToReseal[] = [];
  let chars = 0;
  for (let i = startAt; i < columns.length; i++) {
    const column = columns[i];
    const after = i === startAt ? startAfter : null;
    // Ids and sizes first: a page of snapshots can be hundreds of megabytes.
    const { rows } = await sql<{ id: string; chars: number }>`
      select id, char_length(${column.value}) as chars from ${sql.table(column.table)}
      where ${column.where(input.accountId, input.subjectId)}
        and ${column.value} is not null
        and not ${hasLabel(column.value, input.keyId)}
        ${after ? sql`and id > ${after}` : sql``}
      order by id limit ${BATCH_ROWS}`.execute(db);
    for (const row of rows) {
      if (values.length > 0 && chars + row.chars > BATCH_CHARS) {
        return { values, next: cursorAfter(values[values.length - 1], columns) };
      }
      const { rows: found } = await sql<{ value: string | null }>`
        select ${column.value} as value from ${sql.table(column.table)} where id = ${row.id}`.execute(db);
      const value = found[0]?.value;
      if (value == null) continue;
      values.push({ column: column.name, id: row.id, value });
      chars += value.length;
      if (values.length >= BATCH_ROWS) {
        return { values, next: cursorAfter(values[values.length - 1], columns) };
      }
    }
  }
  return { values, next: null };
}

function cursorAfter(last: ValueToReseal, columns: readonly SealedColumn[]): string {
  return `${columns.findIndex((c) => c.name === last.column)}:${last.id}`;
}

function parseCursor(cursor: string | null | undefined): [number, string | null] {
  const match = /^(\d{1,2}):([0-9a-f-]{36})$/.exec(cursor ?? "");
  return match ? [Number(match[1]), match[2]] : [0, null];
}

export interface ResealedValue {
  column: string;
  id: string;
  /** SHA-256 (hex) of the value the client was given. */
  previous_sha256: string;
  value: string;
}

/**
 * Store re-sealed values. Returns how many were swapped; the others changed
 * since (and were then sealed by the edit itself) or are gone. A value under
 * another label than the current key raises the sealing guard's error.
 */
export async function storeResealedValues(
  db: Db,
  input: {
    accountId: string;
    kind: DataKeyKind;
    subjectId: string;
    values: readonly ResealedValue[];
  },
): Promise<{ stored: number }> {
  const columns = new Map(columnsOf(input.kind).map((c) => [c.name, c]));
  return db.transaction().execute(async (trx) => {
    // Same content under another key: timestamps and versions stay as they are.
    await sql`select set_config('app.is_resealing', 'on', true)`.execute(trx);
    let stored = 0;
    for (const item of input.values) {
      const column = columns.get(item.column);
      if (!column) continue;
      const { rows } = await sql<{ id: string }>`
        update ${sql.table(column.table)} set ${column.assign(item.value)}
        where id = ${item.id}
          and ${column.where(input.accountId, input.subjectId)}
          and encode(sha256(convert_to(${column.value}, 'UTF8')), 'hex') = ${item.previous_sha256}
        returning id`.execute(trx);
      stored += rows.length;
    }
    return { stored };
  });
}

/** How many of the subject's values are NOT sealed under `keyId`. 0 = fully converted. */
export function countValuesToReseal(
  db: Db,
  accountId: string,
  kind: DataKeyKind,
  subjectId: string,
  keyId: string,
): Promise<number> {
  return countValues(db, accountId, kind, subjectId, (value) => sql<boolean>`not ${hasLabel(value, keyId)}`);
}

/** How many of the subject's values still carry `keyId`'s label. */
export function countValuesUnder(
  db: Db,
  accountId: string,
  kind: DataKeyKind,
  subjectId: string,
  keyId: string,
): Promise<number> {
  return countValues(db, accountId, kind, subjectId, (value) => hasLabel(value, keyId));
}

async function countValues(
  db: Db,
  accountId: string,
  kind: DataKeyKind,
  subjectId: string,
  matches: (value: RawBuilder<string | null>) => RawBuilder<boolean>,
): Promise<number> {
  const counts = columnsOf(kind).map(
    (c) => sql`select count(*) as n from ${sql.table(c.table)}
      where ${c.where(accountId, subjectId)} and ${c.value} is not null and ${matches(c.value)}`,
  );
  const { rows } = await sql<{ total: number }>`
    select coalesce(sum(n), 0)::int as total from (${sql.join(counts, sql` union all `)}) as counted`.execute(db);
  return rows[0].total;
}
