import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import { createKid, getKid, updateKid } from "./kids";
import {
  MemorySyncError,
  applyMemorySync,
  getTranscriptByDay,
  listMemories,
  listMemorySources,
  saveTranscriptDay,
} from "./memory";

/**
 * Several devices write the same kid's day and dossier. A write based on an
 * older version is refused whole (nothing lands), and a memory update lands
 * in one piece or not at all.
 */
let t: TestDatabase;
let seq = 0;
let accountId: string;
let kidId: string;

const DAY = "2026-12-17";

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);

afterAll(async () => {
  await t?.close();
});

async function newKid(account: string): Promise<string> {
  seq += 1;
  const kid = await createKid(t.serviceDb, {
    account_id: account,
    display_name: "enc:v1:name",
    social_id: `mem-${seq}`,
  });
  return kid.id;
}

beforeEach(async () => {
  accountId = await t.createAccount(`memory-${(seq += 1)}@example.com`);
  kidId = await newKid(accountId);
});

const entry = (id = randomUUID()) => ({
  id,
  role: "kid" as const,
  content_enc: `enc:${id}`,
  occurred_at: "2026-12-17T10:00:00.000Z",
});

function save(contentEnc: string, expectedVersion: number | undefined, entries = [entry()], kid = kidId) {
  return saveTranscriptDay(t.scopedDb(accountId), {
    accountId,
    kidId: kid,
    localDate: DAY,
    personaId: null,
    contentEnc,
    expectedVersion,
    entries,
  });
}

async function savedDay(entries = [entry()]) {
  const result = await save("day", 0, entries);
  if (result.status !== "saved") throw new Error("expected the first save to land");
  return result.transcript;
}

describe("saveTranscriptDay", () => {
  it("creates the day, then grows its version with every save", async () => {
    const first = await save("one", 0);
    expect(first).toMatchObject({ status: "saved", transcript: { version: 1 }, insertedCount: 1 });
    const second = await save("two", 1);
    expect(second).toMatchObject({ status: "saved", transcript: { version: 2, content_enc: "two" } });
  });

  it("refuses a second device's save based on an older version and returns the stored day", async () => {
    await save("tablet", 0);
    const late = entry();
    const robot = await save("robot", 0, [late]);
    expect(robot).toMatchObject({ status: "conflict", current: { version: 1, content_enc: "tablet" } });

    await save("tablet 2", 1);
    expect(await save("robot", 1)).toMatchObject({
      status: "conflict",
      current: { version: 2, content_enc: "tablet 2" },
    });
    // Refused means nothing landed, not even the entry rows.
    const rows = await t.serviceDb
      .selectFrom("transcript_entries")
      .select("id")
      .where("id", "=", late.id)
      .execute();
    expect(rows).toEqual([]);
  });

  it("refuses an update of a day that does not exist", async () => {
    expect(await save("x", 3)).toEqual({ status: "conflict", current: null });
  });

  it("reopens a processed day", async () => {
    const day = await savedDay();
    await t.serviceDb.updateTable("transcripts").set({ status: "processed" }).where("id", "=", day.id).execute();
    expect(await save("more", 1)).toMatchObject({ transcript: { status: "open" } });
  });
});

describe("applyMemorySync", () => {
  const empty = { creates: [], reinforces: [], discards: [], processedTranscripts: [] };
  const sync = (input: Partial<Parameters<typeof applyMemorySync>[1]>) =>
    applyMemorySync(t.scopedDb(accountId), { accountId, kidId, ...empty, ...input });

  it("lands memories, citations, dossier and processed days together, under the client's ids", async () => {
    const said = entry();
    const day = await savedDay([said]);
    const memoryId = randomUUID();
    const sourceId = randomUUID();
    const result = await sync({
      creates: [
        {
          id: memoryId,
          content_enc: "enc:mangos",
          category: "interest",
          sources: [{ id: sourceId, transcript_entry_id: said.id, relation: "supports" }],
        },
      ],
      processedTranscripts: [{ id: day.id, version: day.version }],
      expectedMemoryVersion: 1,
      memoryDossierEnc: "enc:dossier",
    });
    expect(result).toEqual({ status: "applied", memoryVersion: 2, processedTranscriptIds: [day.id] });
    expect((await listMemories(t.serviceDb, kidId)).map((m) => m.id)).toEqual([memoryId]);
    expect((await listMemorySources(t.serviceDb, [memoryId])).map((s) => s.id)).toEqual([sourceId]);
    expect((await getKid(t.serviceDb, kidId))?.memory).toBe("enc:dossier");
    expect((await getTranscriptByDay(t.serviceDb, kidId, DAY))?.status).toBe("processed");
  });

  it("changes nothing when the dossier moved on", async () => {
    const said = entry();
    const day = await savedDay([said]);
    await updateKid(t.serviceDb, kidId, { memory: "enc:parent edit" });
    const result = await sync({
      creates: [
        {
          id: randomUUID(),
          content_enc: "enc:x",
          category: null,
          sources: [{ id: randomUUID(), transcript_entry_id: said.id, relation: "supports" }],
        },
      ],
      processedTranscripts: [{ id: day.id, version: day.version }],
      expectedMemoryVersion: 1,
      memoryDossierEnc: "enc:stale",
    });
    expect(result).toEqual({ status: "conflict", memoryVersion: 2 });
    expect(await listMemories(t.serviceDb, kidId)).toEqual([]);
    expect((await getKid(t.serviceDb, kidId))?.memory).toBe("enc:parent edit");
    expect((await getTranscriptByDay(t.serviceDb, kidId, DAY))?.status).toBe("open");
  });

  it("leaves a day open that grew during the update", async () => {
    const day = await savedDay();
    await save("grown", day.version);
    const result = await sync({ processedTranscripts: [{ id: day.id, version: day.version }] });
    expect(result).toMatchObject({ status: "applied", processedTranscriptIds: [] });
    expect((await getTranscriptByDay(t.serviceDb, kidId, DAY))?.status).toBe("open");
  });

  it("refuses another kid's transcripts, entries and memories, whatever the handle", async () => {
    const otherAccount = await t.createAccount(`memory-other-${(seq += 1)}@example.com`);
    const otherKid = await newKid(otherAccount);
    const said = entry();
    const foreign = await saveTranscriptDay(t.serviceDb, {
      accountId: otherAccount,
      kidId: otherKid,
      localDate: DAY,
      personaId: null,
      contentEnc: "theirs",
      expectedVersion: 0,
      entries: [said],
    });
    if (foreign.status !== "saved") throw new Error("setup failed");
    const asService = (input: Partial<Parameters<typeof applyMemorySync>[1]>) =>
      applyMemorySync(t.serviceDb, { accountId, kidId, ...empty, ...input });

    await expect(
      asService({ processedTranscripts: [{ id: foreign.transcript.id, version: 1 }] }),
    ).rejects.toBeInstanceOf(MemorySyncError);
    await expect(
      asService({
        creates: [
          {
            id: randomUUID(),
            content_enc: "x",
            category: null,
            sources: [{ id: randomUUID(), transcript_entry_id: said.id, relation: "supports" }],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(MemorySyncError);
    await expect(
      asService({ discards: [{ memoryId: randomUUID(), transcriptEntryId: said.id }] }),
    ).rejects.toBeInstanceOf(MemorySyncError);
    expect((await getTranscriptByDay(t.serviceDb, otherKid, DAY))?.status).toBe("open");
    expect(await listMemories(t.serviceDb, kidId)).toEqual([]);
  });

  it("does not overwrite a discard the parent made in the meantime", async () => {
    const said = entry();
    await savedDay([said]);
    const memoryId = randomUUID();
    await sync({
      creates: [
        {
          id: memoryId,
          content_enc: "enc:x",
          category: null,
          sources: [{ id: randomUUID(), transcript_entry_id: said.id, relation: "supports" }],
        },
      ],
    });
    await t.serviceDb
      .updateTable("memories")
      .set({ status: "discarded", discarded_by: "parent", discarded_at: new Date().toISOString() })
      .where("id", "=", memoryId)
      .execute();
    await sync({ discards: [{ memoryId, transcriptEntryId: said.id }] });
    expect((await listMemories(t.serviceDb, kidId))[0]).toMatchObject({ discarded_by: "parent" });
  });
});

describe("updateKid with an expected memory version", () => {
  it("saves on a match, answers null on a stale version, and ignores other fields' edits", async () => {
    await updateKid(t.serviceDb, kidId, { language: "de" });
    const saved = await updateKid(t.serviceDb, kidId, { memory: "enc:a" }, { expectedMemoryVersion: 1 });
    expect(saved?.memory_version).toBe(2);
    expect(await updateKid(t.serviceDb, kidId, { memory: "enc:b" }, { expectedMemoryVersion: 1 })).toBeNull();
    expect((await getKid(t.serviceDb, kidId))?.memory).toBe("enc:a");
  });
});
