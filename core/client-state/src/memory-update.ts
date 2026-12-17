/**
 * Device-side memory analysis (E2EE). Lists open day transcripts, decrypts
 * each day's content_enc mirror (ONE blob per day, no per-entry fetching),
 * runs the thinking provider on the device, then writes
 * creates/reinforces/discards + an encrypted dossier in one piece via
 * POST /api/kids/[id]/memory-sync. The server never sees plaintext content.
 *
 * Other devices may process the same kid. The write names the dossier version
 * and the days' versions it read: a dossier that moved on refuses the whole
 * write (the pass starts over once, from the new one), and a day that grew
 * stays open for the next pass.
 *
 * Greeting-only days (no kid entries) are marked processed without a model
 * call. Resolves true only when the sync succeeds (or there was nothing to do)
 * and false (never throws) for every "can't process now" condition.
 */
import { createClientThinkingProvider } from "@dodi/ai/client-thinking";
import {
  applyDossierCitations,
  buildMemoryUpdateInstruction,
  clampMemoryDossier,
  parseMemoryOpsResponse,
} from "@dodi/ai/memory-prompt";
import type { AccountModelConfig } from "@dodi/types/ai";
import type { Memory, Transcript } from "@dodi/types/database";
import {
  decryptContent,
  decryptTranscriptMirror,
  encryptContent,
  encryptKidFields,
  type TranscriptMirrorEntry,
} from "@dodi/vault";

import type { CompanionSources } from "./companion-sources";
import type { PlatformApi } from "./platform";
import type { ExecutionResolver } from "./resolve-execution";
import type { Telemetry } from "./telemetry";

interface MemoryWithSources extends Memory {
  sources?: Array<{
    id: string;
    transcript_entry_id: string;
    relation: string;
  }>;
}

interface ProcessableDay {
  transcript: Transcript;
  entries: TranscriptMirrorEntry[];
}

export interface MemoryUpdateDeps {
  api: Pick<PlatformApi, "request">;
  sources: Pick<CompanionSources, "loadKid" | "getSession" | "getActivePersona">;
  resolveExecution: ExecutionResolver["resolveExecution"];
  /** Drop the kid cache after the dossier write (big entity refetches). */
  invalidateKids(): void;
  reportUsage: Telemetry["reportUsage"];
  randomUUID(): string;
}

export interface MemoryUpdateOptions {
  /** Also process today's still-open transcript (the manual trigger). */
  includeToday?: boolean;
}

/** Runs one memory pass for a kid; true when it landed or there was nothing to do. */
export type MemoryUpdater = (kidId: string, opts?: MemoryUpdateOptions) => Promise<boolean>;

export function createMemoryUpdater(deps: MemoryUpdateDeps): MemoryUpdater {
  return async (kidId, opts = {}) => {
    const first = await runMemoryUpdate(deps, kidId, opts);
    if (first !== "conflict") return first;
    // Someone else changed the dossier: read it afresh and try once more.
    deps.invalidateKids();
    return (await runMemoryUpdate(deps, kidId, opts)) === true;
  };
}

/** "conflict": the dossier changed since this pass read it; nothing was written. */
async function runMemoryUpdate(
  deps: MemoryUpdateDeps,
  kidId: string,
  opts: MemoryUpdateOptions,
): Promise<boolean | "conflict"> {
  const { api, sources, reportUsage } = deps;
  try {
    const kid = await sources.loadKid(kidId);
    if (!kid) return false;

    const session = sources.getSession();
    if (!session) return false;

    const txRes = await api.request(
      `/api/kids/${kidId}/transcripts?status=open&limit=14`,
    );
    if (!txRes.ok) return false;
    const allTx = (await txRes.json()) as Transcript[];
    const today = new Date().toLocaleDateString("en-CA");
    const candidates = allTx.filter(
      (t) =>
        t.content_enc != null &&
        (opts.includeToday ? t.local_date <= today : t.local_date < today),
    );

    // One decrypt per day. An undecryptable/malformed mirror skips its day
    // (left open for a later retry) without blocking the others.
    const substantive: ProcessableDay[] = [];
    const trivial: Transcript[] = [];
    for (const t of candidates) {
      const entries = decryptTranscriptMirror(session, t.content_enc);
      if (!entries || entries.length === 0) continue;
      if (entries.some((e) => e.role === "kid")) {
        substantive.push({ transcript: t, entries });
      } else {
        // Greeting-only day — close it without spending a model call.
        trivial.push(t);
      }
    }

    if (substantive.length === 0) {
      if (trivial.length === 0) return true; // nothing to process
      const res = await api.request(`/api/kids/${kidId}/memory-sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ processedTranscripts: trivial.map(readVersion) }),
      });
      return res.ok;
    }

    const cfgRes = await api.request("/api/ai/config");
    if (!cfgRes.ok) return false;
    const config = (await cfgRes.json()) as AccountModelConfig | null;
    if (!config) return false;

    if (!config.thinkingProvider) return false;
    const resolved = await deps.resolveExecution({
      provider: config.thinkingProvider,
      category: "thinking",
      model: config.thinkingModel,
    });
    if (!resolved) return false;
    const { provider: thinkingProvider, model: thinkingModel, apiKey } = resolved;

    const memRes = await api.request(
      `/api/kids/${kidId}/memories?status=active&includeSources=1`,
    );
    const activeMemories: MemoryWithSources[] = memRes.ok
      ? ((await memRes.json()) as MemoryWithSources[])
      : [];

    const persona = await sources.getActivePersona(kid.active_persona?.id ?? null);
    const instruction = buildMemoryUpdateInstruction(persona.soul);

    const entryLines: string[] = [];
    const knownEntryIds = new Set<string>();
    for (const { transcript, entries } of substantive) {
      entryLines.push(
        `### Day ${transcript.local_date} (transcript ${transcript.id})`,
      );
      for (const e of entries) {
        knownEntryIds.add(e.id);
        entryLines.push(
          `- entry_id=${e.id} [${e.occurred_at}] ${e.role === "dodi" ? "Dodi" : "Kid"}: ${e.text}`,
        );
      }
    }

    const activeLines = activeMemories.map((m) => {
      const text = decryptContent(session, m.content_enc);
      const src =
        m.sources
          ?.map((s) => `${s.id}:${s.relation}:${s.transcript_entry_id}`)
          .join(", ") ?? "";
      return `- memory_id=${m.id} category=${m.category ?? "—"} :: ${text}${src ? ` [sources: ${src}]` : ""}`;
    });

    const prompt = [
      "## Current Briefing Dossier",
      kid.memory || "(empty — this was the first session)",
      "",
      "## Active Memories",
      activeLines.length > 0 ? activeLines.join("\n") : "(none)",
      "",
      "## New Transcript Entries",
      entryLines.join("\n"),
    ].join("\n");

    const provider = createClientThinkingProvider(
      thinkingProvider,
      apiKey,
      thinkingModel,
      (usage) =>
        reportUsage({
          eventType: "memory_update",
          kidId,
          provider: thinkingProvider,
          model: thinkingModel,
          usage,
          meta: {
            memoryChars: (kid.memory ?? "").length,
            personaChars: persona.soul.length,
            promptChars: prompt.length,
          },
        }),
    );

    let responseText: string;
    try {
      const json = await provider.generateJson(instruction, prompt);
      responseText = JSON.stringify(json);
    } catch {
      responseText = await provider.generateText(instruction, prompt);
    }

    const ops = parseMemoryOpsResponse(responseText);

    // Filter ops to known ids
    const activeIds = new Set(activeMemories.map((m) => m.id));
    const creates = ops.creates
      .map((c) => ({
        ...c,
        transcriptEntryIds: c.transcriptEntryIds.filter((id) =>
          knownEntryIds.has(id),
        ),
      }))
      .filter((c) => c.transcriptEntryIds.length > 0);
    const reinforces = ops.reinforces
      .map((r) => ({
        ...r,
        transcriptEntryIds: r.transcriptEntryIds.filter((id) =>
          knownEntryIds.has(id),
        ),
      }))
      .filter(
        (r) => activeIds.has(r.memoryId) && r.transcriptEntryIds.length > 0,
      );
    const discards = ops.discards.filter(
      (d) =>
        activeIds.has(d.memoryId) && knownEntryIds.has(d.transcriptEntryId),
    );

    // Ids are drawn here, so the dossier can cite the new memories' sources in
    // the same write.
    const newMemories = creates.map((c) => ({
      content: c.content,
      category: c.category,
      id: deps.randomUUID(),
      sources: c.transcriptEntryIds.map((entryId) => ({
        id: deps.randomUUID(),
        transcript_entry_id: entryId,
        relation: "supports" as const,
      })),
    }));
    const dossier = clampMemoryDossier(
      applyDossierCitations(
        clampMemoryDossier(ops.dossier || kid.memory || ""),
        newMemories.map((m) => ({ content: m.content, sourceIds: m.sources.map((s) => s.id) })),
      ),
    );

    const syncBody = {
      creates: newMemories.map(({ content, ...m }) => ({
        ...m,
        content_enc: encryptContent(session.forKid(kidId), content),
      })),
      reinforces: reinforces.map((r) => ({
        memoryId: r.memoryId,
        sources: r.transcriptEntryIds.map((id) => ({
          transcript_entry_id: id,
          relation: "supports" as const,
        })),
      })),
      discards: discards.map((d) => ({
        memoryId: d.memoryId,
        transcriptEntryId: d.transcriptEntryId,
      })),
      processedTranscripts: [...substantive.map((d) => d.transcript), ...trivial].map(readVersion),
      expectedMemoryVersion: kid.memory_version,
      memoryDossierEnc: encryptKidFields(session.forKid(kidId), { memory: dossier }).memory,
    };

    const syncRes = await api.request(`/api/kids/${kidId}/memory-sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(syncBody),
    });
    if (syncRes.status === 409) return "conflict";
    if (!syncRes.ok) return false;

    deps.invalidateKids();
    return true;
  } catch {
    return false;
  }
}

/** The day as this pass read it: it is only closed if it has not grown since. */
function readVersion(t: Transcript): { id: string; version: number } {
  return { id: t.id, version: t.version };
}
