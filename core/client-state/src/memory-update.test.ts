import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Coverage for the DB-first memory write. The memory updater reads open
 * day transcripts, decrypts ONE content_enc mirror per day (no entry fetch),
 * closes greeting-only days without a model call, and must return `true` ONLY
 * when the confirmed writes landed (or there was nothing to do) and `false`
 * (never throw) for every "can't process now" condition.
 */

const {
  loadOne,
  invalidate,
  getKey,
  vaultState,
  provider,
  dodiRequest,
} = vi.hoisted(() => ({
  loadOne: vi.fn(),
  invalidate: vi.fn(),
  getKey: vi.fn(),
  vaultState: { session: {} as unknown },
  provider: { generateJson: vi.fn(), generateText: vi.fn() },
  dodiRequest: vi.fn(),
}));

vi.mock("@dodi/vault", () => ({
  encryptKidFields: (_s: unknown, fields: { memory?: string | null }) => ({
    memory: `enc:${fields.memory}`,
  }),
  encryptContent: (_s: unknown, t: string) => `enc:${t}`,
  decryptContent: (_s: unknown, t: string) =>
    typeof t === "string" && t.startsWith("enc:") ? t.slice(4) : t,
  decryptTranscriptMirror: (_s: unknown, blob: string | null | undefined) =>
    typeof blob === "string" && blob.startsWith("mirror:")
      ? JSON.parse(blob.slice(7))
      : null,
}));

vi.mock("@dodi/ai/client-thinking", () => ({
  createClientThinkingProvider: () => provider,
}));

import { createMemoryUpdater } from "./memory-update";

import type { VaultSession } from "@dodi/vault";
import type { AccountModelConfig } from "@dodi/types/ai";
import type { Kid, Persona } from "@dodi/types/database";

let uuidSeq = 0;

// The real execution resolver maps a BYOK provider to its vault key; this fake
// does the same over the suite's `getKey`.
const runClientMemoryUpdate = createMemoryUpdater({
  api: { request: (...args: Parameters<typeof fetch>) => dodiRequest(...args) },
  sources: {
    loadKid: (kidId: string) => loadOne(kidId) as Promise<Kid | null>,
    getSession: () => vaultState.session as VaultSession | null,
    getActivePersona: async () => ({ soul: "SOUL" }) as Persona,
  },
  resolveThinking: async () => {
    const res = (await dodiRequest("/api/ai/config")) as Response;
    const config = res.ok ? ((await res.json()) as AccountModelConfig | null) : null;
    const provider = config?.thinkingProvider;
    const apiKey = provider ? (getKey(provider) as string | null) : null;
    if (!apiKey || !provider || provider === "dodi") return null;
    return { provider, model: config?.thinkingModel ?? "", apiKey };
  },
  invalidateKids: () => invalidate(),
  reportUsage: () => {},
  randomUUID: () => `uuid-${(uuidSeq += 1)}`,
});

const KID = { id: "pid", memory: null, memory_version: 3, active_persona: null };

const FULL_CONFIG = {
  voiceProvider: "gemini",
  voiceModel: "gemini-live",
  voiceName: "Puck",
  thinkingProvider: "gemini",
  thinkingModel: "gemini-3.5-flash",
};

interface MirrorEntry {
  id: string;
  role: "dodi" | "kid";
  text: string;
  occurred_at: string;
}

/** A transcript day row as returned by GET ?status=open. */
function day(
  id: string,
  localDate: string,
  entries: MirrorEntry[] | "corrupt" | null,
) {
  return {
    id,
    local_date: localDate,
    status: "open",
    version: 2,
    content_enc:
      entries === null
        ? null
        : entries === "corrupt"
          ? "garbage-blob"
          : `mirror:${JSON.stringify(entries)}`,
  };
}

const KID_ENTRY: MirrorEntry = {
  id: "e-kid-1",
  role: "kid",
  text: "Ich liebe Mangos",
  occurred_at: "2026-06-18T12:00:00.000Z",
};
const DODI_ENTRY: MirrorEntry = {
  id: "e-dodi-1",
  role: "dodi",
  text: "Hallöchen!",
  occurred_at: "2026-06-18T08:00:00.000Z",
};

const TODAY = new Date().toLocaleDateString("en-CA");

function routeDodi(opts: {
  config?: unknown;
  transcripts?: unknown[];
  memories?: unknown[];
  syncOk?: boolean;
  /** Status of each memory-sync call in turn (default: all fine). */
  syncStatuses?: number[];
} = {}) {
  const {
    config = FULL_CONFIG,
    transcripts = [],
    memories = [],
    syncOk = true,
    syncStatuses = [],
  } = opts;
  const statuses = [...syncStatuses];

  dodiRequest.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (url === "/api/ai/config") {
      return { ok: true, json: async () => config };
    }
    if (url.includes("/memory-sync")) {
      const status = statuses.shift() ?? (syncOk ? 200 : 500);
      return { ok: status < 400, status, json: async () => ({}) };
    }
    if (url.includes("/transcripts")) {
      return { ok: true, json: async () => transcripts };
    }
    if (url.includes("/memories")) {
      return { ok: true, json: async () => memories };
    }
    if (url.startsWith("/api/kids/") && init?.method === "PATCH") {
      throw new Error("the dossier travels with the memory sync");
    }
    return { ok: true, json: async () => ({}) };
  });
}

const syncCalls = () =>
  dodiRequest.mock.calls
    .filter((c) => String(c[0]).includes("/memory-sync"))
    .map(
      (c) =>
        JSON.parse((c[1] as { body: string }).body) as {
          creates?: Array<{ id: string; sources: Array<{ id: string; transcript_entry_id: string }> }>;
          processedTranscripts: Array<{ id: string; version: number }>;
          expectedMemoryVersion?: number;
          memoryDossierEnc?: string;
        },
    );

describe("runClientMemoryUpdate", () => {
  beforeEach(() => {
    vaultState.session = { forKid: (id: string) => ({ subjectId: id }) };
    loadOne.mockResolvedValue(KID);
    getKey.mockReturnValue("AIza-key");
    provider.generateJson.mockResolvedValue({
      creates: [],
      reinforces: [],
      discards: [],
      dossier: "NEW DOSSIER",
    });
    provider.generateText.mockResolvedValue(
      JSON.stringify({
        creates: [],
        reinforces: [],
        discards: [],
        dossier: "NEW DOSSIER",
      }),
    );
    routeDodi();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("processes a past day from its mirror: entry_id prompt lines, one sync with the dossier", async () => {
    routeDodi({
      transcripts: [day("t1", "2026-06-18", [DODI_ENTRY, KID_ENTRY])],
    });

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);

    // Prompt is built from the decrypted mirror — one blob, no entry fetch.
    const prompt = provider.generateJson.mock.calls[0][1] as string;
    expect(prompt).toContain("### Day 2026-06-18 (transcript t1)");
    expect(prompt).toContain("entry_id=e-kid-1");
    expect(prompt).toContain("Kid: Ich liebe Mangos");

    // One write: the day, the dossier and the versions both were read at.
    expect(syncCalls()).toHaveLength(1);
    expect(syncCalls()[0]).toMatchObject({
      processedTranscripts: [{ id: "t1", version: 2 }],
      expectedMemoryVersion: 3,
      memoryDossierEnc: "enc:NEW DOSSIER",
    });
  });

  it("filters model citations down to entry ids that exist in the mirrors", async () => {
    routeDodi({
      transcripts: [day("t1", "2026-06-18", [KID_ENTRY])],
    });
    provider.generateJson.mockResolvedValue({
      creates: [
        {
          content: "Loves mangos",
          category: "interest",
          transcript_entry_ids: ["e-kid-1", "hallucinated-id"],
        },
        {
          content: "Only fabricated evidence",
          transcript_entry_ids: ["another-fake"],
        },
      ],
      reinforces: [],
      discards: [],
      dossier: "NEW DOSSIER",
    });

    await runClientMemoryUpdate("pid");

    const sync = syncCalls()[0];
    expect(sync.creates).toHaveLength(1); // fully-fabricated create dropped
    expect(sync.creates![0].sources.map((s) => s.transcript_entry_id)).toEqual([
      "e-kid-1", // hallucinated id filtered out
    ]);
  });

  it("closes greeting-only days without a model call", async () => {
    routeDodi({
      transcripts: [day("t1", "2026-06-18", [DODI_ENTRY])],
    });

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(true);
    expect(provider.generateJson).not.toHaveBeenCalled();
    expect(provider.generateText).not.toHaveBeenCalled();
    expect(syncCalls()[0].processedTranscripts).toEqual([{ id: "t1", version: 2 }]);
    // No dossier on the trivial-only path.
    expect(syncCalls()[0].memoryDossierEnc).toBeUndefined();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("skips today's transcript by default, includes it with includeToday", async () => {
    routeDodi({ transcripts: [day("t-today", TODAY, [KID_ENTRY])] });

    expect(await runClientMemoryUpdate("pid")).toBe(true);
    expect(provider.generateJson).not.toHaveBeenCalled();
    expect(syncCalls()).toHaveLength(0); // untouched — still today

    expect(await runClientMemoryUpdate("pid", { includeToday: true })).toBe(true);
    expect(provider.generateJson).toHaveBeenCalledTimes(1);
    expect(syncCalls()[0].processedTranscripts.map((t) => t.id)).toEqual(["t-today"]);
  });

  it("skips a corrupted mirror day (left open) while processing the others", async () => {
    routeDodi({
      transcripts: [
        day("t-bad", "2026-06-17", "corrupt"),
        day("t-good", "2026-06-18", [KID_ENTRY]),
      ],
    });

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(true);
    const sync = syncCalls()[0];
    expect(sync.processedTranscripts.map((t) => t.id)).toEqual(["t-good"]); // t-bad NOT closed
    const prompt = provider.generateJson.mock.calls[0][1] as string;
    expect(prompt).not.toContain("t-bad");
  });

  it("returns false when the memory-sync write fails", async () => {
    routeDodi({
      transcripts: [day("t1", "2026-06-18", [KID_ENTRY])],
      syncOk: false,
    });

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("cites a new memory's sources in the dossier of the same write", async () => {
    routeDodi({ transcripts: [day("t1", "2026-06-18", [KID_ENTRY])] });
    provider.generateJson.mockResolvedValue({
      creates: [{ content: "Loves mangos", category: "interest", transcript_entry_ids: ["e-kid-1"] }],
      reinforces: [],
      discards: [],
      dossier: "- Loves mangos",
    });

    await runClientMemoryUpdate("pid");

    const sync = syncCalls()[0];
    const sourceId = sync.creates![0].sources[0].id;
    expect(sync.memoryDossierEnc).toBe(`enc:- Loves mangos [source:${sourceId}]`);
  });

  it("starts over from the new dossier when it changed meanwhile, once", async () => {
    const transcripts = [day("t1", "2026-06-18", [KID_ENTRY])];
    loadOne
      .mockResolvedValueOnce(KID)
      .mockResolvedValueOnce({ ...KID, memory: "PARENT EDIT", memory_version: 4 });
    routeDodi({ transcripts, syncStatuses: [409, 200] });

    expect(await runClientMemoryUpdate("pid")).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(2); // before the retry, after the write
    expect(syncCalls().map((s) => s.expectedMemoryVersion)).toEqual([3, 4]);
    expect(provider.generateJson.mock.calls[1][1]).toContain("PARENT EDIT");

    vi.clearAllMocks();
    routeDodi({ transcripts, syncStatuses: [409, 409] });
    expect(await runClientMemoryUpdate("pid")).toBe(false);
    expect(syncCalls()).toHaveLength(2);
  });

  it("returns false (not throw) when the vault is terminally locked", async () => {
    loadOne.mockRejectedValueOnce(new Error("Vault is locked"));

    await expect(runClientMemoryUpdate("pid")).resolves.toBe(false);
  });

  it("returns false when the session is missing after load (defensive)", async () => {
    vaultState.session = null;

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(false);
  });

  it("returns false and skips kids writes when no thinking provider is configured", async () => {
    routeDodi({
      transcripts: [day("t1", "2026-06-18", [KID_ENTRY])],
      config: { voiceProvider: "gemini", voiceModel: "x", voiceName: "Puck" },
    });

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(false);
    const calledKidsWrite = dodiRequest.mock.calls.some(
      (c) =>
        String(c[0]).includes("/api/kids/") &&
        (c[1] as { method?: string } | undefined)?.method === "PATCH",
    );
    expect(calledKidsWrite).toBe(false);
  });

  it("returns false when the thinking provider has no API key in the vault", async () => {
    routeDodi({ transcripts: [day("t1", "2026-06-18", [KID_ENTRY])] });
    getKey.mockReturnValue(null);

    const ok = await runClientMemoryUpdate("pid");

    expect(ok).toBe(false);
  });

  it("returns true with nothing to process when no open days exist", async () => {
    const ok = await runClientMemoryUpdate("pid");
    expect(ok).toBe(true);
    expect(invalidate).not.toHaveBeenCalled();
  });

  describe("an answer that is not a memory update", () => {
    const OLD = { ...KID, memory: "## Interests\n- Everything we know" };

    beforeEach(() => {
      loadOne.mockResolvedValue(OLD);
      routeDodi({ transcripts: [day("t1", "2026-06-18", [KID_ENTRY])] });
      provider.generateJson.mockRejectedValue(new SyntaxError("Unexpected token"));
    });

    it.each([
      ["a refusal", "I'm sorry, I can't help with that."],
      ["an answer that was cut off", '{"creates": [], "dossier": "## Interests\\n- Every'],
      ["nothing", ""],
      ["a list", "[]"],
    ])("never replaces the memory: %s", async (_name, text) => {
      provider.generateText.mockResolvedValue(text);
      const isDone = await runClientMemoryUpdate("pid");
      expect(syncCalls()).toEqual([]); // nothing written, the day stays open
      expect(isDone).toBe(false);
    });

    it("never replaces the memory: JSON about something else", async () => {
      provider.generateJson.mockResolvedValue({ error: "content policy" });
      const isDone = await runClientMemoryUpdate("pid");
      expect(syncCalls()).toEqual([]);
      expect(isDone).toBe(false);
    });
  });
});
