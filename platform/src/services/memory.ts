/**
 * Transcript + structured memory persistence. Content fields arrive as opaque
 * client ciphertext (content_enc); the server never decrypts.
 */

import { jsonObjectFrom } from "kysely/helpers/postgres";

import type {
  Memory,
  MemoryInsert,
  MemorySource,
  MemorySourceInsert,
  MemorySourceWithEntry,
  MemoryUpdate,
  Transcript,
  TranscriptEntry,
  TranscriptEntryInsert,
  TranscriptInsert,
} from "@dodi/types/database";

import type { Db } from "@/lib/db";

// ---------------------------------------------------------------------------
// Transcripts
// ---------------------------------------------------------------------------

/** Upsert the day row whatever its version (apps released before versions). */
async function upsertTranscript(
  db: Db,
  input: {
    accountId: string;
    kidId: string;
    localDate: string;
    personaId?: string | null;
    status?: Transcript["status"];
    /** E2EE full-day mirror blob; replaces the stored mirror when provided. */
    contentEnc?: string;
  },
): Promise<Transcript> {
  const payload: TranscriptInsert = {
    account_id: input.accountId,
    kid_id: input.kidId,
    local_date: input.localDate,
    persona_id: input.personaId ?? null,
    status: input.status ?? "open",
    updated_at: new Date().toISOString(),
  };
  if (input.contentEnc !== undefined) payload.content_enc = input.contentEnc;

  return db
    .insertInto("transcripts")
    .values(payload)
    .onConflict((oc) =>
      oc.columns(["kid_id", "local_date"]).doUpdateSet((eb) => ({
        // Every column the payload carries is overwritten on conflict, exactly
        // like the former PostgREST upsert (merge-duplicates semantics).
        account_id: eb.ref("excluded.account_id"),
        persona_id: eb.ref("excluded.persona_id"),
        status: eb.ref("excluded.status"),
        updated_at: eb.ref("excluded.updated_at"),
        ...(input.contentEnc !== undefined
          ? { content_enc: eb.ref("excluded.content_enc") }
          : {}),
      })),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

export interface SaveTranscriptDayInput {
  accountId: string;
  kidId: string;
  localDate: string;
  personaId: string | null;
  /** E2EE full-day mirror blob; replaces the stored one. */
  contentEnc: string;
  /**
   * The version of the day this save was merged onto; 0 = the writer saw no
   * such day. Undefined: an app from before versions, which overwrites.
   */
  expectedVersion?: number;
  entries: Array<
    Pick<TranscriptEntryInsert, "id" | "role" | "content_enc" | "occurred_at">
  >;
}

export type SaveTranscriptDayResult =
  | { status: "saved"; transcript: Transcript; insertedCount: number }
  /** Another device saved first: merge onto `current` (null = no such day) and retry. */
  | { status: "conflict"; current: Transcript | null };

/**
 * Save a day's conversation: its mirror (status back to open) and the new
 * entry rows, together or not at all. Several devices may talk to the same
 * kid, so a save based on an older version of the day is refused.
 */
export async function saveTranscriptDay(
  db: Db,
  input: SaveTranscriptDayInput,
): Promise<SaveTranscriptDayResult> {
  return db.transaction().execute(async (trx) => {
    const transcript = await writeDay(trx, input);
    if (!transcript) {
      return {
        status: "conflict" as const,
        current: await getTranscriptByDay(trx, input.kidId, input.localDate),
      };
    }
    const inserted = await insertTranscriptEntries(
      trx,
      input.entries.map((e) => ({
        ...e,
        transcript_id: transcript.id,
        account_id: input.accountId,
        kid_id: input.kidId,
      })),
    );
    return {
      status: "saved" as const,
      transcript,
      insertedCount: inserted.length,
    };
  });
}

/** Write the day row; null when the expected version is not the stored one. */
async function writeDay(
  trx: Db,
  input: SaveTranscriptDayInput,
): Promise<Transcript | null> {
  const { accountId, kidId, localDate, personaId, contentEnc, expectedVersion } =
    input;
  if (expectedVersion === undefined) {
    return upsertTranscript(trx, {
      accountId,
      kidId,
      localDate,
      personaId,
      status: "open",
      contentEnc,
    });
  }
  if (expectedVersion === 0) {
    const created = await trx
      .insertInto("transcripts")
      .values({
        account_id: accountId,
        kid_id: kidId,
        local_date: localDate,
        persona_id: personaId,
        status: "open",
        content_enc: contentEnc,
      })
      .onConflict((oc) => oc.columns(["kid_id", "local_date"]).doNothing())
      .returningAll()
      .executeTakeFirst();
    return created ?? null;
  }
  const updated = await trx
    .updateTable("transcripts")
    .set({
      persona_id: personaId,
      status: "open",
      content_enc: contentEnc,
      updated_at: new Date().toISOString(),
    })
    .where("account_id", "=", accountId)
    .where("kid_id", "=", kidId)
    .where("local_date", "=", localDate)
    .where("version", "=", expectedVersion)
    .returningAll()
    .executeTakeFirst();
  return updated ?? null;
}

export async function getTranscriptByDay(
  db: Db,
  kidId: string,
  localDate: string,
): Promise<Transcript | null> {
  const row = await db
    .selectFrom("transcripts")
    .selectAll()
    .where("kid_id", "=", kidId)
    .where("local_date", "=", localDate)
    .executeTakeFirst();
  return row ?? null;
}

export async function listTranscripts(
  db: Db,
  kidId: string,
  options: { status?: Transcript["status"]; limit?: number } = {},
): Promise<Transcript[]> {
  let q = db
    .selectFrom("transcripts")
    .selectAll()
    .where("kid_id", "=", kidId)
    .orderBy("local_date", "desc");

  if (options.status) q = q.where("status", "=", options.status);
  if (options.limit) q = q.limit(options.limit);

  return q.execute();
}

/** Slim projections of entries cited by memory sources (content stays E2EE). */
export async function listTranscriptEntriesByIds(
  db: Db,
  entryIds: string[],
): Promise<Array<Pick<TranscriptEntry, "id" | "role" | "content_enc" | "occurred_at">>> {
  if (entryIds.length === 0) return [];
  return db
    .selectFrom("transcript_entries")
    .select(["id", "role", "content_enc", "occurred_at"])
    .where("id", "in", entryIds)
    .execute();
}

/**
 * Insert entries with client-generated ids; retries of a lost ack re-send the
 * same ids and are ignored (idempotent). Returns the newly inserted rows.
 */
export async function insertTranscriptEntries(
  db: Db,
  entries: TranscriptEntryInsert[],
): Promise<TranscriptEntry[]> {
  if (entries.length === 0) return [];

  return db
    .insertInto("transcript_entries")
    .values(entries)
    .onConflict((oc) => oc.column("id").doNothing())
    .returningAll()
    .execute();
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

export async function listMemories(
  db: Db,
  kidId: string,
  options: { status?: Memory["status"] } = {},
): Promise<Memory[]> {
  let q = db
    .selectFrom("memories")
    .selectAll()
    .where("kid_id", "=", kidId)
    .orderBy("created_at", "asc");

  if (options.status) q = q.where("status", "=", options.status);

  return q.execute();
}

export async function createMemory(db: Db, input: MemoryInsert): Promise<Memory> {
  return db
    .insertInto("memories")
    .values(input)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateMemory(
  db: Db,
  memoryId: string,
  patch: MemoryUpdate,
): Promise<Memory> {
  return db
    .updateTable("memories")
    .set(patch)
    .where("id", "=", memoryId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Insert citation links; an already-cited (memory, entry, relation) triple is
 * ignored, not an error — reprocessed days legitimately re-cite entries.
 * Returns only the newly inserted rows.
 */
export async function createMemorySources(
  db: Db,
  sources: MemorySourceInsert[],
): Promise<MemorySource[]> {
  if (sources.length === 0) return [];
  return db
    .insertInto("memory_sources")
    .values(sources)
    .onConflict((oc) =>
      oc.columns(["memory_id", "transcript_entry_id", "relation"]).doNothing(),
    )
    .returningAll()
    .execute();
}

export async function listMemorySources(
  db: Db,
  memoryIds: string[],
): Promise<MemorySource[]> {
  if (memoryIds.length === 0) return [];
  return db
    .selectFrom("memory_sources")
    .selectAll()
    .where("memory_id", "in", memoryIds)
    .orderBy("created_at", "asc")
    .execute();
}

/**
 * Memory sources with their cited transcript entry embedded (slim projection,
 * content_enc stays E2EE) so dossier citations resolve without a second fetch.
 * `entry` is null when the entry row is gone.
 */
export async function listMemorySourcesWithEntries(
  db: Db,
  memoryIds: string[],
): Promise<MemorySourceWithEntry[]> {
  if (memoryIds.length === 0) return [];
  return db
    .selectFrom("memory_sources")
    .selectAll("memory_sources")
    .select((eb) =>
      jsonObjectFrom(
        eb
          .selectFrom("transcript_entries")
          .select([
            "transcript_entries.id",
            "transcript_entries.role",
            "transcript_entries.content_enc",
            "transcript_entries.occurred_at",
          ])
          .whereRef(
            "transcript_entries.id",
            "=",
            "memory_sources.transcript_entry_id",
          ),
      ).as("entry"),
    )
    .where("memory_sources.memory_id", "in", memoryIds)
    .orderBy("memory_sources.created_at", "asc")
    .execute();
}

/**
 * System discard: insert a contradicts source, then mark the memory discarded
 * with discard_memory_source_id (satisfies CHECK constraints).
 */
export async function discardMemoryBySystem(
  db: Db,
  input: {
    memoryId: string;
    transcriptEntryId: string;
  },
): Promise<{ memory: Memory; source: MemorySource }> {
  const run = async (trx: Db) => {
    let [source] = await createMemorySources(trx, [
      {
        memory_id: input.memoryId,
        transcript_entry_id: input.transcriptEntryId,
        relation: "contradicts",
      },
    ]);

    if (!source) {
      // The contradicts link already exists (duplicate-tolerant insert returned
      // nothing) — reuse it so the discard fields still point at a real source.
      source = await trx
        .selectFrom("memory_sources")
        .selectAll()
        .where("memory_id", "=", input.memoryId)
        .where("transcript_entry_id", "=", input.transcriptEntryId)
        .where("relation", "=", "contradicts")
        .executeTakeFirstOrThrow();
    }

    const memory = await updateMemory(trx, input.memoryId, {
      status: "discarded",
      discarded_at: new Date().toISOString(),
      discarded_by: "system",
      discard_memory_source_id: source.id,
    });

    return { memory, source };
  };

  // Two writes that must land together: the citation and the discard fields
  // that point at it. Nested calls reuse the caller's transaction.
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}

/** Parent discard: no triggering source required. */
export async function discardMemoryByParent(
  db: Db,
  memoryId: string,
): Promise<Memory> {
  return updateMemory(db, memoryId, {
    status: "discarded",
    discarded_at: new Date().toISOString(),
    discarded_by: "parent",
    discard_memory_source_id: null,
  });
}

// ---------------------------------------------------------------------------
// Memory update (one pass of the client-side analysis)
// ---------------------------------------------------------------------------

/** A memory update that names rows which are not this kid's. */
export class MemorySyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemorySyncError";
  }
}

export interface MemorySyncSource {
  /** Client-generated, so the dossier can cite it in the same request. */
  id?: string;
  transcript_entry_id: string;
  relation: MemorySourceInsert["relation"];
}

export interface MemorySyncInput {
  accountId: string;
  kidId: string;
  creates: Array<{
    /** Client-generated memory id. */
    id?: string;
    content_enc: string;
    category: string | null;
    sources: MemorySyncSource[];
  }>;
  reinforces: Array<{ memoryId: string; sources: MemorySyncSource[] }>;
  discards: Array<{ memoryId: string; transcriptEntryId: string }>;
  /** The days this pass read, each with the version it read (absent: any). */
  processedTranscripts: Array<{ id: string; version?: number }>;
  /** The kids.memory_version the pass started from (absent: not checked). */
  expectedMemoryVersion?: number;
  /** Opaque dossier; undefined leaves kids.memory unchanged. */
  memoryDossierEnc?: string | null;
}

export type MemorySyncResult =
  | {
      status: "applied";
      memoryVersion: number;
      /** Days closed; one that grew during the pass stays open and is missing here. */
      processedTranscriptIds: string[];
    }
  /** The dossier changed since the pass read it: nothing was written. */
  | { status: "conflict"; memoryVersion: number };

/**
 * Apply one memory update in a single transaction: new memories with their
 * citations, reinforced and discarded ones, the dossier and the closed days.
 * Every id is checked to belong to this kid.
 */
export async function applyMemorySync(
  db: Db,
  input: MemorySyncInput,
): Promise<MemorySyncResult> {
  const { accountId, kidId } = input;
  return db.transaction().execute(async (trx) => {
    // Locks the kid's row: two passes for the same kid run one after the other.
    const kid = await trx
      .selectFrom("kids")
      .select("memory_version")
      .where("id", "=", kidId)
      .where("account_id", "=", accountId)
      .forUpdate()
      .executeTakeFirst();
    if (!kid) throw new MemorySyncError("Unknown kid");
    if (
      input.expectedMemoryVersion !== undefined &&
      input.expectedMemoryVersion !== kid.memory_version
    ) {
      return { status: "conflict" as const, memoryVersion: kid.memory_version };
    }

    const activeIds = await assertKidRows(trx, input);

    for (const create of input.creates) {
      const memory = await createMemory(trx, {
        ...(create.id ? { id: create.id } : {}),
        account_id: accountId,
        kid_id: kidId,
        content_enc: create.content_enc,
        category: create.category,
        status: "active",
      });
      await createMemorySources(trx, sourceRows(memory.id, create.sources));
    }
    for (const { memoryId, sources } of input.reinforces) {
      await createMemorySources(trx, sourceRows(memoryId, sources));
    }
    for (const discard of input.discards) {
      // Discarded in the meantime (by the parent, usually): that stands.
      if (activeIds.has(discard.memoryId)) {
        await discardMemoryBySystem(trx, discard);
      }
    }

    const processedTranscriptIds: string[] = [];
    const now = new Date().toISOString();
    for (const { id, version } of input.processedTranscripts) {
      let query = trx
        .updateTable("transcripts")
        .set({ status: "processed", processed_at: now, updated_at: now })
        .where("id", "=", id)
        .where("kid_id", "=", kidId);
      if (version !== undefined) query = query.where("version", "=", version);
      const closed = await query.returning("id").executeTakeFirst();
      if (closed) processedTranscriptIds.push(closed.id);
    }

    let memoryVersion = kid.memory_version;
    if (input.memoryDossierEnc !== undefined) {
      const updated = await trx
        .updateTable("kids")
        .set({ memory: input.memoryDossierEnc })
        .where("id", "=", kidId)
        .returning("memory_version")
        .executeTakeFirstOrThrow();
      memoryVersion = updated.memory_version;
    }
    return { status: "applied" as const, memoryVersion, processedTranscriptIds };
  });
}

function sourceRows(
  memoryId: string,
  sources: MemorySyncSource[],
): MemorySourceInsert[] {
  return sources.map((s) => ({
    ...(s.id ? { id: s.id } : {}),
    memory_id: memoryId,
    transcript_entry_id: s.transcript_entry_id,
    relation: s.relation,
  }));
}

/** Throws unless every row the update names is this kid's; returns the active memory ids among them. */
async function assertKidRows(
  trx: Db,
  input: MemorySyncInput,
): Promise<Set<string>> {
  const memoryIds = new Set([
    ...input.reinforces.map((r) => r.memoryId),
    ...input.discards.map((d) => d.memoryId),
  ]);
  const entryIds = new Set([
    ...[...input.creates, ...input.reinforces].flatMap((m) =>
      m.sources.map((s) => s.transcript_entry_id),
    ),
    ...input.discards.map((d) => d.transcriptEntryId),
  ]);
  const transcriptIds = new Set(input.processedTranscripts.map((p) => p.id));

  const memories =
    memoryIds.size === 0
      ? []
      : await trx
          .selectFrom("memories")
          .select(["id", "status"])
          .where("kid_id", "=", input.kidId)
          .where("id", "in", [...memoryIds])
          .execute();
  if (memories.length !== memoryIds.size) {
    throw new MemorySyncError("Unknown memory");
  }
  if (entryIds.size > 0) {
    const entries = await trx
      .selectFrom("transcript_entries")
      .select("id")
      .where("kid_id", "=", input.kidId)
      .where("id", "in", [...entryIds])
      .execute();
    if (entries.length !== entryIds.size) {
      throw new MemorySyncError("Unknown transcript entry");
    }
  }
  if (transcriptIds.size > 0) {
    const transcripts = await trx
      .selectFrom("transcripts")
      .select("id")
      .where("kid_id", "=", input.kidId)
      .where("id", "in", [...transcriptIds])
      .execute();
    if (transcripts.length !== transcriptIds.size) {
      throw new MemorySyncError("Unknown transcript");
    }
  }
  return new Set(memories.filter((m) => m.status === "active").map((m) => m.id));
}
